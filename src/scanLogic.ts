import type { AccountClient } from "@aws-sdk/client-account";
import { GetAlternateContactCommand } from "@aws-sdk/client-account";
import type { IdentitystoreClient } from "@aws-sdk/client-identitystore";
import {
  ListGroupMembershipsCommand,
  ListGroupsCommand,
  ListUsersCommand,
} from "@aws-sdk/client-identitystore";
import type { OrganizationsClient } from "@aws-sdk/client-organizations";
import {
  DescribeOrganizationCommand,
  DescribePolicyCommand,
  ListAccountsCommand,
  ListDelegatedAdministratorsCommand,
  ListDelegatedServicesForAccountCommand,
  ListOrganizationalUnitsForParentCommand,
  ListParentsCommand,
  ListPoliciesCommand,
  ListRootsCommand,
  ListTagsForResourceCommand,
  ListTargetsForPolicyCommand,
} from "@aws-sdk/client-organizations";
import type { SSOAdminClient } from "@aws-sdk/client-sso-admin";
import {
  DescribePermissionSetCommand,
  GetInlinePolicyForPermissionSetCommand,
  GetPermissionsBoundaryForPermissionSetCommand,
  ListAccountAssignmentsCommand,
  ListAccountsForProvisionedPermissionSetCommand,
  ListCustomerManagedPolicyReferencesInPermissionSetCommand,
  DescribeInstanceAccessControlAttributeConfigurationCommand,
  ListInstancesCommand,
  ListManagedPoliciesInPermissionSetCommand,
  ListPermissionSetsCommand,
} from "@aws-sdk/client-sso-admin";

import { getErrorName, mapWithConcurrency } from "./helpers.js";
import {
  createAccessRoleName,
  type AccessControlAttributeState,
  type AccountAssignmentState,
  type AlternateContactState,
  type DelegatedAdministratorState,
  type OrgPolicyAttachmentState,
  type OrgPolicyState,
  type StateFile,
} from "./state.js";

const scanConcurrency = 5;
const permissionSetDetailConcurrency = 2;

export async function scanOrganization(props: {
  organizationsClient: OrganizationsClient;
  accountClient: AccountClient;
}): Promise<StateFile["organization"]> {
  const [rootsResponse, orgResponse] = await Promise.all([
    props.organizationsClient.send(new ListRootsCommand({})),
    props.organizationsClient.send(new DescribeOrganizationCommand({})),
  ]);
  const root = rootsResponse.Roots?.[0];
  if (root?.Id == null) {
    throw new Error("No organization root found.");
  }
  const rootId = root.Id;
  const managementAccountId = orgResponse.Organization?.MasterAccountId;

  const organizationId = orgResponse.Organization?.Id;
  if (!organizationId) {
    throw new Error("Could not determine organization ID.");
  }

  const organizationalUnits = await collectOrganizationalUnits({
    organizationsClient: props.organizationsClient,
    parentId: root.Id,
  });

  const accounts: StateFile["organization"]["accounts"] = [];
  let nextToken: string | undefined;
  do {
    const response = await props.organizationsClient.send(
      new ListAccountsCommand({ NextToken: nextToken }),
    );
    const scannedAccounts = await mapWithConcurrency({
      items: response.Accounts ?? [],
      concurrency: scanConcurrency,
      mapper: async (account) => {
        if (
          account.Id == null ||
          account.Arn == null ||
          account.Name == null ||
          account.Email == null ||
          account.State == null
        ) {
          return undefined;
        }
        const [parents, tagsResponse, alternateContacts] = await Promise.all([
          props.organizationsClient.send(new ListParentsCommand({ ChildId: account.Id })),
          props.organizationsClient.send(
            new ListTagsForResourceCommand({ ResourceId: account.Id }),
          ),
          scanAlternateContacts({
            accountClient: props.accountClient,
            accountId: account.Id,
            isManagementAccount: account.Id === managementAccountId,
          }),
        ]);
        return {
          id: account.Id,
          arn: account.Arn,
          name: account.Name,
          email: account.Email,
          state: account.State,
          parentId: parents.Parents?.[0]?.Id ?? rootId,
          tags: (tagsResponse.Tags ?? []).flatMap((tag) => {
            if (tag.Key == null) {
              return [];
            }
            return [{ key: tag.Key, value: tag.Value ?? "" }];
          }),
          alternateContacts: alternateContacts.length > 0 ? alternateContacts : undefined,
        };
      },
    });
    for (const scannedAccount of scannedAccounts) {
      if (scannedAccount != null) {
        accounts.push(scannedAccount);
      }
    }
    nextToken = response.NextToken;
  } while (nextToken != null);

  const [{ policies, policyAttachments }, delegatedAdministrators] = await Promise.all([
    scanOrganizationPolicies({
      organizationsClient: props.organizationsClient,
    }),
    scanDelegatedAdministrators({
      organizationsClient: props.organizationsClient,
    }),
  ]);

  return {
    organizationId,
    rootId: root.Id,
    organizationalUnits,
    accounts,
    policies,
    policyAttachments,
    delegatedAdministrators:
      delegatedAdministrators.length > 0 ? delegatedAdministrators : undefined,
  };
}

