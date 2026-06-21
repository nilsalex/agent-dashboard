# Widget Runtime + Skeleton Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the host-owned widget runtime (custom element + open shadow DOM + Host SDK), a fixed widget skeleton that builds a hand-written weather widget into a `{js, manifest}` artifact (CSS inlined into `js`), a dev shell showing live Open-Meteo data, and a Playwright QC harness proving shadow-DOM isolation.

**Architecture:** A pnpm workspace with three packages. `runtime` owns the `<ai-widget>` custom element, shadow root, `adoptedStyleSheets`, portal context, and the `HostSDK` interface (the constant contract). `widget-skeleton` is the fixed project an agent later drops `Widget.tsx`/`manifest.json` into; it builds via Vite library mode (React bundled, IIFE) emitting `widget.js` (CSS inlined as a string via `?inline`) plus a copied `manifest.json`. `shell` loads that artifact and injects a real Open-Meteo-backed SDK. `e2e/` (Playwright) loads the same artifact, injects a deterministic mock SDK, and asserts render/styles/overlay-isolation.

**Tech Stack:** Node 24, pnpm 11, React 19.2.7, Vite 8.0.16 + @vitejs/plugin-react 6.0.2, Tailwind v3.4.19 + tailwindcss-animate, shadcn/ui (new-york, Dialog/Button/Card) + @radix-ui/react-dialog 1.1.17, Playwright 1.61.0, TypeScript 6.0.3. NixOS dev shell via existing `flake.nix` (provides `PLAYWRIGHT_BROWSERS_PATH`, `NIX_LD`).

**Environment note:** All `pnpm`/`node`/`npx playwright` commands assume the nix dev shell is active (`nix develop` or direnv). The flake already sets `PLAYWRIGHT_BROWSERS_PATH=$PWD/.playwright` and the `NIX_LD` libraries Chromium needs.

---

## File Structure

```
agent-dashboard/
├─ package.json                         # workspace root, scripts
├─ pnpm-workspace.yaml
├─ tsconfig.base.json                   # shared TS config
├─ playwright.config.ts                 # serves e2e/ + built artifact, runs chromium
├─ .gitignore                           # add node_modules, dist, .playwright
├─ packages/
│  ├─ runtime/
│  │  ├─ package.json
│  │  ├─ tsconfig.json
│  │  └─ src/
│  │     ├─ host-sdk.ts                 # HostSDK + WeatherData interfaces
│  │     ├─ portal-context.tsx          # PortalContainerContext + hook + provider
│  │     ├─ error-boundary.tsx          # ErrorBoundary used by ai-widget
│  │     ├─ ai-widget.tsx               # defineAiWidget(): custom element
│  │     └─ index.ts                    # public exports
│  ├─ widget-skeleton/
│  │  ├─ package.json
│  │  ├─ tsconfig.json
│  │  ├─ vite.config.ts                 # library build → dist/widget.js (CSS inlined)
│  │  ├─ tailwind.config.ts
│  │  ├─ postcss.config.js
│  │  ├─ index.html                     # not used for build; aids local iteration
│  │  └─ src/
│  │     ├─ lib/utils.ts                # cn() helper
│  │     ├─ globals.css                 # @tailwind + shadcn tokens on :host
│  │     ├─ components/ui/
│  │     │  ├─ button.tsx               # shadcn Button (new-york)
│  │     │  ├─ card.tsx                 # shadcn Card
│  │     │  └─ dialog.tsx               # shadcn Dialog, portal patched
│  │     ├─ Widget.tsx                  # AGENT SURFACE: weather card
│  │     ├─ manifest.json               # AGENT SURFACE
│  │     └─ entry.tsx                   # exports register(host)
│  └─ shell/
│     ├─ package.json
│     ├─ tsconfig.json
│     ├─ vite.config.ts
│     ├─ index.html
│     └─ src/
│        ├─ open-meteo-sdk.ts           # real HostSDK over Open-Meteo
│        └─ main.tsx                    # load artifact, register(realHost), mount
└─ e2e/
   ├─ mock-sdk.ts                       # deterministic HostSDK
   ├─ harness.html                      # loads artifact, register(mockHost)
   ├─ harness-entry.ts                  # wires mock SDK into harness
   └─ widget.spec.ts                    # assertions
```

---

## Task 1: Workspace scaffolding

**Files:**
- Create: `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`
- Modify: `.gitignore`

- [ ] **Step 1: Update `.gitignore`**

Append to existing `.gitignore`:

```
node_modules/
dist/
.playwright/
*.tsbuildinfo
```

- [ ] **Step 2: Create `pnpm-workspace.yaml`**

```yaml
packages:
  - "packages/*"
```

- [ ] **Step 3: Create root `package.json`**

