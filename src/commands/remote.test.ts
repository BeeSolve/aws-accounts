import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { createTestWorkspace } from "../helpers.test.js";
import { noopLogger } from "../logger.js";
import { runRemoteApply, runRemotePlan, runRemoteScan, runRemoteUpgrade } from "./remote.js";
import {
  createBaseInput,
  createCollectingLogger,
  createConfigWithSecurityBaseline,
  createMinimalConfigFile,
  createMinimalState,
  createMinimalTypesFile,
  createTypesFileWithSecurityBaseline,
  createValidContextFile,
  mockClient,
} from "./remoteFixtures.test.js";

// --- Helpers ---

// --- Tests: Missing deployment in context ---

test("runRemoteScan throws error when deployment is missing from context", async () => {
  const workspace = await createTestWorkspace({ prefix: "remote-test-" });
  try {
    const contextPath = join(workspace.workspacePath, "aws.context.json");
    await writeFile(
      contextPath,
      JSON.stringify(createValidContextFile({ withDeployment: false }), null, 2),
      "utf8",
    );

    const input = createBaseInput({
      subcommand: "scan",
      logger: noopLogger,
    });

    const originalCwd = process.cwd();
    process.chdir(workspace.workspacePath);
    try {
      await assert.rejects(
        () => runRemoteScan(input),
        (error: Error) => {
          assert.ok(error.message.includes("No deployment found"));
          assert.ok(error.message.includes("bootstrap"));
          return true;
        },
      );
    } finally {
      process.chdir(originalCwd);
    }
  } finally {
    await workspace.cleanup();
  }
});

test("runRemotePlan throws error when deployment is missing from context", async () => {
  const workspace = await createTestWorkspace({ prefix: "remote-test-" });
  try {
    const contextPath = join(workspace.workspacePath, "aws.context.json");
    await writeFile(
      contextPath,
      JSON.stringify(createValidContextFile({ withDeployment: false }), null, 2),
      "utf8",
    );

    const input = createBaseInput({
      subcommand: "plan",
      logger: noopLogger,
    });

    const originalCwd = process.cwd();
    process.chdir(workspace.workspacePath);
    try {
      await assert.rejects(
        () => runRemotePlan(input),
        (error: Error) => {
          assert.ok(error.message.includes("No deployment found"));
          assert.ok(error.message.includes("bootstrap"));
          return true;
        },
      );
    } finally {
      process.chdir(originalCwd);
    }
  } finally {
    await workspace.cleanup();
  }
});

test("runRemoteApply throws error when deployment is missing from context", async () => {
  const workspace = await createTestWorkspace({ prefix: "remote-test-" });
  try {
    const contextPath = join(workspace.workspacePath, "aws.context.json");
    await writeFile(
      contextPath,
      JSON.stringify(createValidContextFile({ withDeployment: false }), null, 2),
      "utf8",
    );

    const input = createBaseInput({
      subcommand: "apply",
      logger: noopLogger,
    });

    const originalCwd = process.cwd();
    process.chdir(workspace.workspacePath);
    try {
      await assert.rejects(
        () => runRemoteApply(input),
        (error: Error) => {
          assert.ok(error.message.includes("No deployment found"));
          assert.ok(error.message.includes("bootstrap"));
          return true;
        },
      );
    } finally {
      process.chdir(originalCwd);
    }
  } finally {
    await workspace.cleanup();
  }
});

test("runRemoteUpgrade throws error when deployment is missing from context", async () => {
  const workspace = await createTestWorkspace({ prefix: "remote-test-" });
  try {
    const contextPath = join(workspace.workspacePath, "aws.context.json");
    await writeFile(
      contextPath,
      JSON.stringify(createValidContextFile({ withDeployment: false }), null, 2),
      "utf8",
    );

    const input = createBaseInput({
      subcommand: "upgrade",
      logger: noopLogger,
    });

    const originalCwd = process.cwd();
    process.chdir(workspace.workspacePath);
    try {
      await assert.rejects(
        () => runRemoteUpgrade(input),
        (error: Error) => {
          assert.ok(error.message.includes("No deployment found"));
          assert.ok(error.message.includes("bootstrap"));
          return true;
        },
      );
    } finally {
      process.chdir(originalCwd);
    }
  } finally {
    await workspace.cleanup();
  }
});

// --- Tests: --refresh flag bypasses cache ---

