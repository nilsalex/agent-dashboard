import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import tailwindcss from "tailwindcss";
import autoprefixer from "autoprefixer";
import tailwindConfig from "./packages/widget-skeleton/tailwind.config.ts";

const widgetRoot = fileURLToPath(
  new URL("./packages/widget-skeleton", import.meta.url)
);
const widgetSrc = fileURLToPath(
  new URL("./packages/widget-skeleton/src", import.meta.url)
);

const harnessTailwindConfig = {
  ...tailwindConfig,
  content: [`${widgetSrc}/**/*.{ts,tsx}`],
};

export default defineConfig({
  plugins: [react()],
  define: { "process.env.NODE_ENV": '"production"' },
  css: {
    postcss: {
      plugins: [tailwindcss(harnessTailwindConfig), autoprefixer()],
    },
  },
  resolve: {
    alias: {
      "@": widgetSrc,
      "@agent-dashboard/widget-skeleton": widgetRoot,
      "@agent-dashboard/runtime": fileURLToPath(
        new URL("./packages/runtime", import.meta.url)
      ),
    },
  },
  server: { port: 5180 },
});
