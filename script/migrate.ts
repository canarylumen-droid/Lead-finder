import { ensureSchema, closeDatabase } from "../server/db.js";

async function main() {
  await ensureSchema();
  console.log("Schema + seed data applied successfully");
  await closeDatabase();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
