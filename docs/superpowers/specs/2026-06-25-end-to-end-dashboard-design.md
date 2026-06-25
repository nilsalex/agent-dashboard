# Design: End-to-End Dashboard (Slice 3)

**Date:** 2026-06-25
**Status:** Approved for implementation planning
**Parent design:** `DESIGN.md`, `DESIGN_ADDENDUM.md`
**Prior slices:**
- Slice 1 — `2026-06-21-widget-runtime-skeleton-design.md` (widget runtime, shadow DOM, `{js, manifest}` artifact, Playwright QC harness)
- Slice 2 — `2026-06-21-static-qc-design.md` (ESLint static QC of `Widget.tsx`)

## Context

Slices 1 and 2 established and validated the three core contracts: the
`HostSDK`, the `{js, manifest}` artifact (CSS inlined into `js`), and the
static + functional QC layers. What does not yet exist is the product surface
those contracts exist to serve: an end-to-end loop where a user prompts, a
widget appears on their dashboard, and the artifact pipeline is exercised
end-to-end.

This slice closes that gap with a real backend, a real dashboard SPA, and a
stub agent that always returns one pre-baked artifact. The stub validates
every seam the future real agent loop will exercise — prompt ingestion,
artifact storage/serving, dynamic `<ai-widget>` mounting, multi-widget
dashboard composition — without the cost of building the agent container or
build pipeline. The agent slice swaps the stub for a real run; the build
slice swaps the pre-baked artifact for a per-prompt build.

### In scope

- A NestJS backend (`packages/backend`) serving:
  - REST API under a single canonical `/api` prefix
  - An in-memory widget store (abstraction for future DB/S3 swap)
  - A stub "agent" that returns one pre-baked `{js, manifest}` artifact
    (read from `packages/widget-skeleton/dist/`) regardless of prompt
- A dashboard SPA (`packages/shell`, converted from static loader to React app):
  - Empty-state hero ("✨ Add your first widget")
  - Uniform grid of mounted `<ai-widget>` cards after first widget
  - Header "✨ New widget" button → centered modal (textarea + Create)
  - Dynamic widget mounting: fetch `js`, inject `<script>`, create `<ai-widget>`
- Workspace scripts wiring dev (concurrent shell + backend) and build
- Playwright E2E test exercising the prompt → widget-appears loop

### Out of scope (YAGNI for this slice)

- **Real agent / LLM integration.** The stub returns the same pre-baked
  artifact for every prompt. The prompt is stored as metadata only; it does
  not influence the artifact returned. Agent integration is the next slice.
- **Build pipeline (per-widget vite build).** The backend serves a
  pre-built artifact; no `vite` runs server-side. Build pipeline is a
  later slice that pairs with the agent.
- **Per-widget props form.** The modal collects a prompt only. The
  `manifest.inputs` contract is not exercised in the UI in this slice. The
  boilerplate widget renders with hardcoded/default props.
- **Durability.** The in-memory store is wiped on backend restart. SQLite
  or Postgres is a later slice.
- **Auth, multi-user, tenancy.** Single-user prototype.
- **Widget lifecycle (delete, reorder, resize, edit).** Add-only in this
  slice. The grid is a uniform 2-column flow.
- **Streaming / SSE / websocket.** The POST is synchronous; the stub
  resolves immediately. The agent slice adds streaming for "watch it build".
- **CORS.** Same-origin in dev (Vite proxy) and prod (backend serves SPA).
  No CORS configuration needed.

## Architecture

```
User (browser)
  │
  ├── GET /                          → dashboard SPA (index.html)
  ├── GET /api/widgets               → JSON list of widget records
  ├── POST /api/widgets              → create widget (body: {prompt})
  ├── GET /api/widgets/:id.js        → widget bundle JS (script-injectable)
  └── GET /api/widgets/:id.manifest  → widget manifest JSON
        │
        ▼
   NestJS backend (packages/backend)
        │
        ├── In-memory store: Map<widgetId, WidgetRecord>
        ├── Pre-baked artifact loader: reads dist/widget.js + manifest.json
        │   from @agent-dashboard/widget-skeleton at startup
        └── Stub agent: POST /api/widgets → returns the pre-baked artifact
            (prompt stored as metadata, not used for generation)
```

