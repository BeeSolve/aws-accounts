import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  serviceQuotaAccessTemplateKey,
  serviceQuotaCatalog,
  serviceQuotaCodes,
  serviceQuotaCodesByName,
  toServiceQuotas,
} from "./serviceQuotas.js";

const baseConfig = {
  organizationalUnits: [{ name: "root", accounts: [{ name: "Main" }] }],
  delegatedAdministrators: [],
};

describe("serviceQuotaCatalog", () => {
  it("comes from the generated catalog package", () => {
    assert.ok(serviceQuotaCodes.length > 1000);
    assert.equal(serviceQuotaCatalog["L-B99A9384"].name, "Concurrent executions");
  });

  it("maps quota names to codes per service", () => {
    assert.equal(serviceQuotaCodesByName.lambda["Concurrent executions"], "L-B99A9384");
  });

  it("lists Lambda concurrent executions", () => {
    assert.equal(serviceQuotaCatalog["L-B99A9384"].serviceCode, "lambda");
    assert.ok(serviceQuotaCodes.includes("L-B99A9384"));
  });
});

describe("toServiceQuotas", () => {
  it("applies the global regions to quotas without their own list", () => {
    const result = toServiceQuotas(baseConfig, {
      regions: ["eu-west-1", "eu-central-1"],
      quotas: [{ quotaCode: "L-B99A9384", value: 1000 }],
    });
    assert.deepEqual(result.serviceQuotas.quotas, [
      {
        serviceCode: "lambda",
        quotaCode: "L-B99A9384",
        desiredValue: 1000,
        regions: ["eu-central-1", "eu-west-1"],
      },
    ]);
  });

  it("lets a quota override the global regions", () => {
    const result = toServiceQuotas(baseConfig, {
      regions: ["eu-west-1"],
      quotas: [
        { quotaCode: "L-B99A9384", value: 1000, regions: ["us-east-1"] },
        { quotaCode: "L-2ACBD22F", value: 500 },
      ],
    });
    assert.deepEqual(
      result.serviceQuotas.quotas.map((quota) => quota.regions),
      [["us-east-1"], ["eu-west-1"]],
    );
  });

  it("declares the access role StackSet on the root OU by default", () => {
    const result = toServiceQuotas(baseConfig, {
      regions: ["eu-west-1"],
      quotas: [{ quotaCode: "L-B99A9384", value: 1000 }],
    });
    assert.deepEqual(result.securityBaseline?.stackSets, [
      {
        name: "ServiceQuotas-AccessRole",
        templateKey: serviceQuotaAccessTemplateKey,
        targets: ["root"],
        parameters: [{ key: "ManagementAccountId", value: "{{MANAGEMENT_ACCOUNT_ID}}" }],
      },
    ]);
  });

  it("keeps StackSets declared by the security baseline", () => {
    const result = toServiceQuotas(
      {
        ...baseConfig,
        securityBaseline: {
          stackSets: [
            { name: "Existing", templateKey: "guardduty-member", targets: [], parameters: [] },
          ],
          configDeliveryBucket: { accountName: "Main" },
        },
      },
      { regions: ["eu-west-1"], quotas: [{ quotaCode: "L-B99A9384", value: 1000 }] },
    );
    assert.deepEqual(
      result.securityBaseline?.stackSets.map((stackSet) => stackSet.templateKey),
      ["guardduty-member", serviceQuotaAccessTemplateKey],
    );
    assert.deepEqual(result.securityBaseline?.configDeliveryBucket, { accountName: "Main" });
  });

  it("rejects a quota without regions", () => {
    assert.throws(
      () =>
        toServiceQuotas(baseConfig, {
          regions: [],
          quotas: [{ quotaCode: "L-B99A9384", value: 1000 }],
        }),
      /has no regions/,
    );
  });

  it("resolves a quota selected by service and name to its code", () => {
    const result = toServiceQuotas(baseConfig, {
      regions: ["eu-west-1"],
      quotas: [{ service: "lambda", quota: "Concurrent executions", value: 1000 }],
    });
    assert.deepEqual(result.serviceQuotas.quotas, [
      {
        serviceCode: "lambda",
        quotaCode: "L-B99A9384",
        desiredValue: 1000,
        regions: ["eu-west-1"],
      },
    ]);
  });

  it("accepts names and codes in the same list", () => {
    const result = toServiceQuotas(baseConfig, {
      regions: ["eu-west-1"],
      quotas: [
        { service: "lambda", quota: "Concurrent executions", value: 1000 },
        { quotaCode: "L-2ACBD22F", value: 500 },
      ],
    });
    assert.deepEqual(
      result.serviceQuotas.quotas.map((quota) => quota.quotaCode),
      ["L-B99A9384", "L-2ACBD22F"],
    );
  });

  it("rejects the same quota selected by name and by code", () => {
    assert.throws(
      () =>
        toServiceQuotas(baseConfig, {
          regions: ["eu-west-1"],
          quotas: [
            { service: "lambda", quota: "Concurrent executions", value: 1000 },
            { quotaCode: "L-B99A9384", value: 1000 },
          ],
        }),
      /"L-B99A9384" is declared twice/,
    );
  });

  it("explains a quota name that is not in the catalog", () => {
    assert.throws(
      () =>
        toServiceQuotas(baseConfig, {
          regions: ["eu-west-1"],
          // eslint-disable-next-line typescript/no-unsafe-type-assertion
          quotas: [{ service: "lambda", quota: "Old name" as "Concurrent executions", value: 1 }],
        }),
      /"Old name" of service "lambda".*renamed.*"quotaCode".*npm update @beesolve\/service-quotas-ts/,
    );
  });

  it("explains a service that is not in the catalog", () => {
    assert.throws(
      () =>
        toServiceQuotas(baseConfig, {
          regions: ["eu-west-1"],
          // eslint-disable-next-line typescript/no-unsafe-type-assertion
          quotas: [{ service: "nope" as "lambda", quota: "Concurrent executions", value: 1 }],
        }),
      /service "nope" is not in the installed/,
    );
  });

  it("rejects a quota code that is not in the catalog", () => {
    assert.throws(
      () =>
        toServiceQuotas(baseConfig, {
          regions: ["eu-west-1"],
          // eslint-disable-next-line typescript/no-unsafe-type-assertion
          quotas: [{ quotaCode: "L-NOPE" as "L-B99A9384", value: 10 }],
        }),
      /npm update @beesolve\/service-quotas-ts/,
    );
  });

  it("rejects a non-positive value", () => {
    assert.throws(
      () =>
        toServiceQuotas(baseConfig, {
          regions: ["eu-west-1"],
          quotas: [{ quotaCode: "L-B99A9384", value: 0 }],
        }),
      /positive value/,
    );
  });

  it("rejects a duplicated quota", () => {
    assert.throws(
      () =>
        toServiceQuotas(baseConfig, {
          regions: ["eu-west-1"],
          quotas: [
            { quotaCode: "L-B99A9384", value: 1000 },
            { quotaCode: "L-B99A9384", value: 2000 },
          ],
        }),
      /declared twice/,
    );
  });
});
