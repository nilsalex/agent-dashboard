import { ESLint } from "eslint";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

const eslint = new ESLint({
  cwd: resolve(here, "../../.."),
  overrideConfigFile: resolve(here, "../eslint.config.js"),
});

// Rule IDs the violations fixture must trigger at least once each.
const EXPECTED_RULE_IDS = new Set([
  "no-restricted-globals",
  "no-restricted-syntax",
  "no-eval",
  "no-new-func",
]);

let failures = 0;

function fail(msg) {
  console.error(`FAIL: ${msg}`);
  failures++;
}

// 1. Clean fixture must produce zero errors.
const cleanResults = await eslint.lintFiles(["packages/qc/__fixtures__/clean.tsx"]);
const cleanErrors = cleanResults.reduce((s, r) => s + r.errorCount, 0);
if (cleanErrors !== 0) {
  const formatter = await eslint.loadFormatter("stylish");
  console.log(await formatter.format(cleanResults));
  fail(`clean.tsx produced ${cleanErrors} error(s); expected 0.`);
}

// 2. Violations fixture must trigger every expected rule at least once.
const violationResults = await eslint.lintFiles([
  "packages/qc/__fixtures__/violations.tsx",
]);
const seenRules = new Set();
for (const result of violationResults) {
  for (const msg of result.messages) {
    if (msg.severity === 2) seenRules.add(msg.ruleId);
  }
}
const missing = [...EXPECTED_RULE_IDS].filter((r) => !seenRules.has(r));
if (missing.length > 0) {
  const formatter = await eslint.loadFormatter("stylish");
  console.log(await formatter.format(violationResults));
  console.error(
    `Seen rule IDs: ${[...seenRules].sort().join(", ")}`
  );
  fail(
    `violations.tsx missing expected rules: ${missing.join(", ")}`
  );
}

if (failures > 0) {
  console.error(`\n${failures} assertion(s) failed.`);
  process.exit(1);
}

console.log(
  `OK: clean passes; violations triggered ${seenRules.size} rules: ${[...seenRules].sort().join(", ")}.`
);
process.exit(0);
