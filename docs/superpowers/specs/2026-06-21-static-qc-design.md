# Design: Static QC (Slice 2)

**Date:** 2026-06-21
**Status:** Approved for implementation planning
**Parent design:** `DESIGN.md` (§6.1), `DESIGN_ADDENDUM.md`

## Context

Slice 1 (`2026-06-21-widget-runtime-skeleton-design.md`) established the three
contracts every later subsystem depends on: `HostSDK`, the `{js, manifest}`
artifact (CSS inlined into `js`), and the Playwright QC harness. That harness is **functional** — it
catches widgets that render broken, leak portals to `body`, throw console
errors, etc.

What Slice 1 does **not** provide is the **agent feedback loop** named in
DESIGN.md §6.1: a fast, static check that flags the moment an LLM-generated
`Widget.tsx` reaches for a browser global or raw network primitive. Functional
QC requires a build + browser session; static QC runs in milliseconds on the
source text. It is the layer that gives the coding agent *fast, specific*
feedback to repair before the expensive Playwright step even runs.

This slice adds that static layer.

### In scope

- An ESLint flat config that targets exactly one file:
  `packages/widget-skeleton/src/Widget.tsx`.
- Every rule enumerated in DESIGN.md §6.1, implemented via ESLint built-ins
  (`no-restricted-globals`, `no-restricted-syntax`, `no-eval`, `no-new-func`).
- A `test:qc` workspace script with non-zero exit on any violation; violation
  messages printed to stdout for human/agent consumption.
- Fixture-based verification: a clean widget (passes) and a violation widget
  (every rule fires at least once).

### Out of scope (YAGNI for this slice)

- JSON or other machine-readable output format. Future agent-feedback slice
  will decide shape; CLI text + exit code is enough now.
- `createPortal` target-aware rule. All `createPortal` calls in `Widget.tsx`
  are flagged unconditionally — shadcn overlays (already portal-patched in
  host-owned `components/ui/*`) cover legitimate overlay needs. An agent who
  needs overlays uses shadcn; direct `createPortal` is a misuse signal.
- Linting host-owned files (`entry.tsx`, `globals.css`, `components/ui/*`,
  `lib/utils.ts`). They are constant, host-owned, and never part of the agent's
  handoff — the agent's code output is a single `Widget.tsx` (DESIGN §8), dropped
  into the fixed skeleton by the orchestrator. So scoping QC to `Widget.tsx` isn't
  a trust-the-glob shortcut; it lints the only code file the handoff carries.
- Custom AST plugins. ESLint's `no-restricted-*` covers every DESIGN rule.
- Wiring QC into a build pipeline or agent container. Future slice.
- Type-aware rules via `typescript-eslint`'s type checker. Pure AST rules
  suffice; no tsconfig project parser needed.

### The defense-in-depth caveat (carried from DESIGN.md §6.1)

Static QC is **not a security boundary**. A determined adversary bypasses it
trivially (`globalThis['fet'+'ch']`). It is fast agent feedback + defense in
depth. The actual boundary today is shadow DOM scoping; the future real
boundary is the sandboxed iframe (DESIGN §9). This slice does not change that
posture.

## Stack

- ESLint 9 (flat config).
- `typescript-eslint` v8 (for TS-aware parsing of `.tsx`; no type-checked
  rules used).
- Node 24, pnpm 11 (unchanged from Slice 1).
- Runs inside the existing NixOS dev shell; no new system deps.

## Success criteria (definition of done)

Both must hold, with evidence:

1. **Clean widget passes.** `pnpm test:qc` against the existing Slice 1
   `Widget.tsx` exits 0 with no output.
2. **Every rule fires.** A fixture widget exercising one violation of every
   rule in the table below produces one ESLint error per rule, exit code 1,
   and the fixture test asserts the rule-ID set matches expectations.

## Rule inventory

Every DESIGN.md §6.1 rule, mapped to its ESLint mechanism:

| DESIGN rule | ESLint mechanism | Rule ID reported |
|---|---|---|
| `window`, `document`, `globalThis`, `self`, `top`, `parent` | `no-restricted-globals` | `no-restricted-globals` |
| `localStorage`, `sessionStorage`, `indexedDB` | `no-restricted-globals` | `no-restricted-globals` |
| `document.cookie` | `no-restricted-syntax` MemberExpression | `no-restricted-syntax` |
| `fetch`, `XMLHttpRequest`, `WebSocket` | `no-restricted-globals` | `no-restricted-globals` |
| `navigator.sendBeacon` | `no-restricted-syntax` MemberExpression | `no-restricted-syntax` |
| `eval` | `no-eval` | `no-eval` |
| `new Function` | `no-new-func` | `no-new-func` |
| Dynamic `import()` | `no-restricted-syntax` ImportExpression | `no-restricted-syntax` |
| `createPortal` (any call) | `no-restricted-syntax` CallExpression | `no-restricted-syntax` |

Each rule message names what was used and points at `host` as the legal
alternative (e.g. `"fetch is forbidden — use host.weather / host.persistence
/ host.navigate"`). Messages are written for an LLM agent reader: concrete,
prescriptive.

## Repository layout