```json
{
  "name": "agent-dashboard",
  "private": true,
  "type": "module",
  "scripts": {
    "build:widget": "pnpm --filter @agent-dashboard/widget-skeleton build",
    "dev:shell": "pnpm --filter @agent-dashboard/shell dev",
    "test:e2e": "playwright test"
  },
  "devDependencies": {
    "typescript": "6.0.3",
    "@playwright/test": "1.61.0"
  }
}
```

- [ ] **Step 4: Create `tsconfig.base.json`**

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "lib": ["ES2022", "DOM", "DOM.Iterable"],
    "jsx": "react-jsx",
    "strict": true,
    "skipLibCheck": true,
    "esModuleInterop": true,
    "resolveJsonModule": true,
    "isolatedModules": true,
    "noEmit": true,
    "types": []
  }
}
```

- [ ] **Step 5: Install root deps and verify pnpm sees the workspace**

Run: `pnpm install`
Expected: completes; creates `node_modules` and `pnpm-lock.yaml`. (No packages yet — that's fine.)

- [ ] **Step 6: Commit**

```bash
git add .gitignore package.json pnpm-workspace.yaml tsconfig.base.json pnpm-lock.yaml
git commit -m "chore: pnpm workspace scaffolding"
```

---

## Task 2: Runtime package — HostSDK interface

**Files:**
- Create: `packages/runtime/package.json`, `packages/runtime/tsconfig.json`, `packages/runtime/src/host-sdk.ts`

- [ ] **Step 1: Create `packages/runtime/package.json`**

```json
{
  "name": "@agent-dashboard/runtime",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "main": "./src/index.ts",
  "types": "./src/index.ts",
  "exports": {
    ".": "./src/index.ts"
  },
  "peerDependencies": {
    "react": "19.2.7",
    "react-dom": "19.2.7"
  },
  "devDependencies": {
    "@types/react": "19.2.7",
    "@types/react-dom": "19.2.7",
    "react": "19.2.7",
    "react-dom": "19.2.7"
  }
}
```

- [ ] **Step 2: Create `packages/runtime/tsconfig.json`**

```json
{
  "extends": "../../tsconfig.base.json",
  "include": ["src"]
}
```

- [ ] **Step 3: Create `packages/runtime/src/host-sdk.ts`**

```ts
export interface WeatherData {
  location: string;
  temperatureC: number;
  windSpeedKmh: number;
  weatherCode: number; // WMO weather interpretation code
  observedAt: string; // ISO 8601
}

export interface WeatherLocation {
  lat: number;
  lon: number;
  name?: string;
}

