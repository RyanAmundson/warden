import { join } from "node:path";
import { defineConfig } from "rolldown";

export default defineConfig({
  input: "web/app/main.js",
  platform: "browser",
  transform: { define: { "process.env.NODE_ENV": JSON.stringify("production"), ngDevMode: "false" } },
  output: { file: join(process.env.WARDEN_WEB_DIST ?? "web-dist", "app.js"), format: "esm", minify: true },
});
