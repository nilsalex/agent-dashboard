# ── Stage 1: build widget skeleton ────────────────────────────────────────────
FROM node:24-slim AS builder

RUN npm install -g pnpm@11.5.3

# Install @aws-sdk/client-s3 for upload script
WORKDIR /sdk
RUN echo '{"type":"module"}' > package.json && \
    npm install --ignore-scripts @aws-sdk/client-s3

# Set up a minimal pnpm workspace to resolve @agent-dashboard/runtime
WORKDIR /build
COPY pnpm-workspace.yaml ./
COPY package.json ./
COPY tsconfig.base.json ./
COPY packages/runtime packages/runtime/
COPY packages/widget-skeleton packages/widget-skeleton/

# Install workspace deps via pnpm (handles workspace:* protocol)
RUN pnpm install --no-frozen-lockfile --ignore-scripts

# Build the skeleton inside the pnpm workspace (all deps resolved correctly)
WORKDIR /build/packages/widget-skeleton
RUN node_modules/.bin/vite build && node scripts/copy-manifest.mjs

# Produce a self-contained /skeleton by reinstalling deps with npm in isolation.
# Replace workspace:* with a local file path so npm can resolve @agent-dashboard/runtime.
WORKDIR /skeleton-build
RUN cp -r /build/packages/widget-skeleton/. . && \
    node -e " \
      const fs = require('fs'); \
      const pkg = JSON.parse(fs.readFileSync('package.json')); \
      delete pkg.dependencies['@agent-dashboard/runtime']; \
      fs.writeFileSync('package.json', JSON.stringify(pkg, null, 2)); \
    " && \
    rm -rf node_modules/.bin node_modules/.modules.yaml node_modules/.package-lock.json && \
    npm install --ignore-scripts 2>&1 | tail -5 && \
    mkdir -p node_modules/@agent-dashboard && \
    cp -r /build/packages/runtime node_modules/@agent-dashboard/runtime

# ── Stage 2: runtime image ─────────────────────────────────────────────────────
FROM node:24-slim AS runtime

# Install pi
RUN npm install -g --ignore-scripts @earendil-works/pi-coding-agent

# Copy AWS SDK into root node_modules so /upload.mjs (ESM) can resolve it
COPY --from=builder /sdk/node_modules /node_modules

# Copy skeleton (source + npm-installed node_modules) to /skeleton
COPY --from=builder /skeleton-build /skeleton


# Copy upload script
COPY packages/agent/upload.mjs /upload.mjs

# tsconfig.base.json is referenced as ../../tsconfig.base.json from /workspace/tsconfig.json
# (/workspace/../../tsconfig.base.json = /tsconfig.base.json)
COPY tsconfig.base.json /tsconfig.base.json

# Create non-root user with writable home (uid 65534 matches k8s runAsUser)
RUN useradd -m -u 65534 -o -s /bin/bash agent
ENV HOME=/home/agent

# Write pi config for the agent user
RUN mkdir -p /home/agent/.pi/agent
COPY packages/agent/model.json /home/agent/.pi/agent/models.json
RUN printf '{"defaultProjectTrust":"always"}\n' > /home/agent/.pi/agent/settings.json
RUN chown -R agent:agent /home/agent/.pi

# Create workspace dir owned by agent
RUN mkdir -p /workspace && chown agent:agent /workspace

# Copy and set up entrypoint (world-executable so agent user can run it)
COPY packages/agent/entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh

USER agent

ENTRYPOINT ["/entrypoint.sh"]
