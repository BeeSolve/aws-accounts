---
"@beesolve/aws-accounts": minor
---

Service quota increases for new and existing accounts.

- `withServiceQuotas()` (new `./serviceQuotas` export) declares quotas by code, with a global region list that a quota can override. The quota code is a picklist of all adjustable account-level quotas, taken from the new `@beesolve/service-quotas-ts` package (generated nightly from the Service Quotas API).
- `plan` and `apply` keep an organization-wide Service Quotas request template in sync, so AWS requests the quotas for every account created afterwards.
- `quotas request [--account <name|id>] [--dry-run]` raises the quotas in existing accounts through the new `BeesolveServiceQuotasRole`, which the `service-quotas-access` StackSet deploys.
- Run `upgrade` after installing this version so the Lambda role gets the Service Quotas permissions.
