import { ESLint } from "eslint";
import { existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

// Default target: the real agent surface.
const target = resolve(
  here,
  process.argv[2] ?? "../../widget-skeleton/src/Widget.tsx"
);

if (!existsSync(target)) {
  console.error(`Error: target file not found: ${target}`);
  process.exit(2);
}

// Base path for ESLint's flat config: the workspace root, so the `files`
// globs in eslint.config.js (e.g. `**/Widget.tsx`, `**/__fixtures__/*.tsx`)
// can match both the agent surface under widget-skeleton/ and the fixtures
// under packages/qc/__fixtures__/. With `cwd` at the package or src level,
// those targets fall "outside of base path" and are silently ignored.
const cwd = resolve(here, "../../..");

const eslint = new ESLint({
  cwd,
  // Resolve the flat config explicitly — it lives at the package root.
  overrideConfigFile: resolve(here, "../eslint.config.js"),
});

try {
  const results = await eslint.lintFiles([target]);

  const errorCount = results.reduce(
    (sum, r) => sum + r.errorCount,
    0
  );

  if (errorCount > 0) {
    const formatter = await eslint.loadFormatter("stylish");
    const output = await formatter.format(results);
    console.log(output);
    process.exit(1);
  }

  // Clean: no output, exit 0.
  process.exit(0);
} catch (err) {
  console.error(err.stack ?? String(err));
  process.exit(3);
}
