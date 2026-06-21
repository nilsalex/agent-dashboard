# Design Document: AI Widget Platform (Prototype)

## 1. Goal & Scope

A dashboard/app-shell where **non-technical users prompt new widgets**. Each prompt spawns a **coding agent** that develops a React + Tailwind widget, verified in an offline sandbox, then loaded into the shell at runtime as a **web component**.

**Status:** Prototype / capability showcase. Not production-hardened, but architected so the security upgrade (sandboxed iframe) is a wrapper change, not a rewrite.

## 2. Architecture Overview

```mermaid
graph TD
    U[User prompt] --> AG[Coding agent]
    AG --> W["Writes Widget.tsx + manifest only"]
    W --> QC[Static QC: ESLint AST rules]
    QC -->|violations| AG
    QC -->|pass| B[Build: Vite + Tailwind]
    B --> PW[Playwright verification]
    PW -->|console errors / leaks / fail| AG
    PW -->|pass| ART["Artifact: {js, manifest} (CSS inlined in js)"]
    SH[App shell] --> WC[Generic custom-element wrapper]
    WC --> ART
    WC --> SDK[Host SDK injected as props/context]
```

**Division of responsibility — the central design principle:**

| Owned by host (fixed, constant) | Written by agent (per widget) |
|---|---|
| Custom-element wrapper, shadow root | `Widget.tsx` (a React component) |
| Stylesheet adoption | `manifest.json` |
| React mounting | (nothing else) |
| Portal container plumbing | |
| Host SDK | |

The smaller the agent's surface, the higher the generation reliability. The agent writes a **plain React component**, nothing more.

## 3. Runtime Model

### 3.1 DOM isolation
- **Shadow DOM, `mode: 'open'`**, per widget.
- Rationale: independently-built widgets compose in one page; Tailwind **preflight/reset leaks** and **cross-widget config collisions** make light DOM unsafe. Shadow DOM scopes both.
- `open` (not `closed`): closed provides no real isolation and breaks `page.evaluate` style/structure assertions.

### 3.2 React
- **Bundled per widget** (accept N× React cost for prototype; isolation + simplicity over size).
- Rendered **into the shadow root** (React 17+ delegates events to the mount container, so this works).

### 3.3 Tailwind
- Compiled **per widget**, content-scanned over widget source → small CSS string (few KB).
- **Inlined into `widget.js` as a string** (via a `?inline` import) and injected into the shadow root via **`adoptedStyleSheets`** at runtime. No separate `widget.css` file is emitted.
- Theme tokens declared on **`:host`** (not `:root`), so widgets are self-contained and per-widget themeable.

### 3.4 Wrapper (host-owned, constant)

```tsx
const PortalContainerContext = React.createContext<HTMLElement | null>(null);
export const usePortalContainer = () => React.useContext(PortalContainerContext);

class AiWidget extends HTMLElement {
  connectedCallback() {
    const root = this.attachShadow({ mode: 'open' });

    const sheet = new CSSStyleSheet();
    sheet.replaceSync(WIDGET_CSS);           // compiled Tailwind, on :host
    root.adoptedStyleSheets = [sheet];

    const appMount = document.createElement('div');
    const portalMount = document.createElement('div');
    portalMount.setAttribute('data-portal-root', '');
    root.append(appMount, portalMount);

    createRoot(appMount).render(
      <PortalContainerContext.Provider value={portalMount}>
        <Widget host={this.host} />
      </PortalContainerContext.Provider>
    );
  }
}
```

## 4. Component Library: shadcn/ui

- **shadcn/ui** (copy-pasted Radix + Tailwind) lives in the skeleton — best agent reliability (heavily represented in training data), full control over portal behavior.
- **Portal patch:** every shadcn overlay (`Dialog`, `Popover`, `Tooltip`, `DropdownMenu`, `Select`, `HoverCard`, `Sheet`, `Command`) patched once to route its `Portal` through `usePortalContainer()`:

```tsx
function DialogPortal(props) {
  const container = usePortalContainer();
  return <DialogPrimitive.Portal container={container ?? undefined} {...props} />;
}
```

- Result: overlays render **in-tree inside the shadow root**; agent uses components normally, never thinks about portals.
- **Offline note:** shadcn components import real `@radix-ui/react-*` packages — every one must be vendored in `node_modules` / lockfile.

## 5. Host SDK (the only legal access to the outside)

The agent's component receives a `host` object and is given **no browser globals as legitimate tools**. Everything goes through the SDK:

- Data fetching (host-mediated, no raw `fetch`)
- Persistence (no raw `localStorage`)
- Navigation
- Theme / tokens
- Overlay/portal target (provided via context)

This makes the QC rule unambiguous: **any raw global access = violation.**

## 6. Quality Control

