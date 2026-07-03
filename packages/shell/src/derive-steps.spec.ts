import { describe, it, expect } from "vitest";
import { deriveSteps } from "./derive-steps";
import type { ProgressEvent, WidgetStatus } from "./api";

const STEP_NAMES = ["Queued", "Generating widget…", "Building widget…", "Verifying…", "Uploading…"];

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
    expect(steps[2]).toEqual({
      name: "Building widget…",
      status: "active",
      message: "Bundling…",
    });
  });

  it("shows all done when status is ready", () => {
    const events = [
      event("generating", "Writing…", "t1"),
      event("building", "Bundling…", "t2"),
      event("verifying", "Checking…", "t3"),
      event("uploading", "Uploading…", "t4"),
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
    expect(steps[2].status).toBe("failed");
    expect(steps[2].message).toBe("Build error: vite failed");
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

  it("has exactly 5 steps", () => {
    const steps = deriveSteps([], "pending");
    expect(steps).toHaveLength(5);
    expect(steps.map((s) => s.name)).toEqual(STEP_NAMES);
  });
});
