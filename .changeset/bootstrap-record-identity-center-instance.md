---
"@beesolve/aws-accounts": patch
---

`bootstrap` now records the detected IAM Identity Center instance in `aws.context.json` instead of a `pending` placeholder. On a fresh setup this was why the `OrganizationManagement` and `OrganizationRemoteManagement` permission sets were not created, and re-running `bootstrap` after recreating Identity Center kept a stale instance ARN.
