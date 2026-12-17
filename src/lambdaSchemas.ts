import * as v from "valibot";

import { operationSchema, stackSetNames } from "./operations.js";
import { stateSchema } from "./state.js";

const stackSetNameSchema = v.picklist(stackSetNames);

const scanRequestSchema = v.strictObject({
  action: v.literal("scan"),
});

const getStateUrlRequestSchema = v.strictObject({
  action: v.literal("getStateUrl"),
});

const applyRequestSchema = v.strictObject({
  action: v.literal("apply"),
  operations: v.pipe(v.array(operationSchema), v.minLength(1)),
  allowDestructive: v.boolean(),
  expectedStateEtag: v.optional(v.string()),
});

const getUploadUrlRequestSchema = v.strictObject({
  action: v.literal("getUploadUrl"),
  stackSetName: stackSetNameSchema,
});

const deployStackSetRequestSchema = v.strictObject({
  action: v.literal("deployStackSet"),
  stackSetName: stackSetNameSchema,
  targets: v.array(v.string()),
  parameters: v.array(
    v.strictObject({
      key: v.string(),
      value: v.string(),
    }),
  ),
  regions: v.array(v.string()),
  waitForCompletion: v.optional(v.boolean()),
});

const createConfigDeliveryBucketRequestSchema = v.strictObject({
  action: v.literal("createConfigDeliveryBucket"),
  targetAccountId: v.string(),
  bucketName: v.string(),
  region: v.string(),
});

const recordDeployedStackSetsRequestSchema = v.strictObject({
  action: v.literal("recordDeployedStackSets"),
  stackSets: v.array(
    v.strictObject({
      name: v.string(),
      targets: v.array(v.string()),
    }),
  ),
  pendingOperations: v.optional(
    v.array(
      v.strictObject({
        stackSetName: v.string(),
        operationId: v.string(),
        startedAt: v.string(),
      }),
    ),
  ),
});

const createConfigAggregatorRequestSchema = v.strictObject({
  action: v.literal("createConfigAggregator"),
  targetAccountId: v.string(),
  region: v.string(),
});

const checkPendingStackSetsRequestSchema = v.strictObject({
  action: v.literal("checkPendingStackSets"),
  operations: v.array(
    v.strictObject({
      stackSetName: v.string(),
      operationId: v.string(),
    }),
  ),
});

const createCloudTrailBucketRequestSchema = v.strictObject({
  action: v.literal("createCloudTrailBucket"),
  targetAccountId: v.string(),
  bucketName: v.string(),
  region: v.string(),
  organizationId: v.string(),
});

const createOrgTrailRequestSchema = v.strictObject({
  action: v.literal("createOrgTrail"),
  bucketName: v.string(),
  region: v.string(),
});

const quotaTargetSchema = v.strictObject({
  serviceCode: v.string(),
  quotaCode: v.string(),
  desiredValue: v.number(),
  regions: v.array(v.string()),
});

const getServiceQuotaTemplateRequestSchema = v.strictObject({
  action: v.literal("getServiceQuotaTemplate"),
});

const applyServiceQuotaTemplateRequestSchema = v.strictObject({
  action: v.literal("applyServiceQuotaTemplate"),
  quotas: v.array(quotaTargetSchema),
  removals: v.array(
    v.strictObject({ serviceCode: v.string(), quotaCode: v.string(), region: v.string() }),
  ),
  allowDestructive: v.boolean(),
});

const requestServiceQuotaIncreasesRequestSchema = v.strictObject({
  action: v.literal("requestServiceQuotaIncreases"),
  quotas: v.array(quotaTargetSchema),
  accounts: v.array(v.string()),
  dryRun: v.boolean(),
});

export const lambdaRequestSchema = v.variant("action", [
  scanRequestSchema,
  getStateUrlRequestSchema,
  applyRequestSchema,
  getUploadUrlRequestSchema,
  deployStackSetRequestSchema,
  createConfigDeliveryBucketRequestSchema,
  recordDeployedStackSetsRequestSchema,
  createConfigAggregatorRequestSchema,
  checkPendingStackSetsRequestSchema,
  createCloudTrailBucketRequestSchema,
  createOrgTrailRequestSchema,
  getServiceQuotaTemplateRequestSchema,
  applyServiceQuotaTemplateRequestSchema,
  requestServiceQuotaIncreasesRequestSchema,
]);

export type LambdaRequestPayload = v.InferOutput<typeof lambdaRequestSchema>;

const scanResponseSchema = v.strictObject({
  action: v.literal("scan"),
  success: v.literal(true),
  summary: v.strictObject({
    organizationalUnits: v.number(),
    accounts: v.number(),
    users: v.number(),
    groups: v.number(),
    permissionSets: v.number(),
    accountAssignments: v.number(),
    policies: v.number(),
    policyAttachments: v.number(),
  }),
  state: stateSchema,
});

