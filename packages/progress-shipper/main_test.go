package main

import "testing"

func TestParseLine_ProgressLine(t *testing.T) {
	result := parseLine(`PROGRESS {"step":"generating","message":"Writing Widget.tsx…"}`)
	if !result.isProgress {
		t.Error("expected isProgress=true")
	}
	if result.event == nil {
		t.Fatal("expected event to be non-nil")
	}
	if result.event.Step != "generating" {
		t.Errorf("expected step=generating, got %s", result.event.Step)
	}
	if result.event.Message != "Writing Widget.tsx…" {
		t.Errorf("expected message=Writing Widget.tsx…, got %s", result.event.Message)
	}
}

func TestParseLine_ProgressLineWithTimestamp(t *testing.T) {
	result := parseLine(`PROGRESS {"step":"building","message":"Bundling…","ts":"2026-01-01T00:00:00Z"}`)
	if !result.isProgress || result.event == nil {
		t.Fatal("expected progress event")
	}
	if result.event.Ts != "2026-01-01T00:00:00Z" {
		t.Errorf("expected ts to be preserved, got %s", result.event.Ts)
	}
}

func TestParseLine_ProgressLineWithoutTimestamp(t *testing.T) {
	result := parseLine(`PROGRESS {"step":"generating","message":"test"}`)
	if !result.isProgress || result.event == nil {
		t.Fatal("expected progress event")
	}
	if result.event.Ts == "" {
		t.Error("expected ts to be auto-filled")
	}
}

func TestParseLine_NonProgressLine(t *testing.T) {
	result := parseLine("==> Running pi agent")
	if result.isProgress {
		t.Error("expected isProgress=false")
	}
	if result.event != nil {
		t.Error("expected event to be nil")
	}
	if result.rawLine != "==> Running pi agent" {
		t.Errorf("expected rawLine preserved, got %s", result.rawLine)
	}
}

func TestParseLine_MalformedJSON(t *testing.T) {
	result := parseLine(`PROGRESS {invalid json}`)
	if result.isProgress {
		t.Error("expected isProgress=false for malformed JSON")
	}
}

func TestParseLine_EmptyStep(t *testing.T) {
	result := parseLine(`PROGRESS {"step":"","message":"test"}`)
	if result.isProgress {
		t.Error("expected isProgress=false for empty step")
	}
}

func TestParseLine_EmptyLine(t *testing.T) {
	result := parseLine("")
	if result.isProgress {
		t.Error("expected isProgress=false for empty line")
	}
}

func TestParseLine_LineWithTrailingNewline(t *testing.T) {
	result := parseLine("PROGRESS {\"step\":\"generating\",\"message\":\"test\"}\n")
	if !result.isProgress {
		t.Error("expected isProgress=true despite trailing newline")
	}
}
