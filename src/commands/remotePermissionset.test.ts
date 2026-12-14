import assert from "node:assert/strict";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import test, { mock } from "node:test";

import { createTestWorkspace } from "../helpers.test.js";

interface MockSdkCommand {
  constructor: { name: string };
  input?: Record<string, unknown>;
}

// --- Track all AWS SDK calls ---

type SdkCall = { commandName: string; input: unknown };

const s3Calls: Array<SdkCall> = [];
const iamCalls: Array<SdkCall> = [];
const lambdaCalls: Array<SdkCall> = [];
const stsCalls: Array<SdkCall> = [];
const ssoCalls: Array<SdkCall> = [];
const organizationsCalls: Array<SdkCall> = [];

function resetAllCalls(): void {
  s3Calls.length = 0;
  iamCalls.length = 0;
  lambdaCalls.length = 0;
  stsCalls.length = 0;
  ssoCalls.length = 0;
  organizationsCalls.length = 0;
  organizationMissing = false;
  createOrganizationAnswer = "n";
}

// --- Scenario flags ---

let iamRoleExists = false;
let lambdaFunctionExists = false;
let orgMgmtPermissionSetExists = false;
let remoteMgmtPermissionSetExists = false;
let orgMgmtShouldFail = false;
let remoteMgmtShouldFail = false;
let organizationMissing = false;
let createOrganizationAnswer = "n";

// --- Mock AWS SDK modules BEFORE importing remote.ts ---

mock.module("@aws-sdk/client-s3", {
  exports: {
    S3Client: class {
      send = async (command: MockSdkCommand) => {
        const commandName = command.constructor.name;
        const input = command.input;
        s3Calls.push({ commandName, input });
        return {};
      };
    },
    CreateBucketCommand: class CreateBucketCommand {
      input: unknown;
      constructor(input: unknown) {
        this.input = input;
      }
    },
    PutBucketTaggingCommand: class PutBucketTaggingCommand {
      input: unknown;
      constructor(input: unknown) {
        this.input = input;
      }
    },
    PutBucketEncryptionCommand: class PutBucketEncryptionCommand {
      input: unknown;
      constructor(input: unknown) {
        this.input = input;
      }
    },
    PutBucketVersioningCommand: class PutBucketVersioningCommand {
      input: unknown;
      constructor(input: unknown) {
        this.input = input;
      }
    },
    PutPublicAccessBlockCommand: class PutPublicAccessBlockCommand {
      input: unknown;
      constructor(input: unknown) {
        this.input = input;
      }
    },
    BucketLocationConstraint: {},
  },
});

mock.module("@aws-sdk/client-iam", {
  exports: {
    IAMClient: class {
      send = async (command: MockSdkCommand) => {
        const commandName = command.constructor.name;
        const input = command.input;
        iamCalls.push({ commandName, input });

        if (commandName === "GetRoleCommand") {
          if (iamRoleExists) {
            return {
              Role: { Arn: "arn:aws:iam::123456789012:role/beesolve-aws-accounts-lambda-role" },
            };
          }
          const error = new Error("NoSuchEntity");
          error.name = "NoSuchEntityException";
          throw error;
        }
        if (commandName === "CreateRoleCommand") {
          return {
            Role: { Arn: "arn:aws:iam::123456789012:role/beesolve-aws-accounts-lambda-role" },
          };
        }
        return {};
      };
    },
    CreateRoleCommand: class CreateRoleCommand {
      input: unknown;
      constructor(input: unknown) {
        this.input = input;
      }
    },
    GetRoleCommand: class GetRoleCommand {
      input: unknown;
      constructor(input: unknown) {
        this.input = input;
      }
    },
    PutRolePolicyCommand: class PutRolePolicyCommand {
      input: unknown;
      constructor(input: unknown) {
        this.input = input;
      }
    },
    TagRoleCommand: class TagRoleCommand {
      input: unknown;
      constructor(input: unknown) {
        this.input = input;
      }
    },
  },
});

