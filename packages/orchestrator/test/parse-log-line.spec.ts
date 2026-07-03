import { describe, it, expect } from "vitest";
import { parseLogLine } from "../src/jobs/parse-log-line";

describe("parseLogLine", () => {
  it("parses a valid PROGRESS line with all fields", () => {
    const line = 'PROGRESS {"step":"generating","message":"Writing Widget.tsx…","ts":"2026-07-03T10:00:00Z"}';
    const result = parseLogLine(line);
    expect(result).toEqual({
      type: "progress",
      event: { step: "generating", message: "Writing Widget.tsx…", ts: "2026-07-03T10:00:00Z" },
    });
  });

  it("parses a PROGRESS line without ts (ts omitted by agent)", () => {
    const line = 'PROGRESS {"step":"building","message":"Bundling…"}';
    const result = parseLogLine(line);
    expect(result).toEqual({
      type: "progress",
      event: { step: "building", message: "Bundling…", ts: undefined },
    });
  });

  it("returns log type for non-PROGRESS lines", () => {
    const line = "==> Running pi agent";
    const result = parseLogLine(line);
    expect(result).toEqual({ type: "log", line: "==> Running pi agent" });
  });

  it("returns log type for lines that start with PROGRESS but aren't valid JSON", () => {
    const line = 'PROGRESS {"step":"generating", broken json}';
    const result = parseLogLine(line);
    expect(result).toEqual({ type: "log", line });
  });

  it("returns log type for lines starting with 'PROGRESSX' (prefix must be 'PROGRESS ')", () => {
    const line = "PROGRESSX something";
    const result = parseLogLine(line);
    expect(result).toEqual({ type: "log", line });
  });

  it("returns malformed type for PROGRESS line with invalid step value", () => {
    const line = 'PROGRESS {"step":"unknown_step","message":"test"}';
    const result = parseLogLine(line);
    expect(result.type).toBe("malformed");
  });

  it("returns malformed type for PROGRESS line missing step field", () => {
    const line = 'PROGRESS {"message":"test"}';
    const result = parseLogLine(line);
    expect(result.type).toBe("malformed");
  });

  it("returns malformed type for PROGRESS line missing message field", () => {
    const line = 'PROGRESS {"step":"generating"}';
    const result = parseLogLine(line);
    expect(result.type).toBe("malformed");
  });

  it("handles empty line", () => {
    const result = parseLogLine("");
    expect(result).toEqual({ type: "log", line: "" });
  });

  it("handles pi JSON output (starts with {)", () => {
    const line = '{"type":"assistant","content":"hello"}';
    const result = parseLogLine(line);
    expect(result).toEqual({ type: "log", line });
  });
});
