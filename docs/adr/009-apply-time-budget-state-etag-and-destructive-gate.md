# ADR 009: Apply Time Budget, State ETag Binding and Server-Side Destructive Gate

## Status

Accepted

## Context

A review of the remote execution path found four weaknesses:

1. **Lost StackSet bookkeeping.** `scan` and `apply` rebuilt `state.json` from live AWS and the working state, which dropped `deployedStackSets` and `pendingStackSetOperations`. The documented recovery path (`scan`) and every `apply` erased the record that makes StackSet deployment idempotent.
2. **Hard timeouts.** The Lambda had a 300 second timeout while one `createAccount` can wait 300 seconds. All operations ran in one invocation and state was written once at the end, so a timeout left AWS changed and the state untouched.
3. **Stale plans.** `apply` used the local state cache (300 second TTL). The S3 ETag only protected the final state write. It did not prove that the operations were computed from the current state.
4. **Client-only destructive gate.** `allowDestructive` travelled in the request but the Lambda never read it.

## Decision

### State carry-over

`WorkingState` carries `deployedStackSets` and `pendingStackSetOperations` through `createWorkingState` and `materializeWorkingState`. `scan` reads the previous state first and copies both fields into the new one, then writes with `If-Match` so a concurrent writer is reported as `concurrencyConflict`.

### Time budget

- Default Lambda timeout is 1800 seconds, the Event Function maximum, on the `nodejs26.x` runtime. Sources: [Configure Lambda Event Function timeout](https://docs.aws.amazon.com/lambda/latest/dg/configuration-timeout.html) (maximum 1,800 seconds) and [Lambda Event Function runtimes](https://docs.aws.amazon.com/lambda/latest/dg/lambda-runtimes.html) (`nodejs26.x`, Amazon Linux 2023). Some other AWS pages still quote 15 minutes; the configuration page is authoritative. `upgrade` and `bootstrap` raise a legacy 300 second value to 1800. The context schema accepts 1 to 1800.
- `handler` passes `context.getRemainingTimeInMillis` to `apply`. Before every operation after the first, `apply` compares the remaining time with the slowest operation timeout plus a 60 second margin (360 seconds). When time is short it stops, writes the progress and returns `operationsRemaining`.
- The first operation always runs, so a function configured with a short timeout still makes progress on every invocation.
- The CLI reports the remaining count, skips the StackSet steps (they may target OUs created by the remaining operations) and asks the user to run `apply` again. A re-run recomputes the plan from the saved state, so no continuation token is needed.

### ETag binding

`apply` always fetches fresh state (never the cache) and keeps the `ETag` header of the pre-signed GET. It sends it as `expectedStateEtag`. The Lambda compares it with the ETag it reads and answers with the new error kind `staleState` before executing anything. Quotes are ignored when comparing. `plan` still uses the cache because it is read-only.

### Destructive gate

`isDestructiveOperation` moved to `operations.ts`, shared by the CLI and the Lambda. The Lambda rejects a request that contains destructive operations while `allowDestructive` is false, before reading state or calling AWS.

This is a safety net against mistakes and against CLI bugs, not an authorization control: the caller sets `allowDestructive`. The README documents that `lambda:InvokeFunction` on the function is administrator-equivalent, because the Lambda role manages Organizations, Identity Center and StackSets and the Lambda authenticates no one beyond IAM.

### Other changes in the same release

- Lambda SDK clients use `maxAttempts: 10` (standard retry mode).
- Scans use bounded concurrency (5 calls, 2 for per-permission-set detail calls).
- Bootstrap enables versioning, SSE-S3 and a public access block on the state bucket. Earlier versions of `state.json` remain recoverable.
- Bootstrap sets `IDENTITY_CENTER_INSTANCE_ARN` on the Lambda from `aws.context.json`; the documented multi-instance escape hatch did not exist before.

## Consequences

- An old CLI against a new Lambda (or the reverse) can fail response validation, because the apply request and response and the error kind enum gained fields. The existing version banner already tells users to run `upgrade` after installing a new CLI version.
- A large apply may take several `apply` runs. Each run is safe to repeat.
- Uninstalling must delete object versions and delete markers before the state bucket (see `docs/uninstall.md`).
- `deleteAlternateContact` is labelled `[destructive]` in plan output but is not classified as destructive by `isDestructiveOperation`. This ADR keeps the existing classification; changing it would make such plans require `--allow-destructive`.