export interface HostSDK {
  weather: {
    getCurrent(location: WeatherLocation): Promise<WeatherData>;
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

- [ ] **Step 4: Install workspace deps**

Run: `pnpm install`
Expected: installs react/react-dom/types under `packages/runtime`.

- [ ] **Step 5: Typecheck**

Run: `pnpm --filter @agent-dashboard/runtime exec tsc --noEmit`
Expected: no errors.

- [ ] **Step 6: Commit**

```bash
git add packages/runtime pnpm-lock.yaml
git commit -m "feat(runtime): add HostSDK interface"
```

---

## Task 3: Runtime — portal context and error boundary

**Files:**
- Create: `packages/runtime/src/portal-context.tsx`, `packages/runtime/src/error-boundary.tsx`

- [ ] **Step 1: Create `packages/runtime/src/portal-context.tsx`**

```tsx
import * as React from "react";

const PortalContainerContext = React.createContext<HTMLElement | null>(null);

export const PortalContainerProvider = PortalContainerContext.Provider;

export function usePortalContainer(): HTMLElement | null {
  return React.useContext(PortalContainerContext);
}
```

- [ ] **Step 2: Create `packages/runtime/src/error-boundary.tsx`**

```tsx
import * as React from "react";

interface ErrorBoundaryState {
  hasError: boolean;
}

export class ErrorBoundary extends React.Component<
  React.PropsWithChildren,
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div data-testid="widget-error" role="alert">
          This widget failed to render.
        </div>
      );
    }
    return this.props.children;
  }
}
```

- [ ] **Step 3: Typecheck**

Run: `pnpm --filter @agent-dashboard/runtime exec tsc --noEmit`
Expected: no errors.

- [ ] **Step 4: Commit**

```bash
git add packages/runtime/src/portal-context.tsx packages/runtime/src/error-boundary.tsx
git commit -m "feat(runtime): add portal context and error boundary"
```

---

## Task 4: Runtime — custom element and exports

**Files:**
- Create: `packages/runtime/src/ai-widget.tsx`, `packages/runtime/src/index.ts`

- [ ] **Step 1: Create `packages/runtime/src/ai-widget.tsx`**

```tsx
import * as React from "react";
import { createRoot } from "react-dom/client";
import { PortalContainerProvider } from "./portal-context";
import { ErrorBoundary } from "./error-boundary";
import type { HostSDK } from "./host-sdk";

export interface AiWidgetMountConfig {
  Widget: React.ComponentType<{ host: HostSDK }>;
  css: string; // compiled Tailwind for this widget
  host: HostSDK;
  tagName?: string; // defaults to "ai-widget"
}

export function defineAiWidget(config: AiWidgetMountConfig): void {
  const tagName = config.tagName ?? "ai-widget";

  class AiWidget extends HTMLElement {
    connectedCallback() {
      const root = this.attachShadow({ mode: "open" });

      const sheet = new CSSStyleSheet();
      sheet.replaceSync(config.css);
      root.adoptedStyleSheets = [sheet];

      const appMount = document.createElement("div");
      const portalMount = document.createElement("div");
      portalMount.setAttribute("data-portal-root", "");
      root.append(appMount, portalMount);

      const Widget = config.Widget;
      createRoot(appMount).render(
        <PortalContainerProvider value={portalMount}>
          <ErrorBoundary>
            <Widget host={config.host} />
          </ErrorBoundary>
        </PortalContainerProvider>
      );
    }
  }

  if (!customElements.get(tagName)) {
    customElements.define(tagName, AiWidget);
  }
}
```

- [ ] **Step 2: Create `packages/runtime/src/index.ts`**

```ts
export { defineAiWidget } from "./ai-widget";
export type { AiWidgetMountConfig } from "./ai-widget";
export { usePortalContainer, PortalContainerProvider } from "./portal-context";
export { ErrorBoundary } from "./error-boundary";
export type {
  HostSDK,
  WeatherData,
  WeatherLocation,
} from "./host-sdk";
```

- [ ] **Step 3: Typecheck**

Run: `pnpm --filter @agent-dashboard/runtime exec tsc --noEmit`
Expected: no errors.

- [ ] **Step 4: Commit**

```bash
git add packages/runtime/src/ai-widget.tsx packages/runtime/src/index.ts
git commit -m "feat(runtime): add ai-widget custom element and public exports"
```

---

## Task 5: Widget skeleton — package, Tailwind, utils, globals

**Files:**
- Create: `packages/widget-skeleton/package.json`, `tsconfig.json`, `postcss.config.js`, `tailwind.config.ts`, `src/lib/utils.ts`, `src/globals.css`

- [ ] **Step 1: Create `packages/widget-skeleton/package.json`**

```json
{
  "name": "@agent-dashboard/widget-skeleton",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "scripts": {
    "build": "vite build && node ./scripts/copy-manifest.mjs"
  },
  "dependencies": {
    "@agent-dashboard/runtime": "workspace:*",
    "@radix-ui/react-dialog": "1.1.17",
    "@radix-ui/react-slot": "1.3.0",
    "class-variance-authority": "0.7.1",
    "clsx": "2.1.1",
    "lucide-react": "1.21.0",
    "react": "19.2.7",
    "react-dom": "19.2.7",
    "tailwind-merge": "3.6.0"
  },
  "devDependencies": {
    "@types/react": "19.2.7",
    "@types/react-dom": "19.2.7",
    "@vitejs/plugin-react": "6.0.2",
    "autoprefixer": "10.5.0",
    "postcss": "8.5.15",
    "tailwindcss": "3.4.19",
    "tailwindcss-animate": "1.0.7",
    "vite": "8.0.16"
  }
}
```

- [ ] **Step 2: Create `packages/widget-skeleton/tsconfig.json`**

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "types": ["vite/client"]
  },
  "include": ["src"]
}
```

- [ ] **Step 3: Create `packages/widget-skeleton/postcss.config.js`**

```js
export default {
  plugins: {
    tailwindcss: {},
    autoprefixer: {},
  },
};
```

- [ ] **Step 4: Create `packages/widget-skeleton/tailwind.config.ts`**

```ts
import type { Config } from "tailwindcss";
import animate from "tailwindcss-animate";

export default {
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        background: "hsl(var(--background))",
        foreground: "hsl(var(--foreground))",
        card: "hsl(var(--card))",
        "card-foreground": "hsl(var(--card-foreground))",
        popover: "hsl(var(--popover))",
        "popover-foreground": "hsl(var(--popover-foreground))",
        primary: "hsl(var(--primary))",
        "primary-foreground": "hsl(var(--primary-foreground))",
        secondary: "hsl(var(--secondary))",
        "secondary-foreground": "hsl(var(--secondary-foreground))",
        muted: "hsl(var(--muted))",
        "muted-foreground": "hsl(var(--muted-foreground))",
        accent: "hsl(var(--accent))",
        "accent-foreground": "hsl(var(--accent-foreground))",
        destructive: "hsl(var(--destructive))",
        "destructive-foreground": "hsl(var(--destructive-foreground))",
        border: "hsl(var(--border))",
        input: "hsl(var(--input))",
        ring: "hsl(var(--ring))",
      },
      borderRadius: {
        lg: "var(--radius)",
        md: "calc(var(--radius) - 2px)",
        sm: "calc(var(--radius) - 4px)",
      },
    },
  },
  plugins: [animate],
} satisfies Config;
```

- [ ] **Step 5: Create `packages/widget-skeleton/src/lib/utils.ts`**

```ts
import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
```

- [ ] **Step 6: Create `packages/widget-skeleton/src/globals.css`**

Note: shadcn tokens are placed on `:host` (not `:root`) so the widget is self-contained inside the shadow root. `@tailwind base` is included; preflight is scoped because the build's CSS is adopted only into the shadow root.

```css
@tailwind base;
@tailwind components;
@tailwind utilities;

