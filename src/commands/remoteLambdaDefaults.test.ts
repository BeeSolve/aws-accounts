import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { readAwsContextFromFile } from "../awsConfig.js";
import { createTestWorkspace } from "../helpers.test.js";
import {
  defaultLambdaTimeoutSeconds,
  lambdaRuntime,
  resolveLambdaTimeoutSeconds,
} from "./remote.js";
import { createValidContextFile } from "./remoteFixtures.test.js";

test("Lambda defaults use the nodejs26.x runtime and the 30 minute maximum timeout", () => {
  assert.equal(lambdaRuntime, "nodejs26.x");
  assert.equal(defaultLambdaTimeoutSeconds, 1800);
});

test("resolveLambdaTimeoutSeconds upgrades unset and legacy 300s values but keeps custom ones", () => {
  assert.equal(resolveLambdaTimeoutSeconds({ configured: undefined }), 1800);
  assert.equal(resolveLambdaTimeoutSeconds({ configured: 300 }), 1800);
  assert.equal(resolveLambdaTimeoutSeconds({ configured: 900 }), 900);
  assert.equal(resolveLambdaTimeoutSeconds({ configured: 1800 }), 1800);
});

test("the context file rejects Lambda timeouts beyond the 30 minute maximum", async () => {
  const workspace = await createTestWorkspace({ prefix: "lambda-defaults-test-" });
  try {
    const contextPath = join(workspace.workspacePath, "aws.context.json");
    const writeContext = async (lambdaTimeoutSeconds: number): Promise<void> => {
      const context = createValidContextFile({ withDeployment: true });
      await writeFile(
        contextPath,
        JSON.stringify({
          ...context,
          deployment: { ...toRecord(context.deployment), lambdaTimeoutSeconds },
        }),
        "utf8",
      );
    };

    await writeContext(1800);
    assert.equal(
      (await readAwsContextFromFile(contextPath)).deployment?.lambdaTimeoutSeconds,
      1800,
    );
    await writeContext(1801);
    await assert.rejects(() => readAwsContextFromFile(contextPath));
    await writeContext(0);
    await assert.rejects(() => readAwsContextFromFile(contextPath));
  } finally {
    await workspace.cleanup();
  }
});

function toRecord(value: unknown): Record<string, unknown> {
  if (value == null || typeof value !== "object") {
    throw new Error("Expected an object.");
  }
  return Object.fromEntries(Object.entries(value));
}
