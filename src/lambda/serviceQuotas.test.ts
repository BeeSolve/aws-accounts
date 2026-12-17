import assert from "node:assert/strict";
import test, { mock } from "node:test";

import type { OrganizationsClient } from "@aws-sdk/client-organizations";
import type { STSClient } from "@aws-sdk/client-sts";

interface RecordedCall {
  commandName: string;
  input: Record<string, unknown>;
  config: Record<string, unknown>;
}

const calls = new Array<RecordedCall>();
const behavior = {
  associated: false,
  templateEntries: new Array<Record<string, unknown>>(),
  currentValue: 10,
  openRequests: new Array<Record<string, unknown>>(),
  requestError: undefined as Error | undefined,
  associationError: undefined as Error | undefined,
  deleteError: undefined as Error | undefined,
};

class RecordingQuotasClient {
  config: Record<string, unknown>;
  constructor(config: Record<string, unknown>) {
    this.config = config;
  }
  send = async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
    const commandName = command.constructor.name;
    calls.push({ commandName, input: command.input, config: this.config });
    if (commandName === "GetAssociationForServiceQuotaTemplateCommand") {
      if (behavior.associationError != null) throw behavior.associationError;
      return {
        ServiceQuotaTemplateAssociationStatus: behavior.associated ? "ASSOCIATED" : "DISASSOCIATED",
      };
    }
    if (commandName === "ListServiceQuotaIncreaseRequestsInTemplateCommand") {
      return { ServiceQuotaIncreaseRequestInTemplateList: behavior.templateEntries };
    }
    if (commandName === "GetServiceQuotaCommand")
      return { Quota: { Value: behavior.currentValue } };
    if (commandName === "ListRequestedServiceQuotaChangeHistoryByQuotaCommand") {
      return { RequestedQuotas: behavior.openRequests };
    }
    if (
      commandName === "DeleteServiceQuotaIncreaseRequestFromTemplateCommand" &&
      behavior.deleteError != null
    ) {
      throw behavior.deleteError;
    }
    if (commandName === "RequestServiceQuotaIncreaseCommand" && behavior.requestError != null) {
      throw behavior.requestError;
    }
    return {};
  };
}

const realServiceQuotas = await import("@aws-sdk/client-service-quotas");
mock.module("@aws-sdk/client-service-quotas", {
  exports: { ...realServiceQuotas, ServiceQuotasClient: RecordingQuotasClient },
});

const serviceQuotas = await import("./serviceQuotas.js");

const quota = {
  serviceCode: "lambda",
  quotaCode: "L-B99A9384",
  desiredValue: 1000,
  regions: ["eu-west-1"],
};

function reset(): void {
  calls.length = 0;
  behavior.associated = false;
  behavior.templateEntries = [];
  behavior.currentValue = 10;
  behavior.openRequests = [];
  behavior.requestError = undefined;
  behavior.associationError = undefined;
  behavior.deleteError = undefined;
}

function callsFor(commandName: string): Array<RecordedCall> {
  return calls.filter((call) => call.commandName === commandName);
}

function createOrganizationsClient(): { client: OrganizationsClient; sent: Array<string> } {
  const sent = new Array<string>();
  return {
    sent,
    // eslint-disable-next-line typescript/no-unsafe-type-assertion
    client: {
      send: async (command: { constructor: { name: string } }) => {
        sent.push(command.constructor.name);
        if (command.constructor.name === "DescribeOrganizationCommand") {
          return { Organization: { MasterAccountId: "111111111111" } };
        }
        return {
          Accounts: [
            { Id: "111111111111", Name: "Management", Status: "ACTIVE" },
            { Id: "222222222222", Name: "Workload", Status: "ACTIVE" },
            { Id: "333333333333", Name: "Closed", Status: "SUSPENDED" },
          ],
        };
      },
    } as unknown as OrganizationsClient,
  };
}

function createStsClient(props?: { failFor?: string }): {
  client: STSClient;
  roleArns: Array<string>;
} {
  const roleArns = new Array<string>();
  return {
    roleArns,
    // eslint-disable-next-line typescript/no-unsafe-type-assertion
    client: {
      send: async (command: { input: { RoleArn: string } }) => {
        roleArns.push(command.input.RoleArn);
        if (props?.failFor != null && command.input.RoleArn.includes(props.failFor)) {
          throw new Error("AccessDenied");
        }
        return {
          Credentials: { AccessKeyId: "AKIA", SecretAccessKey: "secret", SessionToken: "token" },
        };
      },
    } as unknown as STSClient,
  };
}

