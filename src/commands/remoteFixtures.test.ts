import type { Logger } from "../logger.js";
import { noopLogger } from "../logger.js";
import type { RemoteCommandInput } from "./remote.js";

// eslint-disable-next-line typescript/no-unsafe-type-assertion
export function mockClient<T>(sendFn: (...args: Array<unknown>) => unknown = async () => ({})): T {
  // eslint-disable-next-line typescript/no-unsafe-type-assertion
  return { send: sendFn } as unknown as T;
}

export function createCollectingLogger(): Logger & { logs: Array<string> } {
  const logs: Array<string> = [];
  const write = (...args: Array<unknown>): void => {
    logs.push(args.map((arg) => String(arg)).join(" "));
  };
  return {
    log: write,
    info: write,
    warn: write,
    error: write,
    debug: write,
    trace: write,
    logs,
  };
}

export function createBaseInput(overrides?: Partial<RemoteCommandInput>): RemoteCommandInput {
  return {
    subcommand: overrides?.subcommand ?? "plan",
    profile: overrides?.profile ?? undefined,
    region: overrides?.region ?? undefined,
    flags: {
      yes: false,
      refresh: false,
      allowDestructive: false,
      ignoreUnsupported: false,
      redeployStacksets: false,
      ...overrides?.flags,
    },
    logger: overrides?.logger ?? noopLogger,
    overwriteConfirmation: overrides?.overwriteConfirmation ?? (async () => true),
    stsClient: overrides?.stsClient ?? mockClient(),
    s3Client: overrides?.s3Client ?? mockClient(),
    iamClient: overrides?.iamClient ?? mockClient(),
    lambdaClient: overrides?.lambdaClient ?? mockClient(),
    ssoAdminClient: overrides?.ssoAdminClient ?? mockClient(),
    organizationsClient: overrides?.organizationsClient ?? mockClient(),
  };
}

export function createValidContextFile(opts?: { withDeployment?: boolean }) {
  const base: Record<string, unknown> = {
    version: "1",
    generatedAt: "2026-01-01T00:00:00.000Z",
    organization: {
      id: "o-test123",
      managementAccountId: "123456789012",
      rootId: "r-root",
      graveyardOuId: "ou-graveyard",
    },
    identityCenter: {
      instanceArn: "arn:aws:sso:::instance/ssoins-123",
      identityStoreId: "d-123",
    },
  };
  if (opts?.withDeployment) {
    base.deployment = {
      profile: "default",
      region: "us-east-1",
      lambdaArn: "arn:aws:lambda:us-east-1:123456789012:function:beesolve-aws-accounts",
      stateBucketName: "beesolve-aws-accounts-state-123456789012-us-east-1",
      stateCacheTtlSeconds: 300,
      cliVersion: "0.0.0-test",
    };
  }
  return base;
}

export function createMinimalState() {
  return {
    version: "1",
    generatedAt: "2026-01-01T00:00:00.000Z",
    organization: {
      organizationId: "o-test123",
      rootId: "r-root",
      organizationalUnits: [
        { id: "ou-pending", parentId: "r-root", arn: "arn:ou:pending", name: "Pending" },
      ],
      accounts: [
        {
          id: "111111111111",
          arn: "arn:acct:1",
          name: "TestAccount",
          email: "test@example.com",
          state: "ACTIVE",
          parentId: "ou-pending",
          tags: [],
        },
      ],
    },
    identityCenter: {
      instanceArn: "arn:aws:sso:::instance/ssoins-123",
      identityStoreId: "d-123",
      users: [],
      groups: [],
      groupMemberships: [],
      permissionSets: [],
      accountAssignments: [],
      accessRoles: [],
      accessControlAttributes: [],
    },
  };
}

export function createMinimalTypesFile(): string {
  return createTypesFileWithSecurityBaseline();
}

export function createMinimalConfigFile(): string {
  return `import { type AwsConfig } from "./aws.config.types.js";

const awsConfig = {
  organizationalUnits: [
    {
      name: "Pending",
      parentName: null,
      accounts: [
        { name: "TestAccount", email: "test@example.com", tags: [] },
      ],
    },
  ],
  users: [],
  groups: [],
  permissionSets: [],
  assignments: [],
  accessControlAttributes: [],
  delegatedAdministrators: [],
  policies: {
    serviceControlPolicies: [],
    resourceControlPolicies: [],
    tagPolicies: [],
    aiServicesOptOutPolicies: [],
    backupPolicies: [],
  },
} satisfies AwsConfig;
export default awsConfig;
`;
}