async function scanDelegatedAdministrators(props: {
  organizationsClient: OrganizationsClient;
}): Promise<Array<DelegatedAdministratorState>> {
  const accountIds = new Array<string>();
  let nextToken: string | undefined;
  do {
    const response = await props.organizationsClient.send(
      new ListDelegatedAdministratorsCommand({ NextToken: nextToken }),
    );
    for (const admin of response.DelegatedAdministrators ?? []) {
      if (admin.Id == null) {
        continue;
      }
      accountIds.push(admin.Id);
    }
    nextToken = response.NextToken;
  } while (nextToken != null);

  const perAccount = await mapWithConcurrency({
    items: accountIds,
    concurrency: scanConcurrency,
    mapper: async (accountId) => {
      const found = new Array<DelegatedAdministratorState>();
      let servicesNextToken: string | undefined;
      do {
        const response = await props.organizationsClient.send(
          new ListDelegatedServicesForAccountCommand({
            AccountId: accountId,
            NextToken: servicesNextToken,
          }),
        );
        for (const service of response.DelegatedServices ?? []) {
          if (service.ServicePrincipal == null) {
            continue;
          }
          found.push({ accountId, servicePrincipal: service.ServicePrincipal });
        }
        servicesNextToken = response.NextToken;
      } while (servicesNextToken != null);
      return found;
    },
  });
  return perAccount.flat();
}

const orgPolicyTypes = [
  "SERVICE_CONTROL_POLICY",
  "RESOURCE_CONTROL_POLICY",
  "TAG_POLICY",
  "AISERVICES_OPT_OUT_POLICY",
  "BACKUP_POLICY",
] as const;

async function scanOrganizationPolicies(props: {
  organizationsClient: OrganizationsClient;
}): Promise<{
  policies: Array<OrgPolicyState>;
  policyAttachments: Array<OrgPolicyAttachmentState>;
}> {
  const policies: Array<OrgPolicyState> = [];
  const policyAttachments: Array<OrgPolicyAttachmentState> = [];

  for (const policyType of orgPolicyTypes) {
    let nextToken: string | undefined;
    const policyIds: Array<string> = [];
    do {
      const response = await props.organizationsClient.send(
        new ListPoliciesCommand({ Filter: policyType, NextToken: nextToken }),
      );
      for (const summary of response.Policies ?? []) {
        if (summary.Id == null || summary.AwsManaged === true) {
          continue;
        }
        policyIds.push(summary.Id);
      }
      nextToken = response.NextToken;
    } while (nextToken != null);

    const scannedPolicies = await mapWithConcurrency({
      items: policyIds,
      concurrency: scanConcurrency,
      mapper: async (policyId) => {
        const describeResponse = await props.organizationsClient.send(
          new DescribePolicyCommand({ PolicyId: policyId }),
        );
        const policy = describeResponse.Policy;
        if (
          policy?.PolicySummary?.Id == null ||
          policy.PolicySummary.Arn == null ||
          policy.PolicySummary.Name == null
        ) {
          return undefined;
        }
        const content = policy.Content;
        if (content == null || content.length === 0) {
          return undefined;
        }
        const attachments = new Array<OrgPolicyAttachmentState>();
        let targetsNextToken: string | undefined;
        do {
          const targetsResponse = await props.organizationsClient.send(
            new ListTargetsForPolicyCommand({
              PolicyId: policyId,
              NextToken: targetsNextToken,
            }),
          );
          for (const target of targetsResponse.Targets ?? []) {
            if (target.TargetId == null || target.Type == null) {
              continue;
            }
            const targetType = target.Type;
            if (
              targetType !== "ROOT" &&
              targetType !== "ORGANIZATIONAL_UNIT" &&
              targetType !== "ACCOUNT"
            ) {
              continue;
            }
            attachments.push({ policyId, targetId: target.TargetId, targetType });
          }
          targetsNextToken = targetsResponse.NextToken;
        } while (targetsNextToken != null);
        return {
          policy: {
            id: policy.PolicySummary.Id,
            arn: policy.PolicySummary.Arn,
            name: policy.PolicySummary.Name,
            description: policy.PolicySummary.Description ?? "",
            type: policyType,
            content,
          },
          attachments,
        };
      },
    });
    for (const scanned of scannedPolicies) {
      if (scanned == null) {
        continue;
      }
      policies.push(scanned.policy);
      policyAttachments.push(...scanned.attachments);
    }
  }

  return { policies, policyAttachments };
}

