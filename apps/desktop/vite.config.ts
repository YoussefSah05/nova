import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "path";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  build: {
    manifest: true,
    rollupOptions: {
      output: {
        // The WebGL renderer (three.js) is shared by the lazy scenes (Orbit, the
        // My Universe sphere). One named chunk keeps it out of eager chunks and under the
        // creative budget of ADR 0016 (`scripts/frontend-budget.mjs`).
        manualChunks(id) {
          if (/\/node_modules\/three\//.test(id)) return "react-three-fiber";
          return undefined;
        },
      },
    },
  },
  // Tauri dev server settings
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
  // Vitest configuration
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/**/*.{test,spec}.{ts,tsx}"],
  },
});