const getStateUrlResponseSchema = v.strictObject({
  action: v.literal("getStateUrl"),
  success: v.literal(true),
  url: v.string(),
  expiresInSeconds: v.number(),
});

const applySuccessResponseSchema = v.strictObject({
  action: v.literal("apply"),
  success: v.literal(true),
  operationsCompleted: v.number(),
  operationsRemaining: v.optional(v.number()),
  state: stateSchema,
});

const errorResponseSchema = v.strictObject({
  success: v.literal(false),
  error: v.strictObject({
    kind: v.picklist([
      "validation",
      "concurrencyConflict",
      "staleState",
      "operationFailed",
      "internal",
    ]),
    message: v.string(),
    details: v.optional(
      v.strictObject({
        failedOperation: v.optional(v.number()),
        operationsCompleted: v.optional(v.number()),
        partialState: v.optional(stateSchema),
        validationIssues: v.optional(v.array(v.string())),
      }),
    ),
  }),
});

const getUploadUrlResponseSchema = v.strictObject({
  action: v.literal("getUploadUrl"),
  success: v.literal(true),
  url: v.string(),
  expiresInSeconds: v.number(),
});

const deployStackSetResponseSchema = v.strictObject({
  action: v.literal("deployStackSet"),
  success: v.literal(true),
  stackSetId: v.string(),
  operationId: v.string(),
});

const createConfigDeliveryBucketResponseSchema = v.strictObject({
  action: v.literal("createConfigDeliveryBucket"),
  success: v.literal(true),
  bucketName: v.string(),
  created: v.boolean(),
});

const recordDeployedStackSetsResponseSchema = v.strictObject({
  action: v.literal("recordDeployedStackSets"),
  success: v.literal(true),
});

const createConfigAggregatorResponseSchema = v.strictObject({
  action: v.literal("createConfigAggregator"),
  success: v.literal(true),
});

const checkPendingStackSetsResponseSchema = v.strictObject({
  action: v.literal("checkPendingStackSets"),
  success: v.literal(true),
  results: v.array(
    v.strictObject({
      stackSetName: v.string(),
      operationId: v.string(),
      status: v.string(),
    }),
  ),
});

const createCloudTrailBucketResponseSchema = v.strictObject({
  action: v.literal("createCloudTrailBucket"),
  success: v.literal(true),
  bucketName: v.string(),
  created: v.boolean(),
});

const createOrgTrailResponseSchema = v.strictObject({
  action: v.literal("createOrgTrail"),
  success: v.literal(true),
  trailArn: v.string(),
  created: v.boolean(),
});

const getServiceQuotaTemplateResponseSchema = v.strictObject({
  action: v.literal("getServiceQuotaTemplate"),
  success: v.literal(true),
  associated: v.boolean(),
  entries: v.array(
    v.strictObject({
      region: v.string(),
      serviceCode: v.string(),
      quotaCode: v.string(),
      desiredValue: v.number(),
    }),
  ),
});

const applyServiceQuotaTemplateResponseSchema = v.strictObject({
  action: v.literal("applyServiceQuotaTemplate"),
  success: v.literal(true),
});

const requestServiceQuotaIncreasesResponseSchema = v.strictObject({
  action: v.literal("requestServiceQuotaIncreases"),
  success: v.literal(true),
  outcomes: v.array(
    v.strictObject({
      accountId: v.string(),
      accountName: v.string(),
      region: v.string(),
      quotaCode: v.string(),
      currentValue: v.optional(v.number()),
      desiredValue: v.number(),
      outcome: v.picklist(["requested", "wouldRequest", "alreadySufficient", "pending", "failed"]),
      message: v.optional(v.string()),
    }),
  ),
});

export const lambdaResponseSchema = v.union([
  scanResponseSchema,
  getStateUrlResponseSchema,
  applySuccessResponseSchema,
  getUploadUrlResponseSchema,
  deployStackSetResponseSchema,
  createConfigDeliveryBucketResponseSchema,
  recordDeployedStackSetsResponseSchema,
  createConfigAggregatorResponseSchema,
  checkPendingStackSetsResponseSchema,
  createCloudTrailBucketResponseSchema,
  createOrgTrailResponseSchema,
  getServiceQuotaTemplateResponseSchema,
  applyServiceQuotaTemplateResponseSchema,
  requestServiceQuotaIncreasesResponseSchema,
  errorResponseSchema,
]);

export type LambdaResponsePayload = v.InferOutput<typeof lambdaResponseSchema>;