```
Dashboard (packages/shell, SPA)
  ├── Empty state: hero "✨ Add your first widget"
  ├── After widgets exist: uniform grid of <ai-widget> cards
  ├── Header "✨ New widget" button → centered modal
  └── Modal: textarea + Create → POST /api/widgets → fetch JS → inject <script> → mount
```

### Route prefix convention

All backend API endpoints live under `/api`. SPA page routes (anything not
under `/api`) are served `index.html` by the SPA fallback — no collision risk
between page routes and backend resources. Artifact endpoints are
`GET /api/widgets/:id.js` and `GET /api/widgets/:id.manifest` — real backend
resources, served under the same prefix.

## Backend (`packages/backend`, NEW)

### Package

- `name`: `@agent-dashboard/backend`
- `private: true`
- NestJS 11 (latest stable), TypeScript 6 (matches workspace)
- `scripts.dev`: `nest start --watch`
- `scripts.start`: `nest start`
- `scripts.build`: `nest build`
- `scripts.test`: `jest` (controller + store unit tests)

### Endpoints

| Method | Path                        | Body / Params                  | Response                                              |
|--------|-----------------------------|--------------------------------|-------------------------------------------------------|
| GET    | `/api/widgets`              | —                              | `200` `WidgetRecord[]`                                |
| POST   | `/api/widgets`              | `{ prompt: string }`           | `201` `WidgetRecord`                                  |
| GET    | `/api/widgets/:id.js`       | `id: string`                   | `200` `application/javascript` (the widget bundle)   |
| GET    | `/api/widgets/:id.manifest` | `id: string`                   | `200` manifest JSON                                   |

- 404 on unknown `id` for the artifact routes.
- 400 on missing/empty `prompt` for POST.
- All responses include `Content-Type` appropriate to the route.

### Data model

```ts
interface WidgetRecord {
  id: string;          // crypto.randomUUID()
  prompt: string;      // user's prompt text, stored as metadata
  artifactId: string;  // "boilerplate" (single artifact in this slice;
                       // future: real per-prompt artifact id)
  createdAt: string;   // ISO 8601
}
```

### Store abstraction

```ts
interface WidgetStore {
  list(): WidgetRecord[];
  create(prompt: string): WidgetRecord;
  get(id: string): WidgetRecord | undefined;
  getArtifact(id: string): { js: string; manifest: object } | undefined;
}
```

- `InMemoryWidgetStore` implements the interface with a `Map<widgetId, WidgetRecord>`.
- `getArtifact()` reads the pre-baked artifact from
  `packages/widget-skeleton/dist/widget.js` and
  `packages/widget-skeleton/src/manifest.json` at startup; returns those
  bytes for any widget id in this slice (since there is only one artifact).
- The interface is the seam for the future DB (SQLite/Postgres) and object
  store (S3) swap — those slices replace `InMemoryWidgetStore` with a
  persistent implementation; the controller and SPA are unchanged.

### Stub agent

There is no "agent" component in the backend — the stub is simply the
controller's behavior: `POST /api/widgets` with a prompt creates a record
with `artifactId: "boilerplate"` and returns it immediately. The prompt is
stored but does not influence the result. When the real agent lands, this
controller delegates to an agent service that returns a real `artifactId`;
the API contract (`POST /api/widgets → WidgetRecord`) is unchanged.

### Pre-baked artifact

- Source: `packages/widget-skeleton/dist/widget.js` (built by
  `pnpm build:widget`) and `packages/widget-skeleton/src/manifest.json`.
- Loaded once at backend startup into memory; served from memory on
  every `GET /api/widgets/:id.js` request (no disk read per request).
- If the artifact files are missing at startup, the backend fails fast
  with a clear error: `"Pre-baked artifact not found. Run pnpm build:widget
  first."`. The dev script (`dev` workspace script) runs `build:widget`
  before starting the backend to prevent this in normal use.

### Static SPA serving (production mode)

- In production, the backend serves the built SPA (`packages/shell/dist/`)
  as static files at `/`, with a fallback to `index.html` for any non-`/api`
  route (SPA history fallback).
- In dev, Vite serves the SPA on its own port with an `/api` proxy to the
  backend; the backend does not serve static files.

## Dashboard SPA (`packages/shell`)

### Conversion from static loader

The current `packages/shell/src/main.ts` is a 12-line script that calls
`window.AiWidgetBundle.register(sdk)` once and creates a single
`<ai-widget>`. This slice replaces it with a React SPA:

- `App.tsx` — top-level layout, owns widget list state
- `components/Dashboard.tsx` — empty-state hero or widget grid
- `components/CreateWidgetModal.tsx` — centered modal (textarea + Create)
- `components/WidgetCard.tsx` — wraps an `<ai-widget>` in a grid cell
- `hooks/useWidgets.ts` — fetches `GET /api/widgets`, exposes
  `createWidget(prompt)` that POSTs and updates local state
- `main.tsx` — React root mount (replaces current `main.ts`)

### Layout (approved mockup — option C)

```
┌─────────────────────────────────────────────────────────┐
│  My Dashboard                          [✨ New widget]   │  ← header
├─────────────────────────────────────────────────────────┤
│                                                         │
│   (empty state)                  │  (non-empty)          │
│       ✨ (large)                 │   ┌──────┐ ┌──────┐  │
│   Add your first widget          │   │<ai-w>│ │<ai-w>│  │
│   Describe what you want to see   │   └──────┘ └──────┘  │
│                                  │   ┌──────┐ ┌──────┐  │
│   (clicking hero opens modal)    │   │<ai-w>│ │<ai-w>│  │
│                                  │   └──────┘ └──────┘  │
│                                                         │
└─────────────────────────────────────────────────────────┘
```

- Empty state: centered hero (large ✨ icon, "Add your first widget",
  "Describe what you want to see"). Clicking the hero opens the create
  modal. The header "✨ New widget" button is hidden in the empty state;
  the hero is the sole affordance.
- Non-empty: uniform 2-column grid of widget cards.
- Header "✨ New widget" button (top-right) — appears once the first widget
  exists.

### Create modal (approved mockup — option A)

Centered modal over a dimmed backdrop:
- Title: "New widget"
- Subtitle: "Describe what you want to see on your dashboard."
- Textarea (multi-line, placeholder: "e.g. Show me the weather in Berlin")
- Footer: "Cancel" (secondary) + "✨ Create" (primary, gradient)

States:
- `idle` — fields empty, Create disabled until textarea non-empty
- `creating` — Create disabled + spinner, textarea readonly, Cancel disabled
- `error` — error message shown above footer, modal stays open, Create
  re-enabled, textarea editable for retry

On success: modal closes, new widget appears at end of grid.

### Widget mounting flow

For each widget in the list (on initial load and after create):

1. The `WidgetCard` component receives a `WidgetRecord`.
2. On mount, it fetches `GET /api/widgets/:id.js` (the bundle script).
3. Injects the fetched script as `<script src="/api/widgets/:id.js">` into
   the document head — the bundle calls
   `window.AiWidgetBundle.register(host)` (the Slice 1 contract).
4. Creates an `<ai-widget>` element, appends to the card's container div.
5. The existing runtime (`@agent-dashboard/runtime`) handles shadow DOM,
   React mount, SDK injection — unchanged from Slice 1.

**SDK:** the shell constructs one `HostSDK` instance
(`createOpenMeteoSdk()` from current code) and passes it to every widget
via `window.AiWidgetBundle.register(host)`.

**Duplicate registration:** since all widgets serve the same bundle bytes,
`window.AiWidgetBundle.register` is called multiple times (once per widget
card). This is safe: the runtime's `defineAiWidget`
(`packages/runtime/src/ai-widget.tsx:55`) already guards with
`if (!customElements.get(tagName))` — subsequent calls are a no-op. The
last `host` passed to `register` wins; since the shell passes the same
`HostSDK` instance to every `register` call, this is correct.

**Script injection deduplication:** fetching the same bytes for every
widget is wasteful but acceptable for this prototype slice (one artifact,
small file). Optimization (cache the fetched blob, inject once) is left
for later. The `<script src>` URL is unique per widget id, so the browser
treats each as a separate resource (acceptable; cache headers can be tuned
later).

### Vite config

- `packages/shell/vite.config.ts` adds:
  - `server.proxy['/api']` → `http://localhost:3001` (the backend dev port)
  - React plugin (already configured in Slice 1)
- Build output: `packages/shell/dist/` (unchanged location)

## Monorepo changes

### New: `packages/backend`

NestJS package as described above.

### Modified: `packages/shell`

- Add React SPA (App, components, hooks, main.tsx)
- Update Vite config with `/api` proxy
- Remove the static single-widget `main.ts`