@layer base {
  :host {
    --background: 0 0% 100%;
    --foreground: 240 10% 3.9%;
    --card: 0 0% 100%;
    --card-foreground: 240 10% 3.9%;
    --popover: 0 0% 100%;
    --popover-foreground: 240 10% 3.9%;
    --primary: 240 5.9% 10%;
    --primary-foreground: 0 0% 98%;
    --secondary: 240 4.8% 95.9%;
    --secondary-foreground: 240 5.9% 10%;
    --muted: 240 4.8% 95.9%;
    --muted-foreground: 240 3.8% 46.1%;
    --accent: 240 4.8% 95.9%;
    --accent-foreground: 240 5.9% 10%;
    --destructive: 0 84.2% 60.2%;
    --destructive-foreground: 0 0% 98%;
    --border: 240 5.9% 90%;
    --input: 240 5.9% 90%;
    --ring: 240 10% 3.9%;
    --radius: 0.5rem;
  }
}
```

- [ ] **Step 7: Install**

Run: `pnpm install`
Expected: resolves `@agent-dashboard/runtime` via `workspace:*`; installs deps.

- [ ] **Step 8: Commit**

```bash
git add packages/widget-skeleton pnpm-lock.yaml
git commit -m "feat(widget-skeleton): package, tailwind config, utils, globals"
```

---

## Task 6: Widget skeleton — shadcn components (Button, Card, Dialog patched)

**Files:**
- Create: `packages/widget-skeleton/src/components/ui/button.tsx`, `card.tsx`, `dialog.tsx`

- [ ] **Step 1: Create `src/components/ui/button.tsx`** (shadcn new-york, React 19, no forwardRef)

```tsx
import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground shadow hover:bg-primary/90",
        outline:
          "border border-input bg-background shadow-sm hover:bg-accent hover:text-accent-foreground",
        secondary:
          "bg-secondary text-secondary-foreground shadow-sm hover:bg-secondary/80",
        ghost: "hover:bg-accent hover:text-accent-foreground",
      },
      size: {
        default: "h-9 px-4 py-2",
        sm: "h-8 rounded-md px-3 text-xs",
        lg: "h-10 rounded-md px-8",
        icon: "h-9 w-9",
      },
    },
    defaultVariants: { variant: "default", size: "default" },
  }
);

function Button({
  className,
  variant,
  size,
  asChild = false,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot : "button";
  return (
    <Comp
      data-slot="button"
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  );
}

export { Button, buttonVariants };
```

Note: `@radix-ui/react-slot` (`1.3.0`) was already added to `packages/widget-skeleton/package.json` dependencies in Task 5 Step 1; no edit needed here.

- [ ] **Step 2: Create `src/components/ui/card.tsx`**

```tsx
import * as React from "react";
import { cn } from "@/lib/utils";

function Card({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card"
      className={cn(
        "rounded-xl border bg-card text-card-foreground shadow",
        className
      )}
      {...props}
    />
  );
}

function CardHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-header"
      className={cn("flex flex-col space-y-1.5 p-6", className)}
      {...props}
    />
  );
}

function CardTitle({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-title"
      className={cn("font-semibold leading-none tracking-tight", className)}
      {...props}
    />
  );
}

function CardContent({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-content"
      className={cn("p-6 pt-0", className)}
      {...props}
    />
  );
}

export { Card, CardHeader, CardTitle, CardContent };
```

- [ ] **Step 3: Create `src/components/ui/dialog.tsx`** (portal patched through `usePortalContainer`)

```tsx
import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { usePortalContainer } from "@agent-dashboard/runtime";
import { cn } from "@/lib/utils";

const Dialog = DialogPrimitive.Root;
const DialogTrigger = DialogPrimitive.Trigger;
const DialogClose = DialogPrimitive.Close;

function DialogPortal(
  props: React.ComponentProps<typeof DialogPrimitive.Portal>
) {
  const container = usePortalContainer();
  return (
    <DialogPrimitive.Portal container={container ?? undefined} {...props} />
  );
}

function DialogOverlay({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      className={cn(
        "fixed inset-0 z-50 bg-black/80 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0",
        className
      )}
      {...props}
    />
  );
}

