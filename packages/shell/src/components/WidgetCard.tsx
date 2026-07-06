import React, { useEffect, useState, useRef } from "react";
import {
  getWidget,
  getWidgetProgress,
  widgetJsUrl,
  type WidgetRecord,
  type WidgetStatus,
  type ProgressEvent,
  type Review,
} from "../api";
import { deriveSteps, type Step } from "../derive-steps";
import { createOpenMeteoSdk } from "../open-meteo-sdk";

function latestReview(events: ProgressEvent[]): Review | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i].review) return events[i].review;
  }
  return undefined;
}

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
  const [progress, setProgress] = useState<ProgressEvent[]>([]);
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
          if (pollingRef.current) {
            clearInterval(pollingRef.current);
            pollingRef.current = null;
          }
        }
      } catch {
        // ignore transient fetch errors — keep polling
      }

      // Poll progress in the same tick
      try {
        const events = await getWidgetProgress(initialWidget.id);
        setProgress(events);
      } catch {
        // Progress is a progressive enhancement — ignore errors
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
    const steps = deriveSteps(progress, status, error);
    const review = latestReview(progress);
    return (
      <div className="widget-card widget-card--error">
        <button className="widget-card-delete" onClick={onDelete} aria-label="Delete widget">×</button>
        <StepList steps={steps} />
        {review && <ReviewSection review={review} />}
      </div>
    );
  }

  if (status === "pending" || status === "running") {
    const steps = deriveSteps(progress, status);
    return (
      <div className="widget-card widget-card--loading">
        <button className="widget-card-delete" onClick={onDelete} aria-label="Delete widget">×</button>
        <StepList steps={steps} />
      </div>
    );
  }

  // status === "ready"
  const review = latestReview(progress);
  return (
    <div className="widget-card">
      <button className="widget-card-delete" onClick={onDelete} aria-label="Delete widget">×</button>
      {React.createElement(tagName)}
      {review && <ReviewSection review={review} />}
    </div>
  );
}

function StepList({ steps }: { steps: Step[] }) {
  return (
    <div className="step-list">
      {steps.map((step, i) => (
        <div key={i} className={`step step--${step.status}`}>
          <span className="step-icon">
            {step.status === "done" && "✓"}
            {step.status === "active" && "→"}
            {step.status === "pending" && "○"}
            {step.status === "failed" && "✗"}
          </span>
          <div className="step-content">
            <span className="step-name">{step.name}</span>
            {step.message && <span className="step-message">{step.message}</span>}
          </div>
        </div>
      ))}
    </div>
  );
}

function ReviewSection({ review }: { review: Review }) {
  const passed = review.verdict === "pass";
  return (
    <div className="review-section">
      <div className={`review-badge ${passed ? "review-badge--pass" : "review-badge--changes"}`}>
        {passed ? "✓ Passed" : "⚠ Changes required"}
      </div>
      <div className="review-summary">{review.summary}</div>
      {review.issues.length > 0 && (
        <ul className="review-issues">
          {review.issues.map((issue, i) => (
            <li key={i} className={`review-issue review-issue--${issue.severity}`}>
              <span className="review-issue-dot" />
              <span className="review-issue-text">{issue.description}</span>
            </li>
          ))}
        </ul>
      )}
      {review.suggestions && !passed && (
        <div className="review-suggestions">{review.suggestions}</div>
      )}
    </div>
  );
}
