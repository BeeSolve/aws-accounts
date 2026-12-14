# IAM Roles in Member Accounts via StackSets - PLANNED

## Goal

Declare IAM roles per account in `aws.config.ts` and let `plan`/`apply` create, update and delete them. Delivery uses service-managed CloudFormation StackSets, the same mechanism the security baseline already uses.

Typical use: a role that an external service assumes (trusted by a service principal or another account), which today users have to create by hand in each member account.

## Why StackSets

- The Lambda never assumes into member accounts. CloudFormation does the work through the StackSets service-linked roles, so the Lambda gets no IAM permissions in member accounts.
- CloudFormation owns create/update/delete ordering, rollback and drift detection.
- The tool only manages resources it put into the template, so it cannot touch CDK bootstrap roles, `AWSReservedSSO_*` roles or anything else created by hand.

## Config shape

New optional field on each account in `organizationalUnits[].accounts[]`:

```ts
{
  name: "Sandbox",
  email: "sandbox@example.com",
  tags: [],
  iamRoles: [
    {
      name: "ExternalServiceRole",
      description: "Role assumed by an external service",
      trustPolicy: {
        Version: "2012-10-17",
        Statement: [ /* ... */ ],
      },
      managedPolicyArns: ["arn:aws:iam::aws:policy/AdministratorAccess"],
      inlinePolicies: [], // { name, document }
      maxSessionDuration: 3600, // optional, seconds, 3600-43200
      path: "/", // optional
      permissionsBoundaryArn: undefined, // optional
      tags: [], // { key, value }
    },
  ],
}
```

Validation (Valibot, in `awsConfig.ts`):

- Role names unique per account, 1-64 chars, IAM name charset.
- Policy documents are JSON objects with `Version` and `Statement`. Reuse the policy document schema already used for permission set inline policies.
- `iamRoles` on the management account is rejected. Service-managed StackSets cannot deploy to the management account.
- `iamRoles` on an account in the Graveyard OU is rejected.

## StackSet layout

- One StackSet per account that has `iamRoles`: `aws-accounts-iam-<accountId>`. Use the account ID, not the name, so renaming an account does not replace the StackSet.
- The template is generated in code (JSON) from the account's `iamRoles`. One `AWS::IAM::Role` resource per role, with logical ID derived from the role name (alphanumeric, plus a short hash to avoid collisions after stripping). Outputs: one `<LogicalId>Arn` per role.
- `PermissionModel: SERVICE_MANAGED`, `Capabilities: [CAPABILITY_NAMED_IAM]`, tag `managedByTag`.
- **`AutoDeployment: { Enabled: false }`**. The existing `createNewStackSet` enables auto-deployment, which would roll the template out to every account that joins the OU. It must be a parameter.
- Deployment target: `OrganizationalUnitIds: [<account's OU id>]`, `Accounts: [<accountId>]`, `AccountFilterType: "INTERSECTION"`.
- Regions: `[home region]` only. IAM is global; one stack instance is enough.

## State

Extend `deployedStackSets` entries (optional fields, backwards compatible):

```ts
{
  name: string;
  targets: Array<string>;
  accountIds?: Array<string>;
  templateHash?: string; // sha256 of the rendered template
  roleNames?: Array<string>; // roles in the last deployed template
}
```

`templateHash` fixes an existing gap: today `computeStackSetOperations` only compares targets, so template changes are not detected. `roleNames` lets `plan` report role removals without fetching the old template.

## Plan and apply

`computeStackSetOperations` (in `src/commands/remote.ts`) gains a second source next to `securityBaseline.stackSets`:

| Situation                                       | Operation                     |
| ----------------------------------------------- | ----------------------------- |
| Account has roles, no StackSet in state         | `create`                      |
| Hash differs, or OU changed                     | `update`                      |
| Account had roles, config now has none          | `delete` (destructive)        |
| A role name disappears from an existing account | `update`, flagged destructive |

- Destructive operations require `--allow-destructive`, like other deletions.
- `displayPlan` lists per role: `+ role ExternalServiceRole on Sandbox`, `~ role ... (trust policy, managed policies)`, `- role ...`. Field-level change detection for `~` needs the previous rendered template. Store it in S3 at `stackset-templates/<stackSetName>.json` (the existing key scheme) and diff against it during `plan`.
- Accounts created in the same `apply` have no ID at plan time. Compute account StackSet operations after organization operations finish, re-reading account IDs from the working state. If that is too invasive for the first version, skip such accounts with the message "run apply again to deploy IAM roles to <account>".
- Account StackSets are fire-and-forget and go into `pendingStackSetOperations`. The existing check blocks the next `plan`/`apply` while they run.
- Failed operations: on the next `plan`, `checkPendingStackSets` returns `FAILED`. Add `ListStackSetOperationResults` to show the per-account status reason (for example "Role already exists").