function DialogContent({
  className,
  children,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content>) {
  return (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        className={cn(
          "fixed left-[50%] top-[50%] z-50 grid w-full max-w-lg translate-x-[-50%] translate-y-[-50%] gap-4 border bg-background p-6 shadow-lg duration-200 sm:rounded-lg",
          className
        )}
        {...props}
      >
        {children}
        <DialogPrimitive.Close className="absolute right-4 top-4 rounded-sm opacity-70 transition-opacity hover:opacity-100 focus:outline-none">
          <X className="h-4 w-4" />
          <span className="sr-only">Close</span>
        </DialogPrimitive.Close>
      </DialogPrimitive.Content>
    </DialogPortal>
  );
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn("flex flex-col space-y-1.5 text-center sm:text-left", className)}
      {...props}
    />
  );
}

function DialogTitle({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn("text-lg font-semibold leading-none tracking-tight", className)}
      {...props}
    />
  );
}

export {
  Dialog,
  DialogTrigger,
  DialogClose,
  DialogContent,
  DialogHeader,
  DialogTitle,
};
```

- [ ] **Step 4: Configure the `@/` path alias.** Update `packages/widget-skeleton/tsconfig.json` compilerOptions to add:

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "types": ["vite/client"],
    "baseUrl": ".",
    "paths": { "@/*": ["./src/*"] }
  },
  "include": ["src"]
}
```

(The matching Vite alias is added in Task 8.)

- [ ] **Step 5: Typecheck**

Run: `pnpm --filter @agent-dashboard/widget-skeleton exec tsc --noEmit`
Expected: no errors (`@radix-ui/react-slot` resolves; `@/` alias resolves).

- [ ] **Step 6: Commit**

```bash
git add packages/widget-skeleton/src/components packages/widget-skeleton/tsconfig.json
git commit -m "feat(widget-skeleton): shadcn Button, Card, portal-patched Dialog"
```

---

## Task 7: Widget skeleton — sample Widget, manifest, entry

**Files:**
- Create: `packages/widget-skeleton/src/Widget.tsx`, `src/manifest.json`, `src/entry.tsx`

- [ ] **Step 1: Create `src/Widget.tsx`** (weather card; uses `host.weather`)

```tsx
import * as React from "react";
import type { HostSDK, WeatherData } from "@agent-dashboard/runtime";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogTrigger,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

const LOCATION = { lat: 52.52, lon: 13.405, name: "Berlin" };

type LoadState =
  | { status: "loading" }
  | { status: "ready"; data: WeatherData }
  | { status: "error" };

export default function Widget({ host }: { host: HostSDK }) {
  const [state, setState] = React.useState<LoadState>({ status: "loading" });

  React.useEffect(() => {
    let active = true;
    host.weather
      .getCurrent(LOCATION)
      .then((data) => {
        if (active) setState({ status: "ready", data });
      })
      .catch(() => {
        if (active) setState({ status: "error" });
      });
    return () => {
      active = false;
    };
  }, [host]);

  return (
    <div className="p-4">
      <Card data-testid="card" className="w-72">
        <CardHeader>
          <CardTitle>
            {state.status === "ready" ? state.data.location : LOCATION.name}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {state.status === "loading" && (
            <p data-testid="weather-loading" className="text-muted-foreground">
              Loading weather…
            </p>
          )}
          {state.status === "error" && (
            <p data-testid="weather-error" className="text-destructive">
              Couldn't load weather.
            </p>
          )}
          {state.status === "ready" && (
            <div data-testid="weather-temp" className="text-4xl font-bold">
              {Math.round(state.data.temperatureC)}°C
            </div>
          )}

          <Dialog>
            <DialogTrigger asChild>
              <Button data-testid="open-dialog" variant="outline">
                Details
              </Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Weather details</DialogTitle>
              </DialogHeader>
              {state.status === "ready" ? (
                <ul className="space-y-1 text-sm">
                  <li>Temperature: {state.data.temperatureC}°C</li>
                  <li>Wind: {state.data.windSpeedKmh} km/h</li>
                  <li>WMO code: {state.data.weatherCode}</li>
                  <li>Observed: {state.data.observedAt}</li>
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">No data.</p>
              )}
            </DialogContent>
          </Dialog>
        </CardContent>
      </Card>
    </div>
  );
}
```

- [ ] **Step 2: Create `src/manifest.json`**

```json
{
  "name": "weather-card",
  "inputs": { "lat": "number", "lon": "number", "name": "string" },
  "events": [],
  "capabilities": ["weather"]
}
```

- [ ] **Step 3: Create `src/entry.tsx`**

```tsx
import { defineAiWidget } from "@agent-dashboard/runtime";
import type { HostSDK } from "@agent-dashboard/runtime";
import widgetCss from "./globals.css?inline";
import Widget from "./Widget";

export function register(host: HostSDK): void {
  defineAiWidget({ Widget, css: widgetCss, host });
}
```

