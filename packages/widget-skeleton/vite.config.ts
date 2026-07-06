import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

export default defineConfig({
  plugins: [react()],
  define: { "process.env.NODE_ENV": '"production"' },
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
    dedupe: ["react", "react-dom"],
  },
  build: {
    lib: {
      entry: fileURLToPath(new URL("./src/entry.tsx", import.meta.url)),
      name: "AiWidgetBundle",
      formats: ["iife"],
      fileName: () => "widget.js",
    },
    emptyOutDir: true,
  },
});
