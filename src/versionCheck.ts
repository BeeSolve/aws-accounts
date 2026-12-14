import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { readPackageVersion } from "./awsConfig.js";
import type { Logger } from "./logger.js";

const versionCheckTtlMs = 24 * 60 * 60 * 1000;
const versionCheckTimeoutMs = 3_000;
const latestVersionUrl = "https://registry.npmjs.org/@beesolve/aws-accounts/latest";

export function defaultVersionCheckStatePath(): string {
  const cacheHome = process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache");
  return join(cacheHome, "aws-accounts", "version-check.json");
}

export async function checkForNewVersionIfNeeded(props: {
  statePath: string;
  logger: Logger;
}): Promise<void> {
  if (isVersionCheckDisabled()) {
    return;
  }
  try {
    const lastCheckedAt = await readLastCheckedAt(props.statePath);
    if (lastCheckedAt != null && Date.now() - lastCheckedAt < versionCheckTtlMs) {
      return;
    }

    // Record the attempt first so an offline machine does not retry on every command.
    await writeLastCheckedAt(props.statePath);

    const [currentVersion, latestVersion] = await Promise.all([
      readPackageVersion(),
      fetchLatestNpmVersion(),
    ]);

    if (isNewerVersion({ candidate: latestVersion, current: currentVersion })) {
      props.logger.log("");
      props.logger.log(
        `A new version of aws-accounts is available: ${latestVersion} (you have ${currentVersion}). Run: npx @beesolve/aws-accounts@latest upgrade`,
      );
    }
  } catch {
    // version check is best-effort: never block or crash the CLI
  }
}

export function isNewerVersion(props: { candidate: string; current: string }): boolean {
  const candidate = parseVersion(props.candidate);
  const current = parseVersion(props.current);
  if (candidate == null || current == null) {
    return false;
  }
  for (let index = 0; index < 3; index++) {
    if (candidate.numbers[index] !== current.numbers[index]) {
      return candidate.numbers[index] > current.numbers[index];
    }
  }
  return current.prerelease && !candidate.prerelease;
}

function isVersionCheckDisabled(): boolean {
  const flags = [process.env.AWS_ACCOUNTS_DISABLE_VERSION_CHECK, process.env.NO_UPDATE_NOTIFIER];
  return flags.some((flag) => flag != null && flag !== "" && flag !== "0" && flag !== "false");
}

function parseVersion(
  version: string,
): { numbers: [number, number, number]; prerelease: boolean } | undefined {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(-[^+]+)?(\+.*)?$/.exec(version.trim());
  if (match == null) {
    return undefined;
  }
  return {
    numbers: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4] != null,
  };
}

async function readLastCheckedAt(statePath: string): Promise<number | undefined> {
  try {
    const parsed: unknown = JSON.parse(await readFile(statePath, "utf8"));
    if (parsed != null && typeof parsed === "object" && "lastCheckedAt" in parsed) {
      const timestamp = new Date(String(parsed.lastCheckedAt)).getTime();
      return Number.isNaN(timestamp) ? undefined : timestamp;
    }
  } catch {
    // missing or unreadable state file: treat as never checked
  }
  return undefined;
}

async function writeLastCheckedAt(statePath: string): Promise<void> {
  await mkdir(dirname(statePath), { recursive: true });
  await writeFile(
    statePath,
    `${JSON.stringify({ lastCheckedAt: new Date().toISOString() })}\n`,
    "utf8",
  );
}

async function fetchLatestNpmVersion(): Promise<string> {
  const response = await fetch(latestVersionUrl, {
    signal: AbortSignal.timeout(versionCheckTimeoutMs),
  });
  if (!response.ok) throw new Error(`npm registry returned ${response.status}`);
  const body: unknown = await response.json();
  if (body != null && typeof body === "object" && "version" in body) {
    if (typeof body.version === "string") {
      return body.version;
    }
  }
  throw new Error("Unexpected npm registry response.");
}