### Modified: root `package.json`

Add scripts:
```json
{
  "scripts": {
    "dev:shell": "pnpm --filter @agent-dashboard/shell dev",
    "dev:backend": "pnpm --filter @agent-dashboard/backend dev",
    "build:backend": "pnpm --filter @agent-dashboard/backend build",
    "build:all": "pnpm build:widget && pnpm --filter @agent-dashboard/shell build && pnpm build:backend",
    "dev": "pnpm build:widget && concurrently \"pnpm dev:shell\" \"pnpm dev:backend\""
  }
}
```
- `dev` builds the widget artifact once (so the backend can serve it),
  then runs the shell and backend concurrently.
- `concurrently` added as a root devDependency.
- `test` unchanged (still `pnpm test:qc && pnpm test:e2e`).

### Unchanged

- `packages/runtime` — no changes (the runtime contract is preserved).
- `packages/widget-skeleton` — no changes (still the source of the
  pre-baked artifact; still built by `pnpm build:widget`).
- `packages/qc` — no changes.

## Testing

### Backend (unit + integration)

- `packages/backend/test/widget-store.spec.ts` — unit test for
  `InMemoryWidgetStore`: `create` returns a record with UUID + ISO date,
  `list` returns all, `get` returns by id, `getArtifact` returns the
  pre-baked bytes (mocked artifact loader).
- `packages/backend/test/widgets.controller.spec.ts` — integration test
  with supertest: POST creates a record (201), GET list returns it,
  GET `:id.js` serves JS content-type, GET `:id.manifest` serves JSON,
  unknown id → 404, empty prompt → 400.

### E2E (Playwright)

Extends the existing `e2e/` harness:

- A new spec `e2e/dashboard.spec.ts` (or extend `widget.spec.ts`):
  1. Start the backend + shell (or mock backend; see note below).
  2. Load the dashboard at the dev URL.
  3. Assert empty-state hero is visible.
  4. Click "✨ New widget" (or the hero).
  5. Type a prompt in the modal textarea.
  6. Click "✨ Create".
  7. Assert the modal closes.
  8. Assert a new `<ai-widget>` appears in the grid.
  9. Assert the widget's shadow DOM is non-empty (renders content).
  10. Add a second widget; assert both render in the grid.

**Backend in E2E:** the test starts the real NestJS backend (with
pre-baked artifact loaded) and hits it via HTTP. No mock at the API
boundary — the slice is end-to-end; the test should be too. The backend's
in-memory store starts empty per run (no fixture data needed).

### Static QC

Unchanged. `pnpm test:qc` still passes (no changes to `Widget.tsx`).

## Verification steps

1. `pnpm install` — links the new `@agent-dashboard/backend` workspace.
2. `pnpm build:widget` — produces the pre-baked artifact.
3. `pnpm --filter @agent-dashboard/backend test` — backend tests pass.
4. `pnpm dev` — starts shell (Vite) + backend (NestJS) concurrently.
5. Open the shell URL — dashboard loads with empty-state hero.
6. Click hero → modal opens → type prompt → Create → widget appears in grid.
7. Add a second widget — both render.
8. `pnpm test:e2e` — Playwright dashboard spec passes.
9. `pnpm test` — full gate (`test:qc` + `test:e2e`) green.

All must pass with observed evidence before claiming done.

## Risks

| Risk | Resolution point |
|---|---|
| `customElements.define` throws on re-registration | Already handled — `packages/runtime/src/ai-widget.tsx:55` guards with `if (!customElements.get(tagName))`. |
| Script injection (`<script src>`) doesn't re-execute for same bytes | URL is unique per widget id; browser treats each as separate resource. Acceptable for prototype. |
| NestJS + pnpm workspace + TypeScript 6 compatibility | Pin NestJS 11; standard scaffolding; `pnpm install` surfaces mismatches early. |
| Pre-baked artifact path resolution at backend startup | Resolve relative to `packages/widget-skeleton/dist/`; `dev` script runs `build:widget` first; clear error if missing. |
| Vite dev proxy + SPA history fallback complexity | Standard `server.proxy` config; SPA middleware handles fallback. Document in package README. |
| E2E test startup ordering (backend ready before shell test runs) | Playwright `webServer` config starts backend + shell; waits for health check. |
