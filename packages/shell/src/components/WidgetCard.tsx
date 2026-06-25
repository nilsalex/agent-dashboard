import { useEffect, useRef } from "react";
import { widgetJsUrl, type WidgetRecord } from "../api";
import { createOpenMeteoSdk } from "../open-meteo-sdk";

declare global {
  interface Window {
    AiWidgetBundle?: { register: (host: unknown) => void };
  }
}

const sdk = createOpenMeteoSdk();

export function WidgetCard({ widget }: { widget: WidgetRecord }) {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let cancelled = false;
    let el: HTMLElement | null = null;

    const script = document.createElement("script");
    script.src = widgetJsUrl(widget.id);

    script.onload = () => {
      if (cancelled) return;
      if (!window.AiWidgetBundle) return;
      window.AiWidgetBundle.register(sdk);
      el = document.createElement("ai-widget");
      container.appendChild(el);
    };

    container.appendChild(script);

    return () => {
      cancelled = true;
      if (el) container.removeChild(el);
      if (script.parentNode) script.parentNode.removeChild(script);
    };
  }, [widget.id]);

  return <div className="widget-card" ref={containerRef} />;
}
