# How to: Raise service quotas for new and existing accounts

> Full source: https://github.com/BeeSolve/aws-accounts/tree/main/src/serviceQuotas.ts

New AWS accounts start with low quotas (for example 10 concurrent Lambda executions, which also caps function memory at 3008 MB). `withServiceQuotas()` declares the quotas you want, `plan` and `apply` keep an organization-wide Service Quotas request template in sync, and `quotas request` raises them in accounts that already exist.

## Prerequisites

- A bootstrapped project (`bootstrap` done, Lambda deployed). Run `upgrade` after installing a version that includes this feature, so the Lambda role gets the Service Quotas permissions.
- The generated `aws.config.types.ts` is up to date (`apply` and `regenerate` rewrite it).

## Steps

### 1. Declare the quotas

```ts
import { withServiceQuotas } from "./aws.config.types.js";

export default withServiceQuotas(config, {
  regions: ["eu-central-1", "us-east-1"],
  quotas: [
    { service: "lambda", quota: "Concurrent executions", value: 1000 },
    {
      service: "lambda",
      quota: "Function and layer storage",
      value: 500,
      regions: ["eu-central-1"],
    },
    { quotaCode: "L-0263D0A3", value: 10 }, // EC2-VPC Elastic IPs
  ],
});
```

- Select a quota by `service` and `quota` name. `service` is a picklist of service codes. Once it is set, `quota` autocompletes that service's quota names only. `withServiceQuotas` maps the name to the quota code.
- Or select it by `quotaCode`, a picklist of every quota code. Codes never change. AWS can rename a quota, and a renamed quota makes the config fail until you pick the new name, so use `quotaCode` when that matters to you.
- When AWS gives two quotas of one service the same name, both names get the code appended, for example `"Replenishment rate of SetKeepJobFlowAliveWhenNoSteps calls (L-BC4C3BE9)"`.
- The quotas are every quota that Service Quotas reports as adjustable at account level. The catalog comes from `@beesolve/service-quotas-ts`, which is regenerated nightly, and `@beesolve/aws-accounts/serviceQuotas` re-exports it. The dependency uses a caret range, so a fresh install picks up the newest catalog. In an existing project, run `npm update @beesolve/service-quotas-ts` to make newly added quotas selectable.
- `regions` applies to every quota. A quota can override it with its own `regions`.
- Function memory has no quota of its own. AWS lifts the 3008 MB cap when Lambda "Concurrent executions" (`L-B99A9384`) is raised.
- `accessRoleTargets` (optional, default `["root"]`) chooses the OUs that receive the `BeesolveServiceQuotasRole` StackSet.

Wrap `withSecurityBaseline(...)` first if you use both: `withServiceQuotas(withSecurityBaseline(config, ...), ...)`.

### 2. Plan and apply

```sh
npx aws-accounts plan
npx aws-accounts apply
```

`apply` enables trusted access for `servicequotas.amazonaws.com`, associates the quota request template (Service Quotas manages it only through `us-east-1`, whatever regions you target), writes one entry per quota and region, and deploys the `service-quotas-access` StackSet. AWS files the requests automatically for accounts created after that.

Once the config uses `withServiceQuotas`, it owns the whole template. A template entry that is not in the config is removed, including entries created by hand in the console. Removing a quota or a region from the config therefore shows up in `plan` as `[quota-template] remove ...`, and `apply` needs `--allow-destructive` for it. Removal only stops the request for accounts created afterwards. It never lowers a quota in an existing account.

To empty the template, keep the wrapper with an empty list: `withServiceQuotas(config, { regions: [], quotas: [] })`. Without `withServiceQuotas` the template is left as it is.

### 3. Raise quotas in existing accounts

```sh
npx aws-accounts quotas request --dry-run
npx aws-accounts quotas request
npx aws-accounts quotas request --account Workload --account 123456789012
```

For each active account, region and quota the command reads the current value and requests the configured value only when the current one is lower and no open request for it exists. The management account uses the Lambda role directly. Other accounts are reached through `BeesolveServiceQuotasRole`, which the StackSet deploys. An account without that role is reported as `failed`, and the exit code is 1 when any item failed.

## Common Mistakes

- Accounts set up with 1.12.0 or older fail with `DependencyAccessDeniedException: Service-linked role creation access denied`, because their `BeesolveServiceQuotasRole` cannot create the Service Quotas service-linked role. Run `apply --redeploy-stacksets` once to update the role, wait for the StackSet to finish, then run `quotas request` again.
- Running `quotas request` before `apply` has deployed the StackSet: every member account fails with "Cannot assume BeesolveServiceQuotasRole".
- Expecting an instant result: AWS can approve automatically, open a Support case, or deny. Very new accounts often have increases denied until they have usage history.
- Using a quota code or name that is not in the installed catalog: the config does not type-check, and `withServiceQuotas` throws when it is loaded. For a new quota, run `npm update @beesolve/service-quotas-ts`. For a renamed one, pick the new name or switch to `quotaCode`.