test("applyServiceQuotaTemplate enables access, associates and writes the entries", async () => {
  reset();
  const organizations = createOrganizationsClient();

  await serviceQuotas.applyServiceQuotaTemplate({
    organizationsClient: organizations.client,
    quotas: [
      quota,
      { ...quota, quotaCode: "L-2ACBD22F", desiredValue: 500, regions: ["eu-west-1", "us-east-1"] },
    ],
    removals: [],
    allowDestructive: false,
  });

  assert.deepEqual(organizations.sent, ["EnableAWSServiceAccessCommand"]);
  assert.equal(callsFor("AssociateServiceQuotaTemplateCommand").length, 1);
  assert.ok(calls.every((call) => call.config.region === "us-east-1"));
  const puts = callsFor("PutServiceQuotaIncreaseRequestIntoTemplateCommand").map((call) => [
    call.input.AwsRegion,
    call.input.QuotaCode,
    call.input.DesiredValue,
  ]);
  assert.deepEqual(
    puts.sort((left, right) => String(left).localeCompare(String(right))),
    [
      ["eu-west-1", "L-2ACBD22F", 500],
      ["eu-west-1", "L-B99A9384", 1000],
      ["us-east-1", "L-2ACBD22F", 500],
    ],
  );
});

test("applyServiceQuotaTemplate skips the association when it already exists", async () => {
  reset();
  behavior.associated = true;

  await serviceQuotas.applyServiceQuotaTemplate({
    organizationsClient: createOrganizationsClient().client,
    quotas: [quota],
    removals: [],
    allowDestructive: false,
  });

  assert.equal(callsFor("AssociateServiceQuotaTemplateCommand").length, 0);
});

test("applyServiceQuotaTemplate removes entries when destructive changes are allowed", async () => {
  reset();
  behavior.associated = true;

  await serviceQuotas.applyServiceQuotaTemplate({
    organizationsClient: createOrganizationsClient().client,
    quotas: [],
    removals: [{ serviceCode: "lambda", quotaCode: "L-2ACBD22F", region: "eu-west-1" }],
    allowDestructive: true,
  });

  const deletes = callsFor("DeleteServiceQuotaIncreaseRequestFromTemplateCommand");
  assert.deepEqual(
    deletes.map((call) => call.input),
    [{ ServiceCode: "lambda", QuotaCode: "L-2ACBD22F", AwsRegion: "eu-west-1" }],
  );
  assert.equal(deletes[0].config.region, "us-east-1");
});

test("applyServiceQuotaTemplate refuses removals without allowDestructive", async () => {
  reset();
  const organizations = createOrganizationsClient();

  const response = await serviceQuotas.applyServiceQuotaTemplate({
    organizationsClient: organizations.client,
    quotas: [quota],
    removals: [{ serviceCode: "lambda", quotaCode: "L-2ACBD22F", region: "eu-west-1" }],
    allowDestructive: false,
  });

  assert.equal(response.success, false);
  assert.ok("error" in response && /without allowDestructive/.test(response.error.message));
  assert.equal(calls.length, 0);
  assert.deepEqual(organizations.sent, []);
});

test("applyServiceQuotaTemplate ignores an entry that is already gone", async () => {
  reset();
  behavior.associated = true;
  behavior.deleteError = Object.assign(new Error("gone"), { name: "NoSuchResourceException" });

  const response = await serviceQuotas.applyServiceQuotaTemplate({
    organizationsClient: createOrganizationsClient().client,
    quotas: [],
    removals: [{ serviceCode: "lambda", quotaCode: "L-2ACBD22F", region: "eu-west-1" }],
    allowDestructive: true,
  });

  assert.equal(response.success, true);
});

test("getServiceQuotaTemplate reads the template through us-east-1", async () => {
  reset();
  behavior.associated = true;
  behavior.templateEntries = [
    { ServiceCode: "lambda", QuotaCode: "L-B99A9384", DesiredValue: 1000, AwsRegion: "eu-west-1" },
    { ServiceCode: "lambda", QuotaCode: "L-B99A9384", DesiredValue: 500, AwsRegion: "ap-south-1" },
  ];

  const response = await serviceQuotas.getServiceQuotaTemplate();

  assert.ok("entries" in response);
  assert.deepEqual(response.entries, [
    { region: "eu-west-1", serviceCode: "lambda", quotaCode: "L-B99A9384", desiredValue: 1000 },
    { region: "ap-south-1", serviceCode: "lambda", quotaCode: "L-B99A9384", desiredValue: 500 },
  ]);
  assert.equal(response.associated, true);
  assert.ok(calls.every((call) => call.config.region === "us-east-1"));
  assert.equal(
    callsFor("ListServiceQuotaIncreaseRequestsInTemplateCommand")[0].input.AwsRegion,
    undefined,
  );
});

test("getServiceQuotaTemplate treats a never-used template as not associated", async () => {
  reset();
  behavior.associationError = Object.assign(new Error("not in use"), {
    name: "ServiceQuotaTemplateNotInUseException",
  });

  const response = await serviceQuotas.getServiceQuotaTemplate();

  assert.ok("associated" in response);
  assert.equal(response.associated, false);
  assert.equal(callsFor("ListServiceQuotaIncreaseRequestsInTemplateCommand").length, 0);
});

