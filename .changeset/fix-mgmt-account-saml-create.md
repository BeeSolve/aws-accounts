---
"@beesolve/aws-accounts": patch
---

Fix the first permission-set assignment into the management account of a fresh Identity Center failing with `AccessDenied` on `iam:CreateSAMLProvider`. The Lambda execution role now also holds the IAM write actions Identity Center needs to create the `AWSSSO_*_DO_NOT_DELETE` SAML provider and `AWSReservedSSO_*` roles, scoped to those resources. Run `upgrade` to reapply the policy on existing deployments.
