---
"@beesolve/aws-accounts": minor
---

`plan` and `apply` now remove Service Quotas template entries that are no longer in `withServiceQuotas()`, in every region. Removals are destructive: `plan` lists them as `[quota-template] remove ...` and `apply` needs `--allow-destructive`, which the Lambda also enforces. Template entries created outside this tool are removed too once the config uses `withServiceQuotas()`; a config without it leaves the template untouched. Run `upgrade` after installing so the Lambda role may delete template entries.
