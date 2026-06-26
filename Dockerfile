# ── Stage 1: build ────────────────────────────────────────────────────────────
FROM node:24-slim AS builder

# Install pnpm
RUN npm install -g pnpm@latest

WORKDIR /app

# Copy workspace manifests first for layer caching
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY packages/runtime/package.json         packages/runtime/
COPY packages/widget-skeleton/package.json packages/widget-skeleton/
COPY packages/shell/package.json           packages/shell/
COPY packages/backend/package.json         packages/backend/
COPY packages/qc/package.json              packages/qc/

RUN pnpm install --frozen-lockfile

# Copy source
COPY . .

# Re-link after source copy (node_modules were overwritten)
RUN pnpm install --frozen-lockfile --config.confirmModulesPurge=false

# Build: widget → shell SPA → backend
RUN pnpm build:widget
RUN pnpm --filter @agent-dashboard/shell build
RUN pnpm --filter @agent-dashboard/backend build

# ── Stage 2: runtime ──────────────────────────────────────────────────────────
FROM node:24-slim AS runtime

WORKDIR /app

# Copy only what the backend needs to run
COPY --from=builder /app/packages/backend/dist         ./packages/backend/dist
COPY --from=builder /app/packages/backend/package.json ./packages/backend/package.json
COPY --from=builder /app/packages/backend/node_modules ./packages/backend/node_modules
COPY --from=builder /app/packages/shell/dist           ./packages/shell/dist
COPY --from=builder /app/packages/widget-skeleton/dist ./packages/widget-skeleton/dist
COPY --from=builder /app/node_modules                  ./node_modules
COPY --from=builder /app/package.json                  ./package.json

# Non-root user
RUN useradd --system --no-create-home appuser
USER appuser

EXPOSE 3001
CMD ["node", "packages/backend/dist/main.js"]
