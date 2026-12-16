import { chownSync, existsSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { Store, loadConfig } from "@securecodebox/shared";
import { createEngines } from "./engines";
import { processNext, recover, type Engines } from "./runner";

// One orchestrator per database: recovery assumes no other instance is running.
const config = loadConfig();
const store = new Store(config.dbPath);

// The sandbox needs root (namespaces, cgroups) while the web server does not.
// Give the database back to the user who ran sudo so that the web server can keep using it.
const owner = Number(process.env.SUDO_UID);
if (process.getuid?.() === 0 && owner > 0) {
  const group = Number(process.env.SUDO_GID) || owner;
  for (const suffix of ["", "-wal", "-shm"]) {
    if (existsSync(config.dbPath + suffix)) chownSync(config.dbPath + suffix, owner, group);
  }
  chownSync(config.dbPath.replace(/[^/]+$/, ""), owner, group);
}

const engines: Engines = await createEngines(config);

const shutdown = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => shutdown.abort());
}

const recovered = await recover(store, engines);
console.log(
  `Orchestrator ready. Engines: ${Object.keys(engines).join(", ")}. Interrupted jobs: ${recovered}.`,
);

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
