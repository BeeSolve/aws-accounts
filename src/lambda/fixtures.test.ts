import {
  GetObjectCommand,
  PutObjectCommand,
  S3ServiceException,
  type S3Client,
} from "@aws-sdk/client-s3";

import type { StateFile } from "../state.js";

export const deployedStackSets = [{ name: "security-setup", targets: ["ou-1"] }];
export const pendingStackSetOperations = [
  { stackSetName: "security-setup", operationId: "op-1", startedAt: "2026-01-01T00:00:00.000Z" },
];

export function createState(): StateFile {
  return {
    version: "1",
    generatedAt: "2026-01-01T00:00:00.000Z",
    organization: {
      organizationId: "o-test",
      rootId: "r-root",
      organizationalUnits: [
        { id: "ou-eng", parentId: "r-root", arn: "arn:ou-eng", name: "Engineering" },
      ],
      accounts: [
        {
          id: "111111111111",
          arn: "arn:acct-1",
          name: "app-prod",
          email: "prod@example.com",
          state: "ACTIVE",
          tags: [],
          parentId: "ou-eng",
        },
      ],
    },
    identityCenter: {
      instanceArn: "arn:aws:sso:::instance/ssoins-1",
      identityStoreId: "d-1",
      users: [],
      groups: [],
      groupMemberships: [],
      permissionSets: [],
      accountAssignments: [],
      accessRoles: [],
      accessControlAttributes: [],
    },
    deployedStackSets,
    pendingStackSetOperations,
  };
}

export function createS3Store(props: { initial?: StateFile }): {
  client: S3Client;
  puts: Array<{ body: StateFile; ifMatch: string | undefined }>;
  replaceObject: () => void;
  read: () => StateFile | undefined;
} {
  let body = props.initial != null ? JSON.stringify(props.initial) : undefined;
  let version = 1;
  const puts = new Array<{ body: StateFile; ifMatch: string | undefined }>();
  const client = {
    send: async (command: unknown) => {
      if (command instanceof GetObjectCommand) {
        if (body == null) {
          throw Object.assign(new Error("The specified key does not exist."), {
            name: "NoSuchKey",
          });
        }
        const stored = body;
        return { Body: { transformToString: async () => stored }, ETag: `"etag-${version}"` };
      }
      if (command instanceof PutObjectCommand) {
        const ifMatch = command.input.IfMatch;
        if (ifMatch != null && ifMatch !== `"etag-${version}"`) {
          throw new S3ServiceException({
            name: "PreconditionFailed",
            $fault: "client",
            $metadata: { httpStatusCode: 412 },
          });
        }
        const putBody = command.input.Body;
        if (typeof putBody !== "string") {
          throw new Error("Expected a string body.");
        }
        body = putBody;
        version++;
        puts.push({ body: JSON.parse(body), ifMatch });
        return { ETag: `"etag-${version}"` };
      }
      throw new Error("Unexpected S3 command.");
    },
  };
  return {
    // eslint-disable-next-line typescript/no-unsafe-type-assertion
    client: client as unknown as S3Client,
    puts,
    replaceObject: () => {
      version++;
    },
    read: () => (body == null ? undefined : JSON.parse(body)),
  };
}