async function collectOrganizationalUnits(props: {
  organizationsClient: OrganizationsClient;
  parentId: string;
}): Promise<StateFile["organization"]["organizationalUnits"]> {
  const children: StateFile["organization"]["organizationalUnits"] = [];
  let nextToken: string | undefined;
  do {
    const response = await props.organizationsClient.send(
      new ListOrganizationalUnitsForParentCommand({
        ParentId: props.parentId,
        NextToken: nextToken,
      }),
    );

    for (const ou of response.OrganizationalUnits ?? []) {
      if (ou.Id == null || ou.Arn == null || ou.Name == null) {
        continue;
      }
      children.push({
        id: ou.Id,
        parentId: props.parentId,
        arn: ou.Arn,
        name: ou.Name,
      });
      const descendants = await collectOrganizationalUnits({
        organizationsClient: props.organizationsClient,
        parentId: ou.Id,
      });
      children.push(...descendants);
    }
    nextToken = response.NextToken;
  } while (nextToken != null);
  return children;
}

export async function scanIdentityCenter(props: {
  ssoAdminClient: SSOAdminClient;
  identityStoreClient: IdentitystoreClient;
  requestedInstanceArn?: string;
}): Promise<StateFile["identityCenter"]> {
  const instancesResponse = await props.ssoAdminClient.send(new ListInstancesCommand({}));
  const instances = instancesResponse.Instances ?? [];
  if (instances.length === 0) {
    throw new Error("No IAM Identity Center instance found.");
  }

  const instance = selectIdentityCenterInstance({
    instances,
    requestedInstanceArn: props.requestedInstanceArn,
  });

  const [users, groups, permissionSets, accessControlAttributes] = await Promise.all([
    listIdentityStoreUsers({
      identityStoreClient: props.identityStoreClient,
      identityStoreId: instance.identityStoreId,
    }),
    listIdentityStoreGroups({
      identityStoreClient: props.identityStoreClient,
      identityStoreId: instance.identityStoreId,
    }),
    listPermissionSets({
      ssoAdminClient: props.ssoAdminClient,
      instanceArn: instance.instanceArn,
    }),
    scanAccessControlAttributes({
      ssoAdminClient: props.ssoAdminClient,
      instanceArn: instance.instanceArn,
    }),
  ]);
  const groupMemberships = await listGroupMemberships({
    identityStoreClient: props.identityStoreClient,
    identityStoreId: instance.identityStoreId,
    groups,
  });
  const accountAssignments = await listAccountAssignments({
    ssoAdminClient: props.ssoAdminClient,
    instanceArn: instance.instanceArn,
    permissionSets,
  });
  const accessRoles = accountAssignments.map((assignment) => ({
    ...assignment,
    roleName: createAccessRoleName(assignment),
  }));

  return {
    instanceArn: instance.instanceArn,
    identityStoreId: instance.identityStoreId,
    users,
    groups,
    groupMemberships,
    permissionSets,
    accountAssignments,
    accessRoles,
    accessControlAttributes,
  };
}

