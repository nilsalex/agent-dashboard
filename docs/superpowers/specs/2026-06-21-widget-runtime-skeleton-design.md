# Design: Widget Runtime + Skeleton (Slice 1)

**Date:** 2026-06-21
**Status:** Approved for implementation planning
**Parent design:** `DESIGN.md`, `DESIGN_ADDENDUM.md` (AI Widget Platform)

## Context

The parent design describes a 7-subsystem platform (widget runtime, per-widget
build, QC, offline agent, k8s orchestration, NestJS backend, SPA shell). That is
far too large for a single implementation cycle. This spec covers **Slice 1**:
the host-owned widget runtime foundation plus a hand-written sample widget that
exercises it, verified by Playwright.

This slice deliberately establishes the three contracts every later subsystem
depends on, so future work is additive rather than a rewrite:

1. The `HostSDK` interface — the design's critical invariant (§5, §9). Browser-
   backed now; `postMessage`-backed inside a sandboxed iframe later. Widgets
   never change.
2. The `{js, manifest}` artifact shape (CSS inlined into `js`) — what the agent
   produces, the uploader pushes, and the shell loads.
3. The Playwright QC harness — runs locally now against a hand-written widget;
   later baked into the agent container against agent-generated widgets.

**Honest caveat:** this layout protects the *contracts* from rewrite. It does not
make the genuinely hard future work easy — offline image with pre-baked Chromium,
gVisor + Chromium `--no-sandbox`, CNI egress enforcement, LLM proxy hardening are
infra risks this slice neither creates nor solves. The layout only ensures we do
not have to rewrite widget/SDK/artifact code to reach them.

## Scope

### In scope
- Host-owned runtime: `<ai-widget>` custom element, open shadow root,
  `adoptedStyleSheets`, portal context, `HostSDK` interface.
- Fixed widget skeleton: Tailwind v3 config, shadcn (new-york) patched for shadow
  portals, Vite library build producing the artifact.
- Hand-written sample weather widget (`Widget.tsx` + `manifest.json`).
- Dev shell rendering the widget with **live Open-Meteo data** (no API key).
- Playwright QC harness with a deterministic **mock SDK**.

### Out of scope (YAGNI for this slice)
- pi agent, LLM proxy, uploader sidecar, object store.
- Kubernetes orchestration, NestJS backend.
- ESLint AST QC rules (agent-feedback; deferred until the agent exists).
- SDK persistence/navigation implementations (interface stubs only).
- Multi-widget composition beyond the single sample.

## Stack

- React 19
- Tailwind **v3** (JS config, explicit `content` scanning, theme tokens on
  `:host`). Chosen over v4 due to prior problems with v4 and v4's `:root`-centric
  `@theme` output complicating shadow-DOM token scoping.
- shadcn/ui `new-york` style + Radix + `tailwindcss-animate`.
- Vite (library build for widgets, app build for shell).
- Playwright.
- TypeScript, pnpm workspace.

## Success criteria (definition of done)

Both must hold, with evidence:

1. **Visible shell.** `pnpm --filter shell dev` shows, in a browser, the weather
   card rendered inside an open shadow root, Tailwind applied, **live Open-Meteo
   data** via `host.weather.getCurrent(...)`, and a working shadcn `Dialog`
   in-shadow.
2. **Passing QC.** `pnpm playwright test` is green against the mock SDK:
   - renders, non-empty DOM
   - mock weather data rendered
   - Tailwind applied in shadow (computed-style check)
   - overlay opens in-shadow and is **not leaked to `body`**
   - Esc closes the overlay
   - no console errors / uncaught exceptions across the run

## Repository layout

