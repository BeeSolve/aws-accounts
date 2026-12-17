# @beesolve/aws-accounts

## 1.13.1

### Patch Changes

- c69fcd0: Depend on `@beesolve/iam-policy-ts@^26.12.17` instead of the exact `26.12.12`, the same way as `@beesolve/service-quotas-ts`. New IAM actions in the nightly catalog now reach a fresh install without a new `aws-accounts` release; in an existing project run `npm update @beesolve/iam-policy-ts`. A yearly workflow opens a pull request that moves both catalogs to the next year's major version.

## 1.13.0

### Minor Changes

- 395912e: `plan` and `apply` now remove Service Quotas template entries that are no longer in `withServiceQuotas()`, in every region. Removals are destructive: `plan` lists them as `[quota-template] remove ...` and `apply` needs `--allow-destructive`, which the Lambda also enforces. Template entries created outside this tool are removed too once the config uses `withServiceQuotas()`; a config without it leaves the template untouched. Run `upgrade` after installing so the Lambda role may delete template entries.

## 1.12.2

### Patch Changes

- 514c964: Fix `apply --redeploy-stacksets` and other updates of an existing StackSet. The Lambda started the update and immediately tried to add stack instances, which CloudFormation rejects while the update runs ("Another Operation on StackSet ... is in progress"). The update still went through, but `apply` reported an error and did not record the deployment. Now the update alone is used when every target OU and region already has instances. Instances for new OUs or regions are added after the update has finished. An update that collides with an operation that is still running now fails with a clear message instead of being skipped silently, and a waited-for operation that does not finish in time is reported instead of ignored.

## 1.12.1

### Patch Changes

- ee26a88: `BeesolveServiceQuotasRole` may now create the Service Quotas service-linked role. The first quota request in an account creates that role, so `quotas request` failed with `DependencyAccessDeniedException: Service-linked role creation access denied` in accounts that had never requested a quota. Run `apply --redeploy-stacksets` once to update the role in existing accounts. Failed results now also show the current quota value.

## 1.12.0

### Minor Changes

- ce834bf: `withServiceQuotas()` selects quotas by service and name, for example `{ service: "lambda", quota: "Concurrent executions", value: 1000 }`. Once `service` is set, `quota` autocompletes that service's quota names, and the name is mapped to the quota code. Selecting by `quotaCode` still works and can be mixed with names. `@beesolve/aws-accounts/serviceQuotas` also re-exports `serviceQuotaCodesByName`, `serviceQuotaServices` and the `ServiceQuotaByName`, `ServiceQuotaByCode`, `ServiceQuotaName` and `ServiceQuotaService` types.

## 1.11.2

### Patch Changes

- 30f3867: Ship type declarations for `@beesolve/aws-accounts/serviceQuotas`. Without them the generated `aws.config.types.ts` could not resolve the module, so `quotaCode` in `withServiceQuotas()` was typed as `string` instead of the quota code picklist.

## 1.11.1

### Patch Changes

- 9a300ac: Fix the Service Quotas request template: its APIs only work through `us-east-1`, so `plan` and `apply` failed with "Quota templates are not available in Region" when the Lambda ran elsewhere. The Lambda now always calls the template APIs in `us-east-1` and sets the target region on each entry.
- ec79109: Document the `quotas request` command in the README commands table.

## 1.11.0

### Minor Changes

- ee205ae: Service quota increases for new and existing accounts.

  - `withServiceQuotas()` (new `./serviceQuotas` export) declares quotas by code, with a global region list that a quota can override. The quota code is a picklist of all adjustable account-level quotas, taken from the new `@beesolve/service-quotas-ts` package (generated nightly from the Service Quotas API).
  - `plan` and `apply` keep an organization-wide Service Quotas request template in sync, so AWS requests the quotas for every account created afterwards.
  - `quotas request [--account <name|id>] [--dry-run]` raises the quotas in existing accounts through the new `BeesolveServiceQuotasRole`, which the `service-quotas-access` StackSet deploys.
  - Run `upgrade` after installing this version so the Lambda role gets the Service Quotas permissions.

## 1.10.0

### Minor Changes

