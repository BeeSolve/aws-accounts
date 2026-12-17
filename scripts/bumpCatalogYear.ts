import { appendFile, readFile, writeFile } from "node:fs/promises";

const catalogPackages = ["@beesolve/iam-policy-ts", "@beesolve/service-quotas-ts"] as const;

const year = process.env.CATALOG_YEAR?.trim() || String(new Date().getUTCFullYear() % 100);
if (!/^\d{2}$/.test(year)) {
  throw new Error(`CATALOG_YEAR must be two digits, got "${year}".`);
}

let packageJsonText = await readFile("package.json", "utf8");
const packageJson: { dependencies: Record<string, string> } = JSON.parse(packageJsonText);

const bumps = new Array<string>();
for (const packageName of catalogPackages) {
  const currentRange = packageJson.dependencies[packageName];
  if (currentRange == null) {
    throw new Error(`${packageName} is not a dependency in package.json.`);
  }
  const result = decideBump({
    packageName,
    currentRange,
    year,
    latest: await fetchLatestVersion({ packageName }),
  });
  console.log(result.message);
  if (result.bump == null) continue;
  const range = `^${result.bump}`;
  packageJsonText = packageJsonText.replace(
    `"${packageName}": "${currentRange}"`,
    `"${packageName}": "${range}"`,
  );
  bumps.push(packageName);
}

if (bumps.length === 0) {
  await writeOutput({ bumped: "false" });
} else {
  await writeFile("package.json", packageJsonText);
  const updated: { dependencies: Record<string, string> } = JSON.parse(packageJsonText);
  const list = catalogPackages
    .flatMap((packageName) => {
      const range = updated.dependencies[packageName];
      return range?.startsWith(`^${year}.`) ? [`\`${packageName}@${range}\``] : [];
    })
    .join(" and ");
  await writeFile(
    `.changeset/catalogs-20${year}.md`,
    `---
"@beesolve/aws-accounts": patch
---

Use the 20${year} catalogs: ${list}. The catalogs are versioned by date, so every year starts a new major version that the previous \`^\` range does not include.
`,
  );
  await writeOutput({ bumped: "true", year, summary: list });
}

function decideBump(props: {
  packageName: string;
  currentRange: string;
  year: string;
  latest: string;
}): { bump: string | undefined; message: string } {
  if (props.currentRange.startsWith(`^${props.year}.`)) {
    return {
      bump: undefined,
      message: `${props.packageName} is already on ${props.currentRange}.`,
    };
  }
  if (!props.latest.startsWith(`${props.year}.`)) {
    return {
      bump: undefined,
      message: `No ${props.year}.x release of ${props.packageName} yet (latest is ${props.latest}). The catalog publishes only when its source changes.`,
    };
  }
  return {
    bump: props.latest,
    message: `Bumping ${props.packageName} from ${props.currentRange} to ^${props.latest}.`,
  };
}

async function fetchLatestVersion(props: { packageName: string }): Promise<string> {
  const response = await fetch(
    `https://registry.npmjs.org/${props.packageName.replace("/", "%2f")}`,
  );
  if (!response.ok) {
    throw new Error(`Could not read ${props.packageName} from npm: ${response.status}.`);
  }
  const body: { "dist-tags"?: { latest?: string } } = await response.json();
  const latest = body["dist-tags"]?.latest;
  if (latest == null) {
    throw new Error(`${props.packageName} has no latest dist-tag.`);
  }
  return latest;
}

async function writeOutput(values: Record<string, string>): Promise<void> {
  const outputPath = process.env.GITHUB_OUTPUT;
  if (outputPath == null) return;
  const lines = Object.entries(values).map(([key, value]) => `${key}=${value}\n`);
  await appendFile(outputPath, lines.join(""));
}
