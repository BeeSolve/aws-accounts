import assert from "node:assert/strict";
import test from "node:test";

import type { AccountClient } from "@aws-sdk/client-account";
import type { IdentitystoreClient } from "@aws-sdk/client-identitystore";
import type { OrganizationsClient } from "@aws-sdk/client-organizations";
import type { SSOAdminClient } from "@aws-sdk/client-sso-admin";

import type { Operation } from "../operations.js";
import {
  createS3Store,
  createState,
  deployedStackSets,
  pendingStackSetOperations,
} from "./fixtures.test.js";
import { apply, scan } from "./state.js";

const bucket = "test-bucket";

function createAwsClients(props?: { onFirstCall?: () => void }): {
  organizationsClient: OrganizationsClient;
  ssoAdminClient: SSOAdminClient;
  identityStoreClient: IdentitystoreClient;
  accountClient: AccountClient;
  organizationsCommands: Array<string>;
} {
  const organizationsCommands = new Array<string>();
  let firstCall = true;
  const notFound = Object.assign(new Error("not found"), { name: "ResourceNotFoundException" });
  const organizations = {
    send: async (command: { constructor: { name: string } }) => {
      organizationsCommands.push(command.constructor.name);
      if (firstCall) {
        firstCall = false;
        props?.onFirstCall?.();
      }
      const name = command.constructor.name;
      if (name === "ListRootsCommand") return { Roots: [{ Id: "r-root" }] };
      if (name === "DescribeOrganizationCommand") {
        return { Organization: { Id: "o-test", MasterAccountId: "111111111111" } };
      }
      if (name === "ListAccountsCommand") {
        return {
          Accounts: [
            {
              Id: "111111111111",
              Arn: "arn:acct-1",
              Name: "app-prod",
              Email: "prod@example.com",
              State: "ACTIVE",
            },
          ],
        };
      }
      if (name === "ListParentsCommand") return { Parents: [{ Id: "r-root" }] };
      return {};
    },
  };
  const sso = {
    send: async (command: { constructor: { name: string } }) => {
      const name = command.constructor.name;
      if (name === "ListInstancesCommand") {
        return {
          Instances: [{ InstanceArn: "arn:aws:sso:::instance/ssoins-1", IdentityStoreId: "d-1" }],
        };
      }
      if (name === "DescribeInstanceAccessControlAttributeConfigurationCommand") throw notFound;
      return {};
    },
  };
  const account = {
    send: async () => {
      throw notFound;
    },
  };
  return {
    // eslint-disable-next-line typescript/no-unsafe-type-assertion
    organizationsClient: organizations as unknown as OrganizationsClient,
    // eslint-disable-next-line typescript/no-unsafe-type-assertion
    ssoAdminClient: sso as unknown as SSOAdminClient,
    // eslint-disable-next-line typescript/no-unsafe-type-assertion
    identityStoreClient: { send: async () => ({}) } as unknown as IdentitystoreClient,
    // eslint-disable-next-line typescript/no-unsafe-type-assertion
    accountClient: account as unknown as AccountClient,
    organizationsCommands,
  };
}

const tagOperations = (count: number): Array<Operation> =>
  Array.from({ length: count }, (_, index) => ({
    kind: "updateAccountTags" as const,
    accountId: "111111111111",
    accountName: "app-prod",
    tags: { step: String(index) },
  }));

const deleteOuOperation: Operation = {
  kind: "deleteOu",
  ouId: "ou-eng",
  ouName: "Engineering",
  parentOuId: "r-root",
  parentOuName: "root",
};

test("scan carries StackSet records over from the previous state", async () => {
  const store = createS3Store({ initial: createState() });

  const response = await scan({ s3Client: store.client, bucket, ...createAwsClients() });

  assert.equal(response.success, true);
  const written = store.read();
  assert.deepEqual(written?.deployedStackSets, deployedStackSets);
  assert.deepEqual(written?.pendingStackSetOperations, pendingStackSetOperations);
  assert.equal(store.puts[0].ifMatch, '"etag-1"');
});