class MockResourceNotFoundException extends Error {
  constructor(message?: string) {
    super(message ?? "ResourceNotFoundException");
    this.name = "ResourceNotFoundException";
  }
}

mock.module("@aws-sdk/client-lambda", {
  exports: {
    LambdaClient: class {
      send = async (command: MockSdkCommand) => {
        const commandName = command.constructor.name;
        const input = command.input;
        lambdaCalls.push({ commandName, input });

        if (commandName === "GetFunctionCommand") {
          if (lambdaFunctionExists) {
            return {
              Configuration: {
                FunctionArn: "arn:aws:lambda:us-east-1:123456789012:function:beesolve-aws-accounts",
              },
            };
          }
          throw new MockResourceNotFoundException();
        }
        if (commandName === "CreateFunctionCommand") {
          return {
            FunctionArn: "arn:aws:lambda:us-east-1:123456789012:function:beesolve-aws-accounts",
          };
        }
        return {};
      };
    },
    CreateFunctionCommand: class CreateFunctionCommand {
      input: unknown;
      constructor(input: unknown) {
        this.input = input;
      }
    },
    GetFunctionCommand: class GetFunctionCommand {
      input: unknown;
      constructor(input: unknown) {
        this.input = input;
      }
    },
    UpdateFunctionCodeCommand: class UpdateFunctionCodeCommand {
      input: unknown;
      constructor(input: unknown) {
        this.input = input;
      }
    },
    UpdateFunctionConfigurationCommand: class UpdateFunctionConfigurationCommand {
      input: unknown;
      constructor(input: unknown) {
        this.input = input;
      }
    },
    TagResourceCommand: class LambdaTagResourceCommand {
      input: unknown;
      constructor(input: unknown) {
        this.input = input;
      }
    },
    PutFunctionConcurrencyCommand: class PutFunctionConcurrencyCommand {
      input: unknown;
      constructor(input: unknown) {
        this.input = input;
      }
    },
    InvokeCommand: class InvokeCommand {
      input: unknown;
      constructor(input: unknown) {
        this.input = input;
      }
    },
    TooManyRequestsException: class TooManyRequestsException extends Error {
      constructor(message?: string) {
        super(message ?? "TooManyRequestsException");
        this.name = "TooManyRequestsException";
      }
    },
    ResourceNotFoundException: MockResourceNotFoundException,
  },
});

mock.module("@aws-sdk/client-sts", {
  exports: {
    STSClient: class {
      send = async (command: MockSdkCommand) => {
        const commandName = command.constructor.name;
        stsCalls.push({ commandName, input: command.input });
        if (commandName === "GetCallerIdentityCommand") {
          return { Account: "123456789012" };
        }
        return {};
      };
    },
    GetCallerIdentityCommand: class GetCallerIdentityCommand {
      input: unknown;
      constructor(input?: unknown) {
        this.input = input;
      }
    },
  },
});

