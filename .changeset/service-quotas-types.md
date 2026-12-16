---
"@beesolve/aws-accounts": patch
---

Ship type declarations for `@beesolve/aws-accounts/serviceQuotas`. Without them the generated `aws.config.types.ts` could not resolve the module, so `quotaCode` in `withServiceQuotas()` was typed as `string` instead of the quota code picklist.
