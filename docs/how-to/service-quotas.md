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
    { quotaCode: "L-B99A9384", value: 1000 },
    { quotaCode: "L-2ACBD22F", value: 500, regions: ["eu-central-1"] },
  ],
});
```

- `quotaCode` is a picklist of every quota that Service Quotas reports as adjustable at account level. The catalog comes from `@beesolve/service-quotas-ts`, which is regenerated nightly. `serviceQuotaCatalog` and `serviceQuotaCodes` are re-exported from `@beesolve/aws-accounts/serviceQuotas`. The dependency uses a caret range, so a fresh install picks up the newest catalog. In an existing project, run `npm update @beesolve/service-quotas-ts` to make newly added quotas selectable.
- `regions` applies to every quota. A quota can override it with its own `regions`.
- `L-B99A9384` is Lambda "Concurrent executions". Function memory has no quota of its own. AWS lifts the 3008 MB cap when concurrency is raised.
- `accessRoleTargets` (optional, default `["root"]`) chooses the OUs that receive the `BeesolveServiceQuotasRole` StackSet.

Wrap `withSecurityBaseline(...)` first if you use both: `withServiceQuotas(withSecurityBaseline(config, ...), ...)`.

### 2. Plan and apply

```sh
npx aws-accounts plan
npx aws-accounts apply
```

`apply` enables trusted access for `servicequotas.amazonaws.com`, associates the quota request template (Service Quotas manages it only through `us-east-1`, whatever regions you target), writes one entry per quota and region, and deploys the `service-quotas-access` StackSet. AWS files the requests automatically for accounts created after that. Entries removed from the config are not deleted from the template.

### 3. Raise quotas in existing accounts

```sh
npx aws-accounts quotas request --dry-run
npx aws-accounts quotas request
npx aws-accounts quotas request --account Workload --account 123456789012
```

For each active account, region and quota the command reads the current value and requests the configured value only when the current one is lower and no open request for it exists. The management account uses the Lambda role directly. Other accounts are reached through `BeesolveServiceQuotasRole`, which the StackSet deploys. An account without that role is reported as `failed`, and the exit code is 1 when any item failed.

## Common Mistakes

- Running `quotas request` before `apply` has deployed the StackSet: every member account fails with "Cannot assume BeesolveServiceQuotasRole".
- Expecting an instant result: AWS can approve automatically, open a Support case, or deny. Very new accounts often have increases denied until they have usage history.
- Using a quota code that is not in the installed catalog: `withServiceQuotas` throws when the config is loaded. Run `npm update @beesolve/service-quotas-ts`.