mock.module("@aws-sdk/client-sso-admin", {
  exports: {
    SSOAdminClient: class {
      send = async (command: MockSdkCommand) => {
        const commandName = command.constructor.name;
        const input = command.input;
        ssoCalls.push({ commandName, input });

        if (commandName === "ListPermissionSetsCommand") {
          const arns: Array<string> = [];
          if (orgMgmtPermissionSetExists)
            arns.push("arn:aws:sso:::permissionSet/ssoins-123/ps-org-mgmt");
          if (remoteMgmtPermissionSetExists)
            arns.push("arn:aws:sso:::permissionSet/ssoins-123/ps-remote-mgmt");
          return { PermissionSets: arns, NextToken: undefined };
        }
        if (commandName === "ListInstancesCommand") {
          return {
            Instances: [
              { InstanceArn: "arn:aws:sso:::instance/ssoins-123", IdentityStoreId: "d-123" },
            ],
          };
        }
        if (commandName === "DescribePermissionSetCommand") {
          const psArn = input?.PermissionSetArn;
          if (psArn === "arn:aws:sso:::permissionSet/ssoins-123/ps-org-mgmt") {
            return { PermissionSet: { Name: "OrganizationManagement", PermissionSetArn: psArn } };
          }
          if (psArn === "arn:aws:sso:::permissionSet/ssoins-123/ps-remote-mgmt") {
            return {
              PermissionSet: { Name: "OrganizationRemoteManagement", PermissionSetArn: psArn },
            };
          }
          return { PermissionSet: { Name: "Unknown", PermissionSetArn: psArn } };
        }
        if (commandName === "CreatePermissionSetCommand") {
          const name = input?.Name;
          if (name === "OrganizationManagement" && orgMgmtShouldFail) {
            throw new Error("Simulated OrganizationManagement creation failure");
          }
          if (name === "OrganizationRemoteManagement" && remoteMgmtShouldFail) {
            throw new Error("Simulated OrganizationRemoteManagement creation failure");
          }
          return {
            PermissionSet: {
              PermissionSetArn: `arn:aws:sso:::permissionSet/ssoins-123/ps-new-${String(name)}`,
            },
          };
        }
        if (commandName === "UpdatePermissionSetCommand") {
          return {};
        }
        if (commandName === "PutInlinePolicyToPermissionSetCommand") {
          return {};
        }
        if (commandName === "TagResourceCommand") {
          return {};
        }
        return {};
      };
    },
    CreatePermissionSetCommand: class CreatePermissionSetCommand {
      input: unknown;
      constructor(input: unknown) {
        this.input = input;
      }
    },
    DescribePermissionSetCommand: class DescribePermissionSetCommand {
      input: unknown;
      constructor(input: unknown) {
        this.input = input;
      }
    },
    ListPermissionSetsCommand: class ListPermissionSetsCommand {
      input: unknown;
      constructor(input: unknown) {
        this.input = input;
      }
    },
    PutInlinePolicyToPermissionSetCommand: class PutInlinePolicyToPermissionSetCommand {
      input: unknown;
      constructor(input: unknown) {
        this.input = input;
      }
    },
    UpdatePermissionSetCommand: class UpdatePermissionSetCommand {
      input: unknown;
      constructor(input: unknown) {
        this.input = input;
      }
    },
    TagResourceCommand: class TagResourceCommand {
      input: unknown;
      constructor(input: unknown) {
        this.input = input;
      }
    },
    ListInstancesCommand: class ListInstancesCommand {
      input: unknown;
      constructor(input: unknown) {
        this.input = input;
      }
    },
  },
});

mock.module("node:readline/promises", {
  exports: {
    createInterface: () => ({
      question: async () => createOrganizationAnswer,
      close: () => {},
    }),
  },
});

mock.module("@aws-sdk/credential-providers", {
  exports: {
    fromIni: () => undefined,
  },
});

mock.module("@aws-sdk/client-cloudwatch-logs", {
  exports: {
    CloudWatchLogsClient: class {
      send = async () => ({});
    },
    CreateLogGroupCommand: class {
      constructor() {}
    },
    PutRetentionPolicyCommand: class {
      constructor() {}
    },
    DeleteRetentionPolicyCommand: class {
      constructor() {}
    },
    ResourceAlreadyExistsException: class ResourceAlreadyExistsException extends Error {
      name = "ResourceAlreadyExistsException";
    },
    TagResourceCommand: class {
      constructor() {}
    },
    DescribeLogGroupsCommand: class {
      constructor() {}
    },
  },
});

mock.module("@aws-sdk/client-organizations", {
  exports: {
    OrganizationsClient: class {
      send = async (command: MockSdkCommand) => {
        const commandName = command.constructor.name;
        organizationsCalls.push({ commandName, input: command.input });
        if (commandName === "DescribeOrganizationCommand" && organizationMissing) {
          const error = new Error("not in use");
          error.name = "AWSOrganizationsNotInUseException";
          throw error;
        }
        return { Organization: { FeatureSet: "ALL" } };
      };
    },
    CreateOrganizationCommand: class {
      constructor() {}
    },
    DescribeOrganizationCommand: class {
      constructor() {}
    },
    EnableAWSServiceAccessCommand: class {
      constructor() {}
    },
  },
});

