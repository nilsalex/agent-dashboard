import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import type { WidgetArtifact } from "./widget-store";

const __dirname = dirname(fileURLToPath(import.meta.url));

export async function loadPrebakedArtifact(): Promise<WidgetArtifact> {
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
