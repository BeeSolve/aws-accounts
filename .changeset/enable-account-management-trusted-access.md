---
"@beesolve/aws-accounts": patch
---

`bootstrap` now enables trusted access for AWS Account Management (`account.amazonaws.com`). Without it, `scan` failed with `Your organization must first enable trusted access with AWS Account Management` as soon as the organization contained a member account, because alternate contacts of member accounts are read through the Account Management API. Existing deployments: re-run `bootstrap`.
