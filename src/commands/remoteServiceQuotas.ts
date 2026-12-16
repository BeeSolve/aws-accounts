import type { LambdaClient } from "@aws-sdk/client-lambda";

import { loadAwsConfigModelFromTsFile } from "../awsConfig.js";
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

export type ServiceQuotaTemplateChange = {
  region: string;
  quotaCode: string;
  desiredValue: number;
  currentValue: number | undefined;
};

export async function computeServiceQuotaTemplateChanges(props: {
  quotas: Array<QuotaTarget>;
  lambdaClient: LambdaClient;
  lambdaArn: string;
}): Promise<Array<ServiceQuotaTemplateChange>> {
  if (props.quotas.length === 0) return [];
  const regions = [...new Set(props.quotas.flatMap((quota) => quota.regions))];
  const result = await invokeLambda({
    lambdaClient: props.lambdaClient,
    lambdaArn: props.lambdaArn,
    payload: { action: "getServiceQuotaTemplate", regions },
  });
  if (!result.ok) {
    throw new Error(formatLambdaError(result.error));
  }
  const response = result.response;
  if (!("action" in response) || response.action !== "getServiceQuotaTemplate") {
    throw new Error("Unexpected response from Lambda getServiceQuotaTemplate action.");
  }

  const associatedRegions = new Set(
    response.associations
      .filter((association) => association.associated)
      .map((association) => association.region),
  );
  return props.quotas.flatMap((quota) =>
    quota.regions.flatMap((region) => {
      const entry = response.entries.find(
        (candidate) =>
          candidate.region === region &&
          candidate.serviceCode === quota.serviceCode &&
          candidate.quotaCode === quota.quotaCode,
      );
      if (associatedRegions.has(region) && entry?.desiredValue === quota.desiredValue) return [];
      return [
        {
          region,
          quotaCode: quota.quotaCode,
          desiredValue: quota.desiredValue,
          currentValue: entry?.desiredValue,
        },
      ];
    }),
  );
}

export function displayServiceQuotaTemplateChanges(props: {
  changes: Array<ServiceQuotaTemplateChange>;
  logger: Logger;
}): void {
  for (const change of props.changes) {
    const from = change.currentValue == null ? "unset" : String(change.currentValue);
    props.logger.log(
      `  [quota-template] ${change.quotaCode} in ${change.region}: ${from} -> ${change.desiredValue} (requested for every new account)`,
    );
  }
}

export async function applyServiceQuotaTemplate(props: {
  quotas: Array<QuotaTarget>;
  lambdaClient: LambdaClient;
  lambdaArn: string;
  logger: Logger;
}): Promise<void> {
  props.logger.log("  [quota-template] updating the Service Quotas request template...");
  const result = await invokeLambda({
    lambdaClient: props.lambdaClient,
    lambdaArn: props.lambdaArn,
    payload: { action: "applyServiceQuotaTemplate", quotas: props.quotas },
  });
  if (!result.ok) {
    throw new Error(`Failed to update the quota template: ${formatLambdaError(result.error)}`);
  }
  props.logger.log("  [quota-template] template is up to date.");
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
