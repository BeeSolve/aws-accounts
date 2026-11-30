---
"@beesolve/aws-accounts": patch
---

- `drift` now reports account differences (email, tags, alternate contacts), not only added or missing accounts. Previously `plan` could propose a tag change that `drift` did not show.
- `plan`/`apply`/`drift`/`scan` now write the real Graveyard OU id into `aws.context.json` once it exists, replacing the `pending` placeholder left by `bootstrap`.
- `bootstrap` stops when you decline to create the missing AWS Organization instead of continuing to the Identity Center step.
- Clarified that `--refresh` re-fetches the Lambda-stored state and does not re-read live AWS (`scan` does). Fixed the apply-failure hint that referenced a non-existent `scan --refresh`.
