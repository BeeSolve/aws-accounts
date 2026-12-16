import {
  DescribeOrganizationCommand,
  EnableAWSServiceAccessCommand,
  ListAccountsCommand,
  type OrganizationsClient,
} from "@aws-sdk/client-organizations";
import {
  AssociateServiceQuotaTemplateCommand,
  GetAssociationForServiceQuotaTemplateCommand,
  GetAWSDefaultServiceQuotaCommand,
  GetServiceQuotaCommand,
  ListRequestedServiceQuotaChangeHistoryByQuotaCommand,
  ListServiceQuotaIncreaseRequestsInTemplateCommand,
  PutServiceQuotaIncreaseRequestIntoTemplateCommand,
  RequestServiceQuotaIncreaseCommand,
  ServiceQuotasClient,
} from "@aws-sdk/client-service-quotas";
import { AssumeRoleCommand, type STSClient } from "@aws-sdk/client-sts";
import * as v from "valibot";

import { getErrorName, mapWithConcurrency } from "../helpers.js";
import type { LambdaResponsePayload } from "../lambdaSchemas.js";
import { serviceQuotaAccessRoleName } from "../serviceQuotaAccess.js";

type LambdaResponse = LambdaResponsePayload;

type QuotaTarget = {
  serviceCode: string;
  quotaCode: string;
  desiredValue: number;
  regions: Array<string>;
};

type Credentials = { accessKeyId: string; secretAccessKey: string; sessionToken: string };

const sdkClientConfig = { maxAttempts: 10, retryMode: "standard" } as const;
const accountConcurrency = 5;
const servicePrincipal = "servicequotas.amazonaws.com";
const openRequestStatuses = ["PENDING", "CASE_OPENED"];

const assumedCredentialsSchema = v.object({
  AccessKeyId: v.string(),
  SecretAccessKey: v.string(),
  SessionToken: v.string(),
});

export async function getServiceQuotaTemplate(props: {
  regions: Array<string>;
}): Promise<LambdaResponse> {
  const perRegion = await Promise.all(
    props.regions.map(async (region) => {
      const client = new ServiceQuotasClient({ region, ...sdkClientConfig });
      const associated = await isTemplateAssociated({ client });
      if (!associated) return { region, associated, entries: [] };
      const entries = await listTemplateEntries({ client, region });
      return { region, associated, entries };
    }),
  );
  return {
    action: "getServiceQuotaTemplate" as const,
    success: true,
    associations: perRegion.map((entry) => ({
      region: entry.region,
      associated: entry.associated,
    })),
    entries: perRegion.flatMap((entry) => entry.entries),
  };
}

export async function applyServiceQuotaTemplate(props: {
  organizationsClient: OrganizationsClient;
  quotas: Array<QuotaTarget>;
}): Promise<LambdaResponse> {
  await props.organizationsClient.send(
    new EnableAWSServiceAccessCommand({ ServicePrincipal: servicePrincipal }),
  );

  const regions = [...new Set(props.quotas.flatMap((quota) => quota.regions))];
  await Promise.all(
    regions.map(async (region) => {
      const client = new ServiceQuotasClient({ region, ...sdkClientConfig });
      if (!(await isTemplateAssociated({ client }))) {
        await client.send(new AssociateServiceQuotaTemplateCommand({}));
      }
      const regionQuotas = props.quotas.filter((quota) => quota.regions.includes(region));
      for (const quota of regionQuotas) {
        await client.send(
          new PutServiceQuotaIncreaseRequestIntoTemplateCommand({
            ServiceCode: quota.serviceCode,
            QuotaCode: quota.quotaCode,
            AwsRegion: region,
            DesiredValue: quota.desiredValue,
          }),
        );
      }
    }),
  );

  return { action: "applyServiceQuotaTemplate" as const, success: true };
}

