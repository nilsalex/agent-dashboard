import { describe, it, expect } from "vitest";
import { deriveSteps } from "./derive-steps";
import type { ProgressEvent, WidgetStatus } from "./api";

const STEP_NAMES = [
  "Queued",
  "Generating widget…",
  "Static analysis",
  "Building widget…",
  "Browser tests",
  "Uploading…",
];

function event(step: ProgressEvent["step"], message: string, ts: string): ProgressEvent {
  return { step, message, ts };
}

describe("deriveSteps", () => {
  it("shows Queued as active when pending with no events", () => {
    const steps = deriveSteps([], "pending");
    expect(steps[0]).toEqual({ name: "Queued", status: "active" });
    expect(steps.slice(1).every((s) => s.status === "pending")).toBe(true);
  });

  it("shows Queued as done, Generating as active when running with no events", () => {
    const steps = deriveSteps([], "running");
    expect(steps[0]).toEqual({ name: "Queued", status: "done" });
    expect(steps[1]).toEqual({ name: "Generating widget…", status: "active" });
  });

  it("shows Queued done, Generating active when first generating event arrives", () => {
    const events = [event("generating", "Writing Widget.tsx…", "2026-07-03T10:00:00Z")];
    const steps = deriveSteps(events, "running");
    expect(steps[0].status).toBe("done");
    expect(steps[1]).toEqual({
      name: "Generating widget…",
      status: "active",
      message: "Writing Widget.tsx…",
    });
  });

  it("shows generating done when building event arrives", () => {
    const events = [
      event("generating", "Writing…", "2026-07-03T10:00:00Z"),
      event("building", "Bundling…", "2026-07-03T10:00:01Z"),
    ];
    const steps = deriveSteps(events, "running");
    expect(steps[1].status).toBe("done");
    expect(steps[3]).toEqual({
      name: "Building widget…",
      status: "active",
      message: "Bundling…",
    });
  });

  it("shows all done when status is ready", () => {
    const events = [
      event("generating", "Writing…", "t1"),
      event("static-qc", "Linting…", "t2"),
      event("building", "Bundling…", "t3"),
      event("functional-qc", "Testing…", "t4"),
      event("uploading", "Uploading…", "t5"),
    ];
    const steps = deriveSteps(events, "ready");
    expect(steps.every((s) => s.status === "done")).toBe(true);
  });

  it("marks last step as failed when status is failed", () => {
    const events = [
      event("generating", "Writing…", "t1"),
      event("building", "Bundling…", "t2"),
    ];
    const steps = deriveSteps(events, "failed", "Build error: vite failed");
    expect(steps[0].status).toBe("done");
    expect(steps[1].status).toBe("done");
    expect(steps[2].status).toBe("done");
    expect(steps[3].status).toBe("failed");
    expect(steps[3].message).toBe("Build error: vite failed");
  });

  it("marks Queued as failed when status is failed with no events", () => {
    const steps = deriveSteps([], "failed", "Dispatch failed");
    expect(steps[0].status).toBe("failed");
    expect(steps[0].message).toBe("Dispatch failed");
  });

  it("uses latest message for active step", () => {
    const events = [
      event("generating", "First attempt…", "t1"),
      event("generating", "Second attempt…", "t2"),
    ];
    const steps = deriveSteps(events, "running");
    expect(steps[1].message).toBe("Second attempt…");
  });

  it("has exactly 6 steps", () => {
    const steps = deriveSteps([], "pending");
    expect(steps).toHaveLength(6);
    expect(steps.map((s) => s.name)).toEqual(STEP_NAMES);
  });

  it("shows retry as generating re-appearing after static-qc in the event list", () => {
    // On retry, the generate step runs again, so events contain generating twice.
    // deriveSteps uses the LATEST event's step as active — the second generating.
    const events = [
      event("generating", "Writing Widget.tsx… (attempt 1)", "t1"),
      event("static-qc", "Running static analysis…", "t2"),
      event("generating", "Writing Widget.tsx… (attempt 2)", "t3"),
    ];
    const steps = deriveSteps(events, "running");
    expect(steps[1].status).toBe("active");
    expect(steps[1].message).toBe("Writing Widget.tsx… (attempt 2)");
    // static-qc (index 2) is before the active step (index 1) in STEP_ORDER,
    // so the active step went backwards. deriveSteps marks anything before
    // the active index as done. This is acceptable — the message communicates
    // the retry to the user.
    expect(steps[0].status).toBe("done");
  });
});
