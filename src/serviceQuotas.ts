import {
  serviceQuotaCatalog,
  serviceQuotaCodes,
  type ServiceQuotaCode,
} from "@beesolve/service-quotas-ts";

import { serviceQuotaAccessTemplateKey } from "./serviceQuotaAccess.js";

export { serviceQuotaAccessRoleName, serviceQuotaAccessTemplateKey } from "./serviceQuotaAccess.js";
export { serviceQuotaCatalog, serviceQuotaCodes, type ServiceQuotaCode };

export type ServiceQuotasOptions<T extends string> = {
  regions: Array<string>;
  quotas: Array<{
    quotaCode: ServiceQuotaCode;
    value: number;
    regions?: Array<string>;
  }>;
  accessRoleTargets?: Array<T>;
};

type ServiceQuotaDeclaration = {
  serviceCode: string;
  quotaCode: string;
  desiredValue: number;
  regions: Array<string>;
};

type ServiceQuotasExtension = {
  serviceQuotas: { quotas: Array<ServiceQuotaDeclaration> };
};

type StackSetDeclaration = {
  name: string;
  templateKey: string;
  targets: Array<string>;
  parameters: Array<{ key: string; value: string }>;
};

type SecurityBaselineShape = {
  stackSets: Array<StackSetDeclaration>;
  configDeliveryBucket?: { accountName: string };
  cloudTrailBucket?: { accountName: string };
};

export function toServiceQuotas<
  C extends { organizationalUnits: Array<unknown>; securityBaseline?: SecurityBaselineShape },
  T extends string,
>(
  config: C,
  options: ServiceQuotasOptions<T>,
): C & ServiceQuotasExtension & { securityBaseline: SecurityBaselineShape } {
  const quotas = options.quotas.map((quota): ServiceQuotaDeclaration => {
    const catalogEntry = serviceQuotaCatalog[quota.quotaCode];
    if (catalogEntry == null) {
      throw new Error(
        `withServiceQuotas: quota "${quota.quotaCode}" is not in the installed @beesolve/service-quotas-ts catalog of adjustable quotas. If AWS added it recently, update the catalog with "npm update @beesolve/service-quotas-ts".`,
      );
    }
    const regions = quota.regions ?? options.regions;
    if (regions.length === 0) {
      throw new Error(
        `withServiceQuotas: quota "${quota.quotaCode}" has no regions. Set "regions" globally or on the quota.`,
      );
    }
    if (!Number.isFinite(quota.value) || quota.value <= 0) {
      throw new Error(
        `withServiceQuotas: quota "${quota.quotaCode}" needs a positive value, got ${String(quota.value)}.`,
      );
    }
    return {
      serviceCode: catalogEntry.serviceCode,
      quotaCode: quota.quotaCode,
      desiredValue: quota.value,
      regions: [...new Set(regions)].sort((left, right) => left.localeCompare(right)),
    };
  });

  const duplicate = quotas.find(
    (quota, index) => quotas.findIndex((other) => other.quotaCode === quota.quotaCode) !== index,
  );
  if (duplicate != null) {
    throw new Error(`withServiceQuotas: quota "${duplicate.quotaCode}" is declared twice.`);
  }

  const existingStackSets = config.securityBaseline?.stackSets ?? [];
  const stackSets: Array<StackSetDeclaration> = [
    ...existingStackSets.filter(
      (stackSet) => stackSet.templateKey !== serviceQuotaAccessTemplateKey,
    ),
    {
      name: "ServiceQuotas-AccessRole",
      templateKey: serviceQuotaAccessTemplateKey,
      targets: (options.accessRoleTargets ?? ["root"]).map(String),
      parameters: [{ key: "ManagementAccountId", value: "{{MANAGEMENT_ACCOUNT_ID}}" }],
    },
  ];

  return {
    ...config,
    securityBaseline: { ...config.securityBaseline, stackSets },
    serviceQuotas: { quotas },
  };
}
