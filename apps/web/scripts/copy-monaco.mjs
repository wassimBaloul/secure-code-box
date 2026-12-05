// Serves the editor from this application instead of a public CDN.
import { cpSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const source = join(dirname(require.resolve("monaco-editor/package.json")), "min/vs");
rmSync("public/monaco", { recursive: true, force: true });
cpSync(source, "public/monaco/vs", { recursive: true });
