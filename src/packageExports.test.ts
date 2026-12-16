import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import * as v from "valibot";

const packageSchema = v.object({
  exports: v.record(
    v.string(),
    v.union([v.string(), v.object({ types: v.optional(v.string()), default: v.string() })]),
  ),
});

const declarationsConfigSchema = v.object({ include: v.array(v.string()) });

describe("package exports", () => {
  it("emits a declaration file for every subpath export that promises types", async () => {
    const [packageJson, declarationsConfig] = await Promise.all([
      readFile(new URL("../package.json", import.meta.url), "utf8"),
      readFile(new URL("../tsconfig.declarations.json", import.meta.url), "utf8"),
    ]);
    const exportsMap = v.parse(packageSchema, JSON.parse(packageJson)).exports;
    const included = v.parse(declarationsConfigSchema, JSON.parse(declarationsConfig)).include;

    const promisedSources = Object.values(exportsMap).flatMap((entry) => {
      if (typeof entry === "string" || entry.types == null) return [];
      return [entry.types.replace(/^\.\/dist\//, "src/").replace(/\.d\.ts$/, ".ts")];
    });

    assert.ok(promisedSources.length > 0);
    for (const source of promisedSources) {
      assert.ok(included.includes(source), `${source} is missing from tsconfig.declarations.json`);
    }
  });
});
