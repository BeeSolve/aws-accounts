import { appendFile, readFile, writeFile } from "node:fs/promises";

const packageName = "@beesolve/service-quotas-ts";
const registryUrl = `https://registry.npmjs.org/${packageName.replace("/", "%2f")}`;

const year = process.env.CATALOG_YEAR?.trim() || String(new Date().getUTCFullYear() % 100);
if (!/^\d{2}$/.test(year)) {
  throw new Error(`CATALOG_YEAR must be two digits, got "${year}".`);
}

const packageJsonText = await readFile("package.json", "utf8");
const packageJson: { dependencies: Record<string, string> } = JSON.parse(packageJsonText);
const currentRange = packageJson.dependencies[packageName];
if (currentRange == null) {
  throw new Error(`${packageName} is not a dependency in package.json.`);
}

const result = decideBump({ currentRange, year, latest: await fetchLatestVersion() });
console.log(result.message);
if (result.bump == null) {
  await writeOutput({ bumped: "false" });
} else {
  const nextRange = `^${result.bump}`;
  await writeFile(
    "package.json",
    packageJsonText.replace(
      `"${packageName}": "${currentRange}"`,
      `"${packageName}": "${nextRange}"`,
    ),
  );
  await writeFile(
    `.changeset/service-quotas-ts-20${year}.md`,
    `---
"@beesolve/aws-accounts": patch
---

Use the 20${year} service quota catalog (\`${packageName}@${nextRange}\`). The catalog is versioned by date, so every year starts a new major version that the previous \`^\` range does not include.
`,
  );
  await writeOutput({ bumped: "true", version: result.bump, year });
}

function decideBump(props: { currentRange: string; year: string; latest: string }): {
  bump: string | undefined;
  message: string;
} {
  if (props.currentRange.startsWith(`^${props.year}.`)) {
    return { bump: undefined, message: `${packageName} is already on ${props.currentRange}.` };
  }
  if (!props.latest.startsWith(`${props.year}.`)) {
    return {
      bump: undefined,
      message: `No ${props.year}.x release of ${packageName} yet (latest is ${props.latest}). The catalog publishes only when AWS changes a quota.`,
    };
  }
  return {
    bump: props.latest,
    message: `Bumping ${packageName} from ${props.currentRange} to ^${props.latest}.`,
  };
}

async function fetchLatestVersion(): Promise<string> {
  const response = await fetch(registryUrl);
  if (!response.ok) {
    throw new Error(`Could not read ${packageName} from npm: ${response.status}.`);
  }
  const body: { "dist-tags"?: { latest?: string } } = await response.json();
  const latest = body["dist-tags"]?.latest;
  if (latest == null) {
    throw new Error(`${packageName} has no latest dist-tag.`);
  }
  return latest;
}

async function writeOutput(values: Record<string, string>): Promise<void> {
  const outputPath = process.env.GITHUB_OUTPUT;
  if (outputPath == null) return;
  const lines = Object.entries(values).map(([key, value]) => `${key}=${value}\n`);
  await appendFile(outputPath, lines.join(""));
}
