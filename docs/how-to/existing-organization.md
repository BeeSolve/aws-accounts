# How to: Adopt an Existing Organization and Identity Center

> Full walkthrough: https://github.com/BeeSolve/aws-accounts/tree/main#getting-started

Use this when the management account already has an Organization (all features) and IAM Identity Center, possibly with accounts, users and permission sets created by hand. The CLI reads the live state and writes it into `aws.config.ts`, so nothing is changed until you edit the config and apply.

## Prerequisites

- Node.js 24+
- Credentials for the management account
- An Organization with all features enabled and a single Identity Center instance

## Steps

### 1. Install and bootstrap

```sh
npm install @beesolve/aws-accounts typescript
npx aws-accounts bootstrap --region <identity-center-region>
```

Bootstrap detects the existing Organization and Identity Center, enables trusted access for AWS Account Management, deploys the Lambda and state bucket, and creates the two tool permission sets if they are missing. It is safe to re-run; it also updates an older deployment to the installed version.

### 2. Capture the live state

```sh
npx aws-accounts init
```

`init` writes `aws.config.ts` and `aws.config.types.ts` from what exists in AWS. Run `plan` next. It must report `No changes`. If it does not, `drift` shows what differs.

### 3. Change things through the config

Edit `aws.config.ts`, run `regenerate` if you added names that other entries refer to, then:

```sh
npx aws-accounts plan
npx aws-accounts apply
```

## Resources created outside the config

The config is the source of truth, so anything in AWS that is not in `aws.config.ts` is planned for removal:

| Resource created by hand                          | What `plan` does                           |
| ------------------------------------------------- | ------------------------------------------ |
| Account                                           | Moves it to the Graveyard OU (destructive) |
| OU, IdC user, group, permission set               | Deletes it (destructive)                   |
| Changed tags, OU placement, permission set fields | Reverts to the config values               |

Destructive operations need `apply --allow-destructive`. To keep a resource, add it to `aws.config.ts` (the entry `drift` prints can be pasted as is). Then `plan` shows no operation for it.

## Common Pitfalls

- `plan --refresh` and `drift --refresh` re-fetch the state the Lambda stored. They do not re-read live AWS. After changes made in the Console or CLI, run `npx aws-accounts scan` first.
- `drift` compares config to the last scanned state. Run `scan` before it when in doubt.
- If an `apply` fails part-way, run `scan`, then `plan`, then `apply` again.
- `apply` always fetches fresh state and refuses to run if the stored state changed after it computed the plan. Run it again to review a new plan.
- If the Lambda runs short of time it saves its progress and stops with a count of remaining operations. Run `apply` again to continue. This is not a failure.
- `apply` needs `--allow-destructive` for deletions. The Lambda enforces this too.

## See Also

- [Getting Started](./getting-started.md)
- [Start From a Brand-New AWS Account](./new-organization.md)
