FROM node:24-slim

# Install pi (same as agent image)
RUN npm install -g --ignore-scripts @earendil-works/pi-coding-agent

# Install curl (used by entrypoint to wait for control API)
RUN apt-get update && apt-get install -y --no-install-recommends curl jq && \
    rm -rf /var/lib/apt/lists/*

ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

WORKDIR /fqc

COPY packages/fqc/package.json ./
COPY packages/fqc/render.mjs ./
COPY packages/fqc/deterministic.mjs ./
COPY packages/fqc/harness.html ./
COPY packages/fqc/review-prompt.md ./
COPY packages/fqc/entrypoint.sh ./
COPY e2e/mock-sdk.ts ./mock-sdk.ts

# Install Playwright + Chromium to a system-wide path so the non-root agent user can find them
RUN npm install --ignore-scripts && \
    npx playwright install --with-deps chromium

# Compile mock-sdk.ts to JS (strips type-only import)
RUN npm install --no-save typescript && node -e " \
  const ts = require('typescript'); \
  const fs = require('fs'); \
  const src = fs.readFileSync('mock-sdk.ts', 'utf8'); \
  const out = ts.transpileModule(src, { compilerOptions: { module: 'esnext', target: 'es2022' } }).outputText; \
  fs.writeFileSync('mock-sdk.js', out); \
"

# Create non-root user (uid 65534 matches k8s runAsUser, same as agent image)
RUN useradd -m -u 65534 -o -s /bin/bash agent
ENV HOME=/home/agent

# Write pi settings (models.json is written at runtime by entrypoint from env vars)
RUN mkdir -p /home/agent/.pi/agent && \
    printf '{"defaultProjectTrust":"always"}\n' > /home/agent/.pi/agent/settings.json && \
    chown -R agent:agent /home/agent/.pi

# Create workspace dir owned by agent
RUN mkdir -p /workspace && chown agent:agent /workspace

RUN chmod +x /fqc/entrypoint.sh

USER agent

ENTRYPOINT ["/fqc/entrypoint.sh"]
