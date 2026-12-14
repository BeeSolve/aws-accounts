import assert from "node:assert/strict";
import test from "node:test";

import {
  CreateStackInstancesCommand,
  CreateStackSetCommand,
  DescribeStackSetCommand,
  DescribeStackSetOperationCommand,
  UpdateStackSetCommand,
  type CloudFormationClient,
} from "@aws-sdk/client-cloudformation";
import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";

import { createS3Store, createState } from "./fixtures.test.js";
import {
  checkPendingStackSets,
  deployStackSet,
  getUploadUrl,
  recordDeployedStackSets,
} from "./stackSets.js";

const managedByTag = { Key: "ManagedBy", Value: "beesolve-aws-accounts" };

function namedError(name: string): Error {
  return Object.assign(new Error(name), { name });
}

function createTemplateS3(props: { template: string | undefined }): {
  client: S3Client;
  keys: Array<string>;
} {
  const keys = new Array<string>();
  return {
    // eslint-disable-next-line typescript/no-unsafe-type-assertion
    client: {
      send: async (command: unknown) => {
        if (!(command instanceof GetObjectCommand)) {
          throw new Error("Unexpected S3 command.");
        }
        keys.push(String(command.input.Key));
        const template = props.template;
        return {
          Body: template == null ? undefined : { transformToString: async () => template },
        };
      },
    } as unknown as S3Client,
    keys,
  };
}

function createCloudFormation(props: {
  stackSetExists: boolean;
  updateError?: Error;
  instanceError?: Error;
  operationStatuses?: Array<string>;
}): { client: CloudFormationClient; commands: Array<unknown> } {
  const commands = new Array<unknown>();
  const statuses = [...(props.operationStatuses ?? ["SUCCEEDED"])];
  return {
    // eslint-disable-next-line typescript/no-unsafe-type-assertion
    client: {
      send: async (command: unknown) => {
        commands.push(command);
        if (command instanceof DescribeStackSetCommand) {
          if (!props.stackSetExists) throw namedError("StackSetNotFoundException");
          return {};
        }
        if (command instanceof CreateStackSetCommand) return { StackSetId: "ss-id" };
        if (command instanceof UpdateStackSetCommand) {
          if (props.updateError != null) throw props.updateError;
          return {};
        }
        if (command instanceof CreateStackInstancesCommand) {
          if (props.instanceError != null) throw props.instanceError;
          return { OperationId: "op-123" };
        }
        if (command instanceof DescribeStackSetOperationCommand) {
          return { StackSetOperation: { Status: statuses.shift() ?? "SUCCEEDED" } };
        }
        throw new Error("Unexpected CloudFormation command.");
      },
    } as unknown as CloudFormationClient,
    commands,
  };
}

const baseDeployProps = {
  bucket: "test-bucket",
  stackSetName: "security-setup" as const,
  targets: ["ou-1", "ou-2"],
  parameters: [{ key: "BucketName", value: "logs" }],
  regions: ["us-east-1"],
  waitForCompletion: false,
  managedByTag,
};

test("deployStackSet creates a service-managed StackSet with auto-deployment and instances", async () => {
  const s3 = createTemplateS3({ template: "Resources: {}" });
  const cloudFormation = createCloudFormation({ stackSetExists: false });

  const response = await deployStackSet({
    ...baseDeployProps,
    s3Client: s3.client,
    cloudFormationClient: cloudFormation.client,
  });

  assert.deepEqual(s3.keys, ["stackset-templates/security-setup.yaml"]);
  assert.equal(response.success, true);
  assert.ok("operationId" in response && response.operationId === "op-123");

  const create = cloudFormation.commands.find(
    (command) => command instanceof CreateStackSetCommand,
  );
  assert.ok(create instanceof CreateStackSetCommand);
  assert.equal(create.input.PermissionModel, "SERVICE_MANAGED");
  assert.deepEqual(create.input.AutoDeployment, {
    Enabled: true,
    RetainStacksOnAccountRemoval: false,
  });
  assert.deepEqual(create.input.Tags, [managedByTag]);
  assert.deepEqual(create.input.Parameters, [
    { ParameterKey: "BucketName", ParameterValue: "logs" },
  ]);

  const instances = cloudFormation.commands.find(
    (command) => command instanceof CreateStackInstancesCommand,
  );
  assert.ok(instances instanceof CreateStackInstancesCommand);
  assert.deepEqual(instances.input.DeploymentTargets, { OrganizationalUnitIds: ["ou-1", "ou-2"] });
  assert.deepEqual(instances.input.Regions, ["us-east-1"]);
});

