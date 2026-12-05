import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

function findRoot(from: string): string {
  let dir = from;
  for (;;) {
    const manifest = join(dir, "package.json");
    if (existsSync(manifest) && JSON.parse(readFileSync(manifest, "utf8")).workspaces) return dir;
    const parent = dirname(dir);
    if (parent === dir) return from;
    dir = parent;
  }
}

/**
 * Loads the .env file at the repository root, so that the API and the
 * orchestrator share one configuration and one database. Variables already
 * set in the environment take precedence.
 */
export function loadConfig(): { dbPath: string; apiKey: string | undefined } {
  const root = findRoot(process.cwd());
  const envFile = join(root, ".env");
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  return {
    dbPath:
      process.env.SCB_DB_PATH === ":memory:"
        ? ":memory:"
        : resolve(root, process.env.SCB_DB_PATH || "data/securecodebox.db"),
    apiKey: process.env.SCB_API_KEY || undefined,
  };
}
