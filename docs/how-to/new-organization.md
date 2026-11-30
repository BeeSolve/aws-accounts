# How to: Start From a Brand-New AWS Account

> Full walkthrough: https://github.com/BeeSolve/aws-accounts/tree/main#getting-started

Use this when the AWS account has no Organization and no IAM Identity Center. `bootstrap` creates the Organization for you. Identity Center cannot be created by API in a management account, so one Console click is required.

## Prerequisites

- Node.js 24+
- Credentials for the account that will become the management account (an admin user or role; the root user also works)
- Choose one home region for Identity Center and use it for every command (the examples use `eu-central-1`)

## Steps

### 1. Install the CLI

```sh
mkdir my-org && cd my-org
npm init -y && npm pkg set type=module
npm install @beesolve/aws-accounts typescript
```

### 2. Bootstrap

```sh
npx aws-accounts bootstrap --region eu-central-1
```

Bootstrap does these things in order:

1. Creates an Organization with all features if none exists (asks first; pass `--yes` to skip the prompt). Declining stops bootstrap.
2. Enables trusted access for AWS Account Management (`account.amazonaws.com`).
3. Checks for IAM Identity Center. If it is missing, bootstrap prints the Console link and stops (or waits for Enter in an interactive terminal).

### 3. Enable Identity Center in the Console

`CreateInstance` is rejected for a management account, so there is no API for this step.

1. Open `https://<region>.console.aws.amazon.com/singlesignon/home`
2. Click **Enable** and choose a **single-region** instance with the default "Identity Center directory" source. Multi-region instances are not covered by this tool's tests.
3. Re-run `npx aws-accounts bootstrap --region eu-central-1`.

The second run deploys the state bucket, IAM role and Lambda, writes `aws.context.json`, and creates the `OrganizationManagement` and `OrganizationRemoteManagement` permission sets.

### 4. Allow new users to sign in

Two Identity Center settings have no API. Bootstrap prints them again; set both or users created from your config cannot sign in:

- Authentication, Multi-factor authentication: "Require them to register an MFA device at sign-in", with "Authenticator apps" enabled.
- Standard authentication: enable "Send email OTP".

### 5. Generate the config and apply changes

```sh
npx aws-accounts init
```

Edit `aws.config.ts` (OUs, accounts, users, groups, assignments), then:

```sh
npx aws-accounts regenerate
npx aws-accounts plan
npx aws-accounts apply
```

## Common Pitfalls

- `bootstrap` in non-interactive mode exits with an error while Identity Center is missing. Enable it, then re-run.
- The first assignment of a permission set into the management account makes Identity Center create a SAML provider and a role there. The Lambda role needs the IAM permissions from the current version. On an older deployment, run `npx aws-accounts upgrade`.
- Closed accounts stay in the Organization for up to 90 days, so an Organization cannot be deleted right after closing its accounts.

## See Also

- [Getting Started](./getting-started.md)
- [Adopt an Existing Organization](./existing-organization.md)
