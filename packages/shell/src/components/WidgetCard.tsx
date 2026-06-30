import React, { useEffect, useState, useRef } from "react";
import { getWidget, widgetJsUrl, type WidgetRecord, type WidgetStatus } from "../api";
import { createOpenMeteoSdk } from "../open-meteo-sdk";

declare global {
  interface Window {
    AiWidgetBundle?: { register: (host: unknown, tagName: string) => void };
  }
  namespace React.JSX {
    interface IntrinsicElements {
      [tag: `ai-widget-${string}`]: React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement>;
    }
  }
}

const sdk = createOpenMeteoSdk();
const POLL_INTERVAL_MS = 3000;

interface WidgetCardProps {
  widget: WidgetRecord;
  onDelete: () => void;
}

export function WidgetCard({ widget: initialWidget, onDelete }: WidgetCardProps) {
  const [status, setStatus] = useState<WidgetStatus>(initialWidget.status);
  const [error, setError] = useState<string | undefined>(initialWidget.error);
  const pollingRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const tagName = `ai-widget-${initialWidget.id}` as const;

  // Start polling if not ready/failed
  useEffect(() => {
    if (status === "ready" || status === "failed") return;

    pollingRef.current = setInterval(async () => {
      try {
        const record = await getWidget(initialWidget.id);
        setStatus(record.status);
        if (record.error) setError(record.error);
        if (record.status === "ready" || record.status === "failed") {
          clearInterval(pollingRef.current!);
          pollingRef.current = null;
        }
      } catch {
        // ignore transient fetch errors — keep polling
      }
    }, POLL_INTERVAL_MS);

    return () => {
      if (pollingRef.current) clearInterval(pollingRef.current);
    };
  }, [initialWidget.id, status]);

  // Load and register widget script when ready
  useEffect(() => {
    if (status !== "ready") return;
    const script = document.createElement("script");
    script.src = widgetJsUrl(initialWidget.id);
    script.onload = () => window.AiWidgetBundle?.register(sdk, tagName);
    document.head.appendChild(script);
    return () => script.remove();
  }, [status, initialWidget.id, tagName]);

  if (status === "failed") {
    return (
      <div className="widget-card widget-card--error">
        <button className="widget-card-delete" onClick={onDelete} aria-label="Delete widget">×</button>
        <div className="widget-card-error-message">
          <span>Widget generation failed</span>
          {error && <p>{error}</p>}
        </div>
      </div>
    );
  }

  if (status === "pending" || status === "running") {
    return (
      <div className="widget-card widget-card--loading">
        <button className="widget-card-delete" onClick={onDelete} aria-label="Delete widget">×</button>
        <div className="widget-card-spinner">
          <span className="spinner" />
          <span>{status === "pending" ? "Queued…" : "Building widget…"}</span>
        </div>
      </div>
    );
  }

  // status === "ready"
  return (
    <div className="widget-card">
      <button className="widget-card-delete" onClick={onDelete} aria-label="Delete widget">×</button>
      {React.createElement(tagName)}
    </div>
  );
}
