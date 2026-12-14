import assert from "node:assert/strict";
import test from "node:test";

import type { AccountClient } from "@aws-sdk/client-account";
import type { IdentitystoreClient } from "@aws-sdk/client-identitystore";
import type { OrganizationsClient } from "@aws-sdk/client-organizations";
import type { SSOAdminClient } from "@aws-sdk/client-sso-admin";

import { scanIdentityCenter, scanOrganization } from "./scanLogic.js";

type SdkCommand = { constructor: { name: string }; input: Record<string, unknown> };
type Handler = (command: SdkCommand) => unknown;

function namedError(name: string): Error {
  return Object.assign(new Error(name), { name });
}

function createTrackedClient(handler: Handler): {
  send: (command: SdkCommand) => Promise<unknown>;
  stats: { inFlight: number; maxInFlight: number };
} {
  const stats = { inFlight: 0, maxInFlight: 0 };
  return {
    stats,
    send: async (command) => {
      stats.inFlight++;
      stats.maxInFlight = Math.max(stats.maxInFlight, stats.inFlight);
      try {
        await new Promise((resolve) => setTimeout(resolve, 2));
        return handler(command);
      } finally {
        stats.inFlight--;
      }
    },
  };
}

const accountIds = Array.from(
  { length: 12 },
  (_, index) => `1000000000${String(index).padStart(2, "0")}`,
);

test("scanOrganization keeps account order across pages and bounds concurrent calls", async () => {
  const organizations = createTrackedClient((command) => {
    const name = command.constructor.name;
    if (name === "ListRootsCommand") return { Roots: [{ Id: "r-root" }] };
    if (name === "DescribeOrganizationCommand") {
      return { Organization: { Id: "o-1", MasterAccountId: accountIds[0] } };
    }
    if (name === "ListAccountsCommand") {
      const start = command.input.NextToken === "page-2" ? 6 : 0;
      return {
        Accounts: accountIds.slice(start, start + 6).map((id) => ({
          Id: id,
          Arn: `arn:${id}`,
          Name: `account-${id}`,
          Email: `${id}@example.com`,
          State: "ACTIVE",
        })),
        NextToken: start === 0 ? "page-2" : undefined,
      };
    }
    if (name === "ListParentsCommand") return { Parents: [{ Id: "ou-1" }] };
    if (name === "ListTagsForResourceCommand") {
      return { Tags: [{ Key: "owner", Value: String(command.input.ResourceId) }] };
    }
    return {};
  });
  const accountApi = createTrackedClient((command) => {
    if (command.input.AccountId === accountIds[3] || command.input.AccountId == null) {
      return {
        AlternateContact: { Name: "Sec", EmailAddress: "sec@example.com", PhoneNumber: "1" },
      };
    }
    throw namedError("ResourceNotFoundException");
  });

  const organization = await scanOrganization({
    // eslint-disable-next-line typescript/no-unsafe-type-assertion
    organizationsClient: organizations as unknown as OrganizationsClient,
    // eslint-disable-next-line typescript/no-unsafe-type-assertion
    accountClient: accountApi as unknown as AccountClient,
  });

  assert.deepEqual(
    organization.accounts.map((account) => account.id),
    accountIds,
  );
  assert.equal(organization.accounts[2].parentId, "ou-1");
  assert.deepEqual(organization.accounts[2].tags, [{ key: "owner", value: accountIds[2] }]);
  assert.equal(organization.accounts[3].alternateContacts?.length, 3);
  assert.equal(organization.accounts[4].alternateContacts, undefined);
  assert.ok(organizations.stats.maxInFlight > 1, "calls should run in parallel");
  assert.ok(organizations.stats.maxInFlight <= 10, "parallelism must stay bounded");
});

test("scanIdentityCenter returns assignments in permission set and account order", async () => {
  const permissionSetArns = ["arn:ps-a", "arn:ps-b", "arn:ps-c"];
  const sso = createTrackedClient((command) => {
    const name = command.constructor.name;
    if (name === "ListInstancesCommand") {
      return { Instances: [{ InstanceArn: "arn:instance", IdentityStoreId: "d-1" }] };
    }
    if (name === "ListPermissionSetsCommand") return { PermissionSets: permissionSetArns };
    if (name === "DescribePermissionSetCommand") {
      const arn = String(command.input.PermissionSetArn);
      return { PermissionSet: { PermissionSetArn: arn, Name: arn.replace("arn:", "") } };
    }
    if (name === "ListAccountsForProvisionedPermissionSetCommand") {
      return { AccountIds: ["111", "222"] };
    }
    if (name === "ListAccountAssignmentsCommand") {
      return {
        AccountAssignments: [
          {
            AccountId: command.input.AccountId,
            PermissionSetArn: command.input.PermissionSetArn,
            PrincipalId: "group-1",
            PrincipalType: "GROUP",
          },
        ],
      };
    }
    if (name === "DescribeInstanceAccessControlAttributeConfigurationCommand") {
      throw namedError("ResourceNotFoundException");
    }
    if (name === "GetPermissionsBoundaryForPermissionSetCommand") {
      throw namedError("ResourceNotFoundException");
    }
    return {};
  });
  const identityStore = createTrackedClient((command) => {
    const name = command.constructor.name;
    if (name === "ListGroupsCommand") {
      return {
        Groups: ["g-1", "g-2", "g-3"].map((groupId) => ({
          GroupId: groupId,
          DisplayName: `Group ${groupId}`,
        })),
      };
    }
    if (name === "ListGroupMembershipsCommand") {
      const groupId = String(command.input.GroupId);
      return {
        GroupMemberships: [
          { MembershipId: `m-${groupId}`, GroupId: groupId, MemberId: { UserId: "u-1" } },
        ],
      };
    }
    return {};
  });

  const identityCenter = await scanIdentityCenter({
    // eslint-disable-next-line typescript/no-unsafe-type-assertion
    ssoAdminClient: sso as unknown as SSOAdminClient,
    // eslint-disable-next-line typescript/no-unsafe-type-assertion
    identityStoreClient: identityStore as unknown as IdentitystoreClient,
  });

  assert.deepEqual(
    identityCenter.accountAssignments.map((assignment) => [
      assignment.permissionSetArn,
      assignment.accountId,
    ]),
    permissionSetArns.flatMap((arn) => [
      [arn, "111"],
      [arn, "222"],
    ]),
  );
  assert.deepEqual(
    identityCenter.groupMemberships.map((membership) => membership.groupId),
    ["g-1", "g-2", "g-3"],
  );
  assert.deepEqual(
    identityCenter.permissionSets.map((permissionSet) => permissionSet.permissionSetArn),
    permissionSetArns,
  );
  assert.ok(sso.stats.maxInFlight <= 8, "SSO admin calls must stay bounded");
});

test("scanIdentityCenter fails clearly when several instances exist and none is pinned", async () => {
  const sso = createTrackedClient(() => ({
    Instances: [
      { InstanceArn: "arn:one", IdentityStoreId: "d-1" },
      { InstanceArn: "arn:two", IdentityStoreId: "d-2" },
    ],
  }));

  await assert.rejects(
    () =>
      scanIdentityCenter({
        // eslint-disable-next-line typescript/no-unsafe-type-assertion
        ssoAdminClient: sso as unknown as SSOAdminClient,
        // eslint-disable-next-line typescript/no-unsafe-type-assertion
        identityStoreClient: {} as unknown as IdentitystoreClient,
      }),
    /IDENTITY_CENTER_INSTANCE_ARN/,
  );
});
