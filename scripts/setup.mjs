// Creates .env with a random access key. Never overwrites an existing file.
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

if (existsSync(".env")) {
  console.log(".env already exists, nothing changed.");
} else {
  const key = randomBytes(24).toString("base64url");
  const content = readFileSync(".env.example", "utf8").replace(/^SCB_API_KEY=$/m, `SCB_API_KEY=${key}`);
  writeFileSync(".env", content, { mode: 0o600 });
  console.log("Created .env. Your access key is the value of SCB_API_KEY.");
}