async function scanAccessControlAttributes(props: {
  ssoAdminClient: SSOAdminClient;
  instanceArn: string;
}): Promise<Array<AccessControlAttributeState>> {
  let response;
  try {
    response = await props.ssoAdminClient.send(
      new DescribeInstanceAccessControlAttributeConfigurationCommand({
        InstanceArn: props.instanceArn,
      }),
    );
  } catch (err) {
    // ABAC is not configured on this SSO instance — treat as empty
    if (getErrorName(err) === "ResourceNotFoundException") {
      return [];
    }
    throw err;
  }
  const attributes =
    response.InstanceAccessControlAttributeConfiguration?.AccessControlAttributes ?? [];
  return attributes
    .filter((attr) => attr.Key != null)
    .map((attr) => ({
      // eslint-disable-next-line typescript/no-unsafe-type-assertion
      key: attr.Key as string,
      source: attr.Value?.Source ?? [],
    }));
}

function selectIdentityCenterInstance(props: {
  instances: Array<{ InstanceArn?: string; IdentityStoreId?: string }>;
  requestedInstanceArn?: string;
}): { instanceArn: string; identityStoreId: string } {
  if (props.requestedInstanceArn != null) {
    const selected = props.instances.find(
      (instance) => instance.InstanceArn === props.requestedInstanceArn,
    );
    if (selected?.InstanceArn == null || selected.IdentityStoreId == null) {
      throw new Error(
        `Identity Center instance not found for IDENTITY_CENTER_INSTANCE_ARN: ${props.requestedInstanceArn}`,
      );
    }
    return {
      instanceArn: selected.InstanceArn,
      identityStoreId: selected.IdentityStoreId,
    };
  }

  if (props.instances.length > 1) {
    const knownArns = props.instances
      .map((instance) => instance.InstanceArn)
      .filter((value): value is string => value != null)
      .join(", ");
    throw new Error(
      `Multiple IAM Identity Center instances found. Set the IDENTITY_CENTER_INSTANCE_ARN environment variable on the Lambda function (bootstrap sets it from aws.context.json) to pick one. Available: ${knownArns}`,
    );
  }

  const selected = props.instances[0];
  if (selected?.InstanceArn == null || selected.IdentityStoreId == null) {
    throw new Error("IAM Identity Center instance is missing required fields.");
  }
  return {
    instanceArn: selected.InstanceArn,
    identityStoreId: selected.IdentityStoreId,
  };
}

async function listIdentityStoreUsers(props: {
  identityStoreClient: IdentitystoreClient;
  identityStoreId: string;
}): Promise<StateFile["identityCenter"]["users"]> {
  const users: StateFile["identityCenter"]["users"] = [];
  let nextToken: string | undefined;
  do {
    const response = await props.identityStoreClient.send(
      new ListUsersCommand({
        IdentityStoreId: props.identityStoreId,
        NextToken: nextToken,
      }),
    );
    for (const user of response.Users ?? []) {
      if (user.UserId == null || user.UserName == null) {
        continue;
      }
      users.push({
        userId: user.UserId,
        userName: user.UserName,
        displayName: user.DisplayName ?? "",
        email: resolveIdentityStoreUserEmail({
          emails: user.Emails ?? [],
        }),
      });
    }
    nextToken = response.NextToken;
  } while (nextToken != null);
  return users;
}

async function listIdentityStoreGroups(props: {
  identityStoreClient: IdentitystoreClient;
  identityStoreId: string;
}): Promise<StateFile["identityCenter"]["groups"]> {
  const groups: StateFile["identityCenter"]["groups"] = [];
  let nextToken: string | undefined;
  do {
    const response = await props.identityStoreClient.send(
      new ListGroupsCommand({
        IdentityStoreId: props.identityStoreId,
        NextToken: nextToken,
      }),
    );
    for (const group of response.Groups ?? []) {
      if (group.GroupId == null || group.DisplayName == null) {
        continue;
      }
      groups.push({
        groupId: group.GroupId,
        displayName: group.DisplayName,
        description: group.Description ?? "",
      });
    }
    nextToken = response.NextToken;
  } while (nextToken != null);
  return groups;
}

