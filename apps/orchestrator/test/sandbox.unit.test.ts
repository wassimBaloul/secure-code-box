import assert from "node:assert/strict";
import { test } from "node:test";
import { getProfile } from "@securecodebox/shared";
import { buildArgs, findBlockedAncestor, parseLog } from "../src/sandbox-engine";

const profile = getProfile("python-restricted")!;
const paths = { sourceDir: "/w/id", logFile: "/w/id.log" };
const options = { nsjailPath: "nsjail", workRoot: "/w", seccompPolicy: "/p", cgroups: true };

test("limits come from the profile and the network is not enabled", () => {
  const args = buildArgs(profile, options, paths, ["-R", "/usr"]);
  const at = (flag: string) => args[args.indexOf(flag) + 1];
  assert.equal(at("--cgroup_mem_max"), String(128 * 1024 * 1024));
  assert.equal(at("--cgroup_pids_max"), "32");
  assert.equal(at("--time_limit"), "5");
  assert.equal(at("--user"), "65534");
  assert.equal(args.includes("--disable_clone_newnet"), false);
  assert.equal(args.at(-1), "/work/main.py");
});

test("cgroup flags are absent only when explicitly disabled", () => {
  assert.equal(buildArgs(profile, { ...options, cgroups: false }, paths, []).includes("--use_cgroupv2"), false);
});

test("nsjail log parsing", () => {
  assert.deepEqual(parseLog("pid=5 ([STANDALONE MODE]) exited with status: 3"), {
    exitCode: 3,
    signal: null,
    limitReached: false,
  });
  assert.equal(parseLog("pid=5 terminated with signal: SIGSYS (31)").signal, "SIGSYS");
  assert.equal(parseLog("run time >= time limit (5 >= 5) killing it").limitReached, true);
});

test("a work directory under a private folder is refused", () => {
  const modes: Record<string, { uid: number; mode: number }> = {
    "/": { uid: 0, mode: 0o755 },
    "/home": { uid: 0, mode: 0o755 },
    "/home/wassim": { uid: 1000, mode: 0o750 },
    "/var": { uid: 0, mode: 0o755 },
    "/var/tmp": { uid: 0, mode: 0o1777 },
  };
  const stat = (p: string) => modes[p];
  assert.equal(findBlockedAncestor("/home/wassim/app/data/work", stat), "/home/wassim");
  assert.equal(findBlockedAncestor("/var/tmp/securecodebox", stat), undefined);
});

import { parseUsage } from "../src/sandbox-engine";

test("GNU time report parsing", () => {
  assert.deepEqual(parseUsage("Command exited with non-zero status 1\n0.02 0.01 9120\n"), {
    cpuMs: 30,
    peakMemoryKb: 9120,
  });
  assert.equal(parseUsage(""), undefined);
  assert.equal(parseUsage("garbage"), undefined);
});

test("with a guest image, the jail root is that image and Python comes from it", () => {
  const args = buildArgs(profile, { ...options, chrootDir: "/var/lib/securecodebox/rootfs" }, paths, ["-R", "/usr"]);
  assert.equal(args[args.indexOf("--chroot") + 1], "/var/lib/securecodebox/rootfs");
  assert.equal(args.includes("/usr"), false);
  assert.equal(args.at(-4), "/usr/local/bin/python3");
});
