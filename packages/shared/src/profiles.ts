import type { Profile } from "./types";

/**
 * Resource limits live on the server only. A client selects a profile by name
 * and can never send or raise a limit.
 */
const PROFILES: Readonly<Record<string, Readonly<Profile>>> = Object.freeze({
  "python-restricted": Object.freeze({
    name: "python-restricted",
    language: "python",
    timeoutMs: 5_000,
    memoryMb: 128,
    cpus: 1,
    maxProcesses: 32,
    maxOutputBytes: 64 * 1024,
    maxTmpMb: 16,
  } as const),
});

export const DEFAULT_PROFILE = "python-restricted";

export function getProfile(name: string): Readonly<Profile> | undefined {
  return Object.hasOwn(PROFILES, name) ? PROFILES[name] : undefined;
}

export function listProfiles(): Readonly<Profile>[] {
  return Object.values(PROFILES);
}
