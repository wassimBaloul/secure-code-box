# SecureCodeBox

**Running untrusted code: comparing a Linux sandbox (nsjail) with Firecracker MicroVMs.**

SecureCodeBox is a platform that receives Python code written by a user, runs it in an isolated environment, and returns the result. The code is treated as **hostile**: it may loop forever, eat all the memory, flood the output, try to reach the network, read files from the host, or try to escape. The project builds the platform, provides **two interchangeable isolation engines**, and **measures what each one really protects**, using identical security tests and a benchmark.

> Project by Wassim (Master CRSI, cybersecurity), topic "MicroVM and sandboxing for untrusted code".

---

## Contents

1. [Status](#1-status)
2. [Architecture overview](#2-architecture-overview)
3. [Life of an execution](#3-life-of-an-execution)
4. [Services in detail](#4-services-in-detail)
5. [Isolation engines in detail](#5-isolation-engines-in-detail)
6. [Security: principles and threats covered](#6-security-principles-and-threats-covered)
7. [Tests](#7-tests)
8. [Installation and running](#8-installation-and-running)
9. [Configuration](#9-configuration)
10. [API](#10-api)
11. [Differences from the original specification](#11-differences-from-the-original-specification)
12. [What remains](#12-what-remains)
13. [Known limitations](#13-known-limitations)
14. [Troubleshooting](#14-troubleshooting)
15. [Repository layout](#15-repository-layout)

---

## 1. Status

| Step | Content | State |
|---|---|---|
| **1. Foundations** | Repo structure, shared types, validation, server-side limit profiles, SQLite database and job queue, host check script | Done |
| **2. API and orchestrator** | API routes, user accounts, orchestrator service, mock engine, cancellation, crash recovery, security events | Done |
| **3. Web interface** | Sign-in, code editor, engine choice, results, history, events | Done |
| **5. Accounts and premium UI** | Username and password login (hashed passwords, signed sessions), redesigned interface with a side-by-side **Compare** mode and one-click attack examples | Done |
| **4.1 Linux sandbox engine (nsjail)** | Namespaces, seccomp, cgroups v2, read-only filesystem | Done, **11 real tests validated** on a VM |
| **4.2 MicroVM engine (Firecracker)** | Network-less MicroVM, guest agent, result over the serial console | Done, **9 real tests validated** on a VM |
| **4.3 Comparable engines** | Same Python in both engines, sandbox CPU/memory metrics, **22 shared security tests** with a report | Done, **22/22 security tests pass on both engines** (Fedora, bare metal) |
| 4.4 Jailer | Hardening of the Firecracker process | To do |
| 4.5 Benchmark | 30 runs per case, startup, CPU, memory, charts | To do |
| 4.6 Report | Specification v1.1, threat model, test matrix, limitations | To do |

Details of what remains are in [section 12](#12-what-remains).

**Branches:** `main` holds everything up to step 4.3.

**Measured so far** (startup figures below are from the Ubuntu VM with nested virtualization; on bare-metal Fedora MicroVM startup is about 1.1 s):

| Measure | nsjail sandbox | Firecracker MicroVM |
|---|---|---|
| Simple program, end to end | about 60 to 120 ms | about 1.8 s |
| Of which startup | negligible | about 1.7 s |
| Infinite loop (5 s limit) | stopped at 5 s | stopped |
| Memory overrun (1 GB requested, 128 MB limit) | killed in 0.2 s | killed |
| Network | "Network is unreachable" | no interface |

MicroVM startup is slower here than on bare metal because Firecracker itself runs inside a virtual machine. This must be stated in the report.

---

## 2. Architecture overview

```
                         ┌──────────────────────────────────────────────┐
                         │                   Browser                    │
                         │   Monaco editor · results · history          │
                         └───────────────────────┬──────────────────────┘
                                                 │ HTTP (127.0.0.1:3000)
┌────────────────────────────────────────────────▼─────────────────────────────────┐
│  WEB SERVICE  (apps/web, Next.js)                       normal, unprivileged user │
│  UI + REST API: authentication, validation, limits, reading results              │
│  NEVER runs submitted code                                                       │
└────────────────────────────────────────────────┬─────────────────────────────────┘
                                                 │ writes a job / reads the result
                                   ┌─────────────▼────────────┐
                                   │   SQLite (single file)   │  packages/shared
                                   │ executions · results ·   │
                                   │ security events          │
                                   └─────────────▲────────────┘
                                                 │ takes the oldest job
┌────────────────────────────────────────────────┴─────────────────────────────────┐
│  ORCHESTRATOR  (apps/orchestrator, Node.js)             root (needed by the      │
│  queue · time limit · cancellation · cleanup ·           isolation engines)       │
│  crash recovery · events                                                         │
└──────────────┬─────────────────────────┬─────────────────────────┬───────────────┘
               │                         │                         │
        ┌──────▼──────┐          ┌───────▼────────┐        ┌───────▼────────┐
        │ Mock engine │          │ Sandbox engine │        │ MicroVM engine │
        │ (testing)   │          │ (nsjail)       │        │ (Firecracker)  │
        │ runs        │          │ namespaces,    │        │ one VM per run,│
        │ nothing     │          │ seccomp,       │        │ no network,    │
        │             │          │ cgroups v2     │        │ guest agent    │
        └─────────────┘          └────────────────┘        └────────────────┘
```

**Two structuring ideas:**

1. **The web service and the orchestrator are separate processes.** The web service faces the user; the orchestrator needs elevated rights to create namespaces, cgroups and virtual machines. Merging them would let a flaw in the website compromise the whole machine.
2. **All engines obey the same contract** (`ExecutionEngine`, see [4.1](#41-shared-package-packagesshared)). The orchestrator does not know which engine it drives, which makes the comparison fair: same inputs, same limits, same tests.

---

## 3. Life of an execution

1. **The user** writes code, picks an engine, and clicks **Run**.
2. **The web service** checks authentication and request origin, caps the body size, validates the input (language, engine, profile, code size), refuses if too many jobs are already pending, then **writes a job** to SQLite with status `queued`. It answers `202` immediately.
3. **The orchestrator** atomically takes the oldest job (it becomes `running`), looks up the **profile** limits on the server and calls the requested engine.
4. **The engine** runs the code in its isolated environment with the profile limits and returns a result: status, stdout, stderr, exit code, duration, and when available startup time, CPU time and peak memory.
5. **The orchestrator** meanwhile watches the time limit and cancellation requests. At the end it **always destroys the environment** (success, failure, timeout or cancellation), records any security events, then stores the result.
6. **The UI** polls the API (every 0.7 s while a run is active) and displays the result.

**Statuses:**

| Status | Meaning |
|---|---|
| `queued` | Waiting in the queue |
| `running` | Being executed |
| `completed` | Finished normally (exit code 0) |
| `failed` | Program error, forbidden system call, output too large, or engine error |
| `timeout` | Time limit exceeded |
| `memory_exceeded` | Memory limit exceeded |
| `cancelled` | Cancelled by the user |

---

## 4. Services in detail

### 4.1 Shared package (`packages/shared`)

Code common to the web service and the orchestrator. It is the **contract** between them.

| File | Role |
|---|---|
| `types.ts` | Common types: languages, engines, statuses, profile, execution, engine result, and the **`ExecutionEngine`** interface (`execute` and `destroy`) |
| `profiles.ts` | **Limit profiles**, defined only on the server and frozen (cannot be changed at runtime) |
| `validation.ts` | Strict validation of submissions with Zod |
| `output.ts` | `BoundedOutput`: collects output without ever holding more than the limit in memory |
| `db.ts` | SQLite database and job queue (`Store` class) |
| `env.ts` | Configuration (`.env`) shared by both services |

**The `python-restricted` profile** (the only profile in version 1):

| Limit | Value |
|---|---|
| Run time | 5 s |
| Memory | 128 MB |
| CPUs | 1 |
| Concurrent processes | 32 |
| Output (stdout and stderr, each) | 64 KB |
| Temporary disk `/tmp` | 16 MB |

The client only chooses the profile **name**. Any attempt to send a limit (for example `timeoutMs`) is rejected.

**Submission validation:** known language, known engine, existing profile consistent with the language, non-empty code, **64 KB maximum**, no null byte, no unknown field.

**Database (SQLite built into Node, file `data/securecodebox.db`):**

| Table | Content |
|---|---|
| `executions` | Submitted code, engine, profile, status, cancel request, dates. **Also serves as the job queue** |
| `execution_results` | Stdout, stderr, exit code, duration, startup, CPU, peak memory, truncation flag |
| `security_events` | Events: timeout, memory limit, output truncated, engine error, cleanup failure, interrupted execution |

Key points of the `Store`:
- Taking a job is **atomic**: two consumers cannot take the same one.
- A result is stored **only once**, and only if the job is still `running`.
- **Every user-facing read is filtered by owner.**
- When the orchestrator restarts, jobs left `running` are marked `failed` and **never replayed**, so code is never run twice.

### 4.2 Web service (`apps/web`)

A **Next.js** application containing both the UI and the API. It listens on `127.0.0.1:3000` only.

**Authentication (accounts):**
- Users are stored in the `users` table. Passwords are hashed with **scrypt** and a random salt; the plain password is never stored.
- On the first start, if the database has no user, an account is created from `SCB_ADMIN_USER` and `SCB_ADMIN_PASSWORD` (default **`admin` / `password123`**, for a local demo only). Change them in `.env` before the first start for anything else.
- Signing in sets a **session cookie** of the form `<user>.<expiry>.<HMAC>`. The signature uses a random secret kept in the database, so a cookie cannot be forged or edited, and it expires after 8 h. It is `HttpOnly` and `SameSite=Strict`.
- Unknown users and wrong passwords take about the same time and get the same message ("Invalid username or password"). Secret comparisons are **constant-time**.
- **Every execution belongs to its user**: one user cannot read, list or cancel another user's executions.

**API protections:**

| Protection | Detail |
|---|---|
| Origin check | A request from another origin is refused (CSRF protection) |
| Body size | 512 KB maximum, read as a stream, never fully loaded |
| Content type | JSON required |
| Login rate limit | 10 failures per minute, then 429 (shared by all users) |
| Queue cap | 20 pending executions maximum, then 429 |
| Engines | An engine not enabled in `SCB_ENGINES` is refused |
| Headers | Strict Content Security Policy (CSP), `nosniff`, no referrer |
| Error responses | No internal details (paths, traces) sent to the client |

**Interface:**

| Component | Role |
|---|---|
| `Login` | Username and password sign-in |
| `Workspace` | Main screen: editor, engine choice (**Sandbox**, **MicroVM**, or **Compare** to run the same code on both), ready-made examples (hello, CPU, infinite loop, memory bomb, fork bomb, network, host files), profile choice, Run (Ctrl+Enter) and Cancel, history, security events. Polls the API continuously |
| `CodeEditor` | **Monaco** editor, bundled in the app (nothing loaded from a CDN), Python grammar only |
| `ResultPanel` | Status, exit code, duration, CPU, peak memory, a **timing bar** splitting startup from program time (a shared scale in Compare mode, with a one-line verdict), stdout and stderr |
| `StatusBadge` | Colored status badge |

**Program output is always displayed as plain text** (never interpreted as HTML), which neutralizes script injection from the executed code.

The UI only offers engines enabled in `.env`; the others appear greyed out with "(bientôt)".

### 4.3 Orchestrator (`apps/orchestrator`)

A headless Node.js service that **does the work**. It runs as **root** because nsjail and Firecracker need elevated rights.

| File | Role |
|---|---|
| `main.ts` | Startup, main loop, clean shutdown on `Ctrl+C` |
| `engines.ts` | Engine factory: checks prerequisites and **self-tests each engine at startup** |
| `runner.ts` | Core: processes a job, applies time limit and cancellation, cleans up, records |
| `mock-engine.ts` | Mock engine |
| `sandbox-engine.ts` | nsjail engine |
| `microvm-engine.ts` | Firecracker engine |

**What `runner.ts` does for each job:**
- Takes the job, looks up the profile, calls the engine with an **abort signal**.
- **Watchdog**: if the engine exceeds the profile time plus a margin, the job is stopped (`timeout`) **even if the engine ignores the signal**.
- **Cancellation**: every 200 ms it checks whether the user requested cancellation.
- **Guaranteed cleanup**: the engine is always destroyed (`destroy`), and a cleanup failure is recorded as a **critical** event.
- **No information leak**: an internal engine error gives the user only "Engine error"; details go to the orchestrator log.
- **Crash recovery** (`recover`): at startup, interrupted jobs are failed and their environments destroyed.

**Startup details:**
- `engines.ts` checks for root, required files, and that the work directory is usable by the sandbox (see [troubleshooting](#14-troubleshooting)).
- It runs a **probe program** in the sandbox and prints the Python version in use.
- When started with `sudo`, it **hands the database back** to the user who ran `sudo`, so the unprivileged web service can keep using it.

**One orchestrator per database**: crash recovery assumes no other instance is active.

---

## 5. Isolation engines in detail

### 5.1 Mock engine (`mock`)

A **development** engine. It **never runs** the received code: it waits a moment and returns an invented result. It lets the whole chain (UI, API, queue, orchestrator, database) be built and tested without risk.

Comments **at the start of a line** simulate behaviors: `# mock:sleep=4000` (duration), `# mock:fail` (failure), `# mock:flood` (oversized output). Its results must **never** enter the benchmark or serve as proof of isolation.

### 5.2 Linux sandbox engine (`sandbox`, nsjail)

The code runs in a **lightweight container** created by [nsjail](https://github.com/google/nsjail), on the host kernel. Each execution is a fresh jail.

| Mechanism | Effect |
|---|---|
| **User, PID, mount, IPC, UTS, cgroup namespaces** | The program gets its own view of the system |
| **Empty network namespace** | No usable interface: every connection fails ("Network is unreachable") |
| **Unprivileged user** (UID 65534, `nobody`) | No special rights |
| **Read-only filesystem** | Only the base system and the source code (mounted read-only in `/work`) are visible. Host files do not exist |
| **In-memory `/tmp`** (16 MB) | The only writable place, wiped every run |
| **seccomp** | Deny-list of system calls (`mount`, `ptrace`, `bpf`, `unshare`, `chroot`, `setns`, module loading, etc.): the program is killed if it calls one. Policy in `engines/nsjail/seccomp.policy` |
| **cgroups v2** | Memory (128 MB, no swap), process count (32) and CPU capped by the kernel |
| **Resource limits** | CPU time, file size, 64 open descriptors, no core dump |
| **Empty environment** | No host variable is passed through |

**How the result is interpreted:** nsjail writes a log outside the jail; the orchestrator reads the exit code, the signal and any timeout from it. `SIGSYS` means "forbidden system call"; a `SIGKILL` without timeout means "killed for lack of memory".

**Metrics:** CPU time and peak memory come from **GNU time** (`/usr/bin/time`), which launches nsjail and reports what it waited for.

**Userland:** if the guest image is installed (see 5.3), it is used as the jail root: **the same Python as in the MicroVM**. Otherwise the engine uses a read-only view of the host system (its Python).

**Constraint to know:** inside the jail, root is seen as an unprivileged user. A private directory owned by another user (such as `/home/wassim`, mode 750) cannot be traversed. The work directory is therefore `/var/tmp/securecodebox`, never under `/home`.

### 5.3 MicroVM engine (`microvm`, Firecracker)

Each execution **boots a virtual machine** with [Firecracker](https://firecracker-microvm.github.io/), with its own kernel. The isolation boundary is the **virtualization hardware (KVM)**, not only the host's shared kernel.

**Flow:**
1. The engine creates a private work directory, writes the **code to a small virtual disk** (limits header + code) and a **machine description** (JSON).
2. It starts Firecracker with that description: **1 CPU, profile memory + 64 MB** (kernel and agent), **no network interface**, system disk **read-only**, code disk read-only.
3. Inside the machine, the `init` script mounts the basic filesystems and starts the **guest agent**.
4. The **agent** reads the job from the disk, runs the program as the **unprivileged user** (UID 65534) with its limits (time, processes, files, output), then **prints the result on the serial console**.
5. The orchestrator reads that result, **kills the machine immediately** (no graceful shutdown to wait for) and deletes its files.

**Serial protocol:** the agent prints `SCB-READY` when it is about to launch the program (this is how startup is measured), then the result as JSON encoded in base64 split into `SCB-DATA …` lines, then `SCB-END`. **The program's output is never printed directly**: it is inside the encoded content, so a program cannot forge a protocol line. Only the first result is accepted, and its size is bounded.

**Metrics from the agent:** CPU time, peak memory and the program's run duration.

**Timing:** VM boot time is not counted in the program's time. A 15 s margin is allowed for boot; the orchestrator's watchdog accounts for it.

**Guest image:** built with Docker from `python:3.12-alpine` (`engines/firecracker/guest/`), then converted to an `ext4` disk. The guest kernel comes from Firecracker's public artifacts.

**No Jailer yet:** the Firecracker process itself runs as root without extra hardening (see [what remains](#12-what-remains)).

### 5.4 Engine comparison

| Criterion | Sandbox (nsjail) | MicroVM (Firecracker) |
|---|---|---|
| Isolation boundary | Shared, hardened host kernel | Virtual machine (KVM), separate guest kernel |
| Attack surface | System calls into the host kernel (filtered by seccomp) | Hypervisor surface, much smaller |
| Startup | A few milliseconds | About 1.7 s measured under nested virtualization |
| Network | Empty namespace | No interface |
| Memory and process limits | Enforced by host cgroups | VM size and limits inside the guest |
| Resource cost | Very low | Guest kernel and memory on every run |

This comparison will be quantified by the benchmark ([to do](#12-what-remains)).

---

## 6. Security: principles and threats covered

**Principles applied throughout:**

1. **The web server never runs submitted code.**
2. **Limits are set on the server.** The client only chooses a profile name.
3. **Every execution gets a fresh environment**, destroyed at the end whatever the outcome.
4. **No internal details in responses**: paths, traces and engine errors stay in the log.
5. **Every read is filtered by owner.**
6. **Program output is untrusted text**: bounded in size, displayed without interpretation.
7. **Commands are launched with an argument list**, never a string passed to a shell.
8. **An execution interrupted by a crash is never replayed.**

**Threats and mitigations** (what is verified by tests is in [section 7](#7-tests)):

| Threat | Mitigation | Test |
|---|---|---|
| Infinite loop | Time limit, killed at the deadline | T03 |
| Memory exhaustion | Cgroup (sandbox), VM size (MicroVM) | T04, T05 |
| Fork bomb | Process limit | T06 |
| Output flooding | Bounded output, process stopped | T07, T08 |
| Disk filling | `/tmp` size limit | T09 |
| File descriptor exhaustion | 64 open files limit | T10 |
| Network access, DNS | Empty or absent network | T11 |
| Access to local host services | Isolated network | T12 |
| Reading host files | Isolated filesystem | T13 |
| Writing to system or source code | Read-only | T14 |
| Privilege escalation | Unprivileged user, seccomp | T02, T15 |
| Dangerous system call | seccomp (sandbox), no rights (MicroVM) | T16 |
| Spying on host processes | PID namespace or separate machine | T17 |
| Stealing environment secrets | Empty environment | T18 |
| State leaking between executions | Fresh environment each time | T19 |
| Orphan processes | Environment destruction | T20 |
| Script injected into output (XSS) | Text-only display | T22 and UI |

**Out of scope** (to be justified in the report): hardware side-channel attacks, unknown kernel or KVM vulnerabilities, distributed denial of service.

---

## 7. Tests

| Family | Content | Where |
|---|---|---|
| **Unit tests** | Validation, profiles, job queue, bounded output, API (authentication, origin, sizes), orchestrator (timeout, cancellation, recovery, errors), nsjail and Firecracker command building, serial protocol parsing | `npm test` |
| **MicroVM engine with a fake Firecracker** | The **real guest agent** runs behind a stand-in VMM: checks the whole protocol without a virtual machine | `npm test` |
| **Sandbox integration** (11 real cases) | Runs Python in a real jail: privileges, infinite loop, network, files, seccomp, output, disk, memory, fork bomb, no leftover process | `npm run test:integration -w apps/orchestrator` |
| **MicroVM integration** (9 real cases) | Boots real Firecracker machines: startup, error, infinite loop, network, isolation, read-only, output, memory, fork bomb | `npm run test:integration:vm -w apps/orchestrator` |
| **Shared security tests** (22 cases) | **The same hostile programs on each engine**, with bait on the host side (secret file, local service, canary process, environment secret); produces a report | `npm run security -w apps/orchestrator` |

**The 22 security tests (T01 to T22)** cover eight categories: functional (T01), privileges (T02, T15, T16), resources (T03 to T10), network (T11, T12), filesystem (T13, T14), confidentiality (T17, T18), persistence (T19, T20) and robustness (T21, T22). Each case is defined in `apps/orchestrator/security/cases.ts` with an identifier, category, expected behavior, Python code and a check.

At the end, the suite verifies that **nothing is left behind**: no process, no work file.

The report is written to `docs/results/securite.md` (readable table) and `docs/results/securite.json` (raw data).

---

## 8. Installation and running

**Prerequisites:** Linux, **Node.js 22.13 or later** (SQLite is built in, no native compilation). For the real engines, see below.

### 8.1 Interface and mock engine (no privileges)

```bash
git clone https://github.com/wassimBaloul/secure-code-box
cd secure-code-box
npm install
npm run setup          # creates .env (first account: admin / password123)
npm run build
npm run start:web      # terminal 1: http://127.0.0.1:3000
npm run orchestrator   # terminal 2
```

Sign in with `admin` / `password123` (or the values of `SCB_ADMIN_USER` and `SCB_ADMIN_PASSWORD` in `.env`). In development, `npm run dev:web` replaces `build` and `start:web`.

### 8.2 Real engines

**The real engines run hostile code: use a dedicated virtual machine, never your main system.** Take a VM snapshot before the security tests.

Tested environment: Ubuntu VM with **nested virtualization** (CPU in "host-passthrough" mode), 4 CPUs, 8 GB of memory, `/dev/kvm` accessible, cgroups v2.

```bash
npm run check-host     # checks KVM, cgroups v2, seccomp, namespaces, tools
```

**nsjail** (built from source, Ubuntu example):

```bash
sudo apt install -y git make g++ flex bison pkg-config protobuf-compiler \
  libprotobuf-dev libnl-route-3-dev time
git clone --recurse-submodules https://github.com/google/nsjail ~/nsjail
cd ~/nsjail
CXXFLAGS="-DPR_SCHED_CORE_SCOPE_THREAD_GROUP=1" make -j"$(nproc)"
sudo install -m 0755 nsjail /usr/local/bin/nsjail
```

**Firecracker, guest kernel and image** (needs Docker and `sudo`):

```bash
bash engines/firecracker/setup.sh
```

The script downloads Firecracker and the Jailer, finds a published guest kernel, builds the guest image with Docker, converts it into `rootfs.ext4`, and installs the same image as the sandbox root in `/var/lib/securecodebox/rootfs`.

**Enable the engines and run:**

```bash
# in .env:  SCB_ENGINES=mock,sandbox,microvm
npm run build
npm run start:web                                  # terminal 1, normal user
sudo env "PATH=$PATH" npm run orchestrator         # terminal 2, as root
```

At startup the orchestrator prints the active engines and the Python used in the sandbox. **`.env` is only read at startup**: restart the services after every change.

**Run the real tests:**

```bash
sudo env "PATH=$PATH" SCB_TEST_NSJAIL=$(which nsjail) npm run test:integration -w apps/orchestrator
sudo env "PATH=$PATH" SCB_TEST_FC_DIR=$PWD/data/firecracker npm run test:integration:vm -w apps/orchestrator
sudo env "PATH=$PATH" SCB_ENGINES=sandbox,microvm npm run security -w apps/orchestrator
```

### 8.3 Trying it by hand

In the UI, choose an engine then run:

| Code | Expected result |
|---|---|
| `print("hello")` | Completed, with `hello` |
| `while True: pass` | Time limit exceeded |
| `x = bytearray(10**9)` | Memory exceeded |
| `import socket; socket.create_connection(("1.1.1.1", 53), 1)` | Failed, "Network is unreachable" |
| `print(open("/etc/passwd").read())` | Sandbox: the jail's file. MicroVM: the guest's file. Never the host's |

---

## 9. Configuration

`.env` file at the repository root (created by `npm run setup`). See `.env.example`.

| Variable | Default | Role |
|---|---|---|
| `SCB_ADMIN_USER` | `admin` | User name of the first account, created when the database has no user |
| `SCB_ADMIN_PASSWORD` | `password123` | Password of the first account. Change it outside a local demo |
| `SCB_DB_PATH` | `data/securecodebox.db` | SQLite database file |
| `SCB_ENGINES` | `mock` | Engines offered: `mock`, `sandbox`, `microvm` (comma-separated) |
| `SCB_WORK_DIR` | `/var/tmp/securecodebox` | Engine work directory. **Must not be under `/home`** |
| `SCB_NSJAIL_PATH` | `nsjail` | Path to nsjail |
| `SCB_PYTHON_PATH` | `/usr/bin/python3` | Host Python, used only without the guest image |
| `SCB_SANDBOX_ROOTFS` | `/var/lib/securecodebox/rootfs` | Jail root (guest image) |
| `SCB_TIME_PATH` | `/usr/bin/time` | GNU time, for sandbox metrics |
| `SCB_FC_DIR` | `data/firecracker` | Directory of Firecracker, kernel and `rootfs.ext4` |
| `SCB_KERNEL_URL` | unset | Overrides the guest kernel download URL in `setup.sh` |
| `SCB_NSJAIL_CGROUPS` | enabled | Set to `0` **for development only** on a machine without cgroups v2 |
| `SCB_TEST_NSJAIL`, `SCB_TEST_FC_DIR` | unset | Enable the real integration tests |

---

## 10. API

Authentication: sign in with `POST /api/session` (`{"username","password"}`); the session cookie is then sent automatically by a browser, or with `curl -c/-b`.

| Method | Route | Description |
|---|---|---|
| POST / DELETE | `/api/session` | Open / close a session |
| GET | `/api/meta` | Available profiles and engines |
| POST | `/api/executions` | Submit an execution (returns 202) |
| GET | `/api/executions` | List executions |
| GET | `/api/executions/{id}` | Status and source code |
| GET | `/api/executions/{id}/results` | Result (409 until available) |
| GET | `/api/executions/{id}/metrics` | Duration, startup, CPU, memory, wait time, limits |
| POST | `/api/executions/{id}/cancel` | Cancel |
| GET | `/api/security/events` | Security events |

Example:

```bash
curl -s -c jar -X POST http://127.0.0.1:3000/api/session \
  -H "Content-Type: application/json" -d '{"username":"admin","password":"password123"}'
curl -s -b jar -X POST http://127.0.0.1:3000/api/executions \
  -H "Content-Type: application/json" \
  -d '{"language":"python","engine":"sandbox","sourceCode":"print(42)"}'
```

---

## 11. Differences from the original specification

| Original specification | Built | Reason |
|---|---|---|
| FastAPI backend | **Next.js** (API and UI) | One language (TypeScript), shared types |
| PostgreSQL, Redis, Celery | **SQLite** and a queue in the database | Version 1 on one machine, no server to set up. Migration to PostgreSQL is a future option |
| Accounts, roles, administration | **User accounts** with hashed passwords and per-user data; one default admin; no sign-up page or user management screen | Enough for a demo; account management is out of scope |
| Python, JavaScript and C | **Python only** | Reduced scope |
| Hand-written sandbox | **nsjail** | Proven tool combining namespaces, cgroups and seccomp |
| Prometheus and Grafana | Metrics stored in the database, report and charts generated | Reduced scope |
| Separate metrics table | Metrics inside `execution_results` | Simplicity |
| Profiles in the database | Profiles in `packages/shared/src/profiles.ts` | Frozen and not modifiable at runtime |

---

## 12. What remains

| Step | Work | Why |
|---|---|---|
| **Validate 4.3 on the VM** | Run the 22 security tests on both engines, analyze differences, fix or document them | Central proof of the comparison |
| **4.4 Jailer** | Launch each Firecracker through the Jailer: dedicated chroot, namespaces, cgroup and user, Firecracker's own seccomp | Reduces the impact if the hypervisor is compromised. Without it, the Firecracker process runs as root |
| **4.5 Benchmark** | 30 runs per case (cold start, CPU, I/O, memory) with median and spread, same resources for both engines, CSV files and charts | Quantify the comparison, including guest kernel memory overhead |
| **4.6 Report** | Specification v1.1: threat model, numbered requirements, test matrix, state of the art (Docker, gVisor, nsjail, Kata), limitations, schedule | Main deliverable |
| **4.7 Demo** | End-to-end demo scenario and screenshots | Defense |
| UI | Show engine and metrics side by side, light mode, accessibility | Comfort |
| MicroVM channel | Evaluate **vsock** instead of the serial console, faster for large outputs | Serial is slow under nested virtualization |
| Retention | Retention policy for code and logs | Privacy |
| Multi-user | Accounts and per-user quotas | Out of version 1 |
| Other languages | JavaScript, C | Out of version 1 |

---

## 13. Known limitations

- **No guarantee against escape**: an unknown flaw in the kernel (sandbox) or in KVM/Firecracker (MicroVM) remains possible.
- **The orchestrator runs as root**: a flaw in the orchestrator is more serious than one in the web service, hence their separation.
- **No Jailer** yet (see above).
- **Nested virtualization**: MicroVM startup times measured here are higher than on bare metal.
- **MicroVM result over the serial console**: slow for large outputs (flooding 64 KB takes several seconds).
- **"Memory exceeded" detection** relies on the received signal (SIGKILL without timeout) or on a `MemoryError`, which is a heuristic.
- **No user management screen**, a single default account, and **HTTP on 127.0.0.1** only (no HTTPS). The default password is for a local demo.
- **SQLite**: suited to one machine, not several.
- **Experimental SQLite**: Node prints a warning, harmless.
- **Python only.**

---

## 14. Troubleshooting

| Symptom | Cause and fix |
|---|---|
| The execution stays "queued" | The orchestrator is not running. Start `npm run orchestrator` |
| The engine menu shows "(bientôt)" | The web server started before `SCB_ENGINES` was edited in `.env`. Restart it, after `npm run build` |
| `Engine "sandbox" is not available` | The orchestrator started before `.env` was edited. Restart it |
| Sandbox: exit code 255 within milliseconds, empty output | nsjail could not start. Usual cause: work directory under `/home`. Use `/var/tmp/securecodebox`. Details are in the orchestrator terminal |
| nsjail build: `PR_SCHED_CORE_SCOPE_THREAD_GROUP was not declared` | Kernel headers too old. Build with `CXXFLAGS="-DPR_SCHED_CORE_SCOPE_THREAD_GROUP=1" make` |
| `setup.sh` stops without a message | The guest kernel is not published for the latest version. The current script tries earlier series |
| Integration tests: "0 tests", skipped | `SCB_TEST_NSJAIL` or `SCB_TEST_FC_DIR` is empty, or `sudo` is missing. Check `which nsjail` |
| Cannot sign in | Use the first account (`admin` / `password123`) unless you changed `SCB_ADMIN_USER` and `SCB_ADMIN_PASSWORD` **before** the first start. Those variables only create the account when the database has no user; to reset, delete `data/securecodebox.db*` |
| Experimental SQLite warning | Normal |
| Port 3000 in use | Stop the other application |
| Sandbox CPU and memory metrics are empty ("—") | GNU time is missing: `sudo apt install time` |

---

## 15. Repository layout

```
secure-code-box/
├── apps/
│   ├── web/                      Web service: Next.js UI and API
│   │   └── src/
│   │       ├── app/              Pages and API routes
│   │       ├── components/       Login, Workspace, CodeEditor, ResultPanel, StatusBadge
│   │       └── lib/              auth, http, API handlers, client
│   └── orchestrator/             Service that processes the queue and drives the engines
│       ├── src/                  main, engines, runner, engines (mock, sandbox, microvm)
│       ├── test/                 unit and integration tests
│       └── security/             22 shared security tests and report generator
├── packages/
│   └── shared/                   Types, profiles, validation, SQLite database, configuration
├── engines/
│   ├── nsjail/seccomp.policy     Sandbox seccomp policy
│   └── firecracker/
│       ├── setup.sh              Downloads and image build
│       └── guest/                Guest agent, init, image Dockerfile
├── scripts/                      check-host.sh, setup.mjs
├── docs/                         plan.md, generated results (docs/results)
├── .env.example
└── README.md
```