```
agent-dashboard/
├─ package.json                  # adds test:qc, test scripts
└─ packages/
   └─ qc/                        # NEW workspace package
      ├─ package.json             # @agent-dashboard/qc
      ├─ tsconfig.json
      ├─ eslint.config.js         # flat config targeting Widget.tsx
      ├─ src/
      │  └─ run.mjs               # CLI entry: ESLint on the target file
      └─ __fixtures__/
         ├─ clean.tsx             # copy of a valid widget (passes)
         ├─ violations.tsx        # one violation per rule
         └─ run.mjs               # runs ESLint on both, asserts outcome
```

### Package: `packages/qc/package.json`

- `name`: `@agent-dashboard/qc`
- `private: true`, `type: "module"`
- `scripts.test`: `node src/run.mjs`
  - runs the fixture verification (proves the rules themselves work)
- `scripts.lint-widget`: `node src/run.mjs ../widget-skeleton/src/Widget.tsx`
  - lints the real agent surface; exit 1 on any violation; prints messages
- `devDependencies`: `eslint@9`, `typescript-eslint@8`, `typescript@6.0.3`
  (pinned to match the workspace).

### Root `package.json` additions

```json
"scripts": {
  "test:qc": "pnpm --filter @agent-dashboard/qc test",
  "test": "pnpm test:qc && pnpm test:e2e"
}
```

`test` becomes the unified quality gate; Slice 1's `test:e2e` remains.

## Component design

### `packages/qc/eslint.config.js`

A flat config with a single config object:

- `files`: `["**/Widget.tsx"]` — pattern matches the agent surface regardless
  of which directory ESLint is pointed at. The CLI in `run.mjs` further
  restricts to the exact target file path.
- `languageOptions.parser`: `typescript-eslint`'s `parser`.
- `languageOptions.parserOptions.ecmaFeatures.jsx: true`.
- `plugins`: none external. All rules used are built-in.
- `rules`: the table above, each configured with the exact `message` string.

The config exports an array (ESLint flat config convention).

### `packages/qc/src/run.mjs`

A small Node script:

1. Resolves the target file path from `argv[2]` (default:
   `../widget-skeleton/src/Widget.tsx` relative to the script).
2. Calls `ESLint.lintFiles([target])`.
3. Formats results with `stylish` formatter (built-in; human-readable, shows
   file:line:rule:message).
4. If any error: prints formatted output to stdout, exits 1.
5. If clean: prints nothing, exits 0.

This is the script the future agent container invokes after dropping
`Widget.tsx` into the skeleton. Failure output is the agent's repair input.

### `packages/qc/__fixtures__/clean.tsx`

A minimal valid widget: imports from `@agent-dashboard/runtime` and `@/components/ui/*`,
renders a `Card` with some text. Must contain **none** of the flagged globals.
Copied into the package (not symlinked) so the fixture is self-contained.

### `packages/qc/__fixtures__/violations.tsx`

A widget-shaped file containing exactly one occurrence of every forbidden
construct. Annotated with comments naming the rule each line violates.
Constructed to **not** throw at parse time (e.g. dynamic `import()` inside
an unused async function; `eval("1")` as an expression statement; etc.) —
ESLint reports without executing.

### `packages/qc/__fixtures__/run.mjs`

The verification script:

1. Lints `clean.tsx` — asserts `errorCount === 0`, exits 0.
2. Lints `violations.tsx` — collects the set of reported rule IDs, asserts
   the set equals `{"no-restricted-globals", "no-restricted-syntax",
   "no-eval", "no-new-func"}` (the four rule IDs the table produces). If any
   rule is missing, prints which; exits 1.
3. Exits 0 only if both assertions pass.

This is what `pnpm --filter @agent-dashboard/qc test` runs.

## Error handling

- **Target file missing:** `run.mjs` prints `Error: target file not found:
  <path>` to stderr, exits 2. Distinguishable from "violations found" (1).
- **Parse error in target:** ESLint reports a parser error as a lint result
  with `fatal: true`; `run.mjs` surfaces it like any violation, exits 1.
- **ESLint config error:** ESLint throws during `lintFiles`; `run.mjs`
  catches and prints the stack, exits 3.

## Verification steps

1. `pnpm install` — links the new `@agent-dashboard/qc` workspace.
2. `pnpm --filter @agent-dashboard/qc test` — fixture test passes (proves the
   rules work).
3. `pnpm test:qc` — lints the real Slice 1 `Widget.tsx`, exits 0 (proves the
   real surface is clean).
4. `pnpm test` — runs `test:qc` then `test:e2e` (Slice 1 harness), both
   green.

All four must pass with observed evidence before claiming done.

## Risks

| Risk | Resolution point |
|---|---|
| TypeScript 6 + typescript-eslint v8 parser compat | typescript-eslint v8 supports TS 6; `pnpm install` will surface a mismatch early. |
| `no-restricted-globals` misses property access (`globalThis.fetch`) | Accepted per DESIGN §6.1; static QC is defense-in-depth, not a boundary. |
| Agent writes a valid `Widget.tsx` that violates intent but passes rules | Playwright QC (Slice 1) is the functional backstop; static QC is fast feedback, not complete. |
| `document.cookie` rule pattern too broad (false positives on `cookie` as identifier) | `no-restricted-syntax` MemberExpression matching `document.cookie` specifically — not the bare identifier. |
