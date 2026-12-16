---
"@beesolve/aws-accounts": patch
---

`BeesolveServiceQuotasRole` may now create the Service Quotas service-linked role. The first quota request in an account creates that role, so `quotas request` failed with `DependencyAccessDeniedException: Service-linked role creation access denied` in accounts that had never requested a quota. Run `apply --redeploy-stacksets` once to update the role in existing accounts. Failed results now also show the current quota value.
