import {
  serviceQuotaCatalog,
  serviceQuotaCodes,
  serviceQuotaCodesByName,
  serviceQuotaServices,
  type ServiceQuotaCode,
  type ServiceQuotaName,
  type ServiceQuotaService,
} from "@beesolve/service-quotas-ts";

import { serviceQuotaAccessTemplateKey } from "./serviceQuotaAccess.js";

export { serviceQuotaAccessRoleName, serviceQuotaAccessTemplateKey } from "./serviceQuotaAccess.js";
export {
  serviceQuotaCatalog,
  serviceQuotaCodes,
  serviceQuotaCodesByName,
  serviceQuotaServices,
  type ServiceQuotaCode,
  type ServiceQuotaName,
  type ServiceQuotaService,
};

/** Selects a quota by service and its display name, for example `{ service: "lambda", quota: "Concurrent executions" }`. */
export type ServiceQuotaByName = {
  [S in ServiceQuotaService]: {
    service: S;
    quota: ServiceQuotaName<S>;
    value: number;
    regions?: Array<string>;
  };
}[ServiceQuotaService];

/** Selects a quota by its code, for example `{ quotaCode: "L-B99A9384" }`. Codes never change, names can. */
export type ServiceQuotaByCode = {
  quotaCode: ServiceQuotaCode;
  value: number;
  regions?: Array<string>;
};

export type ServiceQuotasOptions<T extends string> = {
  regions: Array<string>;
  quotas: Array<ServiceQuotaByName | ServiceQuotaByCode>;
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
    const resolved = resolveQuota(quota);
    const regions = quota.regions ?? options.regions;
    if (regions.length === 0) {
      throw new Error(
        `withServiceQuotas: quota ${resolved.label} has no regions. Set "regions" globally or on the quota.`,
      );
    }
    if (!Number.isFinite(quota.value) || quota.value <= 0) {
      throw new Error(
        `withServiceQuotas: quota ${resolved.label} needs a positive value, got ${String(quota.value)}.`,
      );
    }
    return {
      serviceCode: resolved.serviceCode,
      quotaCode: resolved.quotaCode,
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

const catalogUpdateHint =
  'If AWS added it recently, update the catalog with "npm update @beesolve/service-quotas-ts".';

const codesByServiceAndName: Readonly<Record<string, Readonly<Record<string, string>>>> =
  serviceQuotaCodesByName;
const catalogByCode: Readonly<Record<string, { serviceCode: string }>> = serviceQuotaCatalog;

function resolveQuota(quota: ServiceQuotaByName | ServiceQuotaByCode): {
  serviceCode: string;
  quotaCode: string;
  label: string;
} {
  if ("quotaCode" in quota) {
    const entry = catalogByCode[quota.quotaCode];
    if (entry == null) {
      throw new Error(
        `withServiceQuotas: quota "${quota.quotaCode}" is not in the installed @beesolve/service-quotas-ts catalog of adjustable quotas. ${catalogUpdateHint}`,
      );
    }
    return {
      serviceCode: entry.serviceCode,
      quotaCode: quota.quotaCode,
      label: `"${quota.quotaCode}"`,
    };
  }
  const label = `"${quota.quota}" of service "${quota.service}"`;
  const serviceQuotas = codesByServiceAndName[quota.service];
  if (serviceQuotas == null) {
    throw new Error(
      `withServiceQuotas: service "${quota.service}" is not in the installed @beesolve/service-quotas-ts catalog. ${catalogUpdateHint}`,
    );
  }
  const quotaCode = serviceQuotas[quota.quota];
  if (quotaCode == null) {
    throw new Error(
      `withServiceQuotas: quota ${label} is not in the installed @beesolve/service-quotas-ts catalog. AWS may have renamed it: pick the current name, or select it by "quotaCode", which never changes. ${catalogUpdateHint}`,
    );
  }
  return { serviceCode: quota.service, quotaCode, label };
}