async function listGroupMemberships(props: {
  identityStoreClient: IdentitystoreClient;
  identityStoreId: string;
  groups: StateFile["identityCenter"]["groups"];
}): Promise<StateFile["identityCenter"]["groupMemberships"]> {
  const perGroup = await mapWithConcurrency({
    items: props.groups,
    concurrency: scanConcurrency,
    mapper: async (group) => {
      const memberships: StateFile["identityCenter"]["groupMemberships"] = [];
      let nextToken: string | undefined;
      do {
        const response = await props.identityStoreClient.send(
          new ListGroupMembershipsCommand({
            IdentityStoreId: props.identityStoreId,
            GroupId: group.groupId,
            NextToken: nextToken,
          }),
        );
        for (const groupMembership of response.GroupMemberships ?? []) {
          const userId = groupMembership.MemberId?.UserId;
          if (
            groupMembership.MembershipId == null ||
            groupMembership.GroupId == null ||
            userId == null
          ) {
            continue;
          }
          memberships.push({
            membershipId: groupMembership.MembershipId,
            groupId: groupMembership.GroupId,
            userId,
          });
        }
        nextToken = response.NextToken;
      } while (nextToken != null);
      return memberships;
    },
  });
  const groupMemberships = perGroup.flat();
  return groupMemberships;
}

function resolveIdentityStoreUserEmail(props: {
  emails: Array<{ Value?: string; Primary?: boolean }>;
}): string {
  const primaryEmail = props.emails.find(
    (email) => email.Primary === true && email.Value != null && email.Value.length > 0,
  );
  if (primaryEmail?.Value != null) {
    return primaryEmail.Value;
  }
  return props.emails.find((email) => email.Value != null && email.Value.length > 0)?.Value ?? "";
}

async function listPermissionSets(props: {
  ssoAdminClient: SSOAdminClient;
  instanceArn: string;
}): Promise<StateFile["identityCenter"]["permissionSets"]> {
  const permissionSetArns: Array<string> = [];
  let nextToken: string | undefined;
  do {
    const response = await props.ssoAdminClient.send(
      new ListPermissionSetsCommand({
        InstanceArn: props.instanceArn,
        NextToken: nextToken,
      }),
    );
    permissionSetArns.push(...(response.PermissionSets ?? []));
    nextToken = response.NextToken;
  } while (nextToken != null);

  const describeResponses = await mapWithConcurrency({
    items: permissionSetArns,
    concurrency: scanConcurrency,
    mapper: (permissionSetArn) =>
      props.ssoAdminClient.send(
        new DescribePermissionSetCommand({
          InstanceArn: props.instanceArn,
          PermissionSetArn: permissionSetArn,
        }),
      ),
  });
  const permissionSets = await mapWithConcurrency({
    items: describeResponses,
    concurrency: permissionSetDetailConcurrency,
    mapper: async (response) => {
      const permissionSet = response.PermissionSet;
      if (permissionSet?.PermissionSetArn == null || permissionSet.Name == null) {
        return undefined;
      }
      const [inlinePolicy, awsManagedPolicies, customerManagedPolicies, permissionsBoundary] =
        await Promise.all([
          getInlinePolicyForPermissionSet({
            ssoAdminClient: props.ssoAdminClient,
            instanceArn: props.instanceArn,
            permissionSetArn: permissionSet.PermissionSetArn,
          }),
          listManagedPoliciesInPermissionSet({
            ssoAdminClient: props.ssoAdminClient,
            instanceArn: props.instanceArn,
            permissionSetArn: permissionSet.PermissionSetArn,
          }),
          listCustomerManagedPoliciesInPermissionSet({
            ssoAdminClient: props.ssoAdminClient,
            instanceArn: props.instanceArn,
            permissionSetArn: permissionSet.PermissionSetArn,
          }),
          getPermissionsBoundaryForPermissionSet({
            ssoAdminClient: props.ssoAdminClient,
            instanceArn: props.instanceArn,
            permissionSetArn: permissionSet.PermissionSetArn,
          }),
        ]);
      return {
        permissionSetArn: permissionSet.PermissionSetArn,
        name: permissionSet.Name,
        description: permissionSet.Description ?? "",
        sessionDuration: permissionSet.SessionDuration ?? null,
        inlinePolicy,
        awsManagedPolicies,
        customerManagedPolicies,
        permissionsBoundary,
      };
    },
  });
  return permissionSets.filter(
    (permissionSet): permissionSet is StateFile["identityCenter"]["permissionSets"][number] =>
      permissionSet != null,
  );
}

