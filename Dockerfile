# ── Stage 1: build ────────────────────────────────────────────────────────────
FROM node:24-slim AS builder

RUN npm install -g pnpm@11.5.3

WORKDIR /app

# Copy workspace manifests first for layer caching
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY packages/runtime/package.json              packages/runtime/
COPY packages/widget-skeleton/package.json      packages/widget-skeleton/
COPY packages/shell/package.json                packages/shell/
COPY packages/backend/package.json              packages/backend/
COPY packages/orchestrator/package.json         packages/orchestrator/
COPY packages/qc/package.json                   packages/qc/

RUN pnpm install --frozen-lockfile

# Copy source
COPY . .

# Build: widget → shell SPA → backend → orchestrator
RUN pnpm build:widget
RUN pnpm --filter @agent-dashboard/shell build
RUN pnpm --filter @agent-dashboard/backend build
RUN pnpm --filter @agent-dashboard/orchestrator build

# ── Stage 2: runtime ──────────────────────────────────────────────────────────
FROM node:24-slim AS runtime

WORKDIR /app

# Copy backend
COPY --from=builder /app/packages/backend/dist         ./packages/backend/dist
COPY --from=builder /app/packages/backend/package.json ./packages/backend/package.json
COPY --from=builder /app/packages/backend/node_modules ./packages/backend/node_modules

# Copy orchestrator
COPY --from=builder /app/packages/orchestrator/dist         ./packages/orchestrator/dist
COPY --from=builder /app/packages/orchestrator/package.json ./packages/orchestrator/package.json
COPY --from=builder /app/packages/orchestrator/node_modules ./packages/orchestrator/node_modules

# Copy shell SPA and widget artifact (served by backend)
COPY --from=builder /app/packages/shell/dist           ./packages/shell/dist
COPY --from=builder /app/packages/widget-skeleton/dist ./packages/widget-skeleton/dist

# Root node_modules and package.json
COPY --from=builder /app/node_modules                  ./node_modules
COPY --from=builder /app/package.json                  ./package.json

# Use the existing nobody user (UID 65534)
USER 65534

EXPOSE 3001
CMD ["node", "packages/backend/dist/main.js"]
