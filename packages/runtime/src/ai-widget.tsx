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