async function getInlinePolicyForPermissionSet(props: {
  ssoAdminClient: SSOAdminClient;
  instanceArn: string;
  permissionSetArn: string;
}): Promise<string | null> {
  const response = await props.ssoAdminClient.send(
    new GetInlinePolicyForPermissionSetCommand({
      InstanceArn: props.instanceArn,
      PermissionSetArn: props.permissionSetArn,
    }),
  );
  const inlinePolicy = response.InlinePolicy?.trim();
  return inlinePolicy != null && inlinePolicy.length > 0 ? inlinePolicy : null;
}

async function getPermissionsBoundaryForPermissionSet(props: {
  ssoAdminClient: SSOAdminClient;
  instanceArn: string;
  permissionSetArn: string;
}): Promise<StateFile["identityCenter"]["permissionSets"][number]["permissionsBoundary"]> {
  try {
    const response = await props.ssoAdminClient.send(
      new GetPermissionsBoundaryForPermissionSetCommand({
        InstanceArn: props.instanceArn,
        PermissionSetArn: props.permissionSetArn,
      }),
    );
    const boundary = response.PermissionsBoundary;
    if (boundary == null) {
      return null;
    }
    if (boundary.ManagedPolicyArn != null) {
      return { managedPolicyArn: boundary.ManagedPolicyArn };
    }
    const ref = boundary.CustomerManagedPolicyReference;
    if (ref?.Name != null) {
      return {
        customerManagedPolicyName: ref.Name,
        customerManagedPolicyPath: ref.Path ?? "/",
      };
    }
    return null;
  } catch (err) {
    if (getErrorName(err) === "ResourceNotFoundException") {
      return null;
    }
    throw err;
  }
}

async function listManagedPoliciesInPermissionSet(props: {
  ssoAdminClient: SSOAdminClient;
  instanceArn: string;
  permissionSetArn: string;
}): Promise<Array<string>> {
  const managedPolicies: Array<string> = [];
  let nextToken: string | undefined;
  do {
    const response = await props.ssoAdminClient.send(
      new ListManagedPoliciesInPermissionSetCommand({
        InstanceArn: props.instanceArn,
        PermissionSetArn: props.permissionSetArn,
        NextToken: nextToken,
      }),
    );
    for (const attachedManagedPolicy of response.AttachedManagedPolicies ?? []) {
      if (attachedManagedPolicy.Arn == null) {
        continue;
      }
      managedPolicies.push(attachedManagedPolicy.Arn);
    }
    nextToken = response.NextToken;
  } while (nextToken != null);
  return managedPolicies;
}

async function listCustomerManagedPoliciesInPermissionSet(props: {
  ssoAdminClient: SSOAdminClient;
  instanceArn: string;
  permissionSetArn: string;
}): Promise<StateFile["identityCenter"]["permissionSets"][number]["customerManagedPolicies"]> {
  const customerManagedPolicies: StateFile["identityCenter"]["permissionSets"][number]["customerManagedPolicies"] =
    [];
  let nextToken: string | undefined;
  do {
    const response = await props.ssoAdminClient.send(
      new ListCustomerManagedPolicyReferencesInPermissionSetCommand({
        InstanceArn: props.instanceArn,
        PermissionSetArn: props.permissionSetArn,
        NextToken: nextToken,
      }),
    );
    for (const customerManagedPolicyReference of response.CustomerManagedPolicyReferences ?? []) {
      if (
        customerManagedPolicyReference.Name == null ||
        customerManagedPolicyReference.Path == null
      ) {
        continue;
      }
      customerManagedPolicies.push({
        name: customerManagedPolicyReference.Name,
        path: customerManagedPolicyReference.Path,
      });
    }
    nextToken = response.NextToken;
  } while (nextToken != null);
  return customerManagedPolicies;
}

