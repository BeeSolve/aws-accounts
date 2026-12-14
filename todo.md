# Todo

## In Progress (has plan)

- [ ] Root access management + password policy — see `.kiro/plans/root-access-password-policy.md`
  - Enable centralized root credentials management (disable root for member accounts)
  - Deploy IAM password policy to all accounts via Lambda assume-role
  - `scp.denyRootWithoutMfa()` already implemented
  - `withSecurityBaseline({ rootAccessManagement: { enabled: true } })` registers delegated admin

## Backlog

- [ ] `destroy` command — see `.kiro/plans/resource-cleanup-destroy.md`
- [ ] Integration tests for security baseline — Task 11 in `.kiro/plans/security-baseline-checklist.md`
- [ ] Decide whether `deleteAlternateContact` is destructive. `formatOperationLine` prints `[destructive]` but `isDestructiveOperation` (`src/operations.ts`) does not include it, so neither the CLI nor the Lambda gate it.
- [ ] Make `partialState` optional in the `operationFailed` response. `buildEmptyStateForError` in `src/lambdaClient.ts` invents a state (`organizationId: "o-test123"`) when the Lambda sends none, and the CLI would write it to the cache.
- [ ] Verify `updateExistingStackSet` in `src/lambda/stackSets.ts`: it calls `CreateStackInstances` for updates and treats `StackInstanceNotFoundException` as "instances already exist". Check this against real CloudFormation behavior.
- [ ] Make `dist-lambda/lambda.zip` reproducible (`scripts/buildLambda.ts` stamps the current time into the zip), then `upgrade` can skip an unchanged function.
- [ ] Split `src/awsConfig.ts` by responsibility (config loading, code generation, context file). The version check already moved to `src/versionCheck.ts`.
- [ ] Narrow the Lambda role where the API allows it (`cloudformation:*` StackSet actions use `Resource: "*"`).
- [ ] Fix the two oxlint warnings in `src/awsConfig.test.ts` (`void typesPath`, redundant type assertion) that appeared with oxlint 1.98.
