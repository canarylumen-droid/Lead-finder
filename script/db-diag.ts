import { PGlite } from "@electric-sql/pglite";

async function main() {
  const dataDir = process.argv[2] || ".pgdata.repair";
  console.log(`[diag] opening ${dataDir} with debug logging…`);
  let pg: PGlite | null = null;
  try {
    pg = new PGlite({ dataDir, debug: 5 } as never);
    await pg.waitReady;
    console.log("[diag] waitReady OK");
    const res = await pg.query("select count(*)::int as n from leads");
    console.log("[diag] SELECT OK →", JSON.stringify(res.rows));
  } catch (error) {
    console.error("[diag] FAILED:", (error as Error).message);
  } finally {
    try {
      await pg?.close();
    } catch {
      // ignore
    }
  }
}

main();
