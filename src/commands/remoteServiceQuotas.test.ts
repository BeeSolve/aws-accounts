import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { LambdaClient } from "@aws-sdk/client-lambda";

import { createCollectingLogger, mockClient } from "./remoteFixtures.test.js";
import {
  computeServiceQuotaTemplateChanges,
  displayServiceQuotaTemplateChanges,
  hasServiceQuotaTemplateRemovals,
} from "./remoteServiceQuotas.js";

type TemplateEntry = {
  region: string;
  serviceCode: string;
  quotaCode: string;
  desiredValue: number;
};

function lambdaReturning(props: { associated: boolean; entries: Array<TemplateEntry> }): {
  client: LambdaClient;
  payloads: Array<unknown>;
} {
  const payloads = new Array<unknown>();
  const client = mockClient<LambdaClient>(async (command: unknown) => {
    const input =
      command != null && typeof command === "object" && "input" in command ? command.input : null;
    const payload =
      input != null && typeof input === "object" && "Payload" in input ? input.Payload : null;
    if (payload instanceof Uint8Array) payloads.push(JSON.parse(new TextDecoder().decode(payload)));
    const body = {
      action: "getServiceQuotaTemplate",
      success: true,
      associated: props.associated,
      entries: props.entries,
    };
    return { StatusCode: 200, Payload: new TextEncoder().encode(JSON.stringify(body)) };
  });
  return { client, payloads };
}

const concurrency = {
  serviceCode: "lambda",
  quotaCode: "L-B99A9384",
  desiredValue: 1000,
  regions: ["eu-central-1"],
};

describe("computeServiceQuotaTemplateChanges", () => {
  it("leaves the template alone when the config does not use withServiceQuotas", async () => {
    const lambda = lambdaReturning({ associated: true, entries: [] });
    const changes = await computeServiceQuotaTemplateChanges({
      serviceQuotas: undefined,
      lambdaClient: lambda.client,
      lambdaArn: "arn",
    });
    assert.deepEqual(changes, []);
    assert.equal(lambda.payloads.length, 0);
  });

  it("reports no change when the template matches the config", async () => {
    const lambda = lambdaReturning({
      associated: true,
      entries: [
        {
          region: "eu-central-1",
          serviceCode: "lambda",
          quotaCode: "L-B99A9384",
          desiredValue: 1000,
        },
      ],
    });
    const changes = await computeServiceQuotaTemplateChanges({
      serviceQuotas: { quotas: [concurrency] },
      lambdaClient: lambda.client,
      lambdaArn: "arn",
    });
    assert.deepEqual(changes, []);
  });

  it("removes entries that are no longer configured, in any region", async () => {
    const lambda = lambdaReturning({
      associated: true,
      entries: [
        {
          region: "eu-central-1",
          serviceCode: "lambda",
          quotaCode: "L-B99A9384",
          desiredValue: 1000,
        },
        { region: "us-east-1", serviceCode: "lambda", quotaCode: "L-B99A9384", desiredValue: 1000 },
        {
          region: "eu-central-1",
          serviceCode: "lambda",
          quotaCode: "L-2ACBD22F",
          desiredValue: 500,
        },
      ],
    });
    const changes = await computeServiceQuotaTemplateChanges({
      serviceQuotas: { quotas: [concurrency] },
      lambdaClient: lambda.client,
      lambdaArn: "arn",
    });
    assert.deepEqual(changes, [
      {
        kind: "remove",
        region: "us-east-1",
        serviceCode: "lambda",
        quotaCode: "L-B99A9384",
        currentValue: 1000,
      },
      {
        kind: "remove",
        region: "eu-central-1",
        serviceCode: "lambda",
        quotaCode: "L-2ACBD22F",
        currentValue: 500,
      },
    ]);
    assert.equal(hasServiceQuotaTemplateRemovals(changes), true);
  });

  it("removes every entry when the quota list is empty", async () => {
    const lambda = lambdaReturning({
      associated: true,
      entries: [
        {
          region: "eu-central-1",
          serviceCode: "lambda",
          quotaCode: "L-B99A9384",
          desiredValue: 1000,
        },
      ],
    });
    const changes = await computeServiceQuotaTemplateChanges({
      serviceQuotas: { quotas: [] },
      lambdaClient: lambda.client,
      lambdaArn: "arn",
    });
    assert.deepEqual(
      changes.map((change) => change.kind),
      ["remove"],
    );
  });

  it("puts a changed value without removing it", async () => {
    const lambda = lambdaReturning({
      associated: true,
      entries: [
        {
          region: "eu-central-1",
          serviceCode: "lambda",
          quotaCode: "L-B99A9384",
          desiredValue: 500,
        },
      ],
    });
    const changes = await computeServiceQuotaTemplateChanges({
      serviceQuotas: { quotas: [concurrency] },
      lambdaClient: lambda.client,
      lambdaArn: "arn",
    });
    assert.deepEqual(changes, [
      {
        kind: "put",
        region: "eu-central-1",
        serviceCode: "lambda",
        quotaCode: "L-B99A9384",
        desiredValue: 1000,
        currentValue: 500,
      },
    ]);
    assert.equal(hasServiceQuotaTemplateRemovals(changes), false);
  });
});

describe("displayServiceQuotaTemplateChanges", () => {
  it("flags removals as destructive", () => {
    const logger = createCollectingLogger();
    displayServiceQuotaTemplateChanges({
      changes: [
        {
          kind: "remove",
          region: "us-east-1",
          serviceCode: "lambda",
          quotaCode: "L-B99A9384",
          currentValue: 1000,
        },
      ],
      logger,
    });
    assert.deepEqual(logger.logs, [
      "Destructive quota template changes detected: 1. Apply requires --allow-destructive.",
      "  [quota-template] remove L-B99A9384 in us-east-1 (was 1000, no longer requested for new accounts)",
    ]);
  });
});