export async function requestServiceQuotaIncreases(props: {
  organizationsClient: OrganizationsClient;
  stsClient: STSClient;
  quotas: Array<QuotaTarget>;
  accounts: Array<string>;
  dryRun: boolean;
}): Promise<LambdaResponse> {
  const [organization, accounts] = await Promise.all([
    props.organizationsClient.send(new DescribeOrganizationCommand({})),
    listActiveAccounts({ organizationsClient: props.organizationsClient }),
  ]);
  const managementAccountId = organization.Organization?.MasterAccountId;
  if (managementAccountId == null) {
    throw new Error("Could not determine the management account ID.");
  }

  const selected =
    props.accounts.length === 0
      ? accounts
      : accounts.filter(
          (account) => props.accounts.includes(account.id) || props.accounts.includes(account.name),
        );
  const unmatched = props.accounts.filter(
    (requested) =>
      !accounts.some((account) => account.id === requested || account.name === requested),
  );
  if (unmatched.length > 0) {
    throw new Error(`No active account matches: ${unmatched.join(", ")}.`);
  }

  const perAccount = await mapWithConcurrency({
    items: selected,
    concurrency: accountConcurrency,
    mapper: (account) =>
      processAccount({
        account,
        isManagementAccount: account.id === managementAccountId,
        stsClient: props.stsClient,
        quotas: props.quotas,
        dryRun: props.dryRun,
      }),
  });

  return {
    action: "requestServiceQuotaIncreases" as const,
    success: true,
    outcomes: perAccount.flat(),
  };
}

type AccountRef = { id: string; name: string };

type QuotaResult = {
  accountId: string;
  accountName: string;
  region: string;
  quotaCode: string;
  currentValue?: number;
  desiredValue: number;
  outcome: "requested" | "wouldRequest" | "alreadySufficient" | "pending" | "failed";
  message?: string;
};

async function processAccount(props: {
  account: AccountRef;
  isManagementAccount: boolean;
  stsClient: STSClient;
  quotas: Array<QuotaTarget>;
  dryRun: boolean;
}): Promise<Array<QuotaResult>> {
  const credentials = await resolveCredentials(props);
  if (credentials.kind === "failed") {
    return props.quotas.flatMap((quota) =>
      quota.regions.map((region) => ({
        accountId: props.account.id,
        accountName: props.account.name,
        region,
        quotaCode: quota.quotaCode,
        desiredValue: quota.desiredValue,
        outcome: "failed" as const,
        message: credentials.message,
      })),
    );
  }

  const results = new Array<QuotaResult>();
  for (const quota of props.quotas) {
    for (const region of quota.regions) {
      const client = new ServiceQuotasClient({
        region,
        ...sdkClientConfig,
        ...(credentials.credentials != null && { credentials: credentials.credentials }),
      });
      results.push(
        await processQuota({ client, account: props.account, region, quota, dryRun: props.dryRun }),
      );
    }
  }
  return results;
}

async function resolveCredentials(props: {
  account: AccountRef;
  isManagementAccount: boolean;
  stsClient: STSClient;
}): Promise<
  { kind: "ok"; credentials: Credentials | undefined } | { kind: "failed"; message: string }
> {
  if (props.isManagementAccount) return { kind: "ok", credentials: undefined };
  try {
    const assumed = await props.stsClient.send(
      new AssumeRoleCommand({
        RoleArn: `arn:aws:iam::${props.account.id}:role/${serviceQuotaAccessRoleName}`,
        RoleSessionName: "beesolve-aws-accounts-service-quotas",
      }),
    );
    const parsed = v.parse(assumedCredentialsSchema, assumed.Credentials);
    return {
      kind: "ok",
      credentials: {
        accessKeyId: parsed.AccessKeyId,
        secretAccessKey: parsed.SecretAccessKey,
        sessionToken: parsed.SessionToken,
      },
    };
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : "unknown error";
    return {
      kind: "failed",
      message: `Cannot assume ${serviceQuotaAccessRoleName} (run 'apply' to deploy it): ${detail}`,
    };
  }
}

async function processQuota(props: {
  client: ServiceQuotasClient;
  account: AccountRef;
  region: string;
  quota: QuotaTarget;
  dryRun: boolean;
}): Promise<QuotaResult> {
  const base = {
    accountId: props.account.id,
    accountName: props.account.name,
    region: props.region,
    quotaCode: props.quota.quotaCode,
    desiredValue: props.quota.desiredValue,
  };
  try {
    const currentValue = await readQuotaValue({
      client: props.client,
      serviceCode: props.quota.serviceCode,
      quotaCode: props.quota.quotaCode,
    });
    if (currentValue != null && currentValue >= props.quota.desiredValue) {
      return { ...base, currentValue, outcome: "alreadySufficient" };
    }
    const openRequest = await findOpenRequest({
      client: props.client,
      serviceCode: props.quota.serviceCode,
      quotaCode: props.quota.quotaCode,
      desiredValue: props.quota.desiredValue,
    });
    if (openRequest) {
      return { ...base, ...(currentValue != null && { currentValue }), outcome: "pending" };
    }
    if (props.dryRun) {
      return { ...base, ...(currentValue != null && { currentValue }), outcome: "wouldRequest" };
    }
    await props.client.send(
      new RequestServiceQuotaIncreaseCommand({
        ServiceCode: props.quota.serviceCode,
        QuotaCode: props.quota.quotaCode,
        DesiredValue: props.quota.desiredValue,
      }),
    );
    return { ...base, ...(currentValue != null && { currentValue }), outcome: "requested" };
  } catch (error: unknown) {
    const name = getErrorName(error) ?? "Error";
    const detail = error instanceof Error ? error.message : "unknown error";
    return { ...base, outcome: "failed", message: `${name}: ${detail}` };
  }
}

