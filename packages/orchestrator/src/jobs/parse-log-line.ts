import type { ProgressStep } from "../store/progress-writer";

const PROGRESS_PREFIX = "PROGRESS ";
const VALID_STEPS: ReadonlySet<string> = new Set([
  "generating",
  "static-qc",
  "building",
  "functional-qc",
  "uploading",
]);

export interface ParsedProgressEvent {
  step: ProgressStep;
  message: string;
  ts?: string;
}

export type ParsedLine =
  | { type: "progress"; event: ParsedProgressEvent }
  | { type: "log"; line: string }
  | { type: "malformed"; line: string };

export function parseLogLine(line: string): ParsedLine {
  if (!line.startsWith(PROGRESS_PREFIX)) {
    return { type: "log", line };
  }

  const jsonPart = line.slice(PROGRESS_PREFIX.length);

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonPart);
  } catch {
    return { type: "log", line };
  }

  if (typeof parsed !== "object" || parsed === null) {
    return { type: "malformed", line };
  }

  const obj = parsed as Record<string, unknown>;
  const step = obj.step;
  const message = obj.message;
  const ts = obj.ts;

  if (typeof step !== "string" || !VALID_STEPS.has(step)) {
    return { type: "malformed", line };
  }
  if (typeof message !== "string") {
    return { type: "malformed", line };
  }

  const event: ParsedProgressEvent = {
    step: step as ProgressStep,
    message,
    ...(typeof ts === "string" ? { ts } : {}),
  };

  return { type: "progress", event };
}
