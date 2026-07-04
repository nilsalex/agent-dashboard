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

async function upload(localFile, key) {
  const body = await readFile(resolve(distDir, localFile));
  const contentType = localFile.endsWith(".js")
    ? "application/javascript"
    : "application/json";
  await client.send(new PutObjectCommand({
    Bucket: GARAGE_BUCKET,
    Key: key,
    Body: body,
    ContentType: contentType,
  }));
  console.log(`Uploaded ${key}`);
}

await upload("widget.js",      `widgets/${WIDGET_ID}/widget.js`);
await upload("manifest.json",  `widgets/${WIDGET_ID}/manifest.json`);
console.log("Upload complete.");
