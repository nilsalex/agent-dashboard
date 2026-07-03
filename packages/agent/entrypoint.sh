#!/usr/bin/env bash
set -euo pipefail

echo "==> Writing pi provider config"
mkdir -p /home/agent/.pi/agent
cat > /home/agent/.pi/agent/models.json << EOF
{
  "providers": {
    "custom-anthropic": {
      "baseUrl": "${PI_PROVIDER_BASE_URL}",
      "apiKey": "${PI_PROVIDER_API_KEY}",
      "api": "anthropic-messages",
      "models": [
        {
          "id": "claude-sonnet-4-6",
          "name": "Claude Sonnet 4.6",
          "input": ["text", "image"],
          "contextWindow": 200000,
          "maxTokens": 64000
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

Rules:
- Write ONLY src/Widget.tsx — do not create, edit, or delete any other file
- Widget.tsx must export a default React component:
    export default function Widget({ host }: { host: HostSDK }) { ... }
- Use ONLY the `host` SDK for data (e.g. host.weather.getCurrent(...)) — no raw fetch,
  localStorage, window, document, or any other browser globals
- Use shadcn/ui components from @/components/ui/* for UI elements
- Use Tailwind classes for styling — no inline styles, no CSS modules
- Never use createPortal or document.body — overlays work automatically via shadcn

The prompt below describes what the widget should display.
AGENTSEOF

echo 'PROGRESS {"step":"generating","message":"Writing Widget.tsx…"}'
echo "==> Running pi agent"
pi --mode json \
  --provider custom-anthropic \
  --model claude-sonnet-4-6 \
  --approve \
  "$PROMPT" 2>&1 | tee /tmp/pi-output.jsonl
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

echo 'PROGRESS {"step":"building","message":"Bundling widget…"}'
echo "==> Building artifact"
node_modules/.bin/vite build && node scripts/copy-manifest.mjs

echo "==> Verifying build output"
if [ ! -f dist/widget.js ] || [ ! -f dist/manifest.json ]; then
  echo "ERROR: build did not produce expected output files" >&2
  exit 1
fi

echo 'PROGRESS {"step":"verifying","message":"Verifying build output…"}'

echo 'PROGRESS {"step":"uploading","message":"Uploading to storage…"}'
echo "==> Uploading artifacts to Garage"
node /upload.mjs

echo "==> Done"
