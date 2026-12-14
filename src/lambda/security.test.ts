import assert from "node:assert/strict";
import test, { mock } from "node:test";

import type { OrganizationsClient } from "@aws-sdk/client-organizations";
import type { STSClient } from "@aws-sdk/client-sts";
import * as v from "valibot";

interface RecordedCall {
  client: string;
  commandName: string;
  input: Record<string, unknown>;
  config: Record<string, unknown>;
}

const calls = new Array<RecordedCall>();
const behavior = {
  createBucketError: undefined as Error | undefined,
  existingTrail: false,
};

function createRecordingClient(clientName: string) {
  return class RecordingClient {
    config: Record<string, unknown>;
    constructor(config: Record<string, unknown>) {
      this.config = config;
    }
    send = async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
      const commandName = command.constructor.name;
      calls.push({ client: clientName, commandName, input: command.input, config: this.config });
      if (commandName === "CreateBucketCommand" && behavior.createBucketError != null) {
        throw behavior.createBucketError;
      }
      if (commandName === "GetTrailCommand") {
        if (behavior.existingTrail) return { Trail: { TrailARN: "arn:trail/existing" } };
        throw Object.assign(new Error("missing"), { name: "TrailNotFoundException" });
      }
      if (commandName === "CreateTrailCommand") return { TrailARN: "arn:trail/new" };
      return {};
    };
  };
}

const realS3 = await import("@aws-sdk/client-s3");
const realCloudTrail = await import("@aws-sdk/client-cloudtrail");
const realConfigService = await import("@aws-sdk/client-config-service");

mock.module("@aws-sdk/client-s3", {
  exports: { ...realS3, S3Client: createRecordingClient("s3") },
});
mock.module("@aws-sdk/client-cloudtrail", {
  exports: { ...realCloudTrail, CloudTrailClient: createRecordingClient("cloudtrail") },
});
mock.module("@aws-sdk/client-config-service", {
  exports: { ...realConfigService, ConfigServiceClient: createRecordingClient("config") },
});

const security = await import("./security.js");

const managedByTag = { Key: "ManagedBy", Value: "beesolve-aws-accounts" };

function createStsClient(props?: { credentials?: Record<string, string> }): {
  client: STSClient;
  roleArns: Array<string>;
  sessionNames: Array<string>;
} {
  const roleArns = new Array<string>();
  const sessionNames = new Array<string>();
  return {
    // eslint-disable-next-line typescript/no-unsafe-type-assertion
    client: {
      send: async (command: { input: { RoleArn: string; RoleSessionName: string } }) => {
        roleArns.push(command.input.RoleArn);
        sessionNames.push(command.input.RoleSessionName);
        return {
          Credentials: props?.credentials ?? {
            AccessKeyId: "AKIA",
            SecretAccessKey: "secret",
            SessionToken: "token",
          },
        };
      },
    } as unknown as STSClient,
    roleArns,
    sessionNames,
  };
}

function createOrganizationsClient(): OrganizationsClient {
  // eslint-disable-next-line typescript/no-unsafe-type-assertion
  return {
    send: async () => ({ Organization: { Id: "o-org123" } }),
  } as unknown as OrganizationsClient;
}

function callsFor(commandName: string): Array<RecordedCall> {
  return calls.filter((call) => call.commandName === commandName);
}

function reset(): void {
  calls.length = 0;
  behavior.createBucketError = undefined;
  behavior.existingTrail = false;
}

const conditionSchema = v.object({
  Condition: v.object({ StringEquals: v.record(v.string(), v.string()) }),
});

function sourceOrgOf(statement: Record<string, unknown>): string | undefined {
  return v.parse(conditionSchema, statement).Condition.StringEquals["aws:SourceOrgID"];
}

function parsePolicy(call: RecordedCall | undefined): {
  Statement: Array<Record<string, unknown>>;
} {
  assert.ok(call != null, "expected a PutBucketPolicy call");
  return JSON.parse(String(call.input.Policy));
}

test("createConfigDeliveryBucket assumes the setup role and locks the bucket to the organization", async () => {
  reset();
  const sts = createStsClient();

  const response = await security.createConfigDeliveryBucket({
    targetAccountId: "222222222222",
    bucketName: "config-delivery-o-org123-eu-west-1",
    region: "eu-west-1",
    organizationsClient: createOrganizationsClient(),
    managedByTag,
    stsClient: sts.client,
  });

  assert.deepEqual(sts.roleArns, ["arn:aws:iam::222222222222:role/BeesolveSecuritySetupRole"]);
  assert.ok("created" in response && response.created === true);

  const createBucket = callsFor("CreateBucketCommand")[0];
  assert.deepEqual(createBucket.input.CreateBucketConfiguration, {
    LocationConstraint: "eu-west-1",
  });
  assert.equal(createBucket.config.region, "eu-west-1");

  assert.deepEqual(
    callsFor("PutPublicAccessBlockCommand")[0].input.PublicAccessBlockConfiguration,
    {
      BlockPublicAcls: true,
      BlockPublicPolicy: true,
      IgnorePublicAcls: true,
      RestrictPublicBuckets: true,
    },
  );
  assert.deepEqual(callsFor("PutBucketTaggingCommand")[0].input.Tagging, {
    TagSet: [managedByTag, { Key: "Purpose", Value: "config-delivery" }],
  });

  const policy = parsePolicy(callsFor("PutBucketPolicyCommand")[0]);
  for (const statement of policy.Statement) {
    assert.deepEqual(statement.Principal, { Service: "config.amazonaws.com" });
    assert.equal(sourceOrgOf(statement), "o-org123");
  }
});