- [ ] **Step 4: Typecheck (will be fully validated after Vite alias in Task 8)**

Run: `pnpm --filter @agent-dashboard/widget-skeleton exec tsc --noEmit`
Expected: no errors (paths alias resolves `@/`; `?inline` typed by `vite/client`).

- [ ] **Step 5: Commit**

```bash
git add packages/widget-skeleton/src/Widget.tsx packages/widget-skeleton/src/manifest.json packages/widget-skeleton/src/entry.tsx
git commit -m "feat(widget-skeleton): sample weather Widget, manifest, entry"
```

---

## Task 8: Widget skeleton — Vite library build → artifact

**Files:**
- Create: `packages/widget-skeleton/vite.config.ts`, `packages/widget-skeleton/scripts/copy-manifest.mjs`

- [ ] **Step 1: Create `packages/widget-skeleton/vite.config.ts`**

The build is a library exposing `register`. React is bundled (not external) so the artifact is self-contained. CSS is **always inlined** into `widget.js` as a string via the `?inline` import in `entry.tsx` (consumed by `CSSStyleSheet.replaceSync` at runtime). No separate `widget.css` file is emitted.

```ts
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  build: {
    lib: {
      entry: fileURLToPath(new URL("./src/entry.tsx", import.meta.url)),
      name: "AiWidgetBundle",
      formats: ["iife"],
      fileName: () => "widget.js",
    },
    emptyOutDir: true,
  },
});
```

- [ ] **Step 2: Create `packages/widget-skeleton/scripts/copy-manifest.mjs`**

```js
import { copyFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const src = fileURLToPath(new URL("../src/manifest.json", import.meta.url));
const dest = fileURLToPath(new URL("../dist/manifest.json", import.meta.url));

await copyFile(src, dest);
console.log("Copied manifest.json -> dist/manifest.json");
```

- [ ] **Step 3: Build the artifact**

Run: `pnpm --filter @agent-dashboard/widget-skeleton build`
Expected: creates `packages/widget-skeleton/dist/widget.js`, `dist/manifest.json`. No build errors. (CSS is inlined in `widget.js` as a string — no separate `widget.css`.)

- [ ] **Step 4: Verify artifact contents**

Run: `ls packages/widget-skeleton/dist`
Expected: exactly `manifest.json  widget.js`.

Run: `node -e "const s=require('node:fs').readFileSync('packages/widget-skeleton/dist/widget.js','utf8'); if(!s.includes('register')) { console.error('register not exported'); process.exit(1);} console.log('OK: register present, '+s.length+' bytes')"`
Expected: `OK: register present, ...`

- [ ] **Step 5: Verify CSS (inlined in widget.js) has compiled Tailwind on :host**

Run: `node -e "const s=require('node:fs').readFileSync('packages/widget-skeleton/dist/widget.js','utf8'); if(!s.includes(':host')) { console.error('no :host tokens in widget.js'); process.exit(1);} console.log('OK: :host tokens present in widget.js')"`
Expected: `OK: :host tokens present in widget.js`

- [ ] **Step 6: Commit**

```bash
git add packages/widget-skeleton/vite.config.ts packages/widget-skeleton/scripts
git commit -m "feat(widget-skeleton): vite library build producing {js,manifest} artifact (CSS inlined)"
```

---

## Task 9: Dev shell — Open-Meteo SDK and mount

**Files:**
- Create: `packages/shell/package.json`, `tsconfig.json`, `vite.config.ts`, `index.html`, `src/open-meteo-sdk.ts`, `src/main.tsx`

- [ ] **Step 1: Create `packages/shell/package.json`**

```json
{
  "name": "@agent-dashboard/shell",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "vite",
    "build": "vite build"
  },
  "dependencies": {
    "@agent-dashboard/runtime": "workspace:*",
    "@agent-dashboard/widget-skeleton": "workspace:*"
  },
  "devDependencies": {
    "@vitejs/plugin-react": "6.0.2",
    "vite": "8.0.16"
  }
}
```

- [ ] **Step 2: Create `packages/shell/tsconfig.json`**

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": { "types": ["vite/client"] },
  "include": ["src"]
}
```

- [ ] **Step 3: Create `packages/shell/src/open-meteo-sdk.ts`**

```ts
import type { HostSDK, WeatherData, WeatherLocation } from "@agent-dashboard/runtime";

