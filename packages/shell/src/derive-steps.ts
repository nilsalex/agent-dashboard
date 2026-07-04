import type { ProgressEvent, ProgressStep, WidgetStatus } from "./api";

export type StepStatus = "done" | "active" | "pending" | "failed";

export interface Step {
  name: string;
  status: StepStatus;
  message?: string;
}

const STEP_ORDER: { step: ProgressStep | "queued"; name: string }[] = [
  { step: "queued", name: "Queued" },
  { step: "generating", name: "Generating widget…" },
  { step: "static-qc", name: "Static analysis" },
  { step: "building", name: "Building widget…" },
  { step: "functional-qc", name: "Browser tests" },
  { step: "uploading", name: "Uploading…" },
];

const STEP_INDEX: Record<string, number> = Object.fromEntries(
  STEP_ORDER.map((s, i) => [s.step, i]),
);

export function deriveSteps(
  events: ProgressEvent[],
  widgetStatus: WidgetStatus,
  error?: string,
): Step[] {
  let latestStepIndex = -1;
  const latestMessages = new Map<number, string>();

  for (const event of events) {
    const idx = STEP_INDEX[event.step];
    if (idx === undefined) continue;
    latestStepIndex = idx;
    latestMessages.set(idx, event.message);
  }

  if (widgetStatus === "ready") {
    return STEP_ORDER.map((s) => ({ name: s.name, status: "done" as StepStatus }));
  }

  if (widgetStatus === "failed") {
    if (latestStepIndex === -1) {
      return STEP_ORDER.map((s, i) => ({
        name: s.name,
        status: (i === 0 ? "failed" : "pending") as StepStatus,
        message: i === 0 ? error : undefined,
      }));
    }
    return STEP_ORDER.map((s, i) => {
      if (i < latestStepIndex) {
        return { name: s.name, status: "done" as StepStatus };
      }
      if (i === latestStepIndex) {
        return { name: s.name, status: "failed" as StepStatus, message: error };
      }
      return { name: s.name, status: "pending" as StepStatus };
    });
  }

  let activeStepIndex: number;

  if (widgetStatus === "pending" && latestStepIndex === -1) {
    activeStepIndex = 0;
  } else if (widgetStatus === "running" && latestStepIndex === -1) {
    activeStepIndex = 1;
  } else {
    activeStepIndex = latestStepIndex;
  }

  return STEP_ORDER.map((s, i) => {
    if (i < activeStepIndex) {
      return { name: s.name, status: "done" as StepStatus };
    }
    if (i === activeStepIndex) {
      const message = latestMessages.get(i);
      return { name: s.name, status: "active" as StepStatus, message };
    }
    return { name: s.name, status: "pending" as StepStatus };
  });
}