async function readQuotaValue(props: {
  client: ServiceQuotasClient;
  serviceCode: string;
  quotaCode: string;
}): Promise<number | undefined> {
  try {
    const applied = await props.client.send(
      new GetServiceQuotaCommand({ ServiceCode: props.serviceCode, QuotaCode: props.quotaCode }),
    );
    return applied.Quota?.Value;
  } catch (error: unknown) {
    if (getErrorName(error) !== "NoSuchResourceException") throw error;
  }
  const fallback = await props.client.send(
    new GetAWSDefaultServiceQuotaCommand({
      ServiceCode: props.serviceCode,
      QuotaCode: props.quotaCode,
    }),
  );
  return fallback.Quota?.Value;
}

async function findOpenRequest(props: {
  client: ServiceQuotasClient;
  serviceCode: string;
  quotaCode: string;
  desiredValue: number;
}): Promise<boolean> {
  let nextToken: string | undefined;
  do {
    const page = await props.client.send(
      new ListRequestedServiceQuotaChangeHistoryByQuotaCommand({
        ServiceCode: props.serviceCode,
        QuotaCode: props.quotaCode,
        NextToken: nextToken,
      }),
    );
    const found = (page.RequestedQuotas ?? []).some(
      (request) =>
        request.Status != null &&
        openRequestStatuses.includes(request.Status) &&
        (request.DesiredValue ?? 0) >= props.desiredValue,
    );
    if (found) return true;
    nextToken = page.NextToken;
  } while (nextToken != null);
  return false;
}

async function isTemplateAssociated(props: { client: ServiceQuotasClient }): Promise<boolean> {
  try {
    const association = await props.client.send(
      new GetAssociationForServiceQuotaTemplateCommand({}),
    );
    return association.ServiceQuotaTemplateAssociationStatus === "ASSOCIATED";
  } catch (error: unknown) {
    if (getErrorName(error) === "AWSServiceAccessNotEnabledException") return false;
    throw error;
  }
}

async function listTemplateEntries(props: {
  client: ServiceQuotasClient;
  region: string;
}): Promise<
  Array<{ region: string; serviceCode: string; quotaCode: string; desiredValue: number }>
> {
  const entries = new Array<{
    region: string;
    serviceCode: string;
    quotaCode: string;
    desiredValue: number;
  }>();
  let nextToken: string | undefined;
  do {
    const page = await props.client.send(
      new ListServiceQuotaIncreaseRequestsInTemplateCommand({
        AwsRegion: props.region,
        NextToken: nextToken,
      }),
    );
    for (const entry of page.ServiceQuotaIncreaseRequestInTemplateList ?? []) {
      if (entry.ServiceCode == null || entry.QuotaCode == null || entry.DesiredValue == null) {
        continue;
      }
      entries.push({
        region: props.region,
        serviceCode: entry.ServiceCode,
        quotaCode: entry.QuotaCode,
        desiredValue: entry.DesiredValue,
      });
    }
    nextToken = page.NextToken;
  } while (nextToken != null);
  return entries;
}

async function listActiveAccounts(props: {
  organizationsClient: OrganizationsClient;
}): Promise<Array<AccountRef>> {
  const accounts = new Array<AccountRef>();
  let nextToken: string | undefined;
  do {
    const page = await props.organizationsClient.send(
      new ListAccountsCommand({ NextToken: nextToken }),
    );
    for (const account of page.Accounts ?? []) {
      if (account.Id == null || account.Name == null || account.Status !== "ACTIVE") continue;
      accounts.push({ id: account.Id, name: account.Name });
    }
    nextToken = page.NextToken;
  } while (nextToken != null);
  return accounts;
}
