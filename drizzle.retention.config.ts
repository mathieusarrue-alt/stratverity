/** Backend-only SQL generation; no credentials, deployment or DB access. */
import { defineConfig } from "drizzle-kit";

export default defineConfig({
  out: "./drizzle-retention",
  schema: "./db/report-retention.ts",
  dialect: "sqlite",
});
