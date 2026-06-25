import React, { useEffect } from "react";
import { widgetJsUrl, type WidgetRecord } from "../api";
import { createOpenMeteoSdk } from "../open-meteo-sdk";

declare global {
  interface Window {
    AiWidgetBundle?: { register: (host: unknown, tagName: string) => void };
  }
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace React.JSX {
    interface IntrinsicElements {
      [tag: `ai-widget-${string}`]: React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement>;
    }
  }
}

const sdk = createOpenMeteoSdk();

export function WidgetCard({ widget }: { widget: WidgetRecord }) {
  const tagName = `ai-widget-${widget.id}` as const;

  useEffect(() => {
    const script = document.createElement("script");
    script.src = widgetJsUrl(widget.id);
    script.onload = () => window.AiWidgetBundle?.register(sdk, tagName);
    document.head.appendChild(script);
    return () => script.remove();
  }, [widget.id, tagName]);

  return (
    <div className="widget-card">
      {React.createElement(tagName)}
    </div>
  );
}