async function listAccountAssignments(props: {
  ssoAdminClient: SSOAdminClient;
  instanceArn: string;
  permissionSets: StateFile["identityCenter"]["permissionSets"];
}): Promise<Array<AccountAssignmentState>> {
  const accountIdsPerPermissionSet = await mapWithConcurrency({
    items: props.permissionSets,
    concurrency: scanConcurrency,
    mapper: async (permissionSet) => ({
      permissionSetArn: permissionSet.permissionSetArn,
      accountIds: await listAccountsForPermissionSet({
        ssoAdminClient: props.ssoAdminClient,
        instanceArn: props.instanceArn,
        permissionSetArn: permissionSet.permissionSetArn,
      }),
    }),
  });
  const pairs = accountIdsPerPermissionSet.flatMap((entry) =>
    entry.accountIds.map((accountId) => ({
      permissionSetArn: entry.permissionSetArn,
      accountId,
    })),
  );
  const perPair = await mapWithConcurrency({
    items: pairs,
    concurrency: scanConcurrency,
    mapper: async (pair) => {
      const found = new Array<AccountAssignmentState>();
      let nextToken: string | undefined;
      do {
        const response = await props.ssoAdminClient.send(
          new ListAccountAssignmentsCommand({
            InstanceArn: props.instanceArn,
            AccountId: pair.accountId,
            PermissionSetArn: pair.permissionSetArn,
            NextToken: nextToken,
          }),
        );
        for (const assignment of response.AccountAssignments ?? []) {
          if (
            assignment.AccountId == null ||
            assignment.PermissionSetArn == null ||
            assignment.PrincipalId == null ||
            assignment.PrincipalType == null
          ) {
            continue;
          }
          found.push({
            accountId: assignment.AccountId,
            permissionSetArn: assignment.PermissionSetArn,
            principalId: assignment.PrincipalId,
            principalType: assignment.PrincipalType,
          });
        }
        nextToken = response.NextToken;
      } while (nextToken != null);
      return found;
    },
  });
  return perPair.flat();
}

async function listAccountsForPermissionSet(props: {
  ssoAdminClient: SSOAdminClient;
  instanceArn: string;
  permissionSetArn: string;
}): Promise<Array<string>> {
  const accountIds: Array<string> = [];
  let nextToken: string | undefined;
  do {
    const response = await props.ssoAdminClient.send(
      new ListAccountsForProvisionedPermissionSetCommand({
        InstanceArn: props.instanceArn,
        PermissionSetArn: props.permissionSetArn,
        NextToken: nextToken,
      }),
    );
    accountIds.push(...(response.AccountIds ?? []));
    nextToken = response.NextToken;
  } while (nextToken != null);
  return accountIds;
}

const alternateContactTypes = ["BILLING", "OPERATIONS", "SECURITY"] as const;

async function scanAlternateContacts(props: {
  accountClient: AccountClient;
  accountId: string;
  isManagementAccount: boolean;
}): Promise<Array<AlternateContactState>> {
  const results = await Promise.all(
    alternateContactTypes.map(async (contactType) => {
      try {
        const response = await props.accountClient.send(
          new GetAlternateContactCommand({
            AccountId: props.isManagementAccount ? undefined : props.accountId,
            AlternateContactType: contactType,
          }),
        );
        const c = response.AlternateContact;
        if (c == null || c.EmailAddress == null || c.Name == null) {
          return null;
        }
        return {
          contactType,
          name: c.Name,
          email: c.EmailAddress,
          phone: c.PhoneNumber ?? "",
          ...(c.Title != null ? { title: c.Title } : {}),
        } satisfies AlternateContactState;
      } catch (error: unknown) {
        if (getErrorName(error) === "ResourceNotFoundException") {
          return null;
        }
        throw error;
      }
    }),
  );
  return results.filter((c): c is AlternateContactState => c != null);
}
