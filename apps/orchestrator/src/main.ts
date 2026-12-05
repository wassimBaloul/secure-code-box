import { setTimeout as sleep } from "node:timers/promises";
import { Store, loadConfig } from "@securecodebox/shared";
import { MockEngine } from "./mock-engine";
import { processNext, recover, type Engines } from "./runner";

// One orchestrator per database: recovery assumes no other instance is running.
const { dbPath } = loadConfig();
const store = new Store(dbPath);
const engines: Engines = { mock: new MockEngine() };

const shutdown = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => shutdown.abort());
}

const recovered = await recover(store, engines);
console.log(`Orchestrator ready. Database: ${dbPath}. Interrupted jobs: ${recovered}.`);

while (!shutdown.signal.aborted) {
  try {
    if (!(await processNext(store, engines, { shutdown: shutdown.signal }))) await sleep(250);
  } catch (error) {
    console.error("Orchestrator error:", error);
    await sleep(1000);
  }
}
store.close();
console.log("Orchestrator stopped.");