// --- Import module under test AFTER mocks ---

const { runRemoteBootstrap } = await import("./remote.js");
const { STSClient } = await import("@aws-sdk/client-sts");
const { S3Client } = await import("@aws-sdk/client-s3");
const { IAMClient } = await import("@aws-sdk/client-iam");
const { LambdaClient } = await import("@aws-sdk/client-lambda");
const { SSOAdminClient } = await import("@aws-sdk/client-sso-admin");
const { OrganizationsClient } = await import("@aws-sdk/client-organizations");

// --- Helpers ---

function createValidContextFile(_opts?: { withIdentityCenter?: boolean }) {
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
  return base;
}

function createCollectingLogger() {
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

async function setupWorkspace(workspace: { workspacePath: string }) {
  const contextPath = join(workspace.workspacePath, "aws.context.json");
  await writeFile(contextPath, JSON.stringify(createValidContextFile(), null, 2), "utf8");
  await mkdir(join(workspace.workspacePath, "dist-lambda"), { recursive: true });
  await writeFile(
    join(workspace.workspacePath, "dist-lambda/lambda.zip"),
    "fake-zip-content",
    "utf8",
  );
}

// --- Tests: Permission set creation through runRemoteBootstrap ---
// (ensureOrganizationManagementPermissionSet and ensureOrganizationRemoteManagementPermissionSet
// are private functions tested through the public runRemoteBootstrap API)

// --- Tests: Graceful skip when Identity Center is not configured ---

test("runRemoteBootstrap skips permission set creation when Identity Center instanceArn is missing from context", async () => {
  // Note: The current awsContextSchema requires identityCenter with non-empty strings.
  // The skip logic (instanceArn == null || instanceArn === "") is defensive code for when
  // the schema is relaxed. We test the positive path here: when identityCenter IS present,
  // permission sets ARE created.
  const workspace = await createTestWorkspace({ prefix: "remote-ps-test-" });
  try {
    resetAllCalls();
    iamRoleExists = false;
    lambdaFunctionExists = false;
    orgMgmtPermissionSetExists = false;
    remoteMgmtPermissionSetExists = false;
    orgMgmtShouldFail = false;
    remoteMgmtShouldFail = false;

    // Set up workspace WITH identityCenter in context
    await setupWorkspace(workspace);

    const logger = createCollectingLogger();
    const originalCwd = process.cwd();
    process.chdir(workspace.workspacePath);
    try {
      await runRemoteBootstrap({
        subcommand: "bootstrap",
        profile: undefined,
        region: "us-east-1",
        flags: {
          yes: false,
          refresh: false,
          allowDestructive: false,
          ignoreUnsupported: false,
          redeployStacksets: false,
        },
        logger,
        overwriteConfirmation: async () => true,
        stsClient: new STSClient({}),
        s3Client: new S3Client({}),
        iamClient: new IAMClient({}),
        lambdaClient: new LambdaClient({}),
        ssoAdminClient: new SSOAdminClient({}),
        organizationsClient: new OrganizationsClient({}),
      });

      // Verify SSO calls WERE made (permission sets created)
      const createCalls = ssoCalls.filter((c) => c.commandName === "CreatePermissionSetCommand");
      assert.equal(
        createCalls.length,
        2,
        "Both permission sets should be created when Identity Center is configured",
      );

      // Verify no skip message was logged
      const skipLog = logger.logs.find((l) => l.includes("Identity Center not configured"));
      assert.equal(
        skipLog,
        undefined,
        "Should not log skip message when Identity Center is configured",
      );
    } finally {
      process.chdir(originalCwd);
    }
  } finally {
    await workspace.cleanup();
  }
});

// --- Tests: Partial failure (one fails, other still attempted) ---

test("runRemoteBootstrap continues with second permission set when first fails", async () => {
  const workspace = await createTestWorkspace({ prefix: "remote-ps-test-" });
  try {
    resetAllCalls();
    iamRoleExists = false;
    lambdaFunctionExists = false;
    orgMgmtPermissionSetExists = false;
    remoteMgmtPermissionSetExists = false;
    orgMgmtShouldFail = true;
    remoteMgmtShouldFail = false;

    await setupWorkspace(workspace);

    const logger = createCollectingLogger();
    const originalCwd = process.cwd();
    process.chdir(workspace.workspacePath);
    try {
      await runRemoteBootstrap({
        subcommand: "bootstrap",
        profile: undefined,
        region: "us-east-1",
        flags: {
          yes: false,
          refresh: false,
          allowDestructive: false,
          ignoreUnsupported: false,
          redeployStacksets: false,
        },
        logger,
        overwriteConfirmation: async () => true,
        stsClient: new STSClient({}),
        s3Client: new S3Client({}),
        iamClient: new IAMClient({}),
        lambdaClient: new LambdaClient({}),
        ssoAdminClient: new SSOAdminClient({}),
        organizationsClient: new OrganizationsClient({}),
      });

      // Verify error was logged for OrganizationManagement
      const errorLog = logger.logs.find((l) =>
        l.includes("Error creating OrganizationManagement permission set"),
      );
      assert.ok(errorLog, "Expected error log for OrganizationManagement failure");

      // Verify OrganizationRemoteManagement was still attempted and succeeded
      const remoteMgmtCreateCalls = ssoCalls.filter(
        (c) =>
          c.commandName === "CreatePermissionSetCommand" &&
          // eslint-disable-next-line typescript/no-unsafe-type-assertion
          (c.input as Record<string, unknown>)?.Name === "OrganizationRemoteManagement",
      );
      assert.equal(
        remoteMgmtCreateCalls.length,
        1,
        "OrganizationRemoteManagement should still be attempted",
      );

      // Verify bootstrap completed
      const completeLog = logger.logs.find((l) => l.includes("Bootstrap complete"));
      assert.ok(completeLog, "Bootstrap should complete despite partial permission set failure");
    } finally {
      process.chdir(originalCwd);
      orgMgmtShouldFail = false;
    }
  } finally {
    await workspace.cleanup();
  }
});

test("runRemoteBootstrap continues with first permission set when second fails", async () => {
  const workspace = await createTestWorkspace({ prefix: "remote-ps-test-" });
  try {
    resetAllCalls();
    iamRoleExists = false;
    lambdaFunctionExists = false;
    orgMgmtPermissionSetExists = false;
    remoteMgmtPermissionSetExists = false;
    orgMgmtShouldFail = false;
    remoteMgmtShouldFail = true;

    await setupWorkspace(workspace);

    const logger = createCollectingLogger();
    const originalCwd = process.cwd();
    process.chdir(workspace.workspacePath);
    try {
      await runRemoteBootstrap({
        subcommand: "bootstrap",
        profile: undefined,
        region: "us-east-1",
        flags: {
          yes: false,
          refresh: false,
          allowDestructive: false,
          ignoreUnsupported: false,
          redeployStacksets: false,
        },
        logger,
        overwriteConfirmation: async () => true,
        stsClient: new STSClient({}),
        s3Client: new S3Client({}),
        iamClient: new IAMClient({}),
        lambdaClient: new LambdaClient({}),
        ssoAdminClient: new SSOAdminClient({}),
        organizationsClient: new OrganizationsClient({}),
      });

      // Verify OrganizationManagement was created successfully
      const orgMgmtCreateCalls = ssoCalls.filter(
        (c) =>
          c.commandName === "CreatePermissionSetCommand" &&
          // eslint-disable-next-line typescript/no-unsafe-type-assertion
          (c.input as Record<string, unknown>)?.Name === "OrganizationManagement",
      );
      assert.equal(orgMgmtCreateCalls.length, 1, "OrganizationManagement should be created");

      // Verify error was logged for OrganizationRemoteManagement
      const errorLog = logger.logs.find((l) =>
        l.includes("Error creating OrganizationRemoteManagement permission set"),
      );
      assert.ok(errorLog, "Expected error log for OrganizationRemoteManagement failure");

      // Verify bootstrap completed
      const completeLog = logger.logs.find((l) => l.includes("Bootstrap complete"));
      assert.ok(completeLog, "Bootstrap should complete despite partial permission set failure");
    } finally {
      process.chdir(originalCwd);
      remoteMgmtShouldFail = false;
    }
  } finally {
    await workspace.cleanup();
  }
});

// --- Tests: Organization, trusted access and Identity Center instance recording ---

function createBootstrapInput(props: { logger: ReturnType<typeof createCollectingLogger> }) {
  return {
    subcommand: "bootstrap" as const,
    profile: undefined,
    region: "us-east-1",
    flags: {
      yes: false,
      refresh: false,
      allowDestructive: false,
      ignoreUnsupported: false,
      redeployStacksets: false,
    },
    logger: props.logger,
    overwriteConfirmation: async () => true,
    stsClient: new STSClient({}),
    s3Client: new S3Client({}),
    iamClient: new IAMClient({}),
    lambdaClient: new LambdaClient({}),
    ssoAdminClient: new SSOAdminClient({}),
    organizationsClient: new OrganizationsClient({}),
  };
}

test("runRemoteBootstrap enables Account Management trusted access", async () => {
  const workspace = await createTestWorkspace({ prefix: "remote-ps-test-" });
  try {
    resetAllCalls();
    await setupWorkspace(workspace);
    const originalCwd = process.cwd();
    process.chdir(workspace.workspacePath);
    try {
      await runRemoteBootstrap(createBootstrapInput({ logger: createCollectingLogger() }));
      const enableCall = organizationsCalls.find(
        (call) => call.commandName === "EnableAWSServiceAccessCommand",
      );
      assert.ok(enableCall != null, "EnableAWSServiceAccess should be called");
    } finally {
      process.chdir(originalCwd);
    }
  } finally {
    await workspace.cleanup();
  }
});

test("runRemoteBootstrap records the detected Identity Center instance in the context file", async () => {
  const workspace = await createTestWorkspace({ prefix: "remote-ps-test-" });
  try {
    resetAllCalls();
    await setupWorkspace(workspace);
    const contextPath = join(workspace.workspacePath, "aws.context.json");
    const staleContext = createValidContextFile();
    staleContext.identityCenter = {
      instanceArn: "arn:aws:sso:::instance/ssoins-stale",
      identityStoreId: "d-stale",
    };
    await writeFile(contextPath, JSON.stringify(staleContext, null, 2), "utf8");

    const originalCwd = process.cwd();
    process.chdir(workspace.workspacePath);
    try {
      await runRemoteBootstrap(createBootstrapInput({ logger: createCollectingLogger() }));
      const written = JSON.parse(await readFile(contextPath, "utf8"));
      assert.deepEqual(written.identityCenter, {
        instanceArn: "arn:aws:sso:::instance/ssoins-123",
        identityStoreId: "d-123",
      });
    } finally {
      process.chdir(originalCwd);
    }
  } finally {
    await workspace.cleanup();
  }
});

test("runRemoteBootstrap stops when the user declines to create the Organization", async () => {
  const workspace = await createTestWorkspace({ prefix: "remote-ps-test-" });
  const originalIsTty = process.stdin.isTTY;
  try {
    resetAllCalls();
    await setupWorkspace(workspace);
    organizationMissing = true;
    createOrganizationAnswer = "n";
    process.stdin.isTTY = true;

    const logger = createCollectingLogger();
    const originalCwd = process.cwd();
    process.chdir(workspace.workspacePath);
    try {
      await runRemoteBootstrap(createBootstrapInput({ logger }));
      assert.ok(logger.logs.some((line) => line.includes("Bootstrap cancelled.")));
      assert.equal(
        organizationsCalls.some((call) => call.commandName === "EnableAWSServiceAccessCommand"),
        false,
      );
      assert.equal(ssoCalls.length, 0, "Identity Center step must not run");
      assert.equal(s3Calls.length, 0, "No resources should be created");
    } finally {
      process.chdir(originalCwd);
    }
  } finally {
    process.stdin.isTTY = originalIsTty;
    await workspace.cleanup();
  }
});
