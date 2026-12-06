import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const packageSource = (name: string) => fileURLToPath(new URL(`../../packages/${name}/src/index.ts`, import.meta.url));

// The dev server compiles the engine and contracts from source, so their edits reload without a rebuild; builds use dist.
export default defineConfig(({ command }) => ({
  plugins: [react()],
  resolve: command === "serve" ? { alias: { "@eureka/engine": packageSource("engine"), "@eureka/contracts": packageSource("contracts") } } : {},
  server: { proxy: { "/api": "http://127.0.0.1:3000" } }
}));
