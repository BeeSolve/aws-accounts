import type { LambdaClient } from "@aws-sdk/client-lambda";

import { loadAwsConfigModelFromTsFile } from "../awsConfig.js";
import { assertUnreachable } from "../helpers.js";
import { invokeLambda } from "../lambdaClient.js";
import type { Logger } from "../logger.js";
import type { RemoteCommandInput } from "./remote.js";
import {
  configFilePath,
  formatLambdaError,
  readDeploymentFromContext,
  typesFilePath,
} from "./remote.js";

type QuotaTarget = {
  serviceCode: string;
  quotaCode: string;
  desiredValue: number;
  regions: Array<string>;
};

export type ServiceQuotaTemplateChange =
  | {
      kind: "put";
      region: string;
      serviceCode: string;
      quotaCode: string;
      desiredValue: number;
      currentValue: number | undefined;
    }
  | {
      kind: "remove";
      region: string;
      serviceCode: string;
      quotaCode: string;
      currentValue: number;
    };

/**
 * Compares the configured quotas with the organization's quota request template. The template
 * is only managed when the config uses `withServiceQuotas`; then every template entry that is not
 * configured is removed, including entries created outside this tool.
 */
export async function computeServiceQuotaTemplateChanges(props: {
  serviceQuotas: { quotas: Array<QuotaTarget> } | undefined;
  lambdaClient: LambdaClient;
  lambdaArn: string;
}): Promise<Array<ServiceQuotaTemplateChange>> {
  if (props.serviceQuotas == null) return [];
  const quotas = props.serviceQuotas.quotas;
  const result = await invokeLambda({
    lambdaClient: props.lambdaClient,
    lambdaArn: props.lambdaArn,
    payload: { action: "getServiceQuotaTemplate" },
  });
  if (!result.ok) {
    throw new Error(formatLambdaError(result.error));
  }
  const response = result.response;
  if (!("action" in response) || response.action !== "getServiceQuotaTemplate") {
    throw new Error("Unexpected response from Lambda getServiceQuotaTemplate action.");
  }

  const puts = quotas.flatMap((quota) =>
    quota.regions.flatMap((region): Array<ServiceQuotaTemplateChange> => {
      const entry = response.entries.find(
        (candidate) =>
          candidate.region === region &&
          candidate.serviceCode === quota.serviceCode &&
          candidate.quotaCode === quota.quotaCode,
      );
      if (response.associated && entry?.desiredValue === quota.desiredValue) return [];
      return [
        {
          kind: "put",
          region,
          serviceCode: quota.serviceCode,
          quotaCode: quota.quotaCode,
          desiredValue: quota.desiredValue,
          currentValue: entry?.desiredValue,
        },
      ];
    }),
  );
  const removals = response.entries
    .filter(
      (entry) =>
        !quotas.some(
          (quota) =>
            quota.serviceCode === entry.serviceCode &&
            quota.quotaCode === entry.quotaCode &&
            quota.regions.includes(entry.region),
        ),
    )
    .map((entry): ServiceQuotaTemplateChange => ({
      kind: "remove",
      region: entry.region,
      serviceCode: entry.serviceCode,
      quotaCode: entry.quotaCode,
      currentValue: entry.desiredValue,
    }));
  return [...puts, ...removals];
}

export function hasServiceQuotaTemplateRemovals(
  changes: Array<ServiceQuotaTemplateChange>,
): boolean {
  return changes.some((change) => change.kind === "remove");
}

export function displayServiceQuotaTemplateChanges(props: {
  changes: Array<ServiceQuotaTemplateChange>;
  logger: Logger;
}): void {
  const removals = props.changes.filter((change) => change.kind === "remove").length;
  if (removals > 0) {
    props.logger.log(
      `Destructive quota template changes detected: ${removals}. Apply requires --allow-destructive.`,
    );
  }
  for (const change of props.changes) {
    props.logger.log(formatTemplateChange(change));
  }
}