test("applyServiceQuotaTemplate associates a template that was never used", async () => {
  reset();
  behavior.associationError = Object.assign(new Error("not in use"), {
    name: "ServiceQuotaTemplateNotInUseException",
  });

  await serviceQuotas.applyServiceQuotaTemplate({
    organizationsClient: createOrganizationsClient().client,
    quotas: [quota],
    removals: [],
    allowDestructive: false,
  });

  assert.equal(callsFor("AssociateServiceQuotaTemplateCommand").length, 1);
});

test("requestServiceQuotaIncreases requests in every active account and skips closed ones", async () => {
  reset();
  const sts = createStsClient();

  const response = await serviceQuotas.requestServiceQuotaIncreases({
    organizationsClient: createOrganizationsClient().client,
    stsClient: sts.client,
    quotas: [quota],
    accounts: [],
    dryRun: false,
  });

  assert.ok("outcomes" in response);
  assert.deepEqual(
    response.outcomes.map((outcome) => [outcome.accountName, outcome.outcome]),
    [
      ["Management", "requested"],
      ["Workload", "requested"],
    ],
  );
  assert.deepEqual(sts.roleArns, ["arn:aws:iam::222222222222:role/BeesolveServiceQuotasRole"]);
  assert.equal(callsFor("RequestServiceQuotaIncreaseCommand").length, 2);
});

test("requestServiceQuotaIncreases leaves accounts that already have enough", async () => {
  reset();
  behavior.currentValue = 1000;

  const response = await serviceQuotas.requestServiceQuotaIncreases({
    organizationsClient: createOrganizationsClient().client,
    stsClient: createStsClient().client,
    quotas: [quota],
    accounts: ["Workload"],
    dryRun: false,
  });

  assert.ok("outcomes" in response);
  assert.deepEqual(
    response.outcomes.map((outcome) => outcome.outcome),
    ["alreadySufficient"],
  );
  assert.equal(callsFor("RequestServiceQuotaIncreaseCommand").length, 0);
});

test("requestServiceQuotaIncreases does not file a second request while one is open", async () => {
  reset();
  behavior.openRequests = [{ Status: "PENDING", DesiredValue: 1000 }];

  const response = await serviceQuotas.requestServiceQuotaIncreases({
    organizationsClient: createOrganizationsClient().client,
    stsClient: createStsClient().client,
    quotas: [quota],
    accounts: ["222222222222"],
    dryRun: false,
  });

  assert.ok("outcomes" in response);
  assert.deepEqual(
    response.outcomes.map((outcome) => outcome.outcome),
    ["pending"],
  );
  assert.equal(callsFor("RequestServiceQuotaIncreaseCommand").length, 0);
});

test("requestServiceQuotaIncreases dry run requests nothing", async () => {
  reset();

  const response = await serviceQuotas.requestServiceQuotaIncreases({
    organizationsClient: createOrganizationsClient().client,
    stsClient: createStsClient().client,
    quotas: [quota],
    accounts: [],
    dryRun: true,
  });

  assert.ok("outcomes" in response);
  assert.ok(response.outcomes.every((outcome) => outcome.outcome === "wouldRequest"));
  assert.equal(callsFor("RequestServiceQuotaIncreaseCommand").length, 0);
});

test("requestServiceQuotaIncreases reports an account whose role cannot be assumed", async () => {
  reset();

  const response = await serviceQuotas.requestServiceQuotaIncreases({
    organizationsClient: createOrganizationsClient().client,
    stsClient: createStsClient({ failFor: "222222222222" }).client,
    quotas: [quota],
    accounts: ["Workload"],
    dryRun: false,
  });

  assert.ok("outcomes" in response);
  assert.equal(response.outcomes[0].outcome, "failed");
  assert.match(response.outcomes[0].message ?? "", /BeesolveServiceQuotasRole/);
});

test("requestServiceQuotaIncreases reports a rejected request without stopping", async () => {
  reset();
  behavior.requestError = Object.assign(new Error("too large"), {
    name: "IllegalArgumentException",
  });

  const response = await serviceQuotas.requestServiceQuotaIncreases({
    organizationsClient: createOrganizationsClient().client,
    stsClient: createStsClient().client,
    quotas: [quota],
    accounts: [],
    dryRun: false,
  });

  assert.ok("outcomes" in response);
  assert.equal(response.outcomes.length, 2);
  assert.ok(response.outcomes.every((outcome) => outcome.outcome === "failed"));
  assert.ok(response.outcomes.every((outcome) => outcome.currentValue === 10));
});

test("requestServiceQuotaIncreases rejects an unknown account", async () => {
  reset();

  await assert.rejects(
    serviceQuotas.requestServiceQuotaIncreases({
      organizationsClient: createOrganizationsClient().client,
      stsClient: createStsClient().client,
      quotas: [quota],
      accounts: ["Nope"],
      dryRun: false,
    }),
    /No active account matches: Nope/,
  );
});
