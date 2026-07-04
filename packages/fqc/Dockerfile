FROM node:24-slim

WORKDIR /fqc

COPY packages/fqc/package.json ./
COPY packages/fqc/run-tests.mjs ./
COPY packages/fqc/harness.html ./
COPY e2e/mock-sdk.ts ./mock-sdk.ts

RUN npm install --ignore-scripts && \
    npx playwright install --with-deps chromium

# Compile mock-sdk.ts to JS (strips the type-only import)
RUN npm install --no-save typescript && node -e " \
  const ts = require('typescript'); \
  const fs = require('fs'); \
  const src = fs.readFileSync('mock-sdk.ts', 'utf8'); \
  const out = ts.transpileModule(src, { compilerOptions: { module: 'esnext', target: 'es2022' } }).outputText; \
  fs.writeFileSync('mock-sdk.js', out); \
"

ENTRYPOINT ["node", "/fqc/run-tests.mjs"]
