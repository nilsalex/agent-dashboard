import {
  S3Client,
  GetObjectCommand,
  DeleteObjectCommand,
} from "@aws-sdk/client-s3";
import { Readable } from "node:stream";

export interface ArtifactLoader {
  load(artifactKey: string): Promise<{ js: string; manifest: object }>;
  loadSource(artifactKey: string): Promise<string>;
  deleteArtifact(artifactKey: string): Promise<void>;
}

function streamToBuffer(stream: NodeJS.ReadableStream): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    stream.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    stream.on("end", () => resolve(Buffer.concat(chunks)));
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

    if (!jsRes.Body || !manifestRes.Body) {
      throw new Error(`Missing artifact files at ${artifactKey}`);
    }

    const jsBuffer = await streamToBuffer(Readable.from(jsRes.Body as any));
    const manifestBuffer = await streamToBuffer(Readable.from(manifestRes.Body as any));
    const js = jsBuffer.toString("utf-8");
    const manifest = JSON.parse(manifestBuffer.toString("utf-8"));
    return { js, manifest };
  }

  async loadSource(artifactKey: string): Promise<string> {
    const res = await this.client.send(new GetObjectCommand({
      Bucket: this.bucket,
      Key: `${artifactKey}/Widget.tsx`,
    }));
    if (!res.Body) {
      throw new Error(`Missing Widget.tsx at ${artifactKey}`);
    }
    const buf = await streamToBuffer(Readable.from(res.Body as any));
    return buf.toString("utf-8");
  }

  async deleteArtifact(artifactKey: string): Promise<void> {
    await Promise.all([
      this.client.send(new DeleteObjectCommand({
        Bucket: this.bucket,
        Key: `${artifactKey}/widget.js`,
      })).catch(() => {}),
      this.client.send(new DeleteObjectCommand({
        Bucket: this.bucket,
        Key: `${artifactKey}/manifest.json`,
      })).catch(() => {}),
      this.client.send(new DeleteObjectCommand({
        Bucket: this.bucket,
        Key: `${artifactKey}/Widget.tsx`,
      })).catch(() => {}),
    ]);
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