test("--refresh flag causes fetchCurrentState to skip cache check", async () => {
  // This test verifies the logic in fetchCurrentState:
  // When input.flags.refresh is true, readStateCache should NOT be called.
  // We test this by verifying the conditional logic in remote.ts:
  // if (!input.flags.refresh) { const cache = await readStateCache(...) }
  //
  // We can verify this by calling runRemotePlan with refresh=true and a context
  // that has deployment. The function will skip cache and try to invoke Lambda
  // for getStateUrl. Since we don't have a real Lambda, it will fail at the
  // invocation step — but the important thing is it doesn't use the cache.

  const workspace = await createTestWorkspace({ prefix: "remote-test-" });
  try {
    const contextPath = join(workspace.workspacePath, "aws.context.json");
    const cachePath = join(workspace.workspacePath, ".remote-state-cache.json");

    // Write context with deployment
    await writeFile(
      contextPath,
      JSON.stringify(createValidContextFile({ withDeployment: true }), null, 2),
      "utf8",
    );

    // Write a fresh cache file (should be skipped when --refresh is used)
    const freshCache = {
      fetchedAt: new Date().toISOString(),
      state: createMinimalState(),
    };
    await writeFile(cachePath, JSON.stringify(freshCache, null, 2), "utf8");

    const logger = createCollectingLogger();
    const input = createBaseInput({
      subcommand: "plan",
      flags: {
        yes: false,
        refresh: true,
        allowDestructive: false,
        ignoreUnsupported: false,
        redeployStacksets: false,
      },
      logger,
    });

    const originalCwd = process.cwd();
    process.chdir(workspace.workspacePath);
    try {
      // With --refresh, it should skip cache and try to invoke Lambda.
      // Since there's no real Lambda, it will throw an invocation error.
      // The key assertion is that it does NOT log "Using cached state."
      await assert.rejects(() => runRemotePlan(input));
      // Verify it did NOT use cached state
      assert.ok(
        !logger.logs.some((line) => line.includes("Using cached state")),
        "Should not use cached state when --refresh is set",
      );
      // Verify it attempted to fetch remote state
      assert.ok(
        logger.logs.some((line) => line.includes("Fetching remote state")),
        "Should attempt to fetch remote state when --refresh is set",
      );
    } finally {
      process.chdir(originalCwd);
    }
  } finally {
    await workspace.cleanup();
  }
});

test("without --refresh flag, fresh cache is used", async () => {
  const workspace = await createTestWorkspace({ prefix: "remote-test-" });
  try {
    const contextPath = join(workspace.workspacePath, "aws.context.json");
    const cachePath = join(workspace.workspacePath, ".remote-state-cache.json");
    const configPath = join(workspace.workspacePath, "aws.config.ts");
    const typesPath = join(workspace.workspacePath, "aws.config.types.ts");

    // Write context with deployment
    await writeFile(
      contextPath,
      JSON.stringify(createValidContextFile({ withDeployment: true }), null, 2),
      "utf8",
    );

    // Write a fresh cache file
    const freshCache = {
      fetchedAt: new Date().toISOString(),
      state: createMinimalState(),
    };
    await writeFile(cachePath, JSON.stringify(freshCache, null, 2), "utf8");

    // Write minimal config files so loadAwsConfigModelFromTsFile works
    await writeFile(typesPath, createMinimalTypesFile(), "utf8");
    await writeFile(configPath, createMinimalConfigFile(), "utf8");

    const logger = createCollectingLogger();
    const input = createBaseInput({
      subcommand: "plan",
      flags: {
        yes: false,
        refresh: false,
        allowDestructive: false,
        ignoreUnsupported: false,
        redeployStacksets: false,
      },
      logger,
    });

    const originalCwd = process.cwd();
    process.chdir(workspace.workspacePath);
    try {
      // Without --refresh, it should use the cached state and proceed to plan computation.
      // It may fail at config loading, but the key assertion is that it logs "Using cached state."
      try {
        await runRemotePlan(input);
      } catch {
        // May fail at config loading step — that's fine for this test
      }
      // Verify it used cached state
      assert.ok(
        logger.logs.some((line) => line.includes("Using cached state")),
        "Should use cached state when --refresh is not set and cache is fresh",
      );
    } finally {
      process.chdir(originalCwd);
    }
  } finally {
    await workspace.cleanup();
  }
});

// --- Tests: Concurrency conflict error display ---

// --- Helpers for state/config fixtures ---

