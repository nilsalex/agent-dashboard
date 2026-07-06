export type WidgetStatus = "pending" | "running" | "ready" | "failed";

export interface WidgetRecord {
  id: string;
  prompt: string;
  status: WidgetStatus;
  artifactKey?: string;
  createdAt: string;
  error?: string;
}

export type ProgressStep =
  | "generating"
  | "static-qc"
  | "building"
  | "functional-qc"
  | "uploading";

export interface ReviewIssue {
  severity: "major" | "minor";
  description: string;
}

export interface Review {
  verdict: "pass" | "changes_required";
  summary: string;
  issues: ReviewIssue[];
  suggestions: string;
}

export interface ProgressEvent {
  step: ProgressStep;
  message: string;
  ts: string;
  review?: Review;
}

const API_BASE = "/api";

export async function listWidgets(): Promise<WidgetRecord[]> {
  const res = await fetch(`${API_BASE}/widgets`);
  if (!res.ok) throw new Error(`listWidgets: ${res.status}`);
  return res.json();
}

export async function createWidget(prompt: string): Promise<WidgetRecord> {
  const res = await fetch(`${API_BASE}/widgets`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt }),
  });
  if (!res.ok) throw new Error(`createWidget: ${res.status}`);
  return res.json();
}

export async function getWidget(id: string): Promise<WidgetRecord> {
  const res = await fetch(`${API_BASE}/widgets/${id}`);
  if (!res.ok) throw new Error(`getWidget: ${res.status}`);
  return res.json();
}

export async function getWidgetProgress(id: string): Promise<ProgressEvent[]> {
  const res = await fetch(`${API_BASE}/widgets/${id}/progress`);
  if (!res.ok) throw new Error(`getWidgetProgress: ${res.status}`);
  return res.json();
}

export async function deleteWidget(id: string): Promise<void> {
  const res = await fetch(`${API_BASE}/widgets/${id}`, { method: "DELETE" });
  if (!res.ok && res.status !== 404) throw new Error(`deleteWidget: ${res.status}`);
}

export function widgetJsUrl(id: string): string {
  return `${API_BASE}/widgets/${id}.js`;
}
