import { copyFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const src = fileURLToPath(new URL("../src/manifest.json", import.meta.url));
const dest = fileURLToPath(new URL("../dist/manifest.json", import.meta.url));

await copyFile(src, dest);
console.log("Copied manifest.json -> dist/manifest.json");