test("runRemoteApply creates aggregator when deploying security baseline StackSets", async () => {
  const workspace = await createTestWorkspace({ prefix: "remote-test-" });
  try {
    const contextPath = join(workspace.workspacePath, "aws.context.json");
    const cachePath = join(workspace.workspacePath, ".remote-state-cache.json");
    const configPath = join(workspace.workspacePath, "aws.config.ts");
    const typesPath = join(workspace.workspacePath, "aws.config.types.ts");

    await writeFile(
      contextPath,
      JSON.stringify(createValidContextFile({ withDeployment: true }), null, 2),
      "utf8",
    );

    // State without deployedStackSets so StackSet operations are triggered
    const state = {
      ...createMinimalState(),
      organization: {
        ...createMinimalState().organization,
        accounts: [
          ...createMinimalState().organization.accounts,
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
    await writeFile(
      cachePath,
      JSON.stringify({ fetchedAt: new Date().toISOString(), state }, null, 2),
      "utf8",
    );

    await writeFile(typesPath, createTypesFileWithSecurityBaseline(), "utf8");
    await writeFile(configPath, createConfigWithSecurityBaseline(), "utf8");

    const lambdaPayloads = new Array<unknown>();
    const mockLambdaClient = {
      send: async (command: { input?: { Payload?: Uint8Array } }) => {
        const payloadText = new TextDecoder().decode(command.input?.Payload);
        const payload = JSON.parse(payloadText);
        lambdaPayloads.push(payload);

        if (payload.action === "getStateUrl") {
          return {
            StatusCode: 200,
            Payload: new TextEncoder().encode(
              JSON.stringify({
                action: "getStateUrl",
                success: true,
                url: "http://localhost/fake-state",
                expiresInSeconds: 300,
              }),
            ),
          };
        }
        if (payload.action === "apply") {
          return {
            StatusCode: 200,
            Payload: new TextEncoder().encode(
              JSON.stringify({
                action: "apply",
                success: true,
                operationsCompleted: payload.operations.length,
                state,
              }),
            ),
          };
        }
        if (payload.action === "getUploadUrl") {
          return {
            StatusCode: 200,
            Payload: new TextEncoder().encode(
              JSON.stringify({
                action: "getUploadUrl",
                success: true,
                url: "http://localhost/fake-upload",
                expiresInSeconds: 300,
              }),
            ),
          };
        }
        if (payload.action === "deployStackSet") {
          return {
            StatusCode: 200,
            Payload: new TextEncoder().encode(
              JSON.stringify({
                action: "deployStackSet",
                success: true,
                stackSetId: "fake-stack-set-id",
                operationId: "fake-op-id",
              }),
            ),
          };
        }
        if (payload.action === "createConfigDeliveryBucket") {
          return {
            StatusCode: 200,
            Payload: new TextEncoder().encode(
              JSON.stringify({
                action: "createConfigDeliveryBucket",
                success: true,
                bucketName: "config-delivery-o-test123-us-east-1",
                created: false,
              }),
            ),
          };
        }
        if (payload.action === "createConfigAggregator") {
          return {
            StatusCode: 200,
            Payload: new TextEncoder().encode(
              JSON.stringify({ action: "createConfigAggregator", success: true }),
            ),
          };
        }
        if (payload.action === "recordDeployedStackSets") {
          return {
            StatusCode: 200,
            Payload: new TextEncoder().encode(
              JSON.stringify({ action: "recordDeployedStackSets", success: true }),
            ),
          };
        }
        return {
          StatusCode: 200,
          Payload: new TextEncoder().encode(
            JSON.stringify({ action: payload.action, success: true }),
          ),
        };
      },
    };

    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () =>
      new Response(JSON.stringify(state), { status: 200, headers: { etag: '"state-etag-1"' } });

    const logger = createCollectingLogger();
    const input = createBaseInput({
      subcommand: "apply",
      flags: {
        yes: true,
        refresh: false,
        allowDestructive: false,
        ignoreUnsupported: false,
        redeployStacksets: false,
      },
      logger,
      // eslint-disable-next-line typescript/no-unsafe-type-assertion
      lambdaClient: mockClient(mockLambdaClient.send as (...args: Array<unknown>) => unknown),
    });

    const originalCwd = process.cwd();
    process.chdir(workspace.workspacePath);
    try {
      await runRemoteApply(input);
    } finally {
      process.chdir(originalCwd);
      globalThis.fetch = originalFetch;
    }

    assert.ok(
      lambdaPayloads.some(
        // eslint-disable-next-line typescript/no-unsafe-type-assertion
        (payload) => (payload as Record<string, unknown>).action === "getStateUrl",
      ),
      "apply must fetch fresh state instead of trusting the cache",
    );

    // eslint-disable-next-line typescript/no-unsafe-type-assertion
    const aggregatorCall = lambdaPayloads.find(
      // eslint-disable-next-line typescript/no-unsafe-type-assertion
      (p) => (p as Record<string, unknown>).action === "createConfigAggregator",
    ) as Record<string, unknown>;
    assert.ok(aggregatorCall, "Expected createConfigAggregator Lambda invocation");
    assert.equal(aggregatorCall.targetAccountId, "222222222222");
    assert.equal(aggregatorCall.region, "us-east-1");

    assert.ok(
      logger.logs.some((l) => l.includes("[aggregator] Config aggregator ready.")),
      "Expected aggregator ready log message",
    );
  } finally {
    await workspace.cleanup();
  }
});
