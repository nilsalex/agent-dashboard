FROM node:24-slim

WORKDIR /app

COPY packages/uploader/package.json ./
RUN npm install --ignore-scripts

COPY packages/uploader/upload.mjs ./

ENTRYPOINT ["node", "/app/upload.mjs"]
