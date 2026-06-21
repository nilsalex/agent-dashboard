import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import tailwindcss from "tailwindcss";
import autoprefixer from "autoprefixer";
import widgetTailwindConfig from "../widget-skeleton/tailwind.config.ts";

const widgetSrc = fileURLToPath(
  new URL("../widget-skeleton/src", import.meta.url)
);

const shellTailwindConfig = {
  ...widgetTailwindConfig,
  content: [`${widgetSrc}/**/*.{ts,tsx}`],
};

export default defineConfig({
  plugins: [react()],
  css: {
    postcss: {
      plugins: [tailwindcss(shellTailwindConfig), autoprefixer()],
    },
  },
  resolve: {
    alias: {
      "@": widgetSrc,
    },
  },
});
