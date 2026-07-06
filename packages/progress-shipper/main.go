package main

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/nxadm/tail"
	"github.com/redis/go-redis/v9"
)

const (
	progressFile  = "/workspace/progress.log"
	progressPrefix = "PROGRESS "
)

// parsedLine is the result of parsing a log line from the progress file.
type parsedLine struct {
	isProgress bool
	rawLine    string
	event      *progressEvent
}

// progressEvent is the JSON structure of a PROGRESS line's payload.
type progressEvent struct {
	Step    string         `json:"step"`
	Message string         `json:"message"`
	Ts      string         `json:"ts"`
	Review  *reviewPayload `json:"review,omitempty"`
}

// reviewPayload is the optional review embedded in a functional-qc PROGRESS event.
type reviewPayload struct {
	Verdict     string        `json:"verdict"`
	Summary     string        `json:"summary"`
	Issues      []reviewIssue `json:"issues"`
	Suggestions string        `json:"suggestions"`
}

// reviewIssue is a single issue in a review.
type reviewIssue struct {
	Severity    string `json:"severity"`
	Description string `json:"description"`
}

// parseLine parses a single log line from the progress file.
func parseLine(line string) parsedLine {
	line = strings.TrimRight(line, "\n\r")
	if line == "" {
		return parsedLine{rawLine: line}
	}
	if !strings.HasPrefix(line, progressPrefix) {
		return parsedLine{rawLine: line}
	}
	jsonPart := strings.TrimPrefix(line, progressPrefix)
	var event progressEvent
	if err := json.Unmarshal([]byte(jsonPart), &event); err != nil {
		return parsedLine{rawLine: line}
	}
	if event.Step == "" {
		return parsedLine{rawLine: line}
	}
	if event.Ts == "" {
		event.Ts = time.Now().UTC().Format(time.RFC3339Nano)
	}
	return parsedLine{isProgress: true, rawLine: line, event: &event}
}

// validSteps is the set of recognized progress step values.
var validSteps = map[string]bool{
	"generating":    true,
	"static-qc":     true,
	"building":      true,
	"functional-qc": true,
	"uploading":     true,
}

func main() {
	widgetID := os.Getenv("WIDGET_ID")
	valkeyURL := os.Getenv("VALKEY_URL")
	if widgetID == "" || valkeyURL == "" {
		log.Fatal("WIDGET_ID and VALKEY_URL env vars are required")
	}

	rdb := redis.NewClient(&redis.Options{Addr: valkeyURL})
	ctx := context.Background()

	// Wait for Redis
	for i := 0; i < 30; i++ {
		if err := rdb.Ping(ctx).Err(); err == nil {
			break
		}
		time.Sleep(time.Second)
	}
	if err := rdb.Ping(ctx).Err(); err != nil {
		log.Fatalf("Cannot connect to Redis at %s: %v", valkeyURL, err)
	}

	progressKey := fmt.Sprintf("widget:%s:progress", widgetID)
	rawKey := fmt.Sprintf("widget:%s:raw", widgetID)

	// Tail the progress file (read from beginning, follow new lines)
	t, err := tail.TailFile(progressFile, tail.Config{
		Follow:    true,
		ReOpen:    true,
		MustExist: false,
		Poll:      true,
		Logger:    tail.DiscardingLogger,
	})
	if err != nil {
		log.Fatalf("Cannot tail %s: %v", progressFile, err)
	}
	defer t.Stop()

	log.Printf("progress-shipper started for widget %s", widgetID)

	// Catch SIGTERM from the emissary executor and exit cleanly (exit 0)
	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGTERM, syscall.SIGINT)

	for {
		select {
		case line, ok := <-t.Lines:
			if !ok {
				log.Printf("progress-shipper stopped for widget %s", widgetID)
				return
			}
			parsed := parseLine(line.Text)

			// Push raw line
			if err := rdb.RPush(ctx, rawKey, parsed.rawLine).Err(); err != nil {
				log.Printf("Failed to push raw line: %v", err)
			}

			// Push progress event
			if parsed.isProgress && validSteps[parsed.event.Step] {
				jsonBytes, _ := json.Marshal(parsed.event)
				if err := rdb.RPush(ctx, progressKey, string(jsonBytes)).Err(); err != nil {
					log.Printf("Failed to push progress event: %v", err)
				}
			}

		case sig := <-sigCh:
			log.Printf("progress-shipper received %s, exiting cleanly for widget %s", sig, widgetID)
			t.Stop()
			return
		}
	}
}
