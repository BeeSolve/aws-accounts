import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { IAMClient } from "@aws-sdk/client-iam";

import type { AwsConfigModel } from "../awsConfig.js";
import { createTestWorkspace } from "../helpers.test.js";
import type { StateFile } from "../state.js";
import { applyLambdaRolePolicy, syncGraveyardOuIdInContext } from "./remote.js";
import { computeConfigDrift } from "./remoteDrift.js";

describe("syncGraveyardOuIdInContext", () => {
  it("replaces the pending Graveyard OU id with the real one", async () => {
    const result = await runSync({ graveyardOuId: "pending", ouNames: ["Graveyard"] });
    assert.equal(result.organization.graveyardOuId, "ou-Graveyard");
  });

  it("keeps an already resolved Graveyard OU id", async () => {
    const result = await runSync({ graveyardOuId: "ou-existing", ouNames: ["Graveyard"] });
    assert.equal(result.organization.graveyardOuId, "ou-existing");
  });

  it("keeps the placeholder while the Graveyard OU does not exist yet", async () => {
    const result = await runSync({ graveyardOuId: "pending", ouNames: ["Workloads"] });
    assert.equal(result.organization.graveyardOuId, "pending");
  });
});

describe("computeConfigDrift account changes", () => {
  it("reports a tag difference on an existing account as a modification", () => {
    const sections = computeConfigDrift({
      config: configWithAccount({ tags: [{ key: "env", value: "dev" }] }),
      liveConfig: configWithAccount({ tags: [{ key: "env", value: "prod" }] }),
    });
    const modifications = sections.flatMap((section) => section.modifications);
    assert.equal(modifications.length, 1);
    assert.match(modifications[0]?.context ?? "", /account "Workload" differs/);
  });

  it("reports an email difference", () => {
    const sections = computeConfigDrift({
      config: configWithAccount({ email: "a@example.com" }),
      liveConfig: configWithAccount({ email: "b@example.com" }),
    });
    assert.equal(sections.flatMap((section) => section.modifications).length, 1);
  });

  it("reports an added alternate contact", () => {
    const sections = computeConfigDrift({
      config: configWithAccount({}),
      liveConfig: configWithAccount({
        alternateContacts: [
          { contactType: "SECURITY", name: "Sec", email: "sec@example.com", phone: "+1" },
        ],
      }),
    });
    assert.equal(sections.flatMap((section) => section.modifications).length, 1);
  });

  it("ignores tag ordering", () => {
    const sections = computeConfigDrift({
      config: configWithAccount({
        tags: [
          { key: "a", value: "1" },
          { key: "b", value: "2" },
        ],
      }),
      liveConfig: configWithAccount({
        tags: [
          { key: "b", value: "2" },
          { key: "a", value: "1" },
        ],
      }),
    });
    assert.deepEqual(sections, []);
  });
});

describe("applyLambdaRolePolicy", () => {
  it("grants the IAM actions Identity Center needs, scoped to reserved SSO resources", async () => {
    const documents = new Array<string>();
    const iamClient = {
      send: async (command: { input: { PolicyDocument: string } }) => {
        documents.push(command.input.PolicyDocument);
        return {};
      },
    };
    await applyLambdaRolePolicy({
      // eslint-disable-next-line typescript/no-unsafe-type-assertion
      iamClient: iamClient as unknown as IAMClient,
      bucketName: "bucket",
    });

    const policy = JSON.parse(documents[0] ?? "{}");
    const statement = policy.Statement.find((candidate: { Action: unknown }) =>
      Array.isArray(candidate.Action) ? candidate.Action.includes("iam:CreateSAMLProvider") : false,
    );
    assert.ok(statement != null, "statement with iam:CreateSAMLProvider must exist");
    assert.ok(statement.Action.includes("iam:CreateRole"));
    assert.deepEqual(statement.Resource, [
      "arn:aws:iam::*:saml-provider/AWSSSO_*_DO_NOT_DELETE",
      "arn:aws:iam::*:role/aws-reserved/sso.amazonaws.com/*",
    ]);
  });
});

async function runSync(props: {
  graveyardOuId: string;
  ouNames: Array<string>;
}): Promise<{ organization: { graveyardOuId: string } }> {
  const workspace = await createTestWorkspace({ prefix: "context-sync-test-" });
  const originalCwd = process.cwd();
  try {
    const contextPath = join(workspace.workspacePath, "aws.context.json");
    await writeFile(
      contextPath,
      JSON.stringify({
        version: "1",
        generatedAt: "2026-01-01T00:00:00.000Z",
        organization: {
          id: "o-test123",
          managementAccountId: "123456789012",
          rootId: "r-root",
          graveyardOuId: props.graveyardOuId,
        },
        identityCenter: {
          instanceArn: "arn:aws:sso:::instance/ssoins-123",
          identityStoreId: "d-1",
        },
      }),
      "utf8",
    );
    process.chdir(workspace.workspacePath);
    await syncGraveyardOuIdInContext({ state: stateWithOus({ names: props.ouNames }) });
    return JSON.parse(await readFile(contextPath, "utf8"));
  } finally {
    process.chdir(originalCwd);
    await workspace.cleanup();
  }
}

function stateWithOus(props: { names: Array<string> }): StateFile {
  return {
    version: "1",
    generatedAt: "2026-01-01T00:00:00.000Z",
    organization: {
      organizationId: "o-test123",
      rootId: "r-root",
      organizationalUnits: props.names.map((name) => ({
        id: `ou-${name}`,
        parentId: "r-root",
        arn: `arn:ou:${name}`,
        name,
      })),
      accounts: [],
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

function configWithAccount(props: {
  email?: string;
  tags?: Array<{ key: string; value: string }>;
  alternateContacts?: NonNullable<
    AwsConfigModel["organizationalUnits"][number]["accounts"][number]["alternateContacts"]
  >;
}): AwsConfigModel {
  return {
    organizationalUnits: [
      {
        name: "Workloads",
        parentName: null,
        accounts: [
          {
            name: "Workload",
            email: props.email ?? "workload@example.com",
            tags: props.tags ?? [],
            ...(props.alternateContacts != null
              ? { alternateContacts: props.alternateContacts }
              : {}),
          },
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
  };
}