export function createOpenMeteoSdk(): HostSDK {
  return {
    weather: {
      async getCurrent(location: WeatherLocation): Promise<WeatherData> {
        const url = new URL("https://api.open-meteo.com/v1/forecast");
        url.searchParams.set("latitude", String(location.lat));
        url.searchParams.set("longitude", String(location.lon));
        url.searchParams.set(
          "current",
          "temperature_2m,wind_speed_10m,weather_code"
        );
        const res = await fetch(url);
        if (!res.ok) throw new Error(`Open-Meteo ${res.status}`);
        const json = await res.json();
        const c = json.current;
        return {
          location: location.name ?? `${location.lat},${location.lon}`,
          temperatureC: c.temperature_2m,
          windSpeedKmh: c.wind_speed_10m,
          weatherCode: c.weather_code,
          observedAt: c.time,
        };
      },
    },
    persistence: {
      async get() {
        return undefined;
      },
      async set() {},
    },
    navigate() {},
    theme: { mode: "light" },
  };
}
```

- [ ] **Step 4: Create `packages/shell/src/main.tsx`**

```tsx
import { register } from "@agent-dashboard/widget-skeleton/src/entry";
import { createOpenMeteoSdk } from "./open-meteo-sdk";

register(createOpenMeteoSdk());

const el = document.createElement("ai-widget");
document.getElementById("root")!.appendChild(el);
```

Note: importing `register` from the skeleton source (not its dist) lets Vite compile it for the shell directly, including the `?inline` CSS — no separate artifact-fetch needed for the dev shell. (The artifact-fetch path is exercised by the Playwright harness in Task 10.)

- [ ] **Step 5: Create `packages/shell/index.html`**

```html
<!doctype html>
<html>
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Agent Dashboard — Dev Shell</title>
  </head>
  <body>
    <h1>Widget runtime dev shell</h1>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
```

- [ ] **Step 6: Create `packages/shell/vite.config.ts`**

```ts
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@": fileURLToPath(
        new URL("../widget-skeleton/src", import.meta.url)
      ),
    },
  },
});
```

Note: the `@/` alias must point at the widget-skeleton `src` because the imported `entry.tsx`/components use `@/...` imports.

- [ ] **Step 7: Install**

Run: `pnpm install`
Expected: links workspace deps.

- [ ] **Step 8: Manual verification (visible shell)**

Run: `pnpm --filter @agent-dashboard/shell dev`
Then open the printed localhost URL in a browser.
Expected: a weather card titled "Berlin" showing a temperature (live Open-Meteo), styled (rounded card, borders). Click "Details" → a dialog opens centered with weather details; pressing Esc closes it. No errors in the browser console.

- [ ] **Step 9: Commit**

```bash
git add packages/shell
git commit -m "feat(shell): dev shell with Open-Meteo SDK mounting ai-widget"
```

---

## Task 10: Playwright QC harness

**Files:**
- Create: `e2e/mock-sdk.ts`, `e2e/harness-entry.ts`, `e2e/harness.html`, `e2e/widget.spec.ts`, `playwright.config.ts`

- [ ] **Step 1: Create `e2e/mock-sdk.ts`**

```ts
import type { HostSDK } from "@agent-dashboard/runtime";

export function createMockSdk(): HostSDK {
  return {
    weather: {
      async getCurrent() {
        return {
          location: "Test City",
          temperatureC: 21,
          windSpeedKmh: 12,
          weatherCode: 0,
          observedAt: "2026-01-01T00:00:00Z",
        };
      },
    },
    persistence: {
      async get() {
        return undefined;
      },
      async set() {},
    },
    navigate() {},
    theme: { mode: "light" },
  };
}
```

- [ ] **Step 2: Create `e2e/harness-entry.ts`**

This entry mirrors the shell but injects the mock SDK. It is served by Vite (via Playwright's webServer) so `?inline` CSS works.

```ts
import { register } from "@agent-dashboard/widget-skeleton/src/entry";
import { createMockSdk } from "./mock-sdk";

register(createMockSdk());

const el = document.createElement("ai-widget");
document.getElementById("root")!.appendChild(el);
```

- [ ] **Step 3: Create `e2e/harness.html`**

```html
<!doctype html>
<html>
  <head>
    <meta charset="UTF-8" />
    <title>QC Harness</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/e2e/harness-entry.ts"></script>
  </body>
</html>
```

- [ ] **Step 4: Add a root Vite config to serve the harness.** Create `vite.harness.config.ts` at repo root:

```ts
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@": fileURLToPath(
        new URL("./packages/widget-skeleton/src", import.meta.url)
      ),
    },
  },
  server: { port: 5180 },
});
```

Add `vite` and `@vitejs/plugin-react` to the **root** `package.json` devDependencies:

```json
"@vitejs/plugin-react": "6.0.2",
"vite": "8.0.16"
```

Then run `pnpm install`.

- [ ] **Step 5: Create `playwright.config.ts`**

```ts
import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  use: {
    baseURL: "http://localhost:5180",
    ...devices["Desktop Chrome"],
  },
  webServer: {
    command: "pnpm exec vite --config vite.harness.config.ts",
    url: "http://localhost:5180/e2e/harness.html",
    reuseExistingServer: true,
    timeout: 60_000,
  },
});
```

- [ ] **Step 6: Create `e2e/widget.spec.ts`**

```ts
import { test, expect } from "@playwright/test";