test("bucket creation omits the location constraint in us-east-1", async () => {
  reset();

  await security.createConfigDeliveryBucket({
    targetAccountId: "222222222222",
    bucketName: "config-delivery-o-org123-us-east-1",
    region: "us-east-1",
    organizationsClient: createOrganizationsClient(),
    managedByTag,
    stsClient: createStsClient().client,
  });

  assert.equal(callsFor("CreateBucketCommand")[0].input.CreateBucketConfiguration, undefined);
});

test("an existing owned bucket is reused and still hardened", async () => {
  reset();
  behavior.createBucketError = Object.assign(new Error("exists"), {
    name: "BucketAlreadyOwnedByYou",
  });

  const response = await security.createConfigDeliveryBucket({
    targetAccountId: "222222222222",
    bucketName: "config-delivery-o-org123-us-east-1",
    region: "us-east-1",
    organizationsClient: createOrganizationsClient(),
    managedByTag,
    stsClient: createStsClient().client,
  });

  assert.ok("created" in response && response.created === false);
  assert.equal(callsFor("PutPublicAccessBlockCommand").length, 1);
  assert.equal(callsFor("PutBucketPolicyCommand").length, 1);
});

test("unexpected bucket creation errors are surfaced", async () => {
  reset();
  behavior.createBucketError = Object.assign(new Error("denied"), { name: "AccessDenied" });

  await assert.rejects(
    () =>
      security.createConfigDeliveryBucket({
        targetAccountId: "222222222222",
        bucketName: "config-delivery-o-org123-us-east-1",
        region: "us-east-1",
        organizationsClient: createOrganizationsClient(),
        managedByTag,
        stsClient: createStsClient().client,
      }),
    /denied/,
  );
  assert.equal(callsFor("PutBucketPolicyCommand").length, 0);
});

test("createCloudTrailBucket scopes CloudTrail delivery to the given organization", async () => {
  reset();

  await security.createCloudTrailBucket({
    targetAccountId: "333333333333",
    bucketName: "cloudtrail-logs-o-org999-us-east-1",
    region: "us-east-1",
    organizationId: "o-org999",
    managedByTag,
    stsClient: createStsClient().client,
  });

  const policy = parsePolicy(callsFor("PutBucketPolicyCommand")[0]);
  assert.equal(policy.Statement.length, 2);
  for (const statement of policy.Statement) {
    assert.deepEqual(statement.Principal, { Service: "cloudtrail.amazonaws.com" });
    assert.equal(sourceOrgOf(statement), "o-org999");
  }
  assert.deepEqual(callsFor("PutBucketTaggingCommand")[0].input.Tagging, {
    TagSet: [managedByTag, { Key: "Purpose", Value: "cloudtrail-logs" }],
  });
});

test("createConfigAggregator aggregates all regions through the service-linked role", async () => {
  reset();

  await security.createConfigAggregator({
    targetAccountId: "444444444444",
    region: "us-east-1",
    stsClient: createStsClient().client,
  });

  const put = callsFor("PutConfigurationAggregatorCommand")[0];
  assert.equal(put.input.ConfigurationAggregatorName, "OrganizationAggregator");
  assert.deepEqual(put.input.OrganizationAggregationSource, {
    AllAwsRegions: true,
    RoleArn:
      "arn:aws:iam::444444444444:role/aws-service-role/config.amazonaws.com/AWSServiceRoleForConfig",
  });
});

test("assuming a role that returns incomplete credentials fails before touching the account", async () => {
  reset();

  await assert.rejects(() =>
    security.createConfigAggregator({
      targetAccountId: "444444444444",
      region: "us-east-1",
      stsClient: createStsClient({ credentials: { AccessKeyId: "AKIA" } }).client,
    }),
  );
  assert.equal(callsFor("PutConfigurationAggregatorCommand").length, 0);
});

test("createOrgTrail creates a validated multi-region organization trail and starts logging", async () => {
  reset();

  const response = await security.createOrgTrail({
    bucketName: "cloudtrail-logs-o-org999-us-east-1",
    region: "us-east-1",
  });

  assert.ok("created" in response && response.created === true);
  const create = callsFor("CreateTrailCommand")[0];
  assert.equal(create.input.IsOrganizationTrail, true);
  assert.equal(create.input.IsMultiRegionTrail, true);
  assert.equal(create.input.EnableLogFileValidation, true);
  assert.equal(callsFor("StartLoggingCommand").length, 1);
});

test("createOrgTrail updates an existing trail instead of creating a second one", async () => {
  reset();
  behavior.existingTrail = true;

  const response = await security.createOrgTrail({
    bucketName: "cloudtrail-logs-o-org999-us-east-1",
    region: "us-east-1",
  });

  assert.ok("created" in response && response.created === false);
  assert.equal(callsFor("UpdateTrailCommand").length, 1);
  assert.equal(callsFor("CreateTrailCommand").length, 0);
});
