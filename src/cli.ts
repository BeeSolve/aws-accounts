import { basename } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";

import { IAMClient } from "@aws-sdk/client-iam";
import { LambdaClient } from "@aws-sdk/client-lambda";
import { OrganizationsClient } from "@aws-sdk/client-organizations";
import { S3Client } from "@aws-sdk/client-s3";
import { SSOAdminClient } from "@aws-sdk/client-sso-admin";
import { STSClient } from "@aws-sdk/client-sts";

import { buildAwsClientConfig, resolveAwsProfile, resolveAwsRegion } from "./awsClientConfig.js";
import { readAwsContextFromFile, readPackageVersion } from "./awsConfig.js";
import { runConfigRevealCommand } from "./commands/configReveal.js";
import { runGraveyardCloseCommand, runGraveyardCommand } from "./commands/graveyard.js";
import { runProfileCommand } from "./commands/profile.js";
import { runRegenerateCommand } from "./commands/regenerate.js";
import {
  runRemoteBootstrap,
  runRemoteScan,
  runRemoteInit,
  runRemotePlan,
  runRemoteApply,
  runRemoteUpgrade,
  runRemoteDrift,
  runRemoteQuotasRequest,
} from "./commands/remote.js";
import { runValidateCommand } from "./commands/validate.js";
import { classifyCliError, exitCodeForCliErrorKind, toUsageError } from "./error.js";
import { assertUnreachable } from "./helpers.js";
import { consoleLogger, type Logger } from "./logger.js";
import { checkForNewVersionIfNeeded, defaultVersionCheckStatePath } from "./versionCheck.js";

const commands = [
  "bootstrap",
  "scan",
  "init",
  "regenerate",
  "validate",
  "graveyard",
  "config",
  "profile",
  "plan",
  "apply",
  "upgrade",
  "drift",
  "quotas",
] as const;
type CommandName = (typeof commands)[number];
function isCommandName(value: unknown): value is CommandName {
  return typeof value === "string" && (commands as ReadonlyArray<string>).includes(value);
}

const contextPath = "aws.context.json";

