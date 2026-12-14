import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { afterEach, beforeEach } from "node:test";

import { readPackageVersion } from "./awsConfig.js";
import type { Logger } from "./logger.js";
import { checkForNewVersionIfNeeded, isNewerVersion } from "./versionCheck.js";

const originalFetch = globalThis.fetch;
const originalEnv = {
  AWS_ACCOUNTS_DISABLE_VERSION_CHECK: process.env.AWS_ACCOUNTS_DISABLE_VERSION_CHECK,
  NO_UPDATE_NOTIFIER: process.env.NO_UPDATE_NOTIFIER,
};
let directory = "";
let fetchCalls = new Array<{ url: string; signal: AbortSignal | null | undefined }>();

function createLogger(): Logger & { logs: Array<string> } {
  const logs = new Array<string>();
  const write = (...args: Array<unknown>): void => {
    logs.push(args.join(" "));
  };
  return { log: write, info: write, warn: write, error: write, debug: write, trace: write, logs };
}

function mockRegistry(props: { version?: string; fail?: boolean }): void {
  globalThis.fetch = async (input, init) => {
    fetchCalls.push({
      url: typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      signal: init?.signal,
    });
    if (props.fail === true) throw new Error("offline");
    return new Response(JSON.stringify({ version: props.version }), { status: 200 });
  };
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "version-check-"));
  fetchCalls = [];
  delete process.env.AWS_ACCOUNTS_DISABLE_VERSION_CHECK;
  delete process.env.NO_UPDATE_NOTIFIER;
});

afterEach(async () => {
  globalThis.fetch = originalFetch;
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value == null) delete process.env[key];
    else process.env[key] = value;
  }
  await rm(directory, { recursive: true, force: true });
});

test("isNewerVersion compares numerically and ignores older or malformed versions", () => {
  assert.equal(isNewerVersion({ candidate: "1.10.0", current: "1.9.6" }), true);
  assert.equal(isNewerVersion({ candidate: "2.0.0", current: "1.99.99" }), true);
  assert.equal(isNewerVersion({ candidate: "1.9.6", current: "1.9.6" }), false);
  assert.equal(isNewerVersion({ candidate: "1.9.5", current: "1.9.6" }), false);
  assert.equal(isNewerVersion({ candidate: "1.9.6", current: "1.9.7-beta.1" }), false);
  assert.equal(isNewerVersion({ candidate: "1.9.7", current: "1.9.7-beta.1" }), true);
  assert.equal(isNewerVersion({ candidate: "latest", current: "1.0.0" }), false);
});

test("prints an upgrade notice, records the check and sends a timeout signal", async () => {
  mockRegistry({ version: "999.0.0" });
  const logger = createLogger();
  const statePath = join(directory, "nested", "version-check.json");

  await checkForNewVersionIfNeeded({ statePath, logger });

  assert.ok(logger.logs.some((line) => line.includes("999.0.0")));
  assert.equal(fetchCalls.length, 1);
  assert.ok(fetchCalls[0].signal != null, "request must carry an abort signal");
  const saved = JSON.parse(await readFile(statePath, "utf8"));
  assert.ok(!Number.isNaN(new Date(saved.lastCheckedAt).getTime()));
});

test("does not print a notice when the registry version is not newer", async () => {
  mockRegistry({ version: await readPackageVersion() });
  const logger = createLogger();

  await checkForNewVersionIfNeeded({ statePath: join(directory, "state.json"), logger });

  assert.deepEqual(logger.logs, []);
});

test("skips the network call while the last check is inside the TTL", async () => {
  mockRegistry({ version: "999.0.0" });
  const statePath = join(directory, "state.json");
  await writeFile(statePath, JSON.stringify({ lastCheckedAt: new Date().toISOString() }), "utf8");

  await checkForNewVersionIfNeeded({ statePath, logger: createLogger() });

  assert.equal(fetchCalls.length, 0);
});

test("checks again once the TTL has expired", async () => {
  mockRegistry({ version: "999.0.0" });
  const statePath = join(directory, "state.json");
  const yesterday = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
  await writeFile(statePath, JSON.stringify({ lastCheckedAt: yesterday }), "utf8");

  await checkForNewVersionIfNeeded({ statePath, logger: createLogger() });

  assert.equal(fetchCalls.length, 1);
});

test("an offline machine is not retried on every command", async () => {
  mockRegistry({ fail: true });
  const statePath = join(directory, "state.json");
  const logger = createLogger();

  await checkForNewVersionIfNeeded({ statePath, logger });
  await checkForNewVersionIfNeeded({ statePath, logger });

  assert.equal(fetchCalls.length, 1);
  assert.deepEqual(logger.logs, []);
});

test("can be disabled through the environment", async () => {
  mockRegistry({ version: "999.0.0" });

  for (const variable of ["AWS_ACCOUNTS_DISABLE_VERSION_CHECK", "NO_UPDATE_NOTIFIER"]) {
    process.env[variable] = "1";
    await checkForNewVersionIfNeeded({
      statePath: join(directory, `${variable}.json`),
      logger: createLogger(),
    });
    delete process.env[variable];
  }

  assert.equal(fetchCalls.length, 0);
});
