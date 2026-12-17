---
"@beesolve/aws-accounts": patch
---

Depend on `@beesolve/iam-policy-ts@^26.12.17` instead of the exact `26.12.12`, the same way as `@beesolve/service-quotas-ts`. New IAM actions in the nightly catalog now reach a fresh install without a new `aws-accounts` release; in an existing project run `npm update @beesolve/iam-policy-ts`. A yearly workflow opens a pull request that moves both catalogs to the next year's major version.
