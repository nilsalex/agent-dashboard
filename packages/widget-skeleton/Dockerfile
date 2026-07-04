FROM node:24-slim AS builder

RUN npm install -g pnpm@11.5.3

WORKDIR /build
COPY pnpm-workspace.yaml ./
COPY package.json ./
COPY tsconfig.base.json ./
COPY packages/runtime packages/runtime/
COPY packages/widget-skeleton packages/widget-skeleton/

RUN pnpm install --no-frozen-lockfile --ignore-scripts

WORKDIR /build/packages/widget-skeleton
RUN node_modules/.bin/vite build && node scripts/copy-manifest.mjs

# Self-contained node_modules (no workspace: symlinks)
WORKDIR /skeleton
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
    cp -r /build/packages/runtime node_modules/@agent-dashboard/runtime && \
    rm -rf node_modules/@agent-dashboard/runtime/node_modules

FROM node:24-slim

COPY --from=builder /skeleton/node_modules /node_modules
# tsconfig.base.json is referenced as ../../tsconfig.base.json from /workspace/tsconfig.json
# (/workspace/../../tsconfig.base.json = /tsconfig.base.json)
COPY tsconfig.base.json /tsconfig.base.json
COPY packages/widget-skeleton/scripts/build-entrypoint.sh /build-entrypoint.sh
RUN chmod +x /build-entrypoint.sh

ENTRYPOINT ["/build-entrypoint.sh"]