### 6.1 Static (ESLint, AST-based — fast agent feedback)
Flag as violations:
- `window`, `document`, `globalThis`, `self`, `top`, `parent`
- `localStorage`, `sessionStorage`, `cookie`, `indexedDB`
- `fetch`, `XMLHttpRequest`, `WebSocket`, `navigator.sendBeacon`
- `eval`, `new Function`, dynamic `import()`
- `createPortal` to non-shadow targets / `document.body`

> Static QC is **defense in depth + agent feedback**, not a security boundary (bypassable at runtime via `globalThis['fet'+'ch']` etc.). Real boundary = iframe upgrade (§9).

### 6.2 Functional (Playwright — the reliability win)
Per generated widget:
1. Build artifact.
2. Load harness page; instantiate custom element with **mock SDK + sample props**.
3. Assert:
   - renders, non-empty DOM, **no console errors / uncaught exceptions**
   - **Tailwind actually applied** in shadow (computed-style check via `evaluate`)
   - **Overlay correctness** (if used): opens in-shadow, **not leaked to `body`**, Esc closes, focus trap works
4. On failure: feed console errors / stack / screenshot back to agent → repair iteration.

Key assertions:

```ts
// styles reached the shadow tree (requires open shadow root)
const bg = await page.locator('ai-widget').evaluate(h =>
  getComputedStyle(h.shadowRoot.querySelector('[data-testid="card"]')).backgroundColor);
expect(bg).not.toBe('rgba(0, 0, 0, 0)');

// overlay in-shadow, not leaked — the canary
const host = page.locator('ai-widget');
await host.locator('[data-testid="open-dialog"]').click();
await expect(host.locator('[role="dialog"]')).toBeVisible();   // pierces shadow
await expect(page.locator('body > [role="dialog"]')).toHaveCount(0); // didn't leak
await page.keyboard.press('Escape');
await expect(host.locator('[role="dialog"]')).toBeHidden();
```

> Playwright locators **pierce open shadow roots automatically**; structural selectors like `body > …` deliberately stop at the boundary — exploited as the portal-leak canary.

## 7. Offline Sandbox Environment

Agent must build **fully offline**:
- Node LTS, `pnpm`/`npm` with vendored `node_modules`, committed lockfile, registry disabled (proves offline-correctness).
- Pinned: `react`, `react-dom`, `typescript`, `vite`, `tailwindcss`.
- **Playwright with browsers pre-downloaded** (`PLAYWRIGHT_BROWSERS_PATH` baked into image — classic offline breakage).
- All `@radix-ui/react-*` shadcn depends on.
- Utilities: `clsx`, `tailwind-merge` (shadcn `cn()`), `lucide-react`.
- Optional allowlisted libs: **Recharts** (SVG, in-tree, no body-portal tooltips).
- **Fixed project skeleton** the agent drops files into: `vite.config`, `tailwind.config` (shadcn tokens, content scanning), `tsconfig`, the wrapper, patched `components/ui/*`, Playwright harness.

## 8. Authoring Contract (what the agent produces)

- **`Widget.tsx` is the agent's entire code output — a single file, nothing else.** It is a plain React component (React + TS + Tailwind classes). The agent never writes, edits, or sees `entry.tsx`, `components/ui/*`, the build config, or the bundle; the orchestrator drops the one `Widget.tsx` into the fixed skeleton and builds it. The single-file handoff makes "the agent only touched the allowed surface" structural, not a convention QC has to police.
- `manifest.json` — accompanying metadata (name, inputs (props), emitted events, required SDK capabilities), not code. It rides alongside `Widget.tsx` but does not go through the build/code-QC path.
- Constraints (on `Widget.tsx`): no browser globals (use `host` SDK); overlays via shadcn (auto in-shadow); no `document.body` portals; render in-tree.

## 9. Security Posture & Upgrade Path

| Stage | Isolation | Notes |
|---|---|---|
| Day-1 spike | None (web component in shell) | Fastest path to validate agent loop |
| **Showcase / customer demo** | **Sandboxed iframe + `postMessage` SDK** | Fault isolation + security story |
| Customer-deployed | iframe + CSP + server-side validation | Real users, real tokens |

**Critical invariant:** keep the host SDK as the **only** interface from day one. Because the contract is already "SDK in, events out," dropping widgets into a sandboxed iframe with a `postMessage` SDK is a **wrapper swap, not a rewrite.** Do not let widgets couple to shell globals.

## 10. Open Decisions / TODO

- [ ] Data model: are widgets presentational over shell-provided data, or do they own data sources? (Drives SDK + security depth.)
- [ ] Widget persistence: ephemeral per-session vs. saved registry.
- [ ] Failure UX when agent can't produce a working widget (graceful degradation for live demos).
- [ ] Shared-React vs. per-widget bundling — revisit if bundle size becomes an issue.
- [ ] Curated set of known-good demo prompts + open-ended prompting for the "wow."
- [ ] Verify Radix-in-shadow focus-trap / outside-click in your Playwright harness before committing (fall back to **Ark UI** if it misbehaves).
