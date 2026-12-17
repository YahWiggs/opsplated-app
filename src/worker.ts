import { getDb } from "./db/client";
import { runPendingJobs } from "./server/jobs";
import { getStorage } from "./server/storage";

/** Long-running job worker: `npm run worker`. Safe to run several copies. */
let stopping = false;
process.on("SIGTERM", () => (stopping = true));
process.on("SIGINT", () => (stopping = true));

async function loop() {
  const db = getDb();
  const storage = getStorage();
  while (!stopping) {
    const n = await runPendingJobs(db, storage, 20).catch((e) => {
      console.error("[worker]", e);
      return 0;
    });
    if (n === 0) await new Promise((r) => setTimeout(r, 3000));
  }
  process.exit(0);
}
loop();
