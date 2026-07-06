#!/usr/bin/env bash
set -euo pipefail
exec > >(tee -a /workspace/progress.log) 2>&1

# ── 1. Write pi models.json from env ────────────────────────────────────────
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

# ── 2. Write prompt.txt for pi to read ──────────────────────────────────────
printf '%s' "${PROMPT}" > /workspace/prompt.txt

# ── 3. Start render server in background ────────────────────────────────────
echo "==> Starting render server"
node /fqc/render.mjs serve &
RENDER_PID=$!
cleanup() {
  kill "$RENDER_PID" 2>/dev/null || true
  wait "$RENDER_PID" 2>/dev/null || true
}
trap cleanup EXIT

# Wait for the control API to be ready
for i in $(seq 1 30); do
  if curl -sf http://127.0.0.1:9877/dom >/dev/null 2>&1; then
    break
  fi
  sleep 0.5
done

# ── 4. Deterministic stage ──────────────────────────────────────────────────
echo 'PROGRESS {"step":"functional-qc","message":"Running deterministic checks..."}'
if ! node /fqc/deterministic.mjs; then
  echo "==> Deterministic checks failed — skipping LLM review"
  # deterministic.mjs already wrote a fallback review.json
  VERDICT=$(jq -r '.verdict // "changes_required"' /workspace/review.json 2>/dev/null || echo "changes_required")
  SUMMARY=$(jq -r '.summary // "Deterministic checks failed"' /workspace/review.json 2>/dev/null || echo "Deterministic checks failed")
  # Emit review PROGRESS event
  REVIEW_JSON=$(jq -c '.' /workspace/review.json 2>/dev/null || echo '{}')
  echo "PROGRESS {\"step\":\"functional-qc\",\"message\":\"Review: ${SUMMARY}\",\"review\":${REVIEW_JSON}}"
  exit 1
fi

# ── 5. LLM review stage ─────────────────────────────────────────────────────
echo 'PROGRESS {"step":"functional-qc","message":"Running LLM review..."}'
echo "==> Running pi reviewer"
REVIEW_PROMPT=$(cat /fqc/review-prompt.md)
pi --mode json \
  --provider tng \
  --model google/gemma-4-31B-it \
  --approve \
  "$REVIEW_PROMPT" > /tmp/pi-review-output.jsonl 2>&1 &
PI_PID=$!
cleanup_pi() {
  kill "$PI_PID" 2>/dev/null || true
  wait "$PI_PID" 2>/dev/null || true
}

# Wait for pi to write review.json, with a generous timeout (pi may inspect the widget extensively)
REVIEW_DEADLINE=$(( $(date +%s) + 600 ))
while [ ! -f /workspace/review.json ] && [ "$(date +%s)" -lt "$REVIEW_DEADLINE" ]; do
  if ! kill -0 "$PI_PID" 2>/dev/null; then
    echo "==> pi exited before writing review.json"
    break
  fi
  sleep 2
done
cleanup_pi

# ── 6. Read review.json, emit PROGRESS, exit ────────────────────────────────
if [ ! -f /workspace/review.json ]; then
  echo "==> pi did not write review.json — writing fallback"
  cat > /workspace/review.json << 'EOF'
{
  "verdict": "changes_required",
  "summary": "Reviewer did not produce a review",
  "issues": [],
  "suggestions": "Reviewer unavailable; deterministic checks passed."
}
EOF
fi

VERDICT=$(jq -r '.verdict // "changes_required"' /workspace/review.json 2>/dev/null || echo "changes_required")
SUMMARY=$(jq -r '.summary // "Reviewer did not produce a review"' /workspace/review.json 2>/dev/null || echo "Reviewer did not produce a review")
REVIEW_JSON=$(jq -c '.' /workspace/review.json 2>/dev/null || echo '{}')

echo "PROGRESS {\"step\":\"functional-qc\",\"message\":\"Review: ${SUMMARY}\",\"review\":${REVIEW_JSON}}"

if [ "$VERDICT" = "pass" ]; then
  echo "==> Review passed"
  exit 0
else
  echo "==> Review: changes required"
  exit 1
fi
