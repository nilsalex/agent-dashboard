import {
  S3Client,
  GetObjectCommand,
} from "@aws-sdk/client-s3";

export interface ArtifactLoader {
  load(artifactKey: string): Promise<{ js: string; manifest: object }>;
}

function streamToString(stream: NodeJS.ReadableStream): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    stream.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    stream.on("end", () => resolve(Buffer.concat(chunks).toString("utf-8")));
    stream.on("error", reject);
  });
}

export class GarageArtifactLoader implements ArtifactLoader {
  private client: S3Client;
  private bucket: string;

  constructor() {
    const endpoint = process.env.GARAGE_ENDPOINT;
    const accessKeyId = process.env.GARAGE_ACCESS_KEY_ID;
    const secretAccessKey = process.env.GARAGE_SECRET_ACCESS_KEY;
    this.bucket = process.env.GARAGE_BUCKET ?? "widgets";

    if (!endpoint || !accessKeyId || !secretAccessKey) {
      throw new Error(
        "Missing required env vars: GARAGE_ENDPOINT, GARAGE_ACCESS_KEY_ID, GARAGE_SECRET_ACCESS_KEY"
      );
    }

    this.client = new S3Client({
      endpoint,
      region: "garage",
      credentials: { accessKeyId, secretAccessKey },
      forcePathStyle: true,
    });
  }

  async load(artifactKey: string): Promise<{ js: string; manifest: object }> {
    const [jsRes, manifestRes] = await Promise.all([
      this.client.send(new GetObjectCommand({
        Bucket: this.bucket,
        Key: `${artifactKey}/widget.js`,
      })),
      this.client.send(new GetObjectCommand({
        Bucket: this.bucket,
        Key: `${artifactKey}/manifest.json`,
      })),
    ]);

    const js = await streamToString(jsRes.Body as NodeJS.ReadableStream);
    const manifestText = await streamToString(manifestRes.Body as NodeJS.ReadableStream);
    const manifest = JSON.parse(manifestText);
    return { js, manifest };
  }
}

// ── Prebaked artifact loader (used in tests / fallback) ───────────────────────

import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

export async function loadPrebakedArtifact(): Promise<{ js: string; manifest: object }> {
  const widgetDistDir = resolve(__dirname, "../../../widget-skeleton/dist");
  const jsPath = resolve(widgetDistDir, "widget.js");
  const manifestPath = resolve(widgetDistDir, "manifest.json");

  try {
    const [js, manifestText] = await Promise.all([
      readFile(jsPath, "utf-8"),
      readFile(manifestPath, "utf-8"),
    ]);
    const manifest = JSON.parse(manifestText);
    return { js, manifest };
  } catch {
    throw new Error(
      `Pre-baked artifact not found at ${widgetDistDir}. Run \`pnpm build:widget\` first.`
    );
  }
}