export async function applyServiceQuotaTemplate(props: {
  quotas: Array<QuotaTarget>;
  changes: Array<ServiceQuotaTemplateChange>;
  allowDestructive: boolean;
  lambdaClient: LambdaClient;
  lambdaArn: string;
  logger: Logger;
}): Promise<void> {
  props.logger.log("  [quota-template] updating the Service Quotas request template...");
  const removals = props.changes.flatMap((change) =>
    change.kind === "remove"
      ? [{ serviceCode: change.serviceCode, quotaCode: change.quotaCode, region: change.region }]
      : [],
  );
  const result = await invokeLambda({
    lambdaClient: props.lambdaClient,
    lambdaArn: props.lambdaArn,
    payload: {
      action: "applyServiceQuotaTemplate",
      quotas: props.quotas,
      removals,
      allowDestructive: props.allowDestructive,
    },
  });
  if (!result.ok) {
    throw new Error(`Failed to update the quota template: ${formatLambdaError(result.error)}`);
  }
  props.logger.log("  [quota-template] template is up to date.");
}

function formatTemplateChange(change: ServiceQuotaTemplateChange): string {
  if (change.kind === "put") {
    const from = change.currentValue == null ? "unset" : String(change.currentValue);
    return `  [quota-template] ${change.quotaCode} in ${change.region}: ${from} -> ${change.desiredValue} (requested for every new account)`;
  }
  if (change.kind === "remove") {
    return `  [quota-template] remove ${change.quotaCode} in ${change.region} (was ${change.currentValue}, no longer requested for new accounts)`;
  }
  return assertUnreachable(change, "Unknown quota template change.");
}

export async function runRemoteQuotasRequest(props: {
  input: RemoteCommandInput;
  accounts: Array<string>;
  dryRun: boolean;
}): Promise<void> {
  const input = props.input;
  const deployment = await readDeploymentFromContext();
  const config = await loadAwsConfigModelFromTsFile({
    configPath: configFilePath,
    typesPath: typesFilePath,
  });
  const quotas = config.serviceQuotas?.quotas ?? [];
  if (quotas.length === 0) {
    throw new Error(
      "No service quotas configured. Wrap your config with withServiceQuotas() in aws.config.ts first.",
    );
  }

  input.logger.log(
    props.dryRun
      ? "Checking service quotas (dry run, nothing will be requested)..."
      : "Requesting service quota increases...",
  );
  const result = await invokeLambda({
    lambdaClient: input.lambdaClient,
    lambdaArn: deployment.lambdaArn,
    payload: {
      action: "requestServiceQuotaIncreases",
      quotas,
      accounts: props.accounts,
      dryRun: props.dryRun,
    },
  });
  if (!result.ok) {
    throw new Error(formatLambdaError(result.error));
  }
  const response = result.response;
  if (!("action" in response) || response.action !== "requestServiceQuotaIncreases") {
    throw new Error("Unexpected response from Lambda requestServiceQuotaIncreases action.");
  }

  const counts: Record<string, number> = {};
  for (const outcome of response.outcomes) {
    counts[outcome.outcome] = (counts[outcome.outcome] ?? 0) + 1;
    const current = outcome.currentValue == null ? "?" : String(outcome.currentValue);
    const suffix = outcome.message == null ? "" : ` - ${outcome.message}`;
    input.logger.log(
      `  ${outcome.outcome.padEnd(17)} ${outcome.accountName} (${outcome.accountId}) ${outcome.region} ${outcome.quotaCode}: ${current} -> ${outcome.desiredValue}${suffix}`,
    );
  }
  input.logger.log("");
  input.logger.log(
    `Done: ${Object.entries(counts)
      .map(([outcome, count]) => `${count} ${outcome}`)
      .join(", ")}.`,
  );
  if ((counts["failed"] ?? 0) > 0) {
    process.exitCode = 1;
  }
}
