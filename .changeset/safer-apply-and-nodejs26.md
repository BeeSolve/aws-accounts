---
"@beesolve/aws-accounts": minor
---

Safer `apply`, a longer-running Lambda and Node.js 26.

Fixes

- `scan` and `apply` no longer erase the recorded StackSet deployments (`deployedStackSets`, `pendingStackSetOperations`). Previously the documented `scan` recovery path made the next `plan` redeploy StackSets.
- The FAQ and error messages no longer point at a non-existent `--instance-arn` flag. `bootstrap` now sets `IDENTITY_CENTER_INSTANCE_ARN` on the Lambda, which is how an instance is pinned.
- `--json` was documented but never implemented. It is removed from the docs, and the CLI now rejects it.

Behavior changes

- `apply` always fetches fresh state (it no longer uses the cache) and sends the state ETag. The Lambda answers `staleState` and applies nothing if the stored state changed since the plan.
- The Lambda enforces `allowDestructive` itself and refuses destructive operations without it.
- The Lambda stops between operations when little time is left, saves its progress and reports `operationsRemaining`. Run `apply` again to continue; StackSet deployment waits until everything is applied.
- Default Lambda timeout is 1800 seconds (the AWS maximum) and the runtime is `nodejs26.x`. `upgrade` moves existing functions to both and raises a 300 second timeout to 1800. `lambdaTimeoutSeconds` in `aws.context.json` is now limited to 1 to 1800.
- The state bucket gets versioning, default encryption and a public access block. Deleting it now requires deleting object versions first, see `docs/uninstall.md`.
- Scans run reads in parallel with a bounded limit, and the Lambda SDK clients retry up to 10 times.
- The npm version check has a 3 second timeout, can be disabled with `AWS_ACCOUNTS_DISABLE_VERSION_CHECK=1` or `NO_UPDATE_NOTIFIER=1`, compares versions properly, and stores its timestamp in `~/.cache/aws-accounts/` instead of `aws.context.json`.
- Run `upgrade` after installing this version. A CLI and a Lambda from different versions can fail response validation.

Tooling

- Dependencies updated and pinned to exact versions. Node.js 24 or newer is required (`engines`), development uses mise with Node.js 26.
