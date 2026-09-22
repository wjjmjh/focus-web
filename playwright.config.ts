import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  testIgnore: [/sync\.spec\.ts/, ...(process.env.SCALE ? [] : [/scale\.spec\.ts/])],
  timeout: 30_000,
  use: {
    baseURL: "http://localhost:5199",
  },
  webServer: {
    command: "npm run dev -- --port 5199 --strictPort",
    url: "http://localhost:5199",
    reuseExistingServer: true,
  },
});