```
agent-dashboard/
├─ package.json                 # pnpm workspace root
├─ pnpm-workspace.yaml
├─ packages/
│  ├─ runtime/                  # HOST-OWNED, constant. The contract.
│  │  ├─ src/
│  │  │  ├─ ai-widget.ts        # <ai-widget> element + shadow root + adoptedStyleSheets
│  │  │  ├─ portal-context.tsx  # PortalContainerContext + usePortalContainer
│  │  │  ├─ host-sdk.ts         # HostSDK TypeScript interface
│  │  │  └─ index.ts
│  │  └─ package.json
│  ├─ widget-skeleton/          # FIXED skeleton the future agent drops files into
│  │  ├─ src/
│  │  │  ├─ Widget.tsx          # agent surface (hand-written for now)
│  │  │  ├─ manifest.json       # agent surface
│  │  │  ├─ entry.tsx           # host-owned: exports register(host)
│  │  │  ├─ globals.css         # host-owned: @tailwind + shadcn tokens on :host
│  │  │  └─ components/ui/*     # host-owned: patched shadcn (Dialog, Button, Card)
│  │  ├─ tailwind.config.ts     # host-owned
│  │  ├─ vite.config.ts         # host-owned: library build → widget.js (CSS inlined)
│  │  └─ package.json
│  └─ shell/                    # dev app shell
│     ├─ index.html
│     ├─ src/main.tsx           # loads artifact, real Open-Meteo SDK, mounts element
│     └─ vite.config.ts
├─ e2e/                         # Playwright: harness page + mock SDK + assertions
│  ├─ harness.html
│  ├─ mock-sdk.ts
│  └─ widget.spec.ts
├─ playwright.config.ts
└─ docs/superpowers/specs/2026-06-21-widget-runtime-skeleton-design.md
```

The three-package split physically enforces the design's "owned by host vs.
written by agent" boundary: the agent surface is literally `Widget.tsx` and
`manifest.json`; everything else is host-owned and constant.

### Future growth (informational, not part of this slice)

Each future subsystem is additive against the same contracts:
`packages/backend` (NestJS), `packages/llm-proxy`, `packages/uploader`,
`images/` (Dockerfiles), `deploy/` (k8s manifests). `packages/shell` grows from
dev shell into the prompt-driven dashboard. `e2e/` becomes the agent's in-
container QC harness.

## Component design

### Runtime: `host-sdk.ts`

```ts
export interface WeatherData {
  location: string;
  temperatureC: number;
  windSpeedKmh: number;
  weatherCode: number;        // WMO code
  observedAt: string;         // ISO 8601
}

export interface HostSDK {
  weather: {
    getCurrent(location: { lat: number; lon: number; name?: string }): Promise<WeatherData>;
  };
  // interface-only stubs for this slice (not exercised):
  persistence: {
    get(key: string): Promise<unknown>;
    set(key: string, value: unknown): Promise<void>;
  };
  navigate(target: string): void;
  theme: { mode: "light" | "dark" };
}
```

