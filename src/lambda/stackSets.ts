import {
  type CloudFormationClient,
  CreateStackInstancesCommand,
  CreateStackSetCommand,
  DescribeStackSetCommand,
  DescribeStackSetOperationCommand,
  UpdateStackSetCommand,
} from "@aws-sdk/client-cloudformation";
import { GetObjectCommand, PutObjectCommand, type S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

import { delay, getErrorName } from "../helpers.js";
import type { LambdaResponsePayload } from "../lambdaSchemas.js";
import { readStateFromS3, writeStateToS3 } from "./state.js";

type LambdaResponse = LambdaResponsePayload;

const uploadUrlExpirySeconds = 60;

export async function getUploadUrl(props: {
  s3Client: S3Client;
  bucket: string;
  stackSetName: string;
}): Promise<LambdaResponse> {
  const command = new PutObjectCommand({
    Bucket: props.bucket,
    Key: toTemplateS3Key(props.stackSetName),
  });
  const url = await getSignedUrl(props.s3Client, command, {
    expiresIn: uploadUrlExpirySeconds,
  });
  return {
    action: "getUploadUrl" as const,
    success: true,
    url,
    expiresInSeconds: uploadUrlExpirySeconds,
  };
}

export async function deployStackSet(props: {
  s3Client: S3Client;
  cloudFormationClient: CloudFormationClient;
  bucket: string;
  stackSetName: string;
  targets: Array<string>;
  parameters: Array<{ key: string; value: string }>;
  regions: Array<string>;
  waitForCompletion: boolean;
  managedByTag: {
    Key: string;
    Value: string;
  };
}): Promise<LambdaResponse> {
  const templateObj = await props.s3Client.send(
    new GetObjectCommand({ Bucket: props.bucket, Key: toTemplateS3Key(props.stackSetName) }),
  );
  const templateBody = await templateObj.Body?.transformToString();
  if (templateBody == null) {
    throw new Error(`Template not found in S3 for stack set "${props.stackSetName}".`);
  }

  const cfnParams = props.parameters.map(({ key, value }) => ({
    ParameterKey: key,
    ParameterValue: value,
  }));

  const { stackSetId, operationId } = await deployOrUpdateStackSet({
    cloudFormationClient: props.cloudFormationClient,
    stackSetName: props.stackSetName,
    templateBody,
    cfnParams,
    targets: props.targets,
    regions: props.regions,
    managedByTag: props.managedByTag,
  });

  if (props.waitForCompletion) {
    await waitForStackSetOperation({
      cloudFormationClient: props.cloudFormationClient,
      stackSetName: props.stackSetName,
      operationId,
    });
  }

  return {
    action: "deployStackSet" as const,
    success: true,
    stackSetId,
    operationId,
  };
}

type DeployOrUpdateResult = { stackSetId: string; operationId: string };

const operationPollIntervalMs = 5000;
const operationPollAttempts = 240;

async function deployOrUpdateStackSet(props: {
  cloudFormationClient: CloudFormationClient;
  stackSetName: string;
  templateBody: string;
  cfnParams: Array<{ ParameterKey: string; ParameterValue: string }>;
  targets: Array<string>;
  regions: Array<string>;
  managedByTag: { Key: string; Value: string };
}): Promise<DeployOrUpdateResult> {
  let existing: { organizationalUnitIds: Array<string>; regions: Array<string> };
  try {
    const described = await props.cloudFormationClient.send(
      new DescribeStackSetCommand({ StackSetName: props.stackSetName }),
    );
    existing = {
      organizationalUnitIds: described.StackSet?.OrganizationalUnitIds ?? [],
      regions: described.StackSet?.Regions ?? [],
    };
  } catch (error: unknown) {
    if (getErrorName(error) === "StackSetNotFoundException") {
      return createNewStackSet(props);
    }
    throw error;
  }
  return updateExistingStackSet({ ...props, existing });
}

async function createNewStackSet(props: {
  cloudFormationClient: CloudFormationClient;
  stackSetName: string;
  templateBody: string;
  cfnParams: Array<{ ParameterKey: string; ParameterValue: string }>;
  targets: Array<string>;
  regions: Array<string>;
  managedByTag: { Key: string; Value: string };
}): Promise<DeployOrUpdateResult> {
  const createResult = await props.cloudFormationClient.send(
    new CreateStackSetCommand({
      StackSetName: props.stackSetName,
      TemplateBody: props.templateBody,
      Parameters: props.cfnParams,
      PermissionModel: "SERVICE_MANAGED",
      AutoDeployment: { Enabled: true, RetainStacksOnAccountRemoval: false },
      Capabilities: ["CAPABILITY_IAM", "CAPABILITY_NAMED_IAM"],
      Tags: [props.managedByTag],
    }),
  );
  const stackSetId = createResult.StackSetId ?? props.stackSetName;
  const instanceResult = await props.cloudFormationClient.send(
    new CreateStackInstancesCommand({
      StackSetName: props.stackSetName,
      Regions: props.regions,
      DeploymentTargets: { OrganizationalUnitIds: props.targets },
    }),
  );
  const operationId = instanceResult.OperationId ?? "create-in-progress";
  return { stackSetId, operationId };
}

/**
 * Updates the template and parameters of every existing instance, then adds instances for
 * target OUs and regions that have none yet. A StackSet runs one operation at a time, so an
 * instance creation waits until the update has finished.
 */
async function updateExistingStackSet(props: {
  cloudFormationClient: CloudFormationClient;
  stackSetName: string;
  templateBody: string;
  cfnParams: Array<{ ParameterKey: string; ParameterValue: string }>;
  targets: Array<string>;
  regions: Array<string>;
  existing: { organizationalUnitIds: Array<string>; regions: Array<string> };
}): Promise<DeployOrUpdateResult> {
  let operationId: string;
  try {
    const updateResult = await props.cloudFormationClient.send(
      new UpdateStackSetCommand({
        StackSetName: props.stackSetName,
        TemplateBody: props.templateBody,
        Parameters: props.cfnParams,
        Capabilities: ["CAPABILITY_IAM", "CAPABILITY_NAMED_IAM"],
      }),
    );
    operationId = updateResult.OperationId ?? "update-in-progress";
  } catch (error: unknown) {
    if (getErrorName(error) === "OperationInProgressException") {
      throw new Error(
        `Another operation on StackSet "${props.stackSetName}" is still running. Wait until it finishes, then run apply again.`,
      );
    }
    throw error;
  }

  const newTargets = props.targets.filter(
    (target) => !props.existing.organizationalUnitIds.includes(target),
  );
  const newRegions = props.regions.filter((region) => !props.existing.regions.includes(region));
  const instanceCreations = [
    ...(newTargets.length > 0 ? [{ targets: newTargets, regions: props.regions }] : []),
    ...(newRegions.length > 0
      ? [
          {
            targets: props.targets.filter((target) => !newTargets.includes(target)),
            regions: newRegions,
          },
        ]
      : []),
  ].filter((creation) => creation.targets.length > 0);

  for (const creation of instanceCreations) {
    await waitForStackSetOperation({
      cloudFormationClient: props.cloudFormationClient,
      stackSetName: props.stackSetName,
      operationId,
    });
    const instanceResult = await props.cloudFormationClient.send(
      new CreateStackInstancesCommand({
        StackSetName: props.stackSetName,
        Regions: creation.regions,
        DeploymentTargets: { OrganizationalUnitIds: creation.targets },
      }),
    );
    operationId = instanceResult.OperationId ?? "create-in-progress";
  }
  return { stackSetId: props.stackSetName, operationId };
}

async function waitForStackSetOperation(props: {
  cloudFormationClient: CloudFormationClient;
  stackSetName: string;
  operationId: string;
}): Promise<void> {
  for (let attempt = 0; attempt < operationPollAttempts; attempt++) {
    const operation = await props.cloudFormationClient.send(
      new DescribeStackSetOperationCommand({
        StackSetName: props.stackSetName,
        OperationId: props.operationId,
      }),
    );
    const status = operation.StackSetOperation?.Status;
    if (status === "SUCCEEDED") return;
    if (status === "FAILED" || status === "STOPPED") {
      throw new Error(`StackSet operation ${props.operationId} ${status}`);
    }
    await delay(operationPollIntervalMs);
  }
  throw new Error(
    `StackSet operation ${props.operationId} on "${props.stackSetName}" did not finish in time. Wait until it finishes, then run apply again.`,
  );
}

export async function checkPendingStackSets(props: {
  cloudFormationClient: CloudFormationClient;
  operations: Array<{ stackSetName: string; operationId: string }>;
}): Promise<LambdaResponse> {
  const results = await Promise.all(
    props.operations.map(async (op) => {
      try {
        const result = await props.cloudFormationClient.send(
          new DescribeStackSetOperationCommand({
            StackSetName: op.stackSetName,
            OperationId: op.operationId,
          }),
        );
        return {
          stackSetName: op.stackSetName,
          operationId: op.operationId,
          status: result.StackSetOperation?.Status ?? "UNKNOWN",
        };
      } catch {
        return { stackSetName: op.stackSetName, operationId: op.operationId, status: "UNKNOWN" };
      }
    }),
  );
  return { action: "checkPendingStackSets" as const, success: true, results };
}

export async function recordDeployedStackSets(props: {
  s3Client: S3Client;
  bucket: string;
  stackSets: Array<{ name: string; targets: Array<string> }>;
  pendingOperations?: Array<{ stackSetName: string; operationId: string; startedAt: string }>;
}): Promise<LambdaResponse> {
  const { state, etag } = await readStateFromS3({ bucket: props.bucket, s3Client: props.s3Client });

  await writeStateToS3({
    bucket: props.bucket,
    state: {
      ...state,
      deployedStackSets: props.stackSets,
      pendingStackSetOperations: props.pendingOperations?.length
        ? props.pendingOperations
        : undefined,
    },
    s3Client: props.s3Client,
    ifMatch: etag,
  });

  return { action: "recordDeployedStackSets" as const, success: true };
}

function toTemplateS3Key(stackSetName: string): string {
  return `stackset-templates/${stackSetName}.yaml`;
}
