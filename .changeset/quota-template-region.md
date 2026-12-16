---
"@beesolve/aws-accounts": patch
---

Fix the Service Quotas request template: its APIs only work through `us-east-1`, so `plan` and `apply` failed with "Quota templates are not available in Region" when the Lambda ran elsewhere. The Lambda now always calls the template APIs in `us-east-1` and sets the target region on each entry.
