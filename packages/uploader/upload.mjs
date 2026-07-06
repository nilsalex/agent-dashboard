import { S3Client, PutObjectCommand } from "@aws-sdk/client-s3";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

const {
  GARAGE_ENDPOINT,
  GARAGE_ACCESS_KEY_ID,
  GARAGE_SECRET_ACCESS_KEY,
  GARAGE_BUCKET,
  WIDGET_ID,
} = process.env;

for (const v of ["GARAGE_ENDPOINT","GARAGE_ACCESS_KEY_ID","GARAGE_SECRET_ACCESS_KEY","GARAGE_BUCKET","WIDGET_ID"]) {
  if (!process.env[v]) { console.error(`Missing env var: ${v}`); process.exit(1); }
}

console.log('PROGRESS {"step":"uploading","message":"Uploading to storage…"}');

const client = new S3Client({
  endpoint: GARAGE_ENDPOINT,
  region: "garage",
  credentials: {
    accessKeyId: GARAGE_ACCESS_KEY_ID,
    secretAccessKey: GARAGE_SECRET_ACCESS_KEY,
  },
  forcePathStyle: true,
});

const distDir = resolve("/workspace/dist");

async function upload(localFile, key, contentType) {
  const body = await readFile(resolve(distDir, localFile));
  await client.send(new PutObjectCommand({
    Bucket: GARAGE_BUCKET,
    Key: key,
    Body: body,
    ContentType: contentType,
  }));
  console.log(`Uploaded ${key}`);
}

await upload("widget.js", `widgets/${WIDGET_ID}/widget.js`, "application/javascript");
await upload("manifest.json", `widgets/${WIDGET_ID}/manifest.json`, "application/json");

// Upload the source for debugging
try {
  const src = await readFile("/workspace/src/Widget.tsx");
  await client.send(new PutObjectCommand({
    Bucket: GARAGE_BUCKET,
    Key: `widgets/${WIDGET_ID}/Widget.tsx`,
    Body: src,
    ContentType: "text/plain",
  }));
  console.log(`Uploaded widgets/${WIDGET_ID}/Widget.tsx`);
} catch {
  console.warn("Widget.tsx not found in /workspace/src, skipping source upload");
}

console.log("Upload complete.");
