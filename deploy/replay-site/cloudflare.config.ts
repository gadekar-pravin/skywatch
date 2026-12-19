// Deploy settings for the read-only replay site. The assets are the static
// build in frontend/dist-replay; see README "publish the read-only replay site".
import { defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "skywatch-replay",
    compatibilityDate: "2026-12-07",
    domains: ["skywatch.pravingadekar.com"],
    // Keep the original skywatch-replay.<account>.workers.dev URL working too.
    workersDev: true,
  },
});
