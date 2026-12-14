import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import type { LambdaClient } from "@aws-sdk/client-lambda";

import { createTestWorkspace } from "../helpers.test.js";
import { runRemoteApply } from "./remote.js";
import {
  createBaseInput,
  createCollectingLogger,
  createConfigWithExtraOu,
  createConfigWithSecurityBaseline,
  createMinimalState,
  createMinimalTypesFile,
  createTypesFileWithSecurityBaseline,
  createValidContextFile,
  mockClient,
} from "./remoteFixtures.test.js";

type JsonRecord = Record<string, unknown>;

function toLambdaResult(body: unknown): { StatusCode: number; Payload: Uint8Array } {
  return { StatusCode: 200, Payload: new TextEncoder().encode(JSON.stringify(body)) };
}

function toRecord(value: unknown): JsonRecord {
  if (value == null || typeof value !== "object") {
    throw new Error("Expected an object payload.");
  }
  return Object.fromEntries(Object.entries(value));
}

async function runApplyScenario(props: {
  config: string;
  types: string;
  state: ReturnType<typeof createMinimalState>;
  applyResponse: (payload: JsonRecord) => unknown;
  etag: string;
}): Promise<{ logs: Array<string>; payloads: Array<JsonRecord>; cache: string }> {
  const workspace = await createTestWorkspace({ prefix: "remote-apply-test-" });
  const originalFetch = globalThis.fetch;
  const originalCwd = process.cwd();
  try {
    await writeFile(
      join(workspace.workspacePath, "aws.context.json"),
      JSON.stringify(createValidContextFile({ withDeployment: true }), null, 2),
      "utf8",
    );
    await writeFile(join(workspace.workspacePath, "aws.config.types.ts"), props.types, "utf8");
    await writeFile(join(workspace.workspacePath, "aws.config.ts"), props.config, "utf8");

    const payloads = new Array<JsonRecord>();
    const lambdaClient = mockClient<LambdaClient>(async (command: unknown) => {
      const commandInput = toRecord(toRecord(command).input);
      if (!(commandInput.Payload instanceof Uint8Array)) {
        throw new Error("Expected a Uint8Array payload.");
      }
      const payload = toRecord(JSON.parse(new TextDecoder().decode(commandInput.Payload)));
      payloads.push(payload);
      if (payload.action === "getStateUrl") {
        return toLambdaResult({
          action: "getStateUrl",
          success: true,
          url: "http://localhost/fake-state",
          expiresInSeconds: 300,
        });
      }
      if (payload.action === "apply") {
        return toLambdaResult(props.applyResponse(payload));
      }
      return toLambdaResult({ action: payload.action, success: true });
    });

    globalThis.fetch = async () =>
      new Response(JSON.stringify(props.state), { status: 200, headers: { etag: props.etag } });

    const logger = createCollectingLogger();
    process.chdir(workspace.workspacePath);
    await runRemoteApply(
      createBaseInput({
        subcommand: "apply",
        flags: {
          yes: true,
          refresh: false,
          allowDestructive: false,
          ignoreUnsupported: false,
          redeployStacksets: false,
        },
        logger,
        lambdaClient,
      }),
    );
    const cache = await readFile(join(workspace.workspacePath, ".remote-state-cache.json"), "utf8");
    return { logs: logger.logs, payloads, cache };
  } finally {
    process.chdir(originalCwd);
    globalThis.fetch = originalFetch;
    await workspace.cleanup();
  }
}

test("apply ignores a fresh cache, fetches state and sends its ETag to the Lambda", async () => {
  const state = createMinimalState();
  const result = await runApplyScenario({
    config: createConfigWithExtraOu(),
    types: createMinimalTypesFile(),
    state,
    etag: '"etag-from-fetch"',
    applyResponse: (payload) => ({
      action: "apply",
      success: true,
      operationsCompleted: Array.isArray(payload.operations) ? payload.operations.length : 0,
      state,
    }),
  });

  const actions = result.payloads.map((payload) => payload.action);
  assert.deepEqual(actions, ["getStateUrl", "apply"]);
  const applyPayload = result.payloads[1];
  assert.equal(applyPayload.expectedStateEtag, '"etag-from-fetch"');
  assert.equal(applyPayload.allowDestructive, false);
});

test("apply reports a stale state without applying or failing", async () => {
  const state = createMinimalState();
  const result = await runApplyScenario({
    config: createConfigWithExtraOu(),
    types: createMinimalTypesFile(),
    state,
    etag: '"old"',
    applyResponse: () => ({
      success: false,
      error: { kind: "staleState", message: "The stored state changed after the plan." },
    }),
  });

  assert.ok(result.logs.some((line) => line.includes("The stored state changed after the plan.")));
  assert.ok(result.logs.some((line) => line.includes("Nothing was applied")));
});

test("apply tells the user when another apply is in progress", async () => {
  const result = await runApplyScenario({
    config: createConfigWithExtraOu(),
    types: createMinimalTypesFile(),
    state: createMinimalState(),
    etag: '"etag"',
    applyResponse: () => ({
      success: false,
      error: { kind: "concurrencyConflict", message: "Another apply is running." },
    }),
  });

  assert.ok(result.logs.some((line) => line.includes("Another apply is in progress")));
});

test("apply stops before StackSets when the Lambda ran out of time budget", async () => {
  const baseState = createMinimalState();
  const state = {
    ...baseState,
    organization: {
      ...baseState.organization,
      accounts: [
        ...baseState.organization.accounts,
        {
          id: "222222222222",
          arn: "arn:acct:2",
          name: "SecurityAudit",
          email: "security@example.com",
          state: "ACTIVE",
          parentId: "ou-pending",
          tags: [],
        },
      ],
      delegatedAdministrators: [
        { accountId: "222222222222", servicePrincipal: "config.amazonaws.com" },
      ],
    },
  };
  const result = await runApplyScenario({
    config: createConfigWithSecurityBaseline(),
    types: createTypesFileWithSecurityBaseline(),
    state,
    etag: '"etag"',
    applyResponse: () => ({
      action: "apply",
      success: true,
      operationsCompleted: 1,
      operationsRemaining: 2,
      state,
    }),
  });

  assert.ok(result.logs.some((line) => line.includes("2 operation(s) remain")));
  const stackSetActions = new Set([
    "getUploadUrl",
    "deployStackSet",
    "recordDeployedStackSets",
    "createConfigDeliveryBucket",
    "createConfigAggregator",
  ]);
  assert.deepEqual(
    result.payloads.filter((payload) => stackSetActions.has(String(payload.action))),
    [],
    "StackSet steps must wait until all operations are applied",
  );
  assert.ok(JSON.parse(result.cache).state != null);
});