test("scan works on a bucket without state and leaves the StackSet fields out", async () => {
  const store = createS3Store({});

  const response = await scan({ s3Client: store.client, bucket, ...createAwsClients() });

  assert.equal(response.success, true);
  const written = store.read();
  assert.equal(written?.deployedStackSets, undefined);
  assert.equal(written?.pendingStackSetOperations, undefined);
  assert.equal(store.puts[0].ifMatch, undefined);
});

test("scan reports a concurrency conflict when the state changes while scanning", async () => {
  const store = createS3Store({ initial: createState() });

  const response = await scan({
    s3Client: store.client,
    bucket,
    ...createAwsClients({ onFirstCall: store.replaceObject }),
  });

  assert.equal(response.success, false);
  assert.ok("error" in response && response.error.kind === "concurrencyConflict");
});

test("apply keeps StackSet records in the state it writes back", async () => {
  const store = createS3Store({ initial: createState() });

  const response = await apply({
    s3Client: store.client,
    bucket,
    operations: tagOperations(1),
    allowDestructive: false,
    ...createAwsClients(),
  });

  assert.equal(response.success, true);
  assert.deepEqual(store.read()?.deployedStackSets, deployedStackSets);
  assert.deepEqual(store.read()?.pendingStackSetOperations, pendingStackSetOperations);
  assert.ok("state" in response && response.state.deployedStackSets != null);
});

test("apply refuses destructive operations without allowDestructive before touching anything", async () => {
  const store = createS3Store({ initial: createState() });
  const clients = createAwsClients();

  const response = await apply({
    s3Client: store.client,
    bucket,
    operations: [...tagOperations(1), deleteOuOperation],
    allowDestructive: false,
    ...clients,
  });

  assert.ok("error" in response && response.error.kind === "validation");
  assert.match(String("error" in response && response.error.message), /deleteOu/);
  assert.equal(store.puts.length, 0);
  assert.deepEqual(clients.organizationsCommands, []);
});

test("apply executes destructive operations when allowDestructive is set", async () => {
  const store = createS3Store({ initial: createState() });

  const response = await apply({
    s3Client: store.client,
    bucket,
    operations: [deleteOuOperation],
    allowDestructive: true,
    ...createAwsClients(),
  });

  assert.equal(response.success, true);
  assert.deepEqual(store.read()?.organization.organizationalUnits, []);
});

test("apply rejects a plan that was computed from different stored state", async () => {
  const store = createS3Store({ initial: createState() });
  const clients = createAwsClients();

  const response = await apply({
    s3Client: store.client,
    bucket,
    operations: tagOperations(1),
    allowDestructive: false,
    expectedStateEtag: '"etag-0"',
    ...clients,
  });

  assert.ok("error" in response && response.error.kind === "staleState");
  assert.equal(store.puts.length, 0);
  assert.deepEqual(clients.organizationsCommands, []);
});

test("apply accepts the expected ETag with or without surrounding quotes", async () => {
  const store = createS3Store({ initial: createState() });

  const response = await apply({
    s3Client: store.client,
    bucket,
    operations: tagOperations(1),
    allowDestructive: false,
    expectedStateEtag: "etag-1",
    ...createAwsClients(),
  });

  assert.equal(response.success, true);
});

test("apply stops between operations when the time budget is exhausted and persists progress", async () => {
  const store = createS3Store({ initial: createState() });

  const response = await apply({
    s3Client: store.client,
    bucket,
    operations: tagOperations(3),
    allowDestructive: false,
    getRemainingTimeInMillis: () => 30_000,
    ...createAwsClients(),
  });

  assert.ok("operationsCompleted" in response);
  assert.equal(response.operationsCompleted, 1, "always completes at least one operation");
  assert.equal("operationsRemaining" in response ? response.operationsRemaining : undefined, 2);
  assert.deepEqual(store.read()?.organization.accounts[0].tags, [{ key: "step", value: "0" }]);
});

test("apply runs every operation when enough time remains", async () => {
  const store = createS3Store({ initial: createState() });

  const response = await apply({
    s3Client: store.client,
    bucket,
    operations: tagOperations(3),
    allowDestructive: false,
    getRemainingTimeInMillis: () => 1_800_000,
    ...createAwsClients(),
  });

  assert.ok("operationsCompleted" in response);
  assert.equal(response.operationsCompleted, 3);
  assert.equal("operationsRemaining" in response, false);
});