test("deployStackSet updates an existing StackSet instead of creating it", async () => {
  const cloudFormation = createCloudFormation({ stackSetExists: true });

  await deployStackSet({
    ...baseDeployProps,
    s3Client: createTemplateS3({ template: "Resources: {}" }).client,
    cloudFormationClient: cloudFormation.client,
  });

  assert.ok(cloudFormation.commands.some((command) => command instanceof UpdateStackSetCommand));
  assert.ok(!cloudFormation.commands.some((command) => command instanceof CreateStackSetCommand));
});

test("deployStackSet tolerates an update that is already in progress", async () => {
  const cloudFormation = createCloudFormation({
    stackSetExists: true,
    updateError: namedError("OperationInProgressException"),
  });

  const response = await deployStackSet({
    ...baseDeployProps,
    s3Client: createTemplateS3({ template: "Resources: {}" }).client,
    cloudFormationClient: cloudFormation.client,
  });

  assert.equal(response.success, true);
});

test("deployStackSet rethrows unexpected update errors", async () => {
  const cloudFormation = createCloudFormation({
    stackSetExists: true,
    updateError: namedError("AccessDenied"),
  });

  await assert.rejects(
    () =>
      deployStackSet({
        ...baseDeployProps,
        s3Client: createTemplateS3({ template: "Resources: {}" }).client,
        cloudFormationClient: cloudFormation.client,
      }),
    /AccessDenied/,
  );
});

test("deployStackSet reports existing instances without waiting", async () => {
  const cloudFormation = createCloudFormation({
    stackSetExists: true,
    instanceError: namedError("StackInstanceNotFoundException"),
  });

  const response = await deployStackSet({
    ...baseDeployProps,
    waitForCompletion: true,
    s3Client: createTemplateS3({ template: "Resources: {}" }).client,
    cloudFormationClient: cloudFormation.client,
  });

  assert.ok("operationId" in response && response.operationId === "instances-already-exist");
  assert.ok(
    !cloudFormation.commands.some((command) => command instanceof DescribeStackSetOperationCommand),
  );
});

test("deployStackSet fails when a waited-for operation fails", async () => {
  const cloudFormation = createCloudFormation({
    stackSetExists: false,
    operationStatuses: ["FAILED"],
  });

  await assert.rejects(
    () =>
      deployStackSet({
        ...baseDeployProps,
        waitForCompletion: true,
        s3Client: createTemplateS3({ template: "Resources: {}" }).client,
        cloudFormationClient: cloudFormation.client,
      }),
    /op-123 FAILED/,
  );
});

test("deployStackSet fails when the uploaded template is missing", async () => {
  await assert.rejects(
    () =>
      deployStackSet({
        ...baseDeployProps,
        s3Client: createTemplateS3({ template: undefined }).client,
        cloudFormationClient: createCloudFormation({ stackSetExists: false }).client,
      }),
    /Template not found/,
  );
});

test("getUploadUrl returns a short-lived pre-signed PUT URL for the template key", async () => {
  const s3Client = new S3Client({
    region: "us-east-1",
    credentials: { accessKeyId: "AKIATEST", secretAccessKey: "secret" },
  });

  const response = await getUploadUrl({
    s3Client,
    bucket: "test-bucket",
    stackSetName: "config-recorder",
  });

  assert.ok("url" in response);
  const url = new URL(response.url);
  assert.equal(url.pathname, "/stackset-templates/config-recorder.yaml");
  assert.equal(url.searchParams.get("X-Amz-Expires"), "60");
  assert.equal(response.expiresInSeconds, 60);
});

test("checkPendingStackSets maps statuses and reports UNKNOWN when a lookup fails", async () => {
  const client = {
    send: async (command: DescribeStackSetOperationCommand) => {
      if (command.input.OperationId === "broken") throw new Error("boom");
      return { StackSetOperation: { Status: "RUNNING" } };
    },
  };

  const response = await checkPendingStackSets({
    // eslint-disable-next-line typescript/no-unsafe-type-assertion
    cloudFormationClient: client as unknown as CloudFormationClient,
    operations: [
      { stackSetName: "security-setup", operationId: "ok" },
      { stackSetName: "config-recorder", operationId: "broken" },
    ],
  });

  assert.ok("results" in response);
  assert.deepEqual(
    response.results.map((result) => result.status),
    ["RUNNING", "UNKNOWN"],
  );
});

test("recordDeployedStackSets updates only the StackSet fields and uses the read ETag", async () => {
  const store = createS3Store({ initial: createState() });

  await recordDeployedStackSets({
    s3Client: store.client,
    bucket: "test-bucket",
    stackSets: [{ name: "config-recorder", targets: ["ou-9"] }],
    pendingOperations: [],
  });

  const written = store.read();
  assert.deepEqual(written?.deployedStackSets, [{ name: "config-recorder", targets: ["ou-9"] }]);
  assert.equal(written?.pendingStackSetOperations, undefined, "empty pending list is dropped");
  assert.equal(written?.organization.organizationId, "o-test");
  assert.equal(store.puts[0].ifMatch, '"etag-1"');
});
