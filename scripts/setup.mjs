// Creates .env from .env.example. Never overwrites an existing file.
import { existsSync, readFileSync, writeFileSync } from "node:fs";

if (existsSync(".env")) {
  console.log(".env already exists, nothing changed.");
} else {
  writeFileSync(".env", readFileSync(".env.example", "utf8"), { mode: 0o600 });
  console.log("Created .env. First sign-in: admin / password123 (see SCB_ADMIN_USER and SCB_ADMIN_PASSWORD).");
}