- 47a70dd: Safer `apply`, a longer-running Lambda and Node.js 26.

  Fixes

  - `scan` and `apply` no longer erase the recorded StackSet deployments (`deployedStackSets`, `pendingStackSetOperations`). Previously the documented `scan` recovery path made the next `plan` redeploy StackSets.
  - The FAQ and error messages no longer point at a non-existent `--instance-arn` flag. `bootstrap` now sets `IDENTITY_CENTER_INSTANCE_ARN` on the Lambda, which is how an instance is pinned.
  - `--json` was documented but never implemented. It is removed from the docs, and the CLI now rejects it.

  Behavior changes

  - `apply` always fetches fresh state (it no longer uses the cache) and sends the state ETag. The Lambda answers `staleState` and applies nothing if the stored state changed since the plan.
  - The Lambda enforces `allowDestructive` itself and refuses destructive operations without it.
  - The Lambda stops between operations when little time is left, saves its progress and reports `operationsRemaining`. Run `apply` again to continue; StackSet deployment waits until everything is applied.
  - Default Lambda timeout is 1800 seconds (the AWS maximum) and the runtime is `nodejs26.x`. `upgrade` moves existing functions to both and raises a 300 second timeout to 1800. `lambdaTimeoutSeconds` in `aws.context.json` is now limited to 1 to 1800.
  - The state bucket gets versioning, default encryption and a public access block. Deleting it now requires deleting object versions first, see `docs/uninstall.md`.
  - Scans run reads in parallel with a bounded limit, and the Lambda SDK clients retry up to 10 times.
  - The npm version check has a 3 second timeout, can be disabled with `AWS_ACCOUNTS_DISABLE_VERSION_CHECK=1` or `NO_UPDATE_NOTIFIER=1`, compares versions properly, and stores its timestamp in `~/.cache/aws-accounts/` instead of `aws.context.json`.
  - Run `upgrade` after installing this version. A CLI and a Lambda from different versions can fail response validation.

  Tooling

  - Dependencies updated and pinned to exact versions. Node.js 24 or newer is required (`engines`), development uses mise with Node.js 26.

## 1.9.6

### Patch Changes

- fbe2edb: `bootstrap` now records the detected IAM Identity Center instance in `aws.context.json` instead of a `pending` placeholder. On a fresh setup this was why the `OrganizationManagement` and `OrganizationRemoteManagement` permission sets were not created, and re-running `bootstrap` after recreating Identity Center kept a stale instance ARN.
- 3dffcb7: Add how-to guides for starting from a brand-new AWS account and for adopting an existing Organization and Identity Center, including how resources created by hand are treated. Fix the role policy name in the uninstall instructions.
- fbe2edb: - `drift` now reports account differences (email, tags, alternate contacts), not only added or missing accounts. Previously `plan` could propose a tag change that `drift` did not show.
  - `plan`/`apply`/`drift`/`scan` now write the real Graveyard OU id into `aws.context.json` once it exists, replacing the `pending` placeholder left by `bootstrap`.
  - `bootstrap` stops when you decline to create the missing AWS Organization instead of continuing to the Identity Center step.
  - Clarified that `--refresh` re-fetches the Lambda-stored state and does not re-read live AWS (`scan` does). Fixed the apply-failure hint that referenced a non-existent `scan --refresh`.
- fbe2edb: `bootstrap` now enables trusted access for AWS Account Management (`account.amazonaws.com`). Without it, `scan` failed with `Your organization must first enable trusted access with AWS Account Management` as soon as the organization contained a member account, because alternate contacts of member accounts are read through the Account Management API. Existing deployments: re-run `bootstrap`.
- fbe2edb: Fix the first permission-set assignment into the management account of a fresh Identity Center failing with `AccessDenied` on `iam:CreateSAMLProvider`. The Lambda execution role now also holds the IAM write actions Identity Center needs to create the `AWSSSO_*_DO_NOT_DELETE` SAML provider and `AWSReservedSSO_*` roles, scoped to those resources. Run `upgrade` to reapply the policy on existing deployments.

## 1.9.5

### Patch Changes

- 7675b55: Ship agent-readable documentation (DOCS.md + docs/how-to guides) inside the published tarball so AI agents can learn the CLI and library API directly from node_modules.

## 1.9.4

### Patch Changes

- f556605: Fix first-time permission-set assignment into the management account failing with `AccessDenied` on `iam:GetSAMLProvider`. The Lambda execution role policy now includes `iam:GetSAMLProvider` (plus the related `iam:GetRole`/`iam:ListRolePolicies`/`iam:ListAttachedRolePolicies`/`iam:ListRoleTags` reads) needed when Identity Center provisions the permission-set role in the management account. Run `upgrade` to reapply the policy on existing deployments.

  Add Identity Center sign-in setup guidance to `bootstrap`. Two Console-only settings silently break users created via `aws.config.ts`: MFA enforcement defaults to blocking sign-in for users with no registered device, and API-created users receive no password or invitation email unless "Send email OTP" is enabled. Bootstrap now prints reminders to (1) allow MFA self-registration and enable authenticator apps, and (2) enable "Send email OTP" — neither has an API. Documented an up-front "Before you start: IAM Identity Center setup" prerequisites section and troubleshooting entries for both failure modes in the getting-started guide.

