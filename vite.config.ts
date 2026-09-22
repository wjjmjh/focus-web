/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    // File-storage API (server/): absent in pure-local use, in which case the
    // app falls back to browser storage automatically.
    proxy: {
      "/api": "http://localhost:3001",
    },
  },
  build: {
    rollupOptions: {
      output: {
        // Stable vendor chunks (P01): the app chunk stays under the 500 kB
        // budget and framework updates don't invalidate app-code caching.
        manualChunks(id: string) {
          if (id.includes("node_modules")) {
            if (/[/\\](react|react-dom|scheduler|react-router)[/\\@]?/.test(id)) return "react";
            if (/[/\\](dexie|zustand)/.test(id)) return "data";
            if (id.includes("@dnd-kit")) return "dnd";
          }
          return undefined;
        },
      },
    },
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
    globals: true,
    exclude: ["e2e/**", "**/node_modules/**", "desktop/**", "server/**"],
  },
});