export function createConfigWithExtraOu(): string {
  return `import { type AwsConfig } from "./aws.config.types.js";

const awsConfig = {
  organizationalUnits: [
    {
      name: "Pending",
      parentName: null,
      accounts: [
        { name: "TestAccount", email: "test@example.com", tags: [] },
      ],
    },
    {
      name: "Engineering",
      parentName: null,
      accounts: [],
    },
  ],
  users: [],
  groups: [],
  permissionSets: [],
  assignments: [],
  accessControlAttributes: [],
  delegatedAdministrators: [],
  policies: {
    serviceControlPolicies: [],
    resourceControlPolicies: [],
    tagPolicies: [],
    aiServicesOptOutPolicies: [],
    backupPolicies: [],
  },
} satisfies AwsConfig;
export default awsConfig;
`;
}

export function createTypesFileWithSecurityBaseline(): string {
  return `import * as v from "valibot";

export const awsConfigSchema = v.strictObject({
  organizationalUnits: v.array(
    v.strictObject({
      name: v.string(),
      parentName: v.nullable(v.string()),
      accounts: v.array(
        v.strictObject({
          name: v.string(),
          email: v.string(),
          tags: v.array(v.strictObject({ key: v.string(), value: v.string() })),
        }),
      ),
    }),
  ),
  users: v.array(
    v.strictObject({
      userName: v.string(),
      displayName: v.string(),
      email: v.string(),
    }),
  ),
  groups: v.array(
    v.strictObject({
      displayName: v.string(),
      description: v.optional(v.string()),
      members: v.array(v.string()),
    }),
  ),
  permissionSets: v.array(
    v.strictObject({
      name: v.string(),
      description: v.string(),
      inlinePolicy: v.optional(v.any()),
      awsManagedPolicies: v.array(v.string()),
      customerManagedPolicies: v.array(
        v.strictObject({ name: v.string(), path: v.string() }),
      ),
    }),
  ),
  assignments: v.array(
    v.strictObject({
      permissionSet: v.string(),
      group: v.optional(v.string()),
      user: v.optional(v.string()),
      accounts: v.array(v.string()),
    }),
  ),
  accessControlAttributes: v.array(
    v.strictObject({
      key: v.string(),
      source: v.array(v.string()),
    }),
  ),
  delegatedAdministrators: v.array(
    v.strictObject({
      account: v.string(),
      servicePrincipal: v.string(),
    }),
  ),
  policies: v.strictObject({
    serviceControlPolicies: v.array(v.any()),
    resourceControlPolicies: v.array(v.any()),
    tagPolicies: v.array(v.any()),
    aiServicesOptOutPolicies: v.array(v.any()),
    backupPolicies: v.array(v.any()),
  }),
  securityBaseline: v.optional(
    v.strictObject({
      stackSets: v.array(
        v.strictObject({
          name: v.string(),
          templateKey: v.string(),
          targets: v.array(v.string()),
          parameters: v.array(v.strictObject({ key: v.string(), value: v.string() })),
        }),
      ),
      configDeliveryBucket: v.optional(
        v.strictObject({
          accountName: v.string(),
        }),
      ),
    }),
  ),
});

export type AwsConfig = v.InferOutput<typeof awsConfigSchema>;
`;
}

export function createConfigWithSecurityBaseline(): string {
  return `import { type AwsConfig } from "./aws.config.types.js";

const awsConfig = {
  organizationalUnits: [
    {
      name: "Pending",
      parentName: null,
      accounts: [
        { name: "TestAccount", email: "test@example.com", tags: [] },
        { name: "SecurityAudit", email: "security@example.com", tags: [] },
      ],
    },
  ],
  users: [],
  groups: [],
  permissionSets: [],
  assignments: [],
  accessControlAttributes: [],
  delegatedAdministrators: [
    { account: "SecurityAudit", servicePrincipal: "config.amazonaws.com" },
  ],
  policies: {
    serviceControlPolicies: [],
    resourceControlPolicies: [],
    tagPolicies: [],
    aiServicesOptOutPolicies: [],
    backupPolicies: [],
  },
  securityBaseline: {
    stackSets: [
      {
        name: "SecurityBaseline-SecuritySetup",
        templateKey: "security-setup",
        targets: ["root"],
        parameters: [
          { key: "ManagementAccountId", value: "123456789012" },
          { key: "BucketName", value: "config-delivery-o-test123-us-east-1" },
        ],
      },
      {
        name: "SecurityBaseline-ConfigRecorder",
        templateKey: "config-recorder",
        targets: ["root"],
        parameters: [
          { key: "DeliveryBucketName", value: "config-delivery-o-test123-us-east-1" },
          { key: "AllSupported", value: "true" },
          { key: "IncludeGlobalResourceTypes", value: "true" },
          { key: "DeliveryFrequency", value: "TwentyFour_Hours" },
        ],
      },
    ],
    configDeliveryBucket: {
      accountName: "SecurityAudit",
    },
  },
} satisfies AwsConfig;
export default awsConfig;
`;
}
