---
"@beesolve/aws-accounts": minor
---

`withServiceQuotas()` selects quotas by service and name, for example `{ service: "lambda", quota: "Concurrent executions", value: 1000 }`. Once `service` is set, `quota` autocompletes that service's quota names, and the name is mapped to the quota code. Selecting by `quotaCode` still works and can be mixed with names. `@beesolve/aws-accounts/serviceQuotas` also re-exports `serviceQuotaCodesByName`, `serviceQuotaServices` and the `ServiceQuotaByName`, `ServiceQuotaByCode`, `ServiceQuotaName` and `ServiceQuotaService` types.
