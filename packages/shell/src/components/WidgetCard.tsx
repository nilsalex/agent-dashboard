import { useEffect } from "react";
import { widgetJsUrl, type WidgetRecord } from "../api";
import { createOpenMeteoSdk } from "../open-meteo-sdk";

declare global {
  interface Window {
    AiWidgetBundle?: { register: (host: unknown) => void };
  }
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace React.JSX {
    interface IntrinsicElements {
      "ai-widget": React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement>;
    }
  }
}

const sdk = createOpenMeteoSdk();

export function WidgetCard({ widget }: { widget: WidgetRecord }) {
  useEffect(() => {
    const script = document.createElement("script");
    script.src = widgetJsUrl(widget.id);
    script.onload = () => window.AiWidgetBundle?.register(sdk);
    document.head.appendChild(script);
    return () => script.remove();
  }, [widget.id]);

  return (
    <div className="widget-card">
      <ai-widget />
    </div>
  );
}