Delete flow: `DeleteStackInstances` (with `RetainStacks: false`), wait for the operation, then `DeleteStackSet`. This must be synchronous or tracked across two `apply` runs, because the StackSet cannot be deleted while instances exist.

## Code changes

| File                                   | Change                                                                                                                                                                                       |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/awsConfig.ts`                     | `iamRoles` schema and validation                                                                                                                                                             |
| `src/awsConfigRender.ts`               | Render `iamRoles` in `renderAwsConfigTs`, keep `AccountName` typing                                                                                                                          |
| `src/accountIamTemplate.ts` (new)      | Pure function: account roles to CloudFormation template JSON, plus template hash                                                                                                             |
| `src/state.ts`                         | Optional `accountIds`, `templateHash`, `roleNames` on `deployedStackSets`                                                                                                                    |
| `src/operations.ts`                    | `stackSetOperationSchema`: `stackSetName` accepts baseline names or `aws-accounts-iam-<12 digits>`; add `delete` action; optional `templateBody`, `accountIds`, `autoDeployment`             |
| `src/lambdaSchemas.ts`                 | Same widening for `stackSetNameSchema`; new `deleteStackSet` action                                                                                                                          |
| `src/lambda/stackSets.ts`              | Account targets with `AccountFilterType`; `AutoDeployment` as parameter; inline template body for generated templates; delete flow; `UpdateStackInstances` when the target OU changes        |
| `src/lambda/handler.ts`                | Route `deleteStackSet`                                                                                                                                                                       |
| `src/commands/remote.ts`               | Compute account operations; destructive flagging; upload generated templates; Lambda policy additions: `cloudformation:DescribeStackInstance`, `cloudformation:ListStackSetOperationResults` |
| `src/commands/remotePlanApply.ts`      | Display role-level diff; run account operations after organization operations; record new state fields                                                                                       |
| `src/commands/remoteDrift.ts`          | Optional: `DetectStackSetDrift` for account StackSets and report drifted roles                                                                                                               |
| `README.md`, `DOCS.md`, `docs/how-to/` | New "IAM roles in member accounts" guide                                                                                                                                                     |
| `.changeset/`                          | Minor version bump                                                                                                                                                                           |

Template size: `TemplateBody` is limited to 51,200 bytes. Roles with large inline policies can exceed it. Generated templates go through the existing S3 upload path (`getUploadUrl` + `TemplateURL`), not inline.

## Tests

- `accountIamTemplate.test.ts`: template shape, logical ID stability and collisions, hash stability under key reordering.
- `awsConfig.test.ts`: validation errors (duplicate names, management account, Graveyard, invalid policy).
- `remote.test.ts`: `computeStackSetOperations` create/update/delete/no-op, destructive flagging, OU move.
- `handler.test.ts`: account-targeted create (`AccountFilterType`, `AutoDeployment: false`), delete flow, schema rejection of arbitrary StackSet names.
- `awsConfigRender.test.ts`: round-trip of `iamRoles`.
- Playground: deploy one role to a sandbox account, change the trust policy, remove the role, move the account between OUs.

## Risks and open questions

1. **Account moves between OUs.** With auto-deployment off, check in the playground what happens to the stack instance when its account leaves the target OU, and whether `UpdateStackInstances` against the new OU works or the instance must be recreated (which would recreate the roles and change role IDs).
2. **Existing roles with the same name.** CloudFormation create fails with "already exists". First version: report the failure clearly. Importing existing roles into a StackSet (`ImportStacksToStackSet`) is out of scope.
3. **Trusted access.** StackSets trusted access with Organizations must be enabled. The security baseline already requires it; make bootstrap/plan check for it when `iamRoles` is used without the baseline.
4. **Scale.** One StackSet per account is fine for tens of accounts. CloudFormation's default quota is 1,000 StackSets per administrator account.
5. **Generalization.** The same mechanism could later deliver other per-account resources (password policy, OIDC providers). Keep the template generator keyed by resource type, but implement only IAM roles now.

## Adopting roles created by hand

Users who already created a role by hand (for example as a CloudFormation stack) and want to move it into `aws.config.ts`:

1. Declare the role in `aws.config.ts` with the same name.
2. Delete the existing role or stack, then `plan` and `apply`. The role ARN stays the same because it depends only on the account ID, path and name. Trust policies elsewhere that reference the ARN keep working. Anything that references the role's unique ID (`AROA...`) does not.

Document this in the how-to guide.