async function main(): Promise<void> {
  const logger = consoleLogger;
  const args = parseArgs({
    options: {
      profile: { type: "string" },
      region: { type: "string" },
      yes: { type: "boolean", default: false },
      "ignore-unsupported": { type: "boolean", default: false },
      account: { type: "string", multiple: true },
      "dry-run": { type: "boolean", default: false },
      "allow-destructive": { type: "boolean", default: false },
      "redeploy-stacksets": { type: "boolean", default: false },
      refresh: { type: "boolean", default: false },
      "sso-start-url": { type: "string" },
      "sso-session": { type: "string", default: "sso" },
      force: { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
    allowPositionals: true,
  });

  const commandArg = args.positionals[0];
  if (args.values.help || commandArg == null) {
    printHelp(logger);
    return;
  }
  if (!isCommandName(commandArg)) {
    printHelp(logger);
    throw toUsageError(`Unknown command: "${commandArg}".`);
  }
  const command = commandArg;

  const profile = resolveAwsProfile({ profileArg: args.values.profile });
  const region = resolveAwsRegion({ regionArg: args.values.region });
  const clientConfig = buildAwsClientConfig({
    profile,
    region,
  });

  await checkForNewVersionIfNeeded({ statePath: defaultVersionCheckStatePath(), logger });

  if (command === "regenerate") {
    const overwriteConfirmation = buildOverwriteConfirmation({
      yes: args.values.yes ?? false,
      isTty: process.stdin.isTTY,
    });
    const result = await runRegenerateCommand({
      logger,
      overwriteConfirmation,
    });

    logger.log("");
    logger.log("Regenerate complete.");
    for (const file of result.files) {
      logger.log(`${file.path}: ${file.status}`);
    }
    return;
  }

  if (command === "validate") {
    const valid = await runValidateCommand({ logger });
    if (!valid) {
      process.exitCode = 1;
    }
    return;
  }

  if (command === "graveyard") {
    const subcommand = args.positionals[1];
    if (subcommand === "close") {
      await runGraveyardCloseCommand({
        logger,
        cachePath: ".remote-state-cache.json",
        contextPath,
      });
      return;
    }
    if (subcommand != null) {
      printHelp(logger);
      throw toUsageError(`Unknown graveyard subcommand: "${subcommand}". Valid subcommands: close`);
    }
    await runGraveyardCommand({
      logger,
      cachePath: ".remote-state-cache.json",
      contextPath,
    });
    return;
  }

  if (command === "config") {
    const subcommand = args.positionals[1];
    if (subcommand === "reveal") {
      await runConfigRevealCommand({ logger, force: args.values.force === true });
      return;
    }
    printHelp(logger);
    throw toUsageError(`Unknown config subcommand: "${subcommand}". Valid subcommands: reveal`);
  }

  if (command === "profile") {
    const ssoStartUrl = args.values["sso-start-url"] ?? process.env.AWS_SSO_START_URL;
    if (ssoStartUrl == null) {
      printHelp(logger);
      throw toUsageError(
        "--sso-start-url is required for the profile command (or set AWS_SSO_START_URL).",
      );
    }
    await runProfileCommand({
      logger,
      cachePath: ".remote-state-cache.json",
      contextPath,
      ssoStartUrl,
      ssoSession: args.values["sso-session"] ?? process.env.AWS_SSO_SESSION ?? "sso",
      isTty: process.stdin.isTTY,
    });
    return;
  }

  // Remote commands: bootstrap, scan, init, plan, apply, upgrade, drift
  const overwriteConfirmation = buildOverwriteConfirmation({
    yes: args.values.yes ?? false,
    isTty: process.stdin.isTTY,
  });

  const remoteInput = {
    subcommand: command,
    profile,
    region,
    flags: {
      yes: args.values.yes ?? false,
      refresh: args.values.refresh ?? false,
      allowDestructive: args.values["allow-destructive"] ?? false,
      ignoreUnsupported: args.values["ignore-unsupported"] ?? false,
      redeployStacksets: args.values["redeploy-stacksets"] ?? false,
    },
    logger,
    overwriteConfirmation,
    stsClient: new STSClient(clientConfig),
    s3Client: new S3Client(clientConfig),
    iamClient: new IAMClient(clientConfig),
    lambdaClient: new LambdaClient(clientConfig),
    ssoAdminClient: new SSOAdminClient(clientConfig),
    organizationsClient: new OrganizationsClient(clientConfig),
  };

  await printVersionBannerIfNeeded(logger);

  if (command === "bootstrap") {
    await runRemoteBootstrap(remoteInput);
    return;
  }
  if (command === "scan") {
    await runRemoteScan(remoteInput);
    return;
  }
  if (command === "init") {
    await runRemoteInit(remoteInput);
    return;
  }
  if (command === "plan") {
    await runRemotePlan(remoteInput);
    return;
  }
  if (command === "apply") {
    await runRemoteApply(remoteInput);
    return;
  }
  if (command === "upgrade") {
    await runRemoteUpgrade(remoteInput);
    return;
  }
  if (command === "drift") {
    await runRemoteDrift(remoteInput);
    return;
  }
  if (command === "quotas") {
    const subcommand = args.positionals[1];
    if (subcommand !== "request") {
      printHelp(logger);
      throw toUsageError(`Unknown quotas subcommand: "${subcommand}". Valid subcommands: request`);
    }
    await runRemoteQuotasRequest({
      input: remoteInput,
      accounts: args.values.account ?? [],
      dryRun: args.values["dry-run"] ?? false,
    });
    return;
  }
  assertUnreachable(command, `Unhandled remote command: "${String(command)}"`);
}

function printHelp(logger: Logger): void {
  const cmd = basename(process.argv[1], ".js");
  logger.log("@beesolve/aws-accounts");
  logger.log("");
  logger.log("Usage:");
  logger.log(`  ${cmd} bootstrap [--profile <name>] [--region <region>] [--yes]`);
  logger.log(`  ${cmd} scan [--profile <name>] [--region <region>]`);
  logger.log(`  ${cmd} init [--profile <name>] [--region <region>] [--yes]`);
  logger.log(`  ${cmd} regenerate [--yes]`);
  logger.log(`  ${cmd} validate`);
  logger.log(`  ${cmd} config reveal [--force]`);
  logger.log(`  ${cmd} graveyard`);
  logger.log(`  ${cmd} graveyard close`);
  logger.log(
    `  ${cmd} profile --sso-start-url <url> [--sso-session <name>]  (env: AWS_SSO_START_URL, AWS_SSO_SESSION)`,
  );
  logger.log(`  ${cmd} plan [--profile <name>] [--region <region>] [--refresh]`);
  logger.log(
    `  ${cmd} apply [--profile <name>] [--region <region>] [--yes] [--allow-destructive] [--ignore-unsupported] [--redeploy-stacksets]`,
  );
  logger.log(`  ${cmd} upgrade [--profile <name>] [--region <region>]`);
  logger.log(`  ${cmd} drift [--profile <name>] [--region <region>] [--refresh]`);
  logger.log(
    `  ${cmd} quotas request [--account <name|id>]... [--dry-run] [--profile <name>] [--region <region>]`,
  );
  logger.log("");
  logger.log("Environment fallback:");
  logger.log("  AWS_PROFILE, AWS_REGION, AWS_DEFAULT_REGION");
  logger.log("");
  logger.log("Other environment variables:");
  logger.log(
    "  AWS_ACCOUNTS_DISABLE_VERSION_CHECK=1 (or NO_UPDATE_NOTIFIER=1) turns off the npm version check",
  );
}

type BuildOverwriteConfirmationProps = {
  yes: boolean;
  isTty: boolean | undefined;
};

function buildOverwriteConfirmation(
  props: BuildOverwriteConfirmationProps,
): (props: { fileSummaries: Array<string> }) => Promise<boolean> {
  return async (overwriteProps: { fileSummaries: Array<string> }): Promise<boolean> => {
    if (overwriteProps.fileSummaries.length === 0) {
      return true;
    }
    if (props.yes) {
      return true;
    }
    if (props.isTty !== true) {
      throw new Error("Refusing to overwrite config files in non-interactive mode without --yes.");
    }
    const readlineInterface = createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    try {
      const answer = await readlineInterface.question("Proceed with writing config files? [y/N] ");
      const normalized = answer.trim().toLowerCase();
      return normalized === "y" || normalized === "yes";
    } finally {
      readlineInterface.close();
    }
  };
}

async function printVersionBannerIfNeeded(logger: Logger): Promise<void> {
  try {
    const [context, currentVersion] = await Promise.all([
      readAwsContextFromFile(contextPath),
      readPackageVersion(),
    ]);
    const remoteVersion = context.deployment?.cliVersion;
    if (remoteVersion != null && remoteVersion !== currentVersion) {
      logger.log("");
      logger.log(
        `New version installed (local: ${currentVersion}, remote: ${remoteVersion}). Run upgrade then drift to check for config differences.`,
      );
    }
  } catch {
    // context file missing or unreadable — skip banner silently
  }
}

main().catch((error: unknown) => {
  const classified = classifyCliError(error);
  consoleLogger.error(`CLI ${classified.kind} error: ${classified.message}`);
  process.exitCode = exitCodeForCliErrorKind(classified.kind);
});