## 1.9.3

### Patch Changes

- 6e0da9d: Fix scpCollection subpath export by generating .d.ts declarations. Wire `scps` export into the generated `aws.config.types.ts` template for typed OU/account autocompletion. Fix `logGroupArn` property access in `ensureLogGroup` (was incorrectly using `arn`).

## 1.9.2

### Patch Changes

- cc16151: Resolve all oxlint errors and warnings (728 → 0). Migrate mock.module to new exports API, replace any with unknown, add typed test helpers, remove dead code.

## 1.9.1

### Patch Changes

- 42998b4: refactor + tests

## 1.7.4

### Patch Changes

- e71e0c5: Fix `policies.permissionSet.*` helpers to use `IamPolicyDocument` type instead of `Record<string, unknown>` so they're compatible with the `AwsConfig` schema.

## 1.7.3

### Patch Changes

- ce70474: Type-check config passed to `withSecurityBaseline` against `AwsConfig` so assignments get autocomplete for accounts, groups, and permissionSets.

## 1.7.2

### Patch Changes

- 38ad874: Fix false drift for permission sets with optional fields (inlinePolicy, sessionDuration, permissionsBoundary) by treating undefined values as absent keys.

## 1.7.1

### Patch Changes

- 6084fd6: Fix false drift detections caused by object key ordering differences between user config and AWS API responses.

## 1.7.0

### Minor Changes

- 44fd680: Reworked `drift` command to compare your `aws.config.ts` against live AWS state and output ready-to-paste TypeScript snippets showing additions, removals, and modifications needed to bring your config in sync.
- f854bcc: Remove `aws.config.generated.ts` intermediary — `init` now writes directly to `aws.config.ts`. The `--update` flag is removed since the `drift` command replaces that workflow.

## 1.6.0

### Minor Changes

- 56adb49: Add security baseline StackSet deployments, Config aggregator, delivery bucket creation, async StackSet tracking, CloudWatch log group management, cross-account role assumption, and declaration generation for the security sub-path export.

## 1.5.0

### Minor Changes

- 3a52050: Add reusable SCP pattern builders via `@beesolve/aws-accounts/policies` sub-path export. First pattern: `scp.blockExpensiveResources()` — generates a deny-by-default SCP that blocks Bedrock, GPU/accelerator EC2 instances, SageMaker, ECS, and expensive purchases, with per-account exemptions.

## 1.4.0

### Minor Changes

- 8183e10: Improve CLI user-facing messages and add progress feedback for long-running operations.

  - `plan` and `apply` now explain why there are no changes and what to do next instead of printing bare "No changes."
  - Cache age is shown when using cached state, with a hint to use `--refresh`
  - Destructive operations are now blocked at the CLI level before invoking Lambda if `--allow-destructive` is not passed
  - Unsupported diffs list now includes a note that manual AWS Console action is required
  - Apply partial failure now suggests running `scan --refresh` before retrying
  - Version mismatch warning is printed before command output instead of after
  - Progress timers print elapsed time every 5 seconds during `apply`, `scan`, `init`, `drift`, and remote state fetch
  - Redundant "State cache updated." after a successful `apply` is suppressed

### Patch Changes

- 751aed6: Fix regenerate crashing when account or OU names have been renamed in aws.config.ts. The generated config file no longer validates itself against the stale types schema at load time; validation happens in the CLI command instead.
- 9eb1c55: Add TTL-gated npm registry version check on CLI start. When a newer version of @beesolve/aws-accounts is available, a one-line upgrade notice is printed at most once per 24 hours.

## 1.3.1

### Patch Changes

- cdc83ec: Fix regenerate crashing when account or OU names have been renamed in aws.config.ts. The generated config file no longer validates itself against the stale types schema at load time; validation happens in the CLI command instead.

## 1.3.0

### Minor Changes

- de4e760: Resolve same-plan OU dependencies: new OUs and accounts/moves targeting them can now be planned and applied in a single cycle instead of requiring two separate plan/apply runs.

### Patch Changes

- 23583ec: Fix scan crash when a permission set has no permissions boundary configured.

## 1.2.1

### Patch Changes

- 4d9539e: Fix help text to show the actual command name instead of `npm run cli --`, and simplify config regeneration to use the model schema directly.