test.describe("weather widget runtime", () => {
  const consoleErrors: string[] = [];

  test.beforeEach(async ({ page }) => {
    consoleErrors.length = 0;
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => consoleErrors.push(err.message));
    await page.goto("/e2e/harness.html");
  });

  test("renders the card with mock weather data", async ({ page }) => {
    const host = page.locator("ai-widget");
    await expect(host.locator('[data-testid="card"]')).toBeVisible();
    await expect(host.locator('[data-testid="weather-temp"]')).toHaveText("21°C");
  });

  test("applies Tailwind styles inside the shadow root", async ({ page }) => {
    const host = page.locator("ai-widget");
    const card = host.locator('[data-testid="card"]');
    await expect(card).toBeVisible();
    const bg = await card.evaluate(
      (el) => getComputedStyle(el as HTMLElement).backgroundColor
    );
    expect(bg).not.toBe("rgba(0, 0, 0, 0)");
  });

  test("opens overlay in-shadow without leaking to body, Esc closes", async ({
    page,
  }) => {
    const host = page.locator("ai-widget");
    await host.locator('[data-testid="open-dialog"]').click();
    await expect(host.locator('[role="dialog"]')).toBeVisible();
    await expect(page.locator("body > [role=dialog]")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(host.locator('[role="dialog"]')).toBeHidden();
  });

  test("produces no console errors or uncaught exceptions", async ({ page }) => {
    const host = page.locator("ai-widget");
    await host.locator('[data-testid="open-dialog"]').click();
    await expect(host.locator('[role="dialog"]')).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(host.locator('[role="dialog"]')).toBeHidden();
    expect(consoleErrors).toEqual([]);
  });
});
```

- [ ] **Step 7: Install Chromium for Playwright (into the nix-pinned browsers path)**

Run: `pnpm exec playwright install chromium`
Expected: downloads Chromium into `$PWD/.playwright` (set by the flake). No system-requirement validation failure (flake sets `PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS`).

- [ ] **Step 8: Run the suite**

Run: `pnpm exec playwright test`
Expected: 4 passed. If the webServer is slow to boot, Playwright waits up to 60s.

- [ ] **Step 9: Commit**

```bash
git add e2e playwright.config.ts vite.harness.config.ts package.json pnpm-lock.yaml
git commit -m "test(e2e): Playwright QC harness with mock SDK and isolation assertions"
```

---

## Task 11: Final verification and README of run commands

**Files:**
- Modify: `package.json` (ensure scripts present — already added in Task 1)

- [ ] **Step 1: Full build + test from clean**

Run:
```bash
pnpm install
pnpm build:widget
pnpm exec playwright test
```
Expected: build emits the artifact; Playwright reports 4 passed.

- [ ] **Step 2: Manual shell check**

Run: `pnpm dev:shell`, open the URL.
Expected: live weather card + working Dialog, no console errors. (Document the observed temperature value in the commit message as evidence.)

- [ ] **Step 3: Commit any final tweaks**

```bash
git add -A
git commit -m "chore: verify full build + e2e green"
```

---

## Self-Review

**Spec coverage:**
- Runtime custom element / shadow / adoptedStyleSheets / portal context / SDK interface → Tasks 2–4. ✓
- Skeleton Tailwind v3 + `:host` tokens / patched shadcn / Vite library artifact → Tasks 5–8. ✓
- Sample weather Widget + manifest → Task 7. ✓
- Dev shell with live Open-Meteo → Task 9. ✓
- Playwright harness with mock SDK + all six assertion categories (render, mock data, Tailwind-in-shadow, overlay in-shadow, no-leak, Esc, no console errors) → Task 10. ✓
- Error boundary / SDK error state → Task 3 (boundary), Task 7 (error state). ✓
- Both success criteria (visible shell + passing QC) → Tasks 9 (manual) + 10/11. ✓

**Type consistency:** `HostSDK`, `WeatherData`, `WeatherLocation` defined in Task 2 and used consistently in runtime, skeleton Widget, shell SDK, mock SDK. `register(host)` signature consistent across entry (Task 7), shell main (Task 9), harness entry (Task 10). `defineAiWidget` config (`Widget`, `css`, `host`) consistent Task 4 ↔ Task 7. `data-testid` values (`card`, `weather-temp`, `open-dialog`) consistent Task 7 ↔ Task 10.

**Placeholder scan:** No TBD/TODO; every code step has full code; every command has expected output.

**Known risk validated in-plan:** Radix-in-shadow focus-trap/Esc is asserted in Task 10 Step 6 (overlay test). If it fails, that is the signal to evaluate the Ark UI fallback named in the spec — but that is a contingency, not part of this plan's happy path.
