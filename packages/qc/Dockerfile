FROM node:24-slim

WORKDIR /qc

COPY packages/qc/package.json packages/qc/eslint.config.js ./
COPY packages/qc/src ./src

RUN npm install --ignore-scripts

ENTRYPOINT ["node", "/qc/src/run.mjs"]
