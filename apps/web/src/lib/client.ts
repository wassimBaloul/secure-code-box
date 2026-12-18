import type { EngineResult, Execution, Profile, SecurityEvent } from "@securecodebox/shared";

export type Summary = Omit<Execution, "sourceCode" | "ownerId">;
export type Detail = Omit<Execution, "ownerId">;
export interface Meta {
  user: string;
  profiles: Profile[];
  engines: string[];
}
export type { EngineResult, SecurityEvent };

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export async function api<T>(path: string, init?: { method: string; body?: unknown }): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method: init?.method ?? "GET",
    headers: { "Content-Type": "application/json" },
    body: init?.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const issue = data.issues?.[0]?.message;
    throw new ApiError(response.status, issue ?? data.error ?? `Erreur ${response.status}`);
  }
  return data as T;
}
