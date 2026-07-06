#!/usr/bin/env bash
set -euo pipefail
exec > >(tee -a /workspace/progress.log) 2>&1

echo "==> Writing pi provider config"
mkdir -p /home/agent/.pi/agent
cat > /home/agent/.pi/agent/models.json << EOF
{
  "providers": {
    "tng": {
      "baseUrl": "${PI_PROVIDER_BASE_URL}",
      "apiKey": "${PI_PROVIDER_API_KEY}",
      "api": "openai-completions",
      "models": [
        {
          "id": "google/gemma-4-31B-it",
          "name": "Gemma 4",
          "input": ["text"],
          "contextWindow": 122000,
          "maxTokens": 32000
        }
      ]
    }
  }
}
EOF

echo "==> Copying skeleton to fresh workspace"
cp -r /skeleton/. /workspace
cd /workspace

echo "==> Writing AGENTS.md"
cat > AGENTS.md << 'AGENTSEOF'
You are a widget-writing agent. Your ONLY task is to write a single file: src/Widget.tsx

## Rules

- Write ONLY src/Widget.tsx — do not create, edit, or delete any other file
- Widget.tsx must export a default React component:
    export default function Widget({ host }: { host: HostSDK }) { ... }
- Use ONLY the `host` SDK for data — no raw fetch, localStorage, window,
  document, or any other browser globals
- Use shadcn/ui components from @/components/ui/* for UI elements
- Use Tailwind classes for styling — no inline styles, no CSS modules
- Never use createPortal or document.body — overlays work automatically via shadcn

## Host SDK — your only data interface

Your component receives a `host` object. These are the available methods:

### weather.getCurrent(location)
- Input: { lat: number, lon: number, name?: string }
- Returns: Promise<{
    location: string,
    temperatureC: number,
    windSpeedKmh: number,
    weatherCode: number,  // WMO weather interpretation code
    observedAt: string    // ISO 8601
  }>

### persistence.get(key) / persistence.set(key, value)
- Key-value storage scoped to your widget
- get returns Promise<unknown> (may be undefined)
- set returns Promise<void>

### navigate(target: string)
- Request navigation (host decides what to do with it)

### theme
- { mode: "light" | "dark" }

## QC mock data

During functional verification, your widget runs with a mock SDK that
returns predictable data:

### weather.getCurrent returns:
{
  location: "Test City",
  temperatureC: 21,
  windSpeedKmh: 12,
  weatherCode: 0,   // clear sky
  observedAt: "2026-01-01T00:00:00Z"
}

### persistence
- get() returns undefined (empty store)
- set() is a no-op

### theme
- { mode: "light" }

## Quality Control — what will be checked

Your widget will be automatically verified after build. If any check
fails, you'll receive the error output and a chance to fix it.

### Static analysis (before build)
- No browser globals: window, document, globalThis, self, top, parent,
  localStorage, sessionStorage, indexedDB, navigator
- No network APIs: fetch, XMLHttpRequest, WebSocket, navigator.sendBeacon
- No eval, new Function, dynamic import()
- No createPortal — use shadcn/ui overlays (they handle portals correctly)

### Build
- Must compile with vite + TypeScript
- Must produce dist/widget.js and manifest.json

### Functional verification (after build)
- Widget renders non-empty DOM inside the shadow root
- No console errors or uncaught exceptions
- Tailwind styles are applied (computed styles are checked, not just class names)
- If using overlays (Dialog, Popover, etc.):
  - Overlay renders inside the shadow root, NOT leaked to document.body
  - No aria-hidden on body siblings (Radix hideOthers must not leak)
  - No scroll-lock styles injected into <head>
  - No body[data-scroll-locked] attribute
  - No body pointer-events: none
  - No focus guards injected into body
  - Escape key closes overlays
  - Focus trap works within the shadow root

The prompt below describes what the widget should display.
AGENTSEOF

# Build the prompt for pi
if [ "${ATTEMPT:-1}" -gt 1 ] && [ -n "${ERROR_CONTEXT:-}" ]; then
  if printf '%s' "$ERROR_CONTEXT" | jq -e '.verdict' >/dev/null 2>&1; then
    # Error context is a review JSON — format as reviewer feedback
    REVIEW_SUMMARY=$(printf '%s' "$ERROR_CONTEXT" | jq -r '.summary // ""')
    REVIEW_ISSUES=$(printf '%s' "$ERROR_CONTEXT" | jq -r '.issues[]? | "  - [\(.severity)] \(.description)"')
    REVIEW_SUGGESTIONS=$(printf '%s' "$ERROR_CONTEXT" | jq -r '.suggestions // ""')
    FULL_PROMPT="$PROMPT

--- PREVIOUS ATTEMPT NEEDS CHANGES ---

A reviewer found these issues with the previous version:

The previous Widget.tsx you wrote:
\`\`\`tsx
$PREVIOUS_WIDGET
\`\`\`

Reviewer summary: $REVIEW_SUMMARY

Issues:
$REVIEW_ISSUES

Suggestions:
$REVIEW_SUGGESTIONS

Please address the reviewer's feedback and write an updated src/Widget.tsx."
  else
    # Error context is QC error output — format as before
    FULL_PROMPT="$PROMPT

--- PREVIOUS ATTEMPT FAILED ---

The previous Widget.tsx you wrote:
\`\`\`tsx
$PREVIOUS_WIDGET
\`\`\`

Errors from quality control:
$ERROR_CONTEXT

Please fix the issues and write an updated src/Widget.tsx."
  fi
else
  FULL_PROMPT="$PROMPT"
fi

echo "PROGRESS {\"step\":\"generating\",\"message\":\"Writing Widget.tsx… (attempt ${ATTEMPT:-1})\"}"
echo "==> Running pi agent (attempt ${ATTEMPT:-1})"
pi --mode json \
  --provider tng \
  --model google/gemma-4-31B-it \
  --approve \
  "$FULL_PROMPT" 2>&1 | tee /tmp/pi-output.jsonl
PI_EXIT=${PIPESTATUS[0]}

if [ "$PI_EXIT" -ne 0 ]; then
  echo "ERROR: pi exited with code $PI_EXIT" >&2
  exit "$PI_EXIT"
fi

echo "==> Verifying Widget.tsx was written"
if [ ! -f src/Widget.tsx ]; then
  echo "ERROR: pi did not write src/Widget.tsx" >&2
  exit 1
fi

echo "==> Generate step complete — QC steps run in separate pods"
