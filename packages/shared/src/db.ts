import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { EngineResult, Execution } from "./types";
import type { Submission } from "./validation";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS executions (
  id               TEXT PRIMARY KEY,
  owner_id         TEXT NOT NULL,
  language         TEXT NOT NULL,
  engine           TEXT NOT NULL,
  profile          TEXT NOT NULL,
  source_code      TEXT NOT NULL,
  status           TEXT NOT NULL CHECK (status IN
    ('queued','running','completed','failed','timeout','memory_exceeded','cancelled')),
  cancel_requested INTEGER NOT NULL DEFAULT 0,
  created_at       INTEGER NOT NULL,
  started_at       INTEGER,
  finished_at      INTEGER
);
CREATE INDEX IF NOT EXISTS idx_executions_queue ON executions (status, created_at);
CREATE INDEX IF NOT EXISTS idx_executions_owner ON executions (owner_id, created_at);

CREATE TABLE IF NOT EXISTS execution_results (
  execution_id   TEXT PRIMARY KEY REFERENCES executions(id) ON DELETE CASCADE,
  stdout         TEXT NOT NULL,
  stderr         TEXT NOT NULL,
  exit_code      INTEGER,
  duration_ms    INTEGER NOT NULL,
  startup_ms     INTEGER,
  cpu_ms         INTEGER,
  peak_memory_kb INTEGER,
  truncated      INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  username      TEXT PRIMARY KEY,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('admin','user')),
  created_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS security_events (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  execution_id TEXT NOT NULL REFERENCES executions(id) ON DELETE CASCADE,
  event_type   TEXT NOT NULL,
  severity     TEXT NOT NULL CHECK (severity IN ('info','warning','critical')),
  details      TEXT NOT NULL,
  created_at   INTEGER NOT NULL
);
`;

interface ExecutionRow {
  id: string;
  owner_id: string;
  language: Execution["language"];
  engine: Execution["engine"];
  profile: string;
  source_code: string;
  status: Execution["status"];
  cancel_requested: number;
  created_at: number;
  started_at: number | null;
  finished_at: number | null;
}

interface ResultRow {
  status: EngineResult["status"];
  stdout: string;
  stderr: string;
  exit_code: number | null;
  duration_ms: number;
  startup_ms: number | null;
  cpu_ms: number | null;
  peak_memory_kb: number | null;
  truncated: number;
}

const toExecution = (r: ExecutionRow): Execution => ({
  id: r.id,
  ownerId: r.owner_id,
  language: r.language,
  engine: r.engine,
  profile: r.profile,
  sourceCode: r.source_code,
  status: r.status,
  cancelRequested: r.cancel_requested === 1,
  createdAt: r.created_at,
  startedAt: r.started_at,
  finishedAt: r.finished_at,
});

export type Severity = "info" | "warning" | "critical";

export interface SecurityEvent {
  id: number;
  executionId: string;
  eventType: string;
  severity: Severity;
  details: string;
  createdAt: number;
}

/** Persistent store and job queue shared by the API and the orchestrator. */
export class Store {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
    this.db.exec(SCHEMA);
  }

  private transaction<T>(work: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const value = work();
      this.db.exec("COMMIT");
      return value;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /** The submission must already have passed submissionSchema. */
  enqueue(ownerId: string, s: Submission): Execution {
    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO executions
           (id, owner_id, language, engine, profile, source_code, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'queued', ?)`,
      )
      .run(id, ownerId, s.language, s.engine, s.profile, s.sourceCode, Date.now());
    return this.get(id, ownerId)!;
  }

  /** Atomically takes the oldest queued job. */
  claimNext(): Execution | undefined {
    const row = this.db
      .prepare(
        `UPDATE executions SET status = 'running', started_at = ?
         WHERE id = (SELECT id FROM executions WHERE status = 'queued'
                     ORDER BY created_at, rowid LIMIT 1)
         RETURNING *`,
      )
      .get(Date.now()) as unknown as ExecutionRow | undefined;
    return row && toExecution(row);
  }

  /** Stores the result of a running job. Returns false if it is no longer running. */
  finish(id: string, result: EngineResult): boolean {
    return this.transaction(() => {
      const updated = this.db
        .prepare(
          `UPDATE executions SET status = ?, finished_at = ?
           WHERE id = ? AND status = 'running'`,
        )
        .run(result.status, Date.now(), id);
      if (updated.changes === 0) return false;
      this.db
        .prepare(
          `INSERT INTO execution_results
             (execution_id, stdout, stderr, exit_code, duration_ms, startup_ms,
              cpu_ms, peak_memory_kb, truncated)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          result.stdout,
          result.stderr,
          result.exitCode,
          result.durationMs,
          result.startupMs,
          result.cpuMs,
          result.peakMemoryKb,
          result.truncated ? 1 : 0,
        );
      return true;
    });
  }

  /** A queued job is cancelled at once; a running one is flagged for the orchestrator. */
  requestCancel(id: string, ownerId: string): boolean {
    const result = this.db
      .prepare(
        `UPDATE executions SET
           cancel_requested = 1,
           finished_at = CASE WHEN status = 'queued' THEN ? ELSE finished_at END,
           status      = CASE WHEN status = 'queued' THEN 'cancelled' ELSE status END
         WHERE id = ? AND owner_id = ? AND status IN ('queued','running')`,
      )
      .run(Date.now(), id, ownerId);
    return result.changes === 1;
  }

  isCancelRequested(id: string): boolean {
    const row = this.db
      .prepare("SELECT cancel_requested FROM executions WHERE id = ?")
      .get(id) as { cancel_requested: number } | undefined;
    return row?.cancel_requested === 1;
  }

  /** Every read made on behalf of a user is filtered by owner. */
  get(id: string, ownerId: string): Execution | undefined {
    const row = this.db
      .prepare("SELECT * FROM executions WHERE id = ? AND owner_id = ?")
      .get(id, ownerId) as unknown as ExecutionRow | undefined;
    return row && toExecution(row);
  }

  list(ownerId: string, limit = 50): Execution[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM executions WHERE owner_id = ?
         ORDER BY created_at DESC, rowid DESC LIMIT ?`,
      )
      .all(ownerId, Math.min(Math.max(Math.trunc(limit), 1), 200)) as unknown as ExecutionRow[];
    return rows.map(toExecution);
  }

  getResult(id: string, ownerId: string): EngineResult | undefined {
    const r = this.db
      .prepare(
        `SELECT e.status, r.* FROM execution_results r
         JOIN executions e ON e.id = r.execution_id
         WHERE e.id = ? AND e.owner_id = ?`,
      )
      .get(id, ownerId) as unknown as ResultRow | undefined;
    return (
      r && {
        status: r.status,
        stdout: r.stdout,
        stderr: r.stderr,
        exitCode: r.exit_code,
        durationMs: r.duration_ms,
        startupMs: r.startup_ms,
        cpuMs: r.cpu_ms,
        peakMemoryKb: r.peak_memory_kb,
        truncated: r.truncated === 1,
      }
    );
  }

  /**
   * Recovery after an orchestrator crash: jobs left "running" are marked failed,
   * never replayed. Returns their ids so that their environments can be destroyed.
   * Assumes a single orchestrator.
   */
  failInterrupted(): string[] {
    const rows = this.db
      .prepare(
        `UPDATE executions SET status = 'failed', finished_at = ?
         WHERE status = 'running' RETURNING id`,
      )
      .all(Date.now()) as unknown as { id: string }[];
    return rows.map((r) => r.id);
  }

  countPending(ownerId: string): number {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS n FROM executions
         WHERE owner_id = ? AND status IN ('queued','running')`,
      )
      .get(ownerId) as { n: number };
    return row.n;
  }

  listSecurityEvents(ownerId: string, limit = 100): SecurityEvent[] {
    const rows = this.db
      .prepare(
        `SELECT s.id, s.execution_id AS executionId, s.event_type AS eventType,
                s.severity, s.details, s.created_at AS createdAt
         FROM security_events s JOIN executions e ON e.id = s.execution_id
         WHERE e.owner_id = ? ORDER BY s.id DESC LIMIT ?`,
      )
      .all(ownerId, Math.min(Math.max(Math.trunc(limit), 1), 200)) as unknown as SecurityEvent[];
    return rows.map((row) => ({ ...row }));
  }

  addSecurityEvent(
    executionId: string,
    eventType: string,
    severity: Severity,
    details: string,
  ): void {
    this.db
      .prepare(
        `INSERT INTO security_events (execution_id, event_type, severity, details, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(executionId, eventType, severity, details.slice(0, 2000), Date.now());
  }

  close(): void {
    this.db.close();
  }

  // ---- users and sessions ----

  getUser(username: string): User | undefined {
    const row = this.db
      .prepare("SELECT username, password_hash AS passwordHash, role FROM users WHERE username = ?")
      .get(username) as unknown as User | undefined;
    return row;
  }

  countUsers(): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM users").get() as { n: number }).n;
  }

  createUser(username: string, passwordHash: string, role: User["role"]): void {
    this.db
      .prepare("INSERT INTO users (username, password_hash, role, created_at) VALUES (?, ?, ?, ?)")
      .run(username, passwordHash, role, Date.now());
  }

  /** Executions made before accounts existed belonged to "local"; they now belong to this user. */
  adoptLegacyExecutions(username: string): void {
    this.db.prepare("UPDATE executions SET owner_id = ? WHERE owner_id = 'local'").run(username);
  }

  /** Random secret used to sign session cookies. Created once, kept in the database. */
  sessionSecret(): string {
    const existing = this.db.prepare("SELECT value FROM settings WHERE key = 'session_secret'").get() as
      | { value: string }
      | undefined;
    if (existing) return existing.value;
    const value = randomBytes(32).toString("base64url");
    this.db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('session_secret', ?)").run(value);
    return (this.db.prepare("SELECT value FROM settings WHERE key = 'session_secret'").get() as { value: string }).value;
  }
}

export interface User {
  username: string;
  passwordHash: string;
  role: "admin" | "user";
}
