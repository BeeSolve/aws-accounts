# @beesolve/aws-accounts

[![npm version](https://img.shields.io/npm/v/@beesolve/aws-accounts)](https://www.npmjs.com/package/@beesolve/aws-accounts)
[![license](https://img.shields.io/npm/l/@beesolve/aws-accounts)](./LICENSE)

Config-driven management for AWS Organizations and IAM Identity Center. Define your org structure, accounts, permission sets, and access assignments in a single TypeScript file — then `plan` and `apply` changes like Terraform.

## Getting Started

### Path A: Fresh AWS Account (no organization yet)

Don't have an AWS account? [Create one here](https://portal.aws.amazon.com/billing/signup).

```bash
mkdir my-org && cd my-org
npm init -y && npm pkg set type=module
npm install @beesolve/aws-accounts typescript
git init && echo -e "node_modules/\n.remote-state-cache.json" > .gitignore

# Bootstrap handles everything: creates the Organization,
# guides you through enabling Identity Center, deploys infrastructure
npx aws-accounts bootstrap --region us-east-1

# Scan your org and generate the config file
npx aws-accounts init

# Edit aws.config.ts, then sync
npx aws-accounts plan
npx aws-accounts apply
```

The CLI will:

1. Detect no Organization exists and offer to create one (all features enabled)
2. Detect Identity Center is not enabled and provide Console instructions
3. Deploy the remote infrastructure (S3 bucket, IAM role, Lambda)

### Path B: Existing Organization

Prerequisites:

- **AWS Organization** with all features enabled
- **IAM Identity Center** enabled in the management account
- **AWS credentials** with management account access

```bash
mkdir my-org && cd my-org
npm init -y && npm pkg set type=module
npm install @beesolve/aws-accounts typescript
git init && echo -e "node_modules/\n.remote-state-cache.json" > .gitignore

npx aws-accounts bootstrap --region us-east-1
npx aws-accounts init

# aws.config.ts is now your source of truth
npx aws-accounts plan
npx aws-accounts apply
```

> **Detailed walkthrough:** See [Getting Started Guide](./docs/getting-started.md) for step-by-step instructions.
>
> **Want to remove this tool?** See [Uninstalling](./docs/uninstall.md) — the tool deploys minimal infrastructure and is easy to clean up.

## How It Works

1. **Bootstrap** (one-time) — deploys S3 bucket, IAM role, and Lambda to your AWS account
2. **Init** (one-time) — scans your org, generates `aws.config.ts` (your source of truth)
3. **Edit** — modify `aws.config.ts` to model your desired org structure
4. **Sync** — `plan` shows what will change; `apply` executes it

Requires **Node.js 24+** (tested on 24 and 26). The deployed Lambda runs on `nodejs26.x`.

## Commands

| Command          | Description                                                                                                 |
| ---------------- | ----------------------------------------------------------------------------------------------------------- |
| `bootstrap`      | One-time setup: creates Organization (if needed), guides Identity Center enablement, deploys infrastructure |
| `init`           | Scans live AWS state and generates `aws.config.ts` + `aws.config.types.ts`                                  |
| `regenerate`     | Refreshes `aws.config.types.ts` (picklists, autocomplete) from current config                               |
| `plan`           | Computes diff between desired config and actual AWS state                                                   |
| `apply`          | Executes planned operations via Lambda                                                                      |
| `upgrade`        | Updates the deployed Lambda function code                                                                   |
| `scan`           | Refreshes remote state in S3 (advanced/recovery use)                                                        |
| `drift`          | Shows what changed in AWS since last scan                                                                   |
| `validate`       | Validates `aws.config.ts` locally without hitting AWS                                                       |
| `config reveal`  | Copies default CloudFormation templates to your project for customization                                   |
| `graveyard`      | Lists accounts parked in the Graveyard OU                                                                   |
| `profile`        | Generates an AWS CLI SSO profile block from local state                                                     |
| `quotas request` | Raises the service quotas from `withServiceQuotas()` in existing accounts (`--account`, `--dry-run`)        |

## Configuration

After `init`, your project contains:

- **`aws.config.ts`** — your desired state: OUs, accounts, users, groups, permission sets, assignments
- **`aws.config.types.ts`** — generated types and helpers for IDE autocomplete

### Permission Sets

```ts
permissionSets: [
  {
    name: "AdminAccess",
    description: "Full administrator access",
    sessionDuration: "PT8H",
    awsManagedPolicies: ["arn:aws:iam::aws:policy/AdministratorAccess"],
    customerManagedPolicies: [],
  },
],
```

### IAM Policy Helpers

`aws.config.types.ts` exports `iam` helpers with service-scoped action autocomplete:

```ts
import { awsConfigSchema, iam, type AwsConfig } from "./aws.config.types.js";

Action: [iam.s3("GetObject"), iam.identitystore("CreateGroupMembership")];
```

## Supported Mutations

### AWS Organizations

- Create, rename, and delete OUs (delete requires `--allow-destructive`)
- Move accounts between OUs
- Create and rename member accounts
- Reconcile account resource tags and alternate contacts (billing, operations, security)
- Park removed accounts in a `Graveyard` OU (`--allow-destructive`)
- Create, update, attach, detach and delete organization policies: SCPs, RCPs, tag policies, AI services opt-out policies and backup policies (detach and delete require `--allow-destructive`)
- Register and deregister delegated administrators (deregistering requires `--allow-destructive`)
- Deploy the opt-in security baseline (CloudTrail, AWS Config, GuardDuty, root access management) through CloudFormation StackSets, see [Security Baseline](./docs/security-baseline.md)
- Keep an organization-wide Service Quotas request template for new accounts, and raise quotas in existing accounts with `quotas request`, see [Service Quotas](./docs/how-to/service-quotas.md)

### IAM Identity Center

- Create and delete users and groups
- Update user display name and email
- Update group descriptions
- Manage group memberships
- Create, update, and delete permission sets
- Set permission set session duration (ISO-8601, e.g. `"PT8H"` — default 1h, max 12h)
- Manage inline policies, AWS managed policies, and customer-managed policy references
- Set permission set permissions boundaries
- Configure attributes for access control (ABAC)
- Grant and revoke account assignments
- Reprovision changed permission sets

## Plan/Apply Safety

- `plan` uses the cached remote state while it is fresh (default 300 seconds, `--refresh` forces a fetch). The cache can lag behind changes made by other operators, so treat `plan` as a preview.
- `apply` never uses the cache. It fetches the stored state, computes the plan from it, and sends the state's ETag to the Lambda. If the stored state changed in the meantime (another operator applied, or `scan` ran), the Lambda refuses with "state changed" and applies nothing. Run `apply` again to review a fresh plan.
- Destructive operations require `--allow-destructive`. The CLI checks this, and the Lambda enforces it again before executing anything.
- Human-readable previews mark destructive operations explicitly.
- The Lambda has a time limit (30 minutes by default, the AWS maximum). Before each operation it checks the time left. If there is not enough for another slow operation (account creation can take minutes), it stops, saves the progress and reports how many operations remain. Run `apply` again to continue. StackSet deployment waits until all operations are applied.

### Recovery after failed apply

```bash
npx aws-accounts scan        # refresh state from live AWS
npx aws-accounts plan        # review remaining diff
npx aws-accounts apply       # re-apply
```

## CLI Options

```
npx aws-accounts <command> [options]

Options:
  --profile <name>          AWS profile (fallback: AWS_PROFILE)
  --region <region>         AWS region (fallback: AWS_REGION, AWS_DEFAULT_REGION)
  --yes                     Skip interactive confirmations
  --allow-destructive       Allow destructive operations (apply command)
  --redeploy-stacksets      Force re-deployment of security baseline StackSets (apply command)
  --ignore-unsupported      Proceed with non-destructive unsupported diffs (apply command)
  --account <name|id>       Limit `quotas request` to an account (repeatable)
  --dry-run                 Show what `quotas request` would request without requesting it
  --refresh                 Re-fetch the state stored by the Lambda (plan, drift). Does not re-read live AWS; run `scan` for that
  --sso-start-url <url>     IAM Identity Center access portal URL (fallback: AWS_SSO_START_URL)
  --sso-session <name>      SSO session name for profile output (fallback: AWS_SSO_SESSION; default: sso)
  --force                   Overwrite existing files (config reveal command)
  --help                    Show help
```

## IAM Permissions

The CLI delegates all AWS operations to a deployed Lambda. Day-to-day usage requires only:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": "lambda:InvokeFunction",
      "Resource": "arn:aws:lambda:*:*:function:beesolve-aws-accounts"
    }
  ]
}
```

`bootstrap` and `upgrade` require broader permissions (S3, IAM, Lambda, SSO).

Commands needing no AWS permissions: `regenerate`, `validate`, `graveyard`, `profile`, `config reveal`.

### Trust boundary: `lambda:InvokeFunction` is administrator access

The Lambda role can manage Organizations, IAM Identity Center and Account settings, deploy CloudFormation StackSets with IAM capabilities into member accounts, and assume `BeesolveSecuritySetupRole` in them. The Lambda accepts any valid request from anyone allowed to invoke it. It does not know who the caller is, and the `allowDestructive` flag in the request is supplied by the caller. The destructive-operation check protects against mistakes, it does not stop a caller who sends `allowDestructive: true`.

Grant `lambda:InvokeFunction` on `beesolve-aws-accounts` only to people and roles you would also trust with the Organization management account. The `OrganizationManagement` permission set that `bootstrap` creates carries that same trust.

### Lambda settings

`bootstrap` and `upgrade` deploy the function on `nodejs26.x` with a 1800 second (30 minute) timeout and 1024 MB of memory. Override them in `aws.context.json` under `deployment` (`lambdaTimeoutSeconds`, 1 to 1800, and `lambdaMemoryMb`), then run `upgrade`. `upgrade` raises a legacy 300 second timeout to 1800 seconds.

The state bucket has versioning, default encryption (SSE-S3) and a public access block enabled. The Lambda role cannot delete object versions, so earlier versions of `state.json` stay available for recovery.

## SCP Patterns

The generated `aws.config.types.ts` exports reusable policy builders:

```ts
import { policies } from "./aws.config.types.js";

policies: {
  serviceControlPolicies: [
    policies.scp.blockExpensiveResources({
      allowedEc2InstanceTypes: ["t3.micro", "t3.small", "t4g.medium"],
      targets: ["root"],
    }),
  ],
}
```

### SCP Collection

A comprehensive library of 28 production-ready SCPs organized by OU category (foundation, security, production, development, sandbox, suspended, infrastructure, modern). Based on the [Towards the Cloud SCP examples](https://towardsthecloud.com/blog/aws-scp-examples).

```ts
import { toScpCollection } from "@beesolve/aws-accounts/scpCollection";

const scps = toScpCollection<string, string>();

policies: {
  serviceControlPolicies: [
    scps.foundation.denyRootUser(),
    scps.foundation.denyUnsupportedRegions({ allowedRegions: ["eu-central-1", "us-east-1"] }),
    scps.foundation.preventLeavingOrganization(),
    scps.production.enforceEncryption({ targets: ["Production"] }),
    scps.development.preventExpensiveInstances({ targets: ["Development"] }),
    scps.suspended.completeLockdown({
      exemptRoles: ["arn:aws:iam::*:role/OrganizationAdmin"],
      targets: ["Suspended"],
    }),
  ],
}
```

See [SCP Collection](./docs/scp-collection.md) for the full reference with all 28 policies and options.

See [Security Baseline](./docs/security-baseline.md) for CloudTrail, AWS Config, GuardDuty, and root access management.

## FAQ

### I moved an account manually in the AWS Console. How do I fix my config?

Run `npx aws-accounts init` (delete `aws.config.ts` first). This rewrites config from live AWS state.

### What happens if I run `scan` + `regenerate`?

`regenerate` refreshes only types, not config. Use `init` to reset config to live state.

### Multiple Identity Center instances?

`scan` fails and lists the instance ARNs when it finds more than one. The Lambda picks the instance named in its `IDENTITY_CENTER_INSTANCE_ARN` environment variable. `bootstrap` sets this variable from the instance in `aws.context.json`, so after `bootstrap` the choice is fixed. There is no `--instance-arn` flag.

### How do I turn off the version check?

Set `AWS_ACCOUNTS_DISABLE_VERSION_CHECK=1` (or `NO_UPDATE_NOTIFIER=1`). By default the CLI asks the npm registry for the latest version at most once every 24 hours, with a 3 second timeout, and remembers the time in `~/.cache/aws-accounts/version-check.json` (or `$XDG_CACHE_HOME`).

## License

[MIT](./LICENSE)
