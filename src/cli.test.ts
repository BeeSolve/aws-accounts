import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

const cliPath = fileURLToPath(new URL("./cli.js", import.meta.url));

function runCli(args: Array<string>): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [cliPath, ...args], {
    encoding: "utf8",
    env: { ...process.env, AWS_ACCOUNTS_DISABLE_VERSION_CHECK: "1" },
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

test("--help lists every command and the documented flags", () => {
  const result = runCli(["--help"]);

  assert.equal(result.status, 0);
  for (const expected of [
    "bootstrap",
    "scan",
    "init",
    "regenerate",
    "validate",
    "graveyard close",
    "config reveal",
    "profile",
    "plan",
    "apply",
    "upgrade",
    "drift",
    "--allow-destructive",
    "--redeploy-stacksets",
    "--refresh",
    "AWS_ACCOUNTS_DISABLE_VERSION_CHECK",
  ]) {
    assert.ok(result.stdout.includes(expected), `help should mention ${expected}`);
  }
  assert.ok(!result.stdout.includes("--json"), "--json is not implemented");
});

test("an unknown command prints help and exits with a usage error", () => {
  const result = runCli(["destroy"]);

  assert.notEqual(result.status, 0);
  assert.ok(result.stderr.includes('Unknown command: "destroy"'));
});

test("an unknown flag is rejected instead of silently ignored", () => {
  for (const flag of ["--json", "--instance-arn"]) {
    const result = runCli(["plan", flag]);

    assert.notEqual(result.status, 0, `${flag} must be rejected`);
    assert.ok(result.stderr.includes(flag));
  }
});
