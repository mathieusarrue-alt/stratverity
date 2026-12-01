/** Backend-only SQL generation; no DB or deployment access. */
import { defineConfig } from "drizzle-kit";
export default defineConfig({
  out: "./drizzle-health-retention",
  schema: "./db/health-result-retention.ts",
  dialect: "sqlite",
});