The SDK is the single interface widgets couple to. The weather method takes
lat/lon (Open-Meteo's input shape) so the host owns the URL entirely. No raw
`fetch` is ever given to widgets — this preserves the iframe/`postMessage`
upgrade path.

### Runtime: `portal-context.tsx`

```tsx
const PortalContainerContext = React.createContext<HTMLElement | null>(null);
export const usePortalContainer = () => React.useContext(PortalContainerContext);
export const PortalContainerProvider = PortalContainerContext.Provider;
```

### Runtime: `ai-widget.ts`

```ts
export interface AiWidgetMountConfig {
  Widget: React.ComponentType<{ host: HostSDK }>;
  css: string;          // compiled Tailwind for this widget
  host: HostSDK;
}

export function defineAiWidget(config: AiWidgetMountConfig) {
  class AiWidget extends HTMLElement {
    connectedCallback() {
      const root = this.attachShadow({ mode: "open" });   // open: required for QC piercing
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(config.css);
      root.adoptedStyleSheets = [sheet];

      const appMount = document.createElement("div");
      const portalMount = document.createElement("div");
      portalMount.setAttribute("data-portal-root", "");
      root.append(appMount, portalMount);

      createRoot(appMount).render(
        <PortalContainerProvider value={portalMount}>
          <ErrorBoundary>
            <config.Widget host={config.host} />
          </ErrorBoundary>
        </PortalContainerProvider>
      );
    }
  }
  if (!customElements.get("ai-widget")) customElements.define("ai-widget", AiWidget);
}
```

Decisions:
- **`mode: 'open'`** — required so Playwright pierces the shadow and structural
  `body > ...` selectors act as the leak canary. Closed gives no real isolation.
- **Two mount divs** — `appMount` for React, `portalMount` (`data-portal-root`)
  for shadcn overlays, both inside the shadow root. This is what keeps overlays
  from leaking to `body`.
- **`createRoot` into shadow** — React 19 delegates events to the mount
  container; works in shadow.
- **Config injection seam** — the element receives `Widget`, `css`, and `host`
  via config, so the shell injects the real Open-Meteo SDK and the harness
  injects the mock SDK against the same element.

### Skeleton: `globals.css`

```css
@tailwind base;
@tailwind components;
@tailwind utilities;

:host {
  --background: 0 0% 100%;
  --foreground: 240 10% 3.9%;
  --primary: 240 5.9% 10%;
  /* full shadcn new-york token set */
  --radius: 0.5rem;
}
```

Tokens on `:host` (not `:root`) so each widget is self-contained and
independently themeable.

### Skeleton: `tailwind.config.ts`

```ts
export default {
  content: ["./src/**/*.{ts,tsx}"],
  theme: { extend: { /* shadcn color mappings → hsl(var(--token)) */ } },
  plugins: [require("tailwindcss-animate")],
};
```

### Skeleton: `entry.tsx`

```tsx
import { defineAiWidget } from "@agent-dashboard/runtime";
import widgetCss from "./globals.css?inline";
import Widget from "./Widget";

export function register(host: HostSDK) {
  defineAiWidget({ Widget, css: widgetCss, host });
}
```

The bundle exports `register(host)` rather than self-mounting; the consumer
(shell or harness) calls it with the appropriate `host`.

### Skeleton: `components/ui/*` (patched shadcn)

Vendor only what the sample needs this slice: **Dialog, Button, Card** plus their
Radix deps. The one portal patch (design §4): `DialogPortal` routes through
`usePortalContainer()` so overlays render in-shadow.

```tsx
function DialogPortal(props) {
  const container = usePortalContainer();
  return <DialogPrimitive.Portal container={container ?? undefined} {...props} />;
}
```

### Skeleton: `Widget.tsx` (sample, agent surface)

A weather card: calls `host.weather.getCurrent({ lat, lon, name })` on mount,
renders temperature / wind / condition in a shadcn `Card`, with a `Dialog` for
"details" (the overlay canary). Exposes `data-testid` hooks (`card`,
`open-dialog`) for Playwright. Handles the rejected-promise case with a
"couldn't load weather" state.

### Skeleton: `manifest.json`

```json
{
  "name": "weather-card",
  "inputs": { "lat": "number", "lon": "number", "name": "string" },
  "events": [],
  "capabilities": ["weather"]
}
```

### Skeleton: `vite.config.ts` (build → artifact)

Vite library mode, IIFE format, React bundled in. Emits a single `dist/widget.js`
with the compiled Tailwind CSS inlined as a string; `manifest.json` is copied
alongside so `dist/` is the `{js, manifest}` artifact.

```
dist/
├─ widget.js        # IIFE, exposes register(host); React bundled; Tailwind CSS inlined as a string
└─ manifest.json
```

**CSS inlined, not a separate file:** the runtime needs CSS as a string for
`adoptedStyleSheets`. The `?inline` import in `entry.tsx` carries the compiled
Tailwind into the bundle as that string, so `widget.js` is fully self-contained.
No separate `widget.css` is emitted — the artifact is just `{js, manifest}`, and
the future uploader pushes those two files only.

## Shell (dev)

`index.html` + `src/main.tsx`:
- Builds the real `HostSDK`; `weather.getCurrent({ lat, lon })` calls Open-Meteo:
  `https://api.open-meteo.com/v1/forecast?latitude={lat}&longitude={lon}&current=temperature_2m,wind_speed_10m,weather_code`
  (no API key).
- Loads the built artifact (`widget.js`, CSS already inlined), calls the bundle's
  `register(realHost)`, places `<ai-widget>` on the page.
- Minimal chrome (title + widget). Seed for the future dashboard.

## QC harness (Playwright)

- `harness.html` — loads the same `widget.js` (CSS inlined), calls
  `register(mockHost)`.
- `mock-sdk.ts` — deterministic `HostSDK`; `weather.getCurrent` returns fixed
  data, e.g. `{ location: "Test City", temperatureC: 21, windSpeedKmh: 12,
  weatherCode: 0, observedAt: "2026-01-01T00:00:00Z" }`. No network.
- `widget.spec.ts` — assertions:

```ts
const host = page.locator("ai-widget");

// renders, non-empty
await expect(host.locator('[data-testid="card"]')).toBeVisible();

// mock weather data rendered
await expect(host.getByText("21")).toBeVisible();

// Tailwind applied in shadow (computed style, pierces open shadow)
const bg = await host.locator('[data-testid="card"]').evaluate(
  el => getComputedStyle(el).backgroundColor);
expect(bg).not.toBe("rgba(0, 0, 0, 0)");

// overlay in-shadow, NOT leaked — the canary
await host.locator('[data-testid="open-dialog"]').click();
await expect(host.locator('[role="dialog"]')).toBeVisible();
await expect(page.locator('body > [role="dialog"]')).toHaveCount(0);

// Esc closes
await page.keyboard.press("Escape");
await expect(host.locator('[role="dialog"]')).toBeHidden();

// no console errors / uncaught exceptions — collected across the run
expect(consoleErrors).toEqual([]);
```

Console `error` events and `pageerror` events are captured via listeners
registered in `beforeEach` and asserted empty.

This harness validates the design's open question: Radix-in-shadow focus-trap /
outside-click / Esc actually working. If Radix misbehaves, this is where we find
out; the design names Ark UI as the fallback (only if Playwright shows Radix
breaking).

## Error handling

- **Widget render failure** — the custom element wraps the React tree in an error
  boundary; on throw it renders a minimal fallback inside the shadow root, so a
  broken widget degrades visibly and gives Playwright something deterministic to
  assert on failure.
- **SDK call failure** (Open-Meteo down/offline in dev shell) — `Widget.tsx`
  handles the rejected promise with a "couldn't load weather" state. The mock SDK
  never fails, so tests stay green regardless.
- **Artifact load failure** in shell/harness — surfaced as a console error (the
  test would catch it) plus a visible message.

## Risks

| Risk | Resolution point |
|---|---|
| Radix focus-trap/outside-click/Esc broken in shadow DOM | Playwright canary; Ark UI fallback per design |
| `:host` token scoping vs. shadcn's `:root` defaults | globals.css; verified by computed-style assertion |
| React 19 `createRoot` into shadow event delegation | exercised by the Dialog click test |
| Vite library IIFE bundling React (no double-React) | build + render test |
| CSS reaching `adoptedStyleSheets` as an inlined string | `?inline` import; computed-style test confirms |

## Verification steps

1. `pnpm --filter widget-skeleton build` → `dist/{widget.js, manifest.json}` (CSS inlined in `widget.js`).
2. `pnpm --filter shell dev` → browser shows weather card with live Open-Meteo
   data and a working Dialog.
3. `pnpm playwright test` → all assertions green.

All three must pass with observed evidence before claiming done.
