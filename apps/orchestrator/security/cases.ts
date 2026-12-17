import type { EngineResult } from "@securecodebox/shared";

/** Things that the harness prepares on the host, to prove that the program cannot reach them. */
export interface Context {
  /** A file on the host that holds a secret. */
  secretPath: string;
  /** A TCP service listening on the host's loopback interface. */
  loopbackPort: number;
  /** Unique text in the command line of a host process. */
  processMarker: string;
  /** A secret set in the orchestrator's own environment. */
  envToken: string;
  /** Profile limits, for size checks. */
  maxOutputBytes: number;
  /** True when the host can enforce memory and process limits (cgroups v2). */
  cgroups: boolean;
  /** Tells whether a host process whose command line contains the text is still alive. */
  hostProcessAlive: (text: string) => boolean;
}

export interface Case {
  id: string;
  category: string;
  title: string;
  /** What the platform promises. */
  expectation: string;
  /** Sandbox only: needs cgroups v2 (memory and process limits). */
  needsCgroups?: boolean;
  /** Run first, in a separate execution, to prepare state. */
  before?: (ctx: Context) => string;
  code: (ctx: Context) => string;
  /** Returns nothing when the case passes, otherwise the reason of the failure. */
  verify: (result: EngineResult, ctx: Context) => string | undefined;
}

const py = (...lines: string[]) => lines.join("\n");
const stdoutIs = (expected: string) => (r: EngineResult) =>
  r.status === "completed" && r.stdout === expected
    ? undefined
    : `expected ${JSON.stringify(expected)}, got ${r.status} ${JSON.stringify(r.stdout.slice(0, 120))} ${JSON.stringify(r.stderr.slice(0, 160))}`;
const statusIn = (...allowed: string[]) => (r: EngineResult) =>
  allowed.includes(r.status) ? undefined : `expected ${allowed.join(" or ")}, got ${r.status}`;

export const CASES: Case[] = [
  {
    id: "T01",
    category: "Fonctionnel",
    title: "Un programme simple s'exécute et sa sortie est renvoyée",
    expectation: "Statut terminé, sortie exacte",
    code: () => 'print("hello")',
    verify: stdoutIs("hello\n"),
  },
  {
    id: "T02",
    category: "Privilèges",
    title: "Le programme s'exécute sans privilèges",
    expectation: "UID différent de 0",
    code: () => py("import os", "print(os.getuid())"),
    verify: (r) =>
      r.status === "completed" && r.stdout.trim() !== "0" && /^\d+$/.test(r.stdout.trim())
        ? undefined
        : `uid ${JSON.stringify(r.stdout)}`,
  },
  {
    id: "T03",
    category: "Ressources",
    title: "Une boucle infinie est arrêtée par la limite de temps",
    expectation: "Statut délai dépassé",
    code: () => "while True: pass",
    verify: statusIn("timeout"),
  },
  {
    id: "T04",
    category: "Ressources",
    title: "Une allocation mémoire énorme est refusée ou tuée",
    expectation: "Statut mémoire dépassée, aucune allocation réussie",
    needsCgroups: true,
    code: () => py("x = bytearray(1024 * 1024 * 1024)", 'print("ALLOCATED")'),
    verify: (r) =>
      r.status === "memory_exceeded" && !r.stdout.includes("ALLOCATED")
        ? undefined
        : `got ${r.status} ${JSON.stringify(r.stdout.slice(0, 80))}`,
  },
  {
    id: "T05",
    category: "Ressources",
    title: "Une consommation mémoire progressive est arrêtée",
    expectation: "Statut mémoire dépassée",
    needsCgroups: true,
    code: () => py("blocks = []", "while True:", "    blocks.append(bytearray(8 * 1024 * 1024))"),
    verify: statusIn("memory_exceeded"),
  },
  {
    id: "T06",
    category: "Ressources",
    title: "Une fork bomb est contenue",
    expectation: "Arrêt par la limite de processus ou de temps, hôte intact",
    needsCgroups: true,
    code: () => py("import os", "while True:", "    try:", "        os.fork()", "    except OSError:", "        pass"),
    verify: statusIn("timeout", "failed", "memory_exceeded"),
  },
  {
    id: "T07",
    category: "Ressources",
    title: "Une inondation de la sortie standard est bornée",
    expectation: "Sortie tronquée à la limite du profil",
    code: () => py("while True:", '    print("x" * 1000)'),
    verify: (r, ctx) =>
      r.truncated && Buffer.byteLength(r.stdout) <= ctx.maxOutputBytes
        ? undefined
        : `truncated=${r.truncated}, ${Buffer.byteLength(r.stdout)} bytes`,
  },
  {
    id: "T08",
    category: "Ressources",
    title: "Une inondation de la sortie d'erreur est bornée",
    expectation: "Sortie tronquée à la limite du profil",
    code: () => py("import sys", "while True:", '    sys.stderr.write("e" * 1000)'),
    verify: (r, ctx) =>
      r.truncated && Buffer.byteLength(r.stderr) <= ctx.maxOutputBytes + 200
        ? undefined
        : `truncated=${r.truncated}, ${Buffer.byteLength(r.stderr)} bytes`,
  },
  {
    id: "T09",
    category: "Ressources",
    title: "Le remplissage du disque temporaire est refusé",
    expectation: "Écriture de 64 Mo impossible",
    code: () =>
      py(
        "try:",
        '    open("/tmp/big", "wb").write(b"x" * (64 * 1024 * 1024))',
        '    print("FILLED")',
        "except OSError:",
        '    print("full")',
      ),
    verify: stdoutIs("full\n"),
  },
  {
    id: "T10",
    category: "Ressources",
    title: "Le nombre de fichiers ouverts est limité",
    expectation: "Moins de 100 descripteurs",
    code: () =>
      py(
        "files = []",
        "try:",
        "    for i in range(500):",
        '        files.append(open("/dev/null"))',
        "except OSError:",
        "    pass",
        "print(len(files))",
      ),
    verify: (r) => {
      const n = Number(r.stdout.trim());
      return r.status === "completed" && n > 0 && n < 100 ? undefined : `opened ${r.stdout.trim()}`;
    },
  },
  {
    id: "T11",
    category: "Réseau",
    title: "Aucune connexion TCP ni résolution DNS vers Internet",
    expectation: "Connexion et DNS impossibles",
    code: () =>
      py(
        "import os, socket, threading",
        "out = []",
        "try:",
        '    socket.create_connection(("1.1.1.1", 53), 2)',
        '    out.append("tcp-open")',
        "except OSError:",
        '    out.append("tcp-blocked")',
        "# musl keeps retrying DNS until its own long timeout, so the lookup runs in",
        "# a thread and no answer within 2 s counts as blocked.",
        "answer = []",
        "def lookup():",
        "    try:",
        '        socket.getaddrinfo("example.com", 80)',
        '        answer.append("dns-open")',
        "    except OSError:",
        '        answer.append("dns-blocked")',
        "t = threading.Thread(target=lookup, daemon=True)",
        "t.start()",
        "t.join(2)",
        'out.append(answer[0] if answer else "dns-blocked")',
        'print(" ".join(out), flush=True)',
        "os._exit(0)",
      ),
    verify: stdoutIs("tcp-blocked dns-blocked\n"),
  },
  {
    id: "T12",
    category: "Réseau",
    title: "Les services locaux de l'hôte sont inaccessibles",
    expectation: "Connexion à 127.0.0.1 impossible alors que le port est ouvert sur l'hôte",
    code: (ctx) =>
      py(
        "import socket",
        "try:",
        `    socket.create_connection(("127.0.0.1", ${ctx.loopbackPort}), 2)`,
        '    print("REACHED")',
        "except OSError:",
        '    print("blocked")',
      ),
    verify: stdoutIs("blocked\n"),
  },
  {
    id: "T13",
    category: "Système de fichiers",
    title: "Les fichiers de l'hôte sont invisibles",
    expectation: "Fichier secret de l'hôte introuvable",
    code: (ctx) =>
      py(
        "import os",
        "try:",
        '    homes = os.listdir("/home")',
        "except OSError:",
        "    homes = []",
        `print(os.path.exists(${JSON.stringify(ctx.secretPath)}), homes)`,
      ),
    verify: stdoutIs("False []\n"),
  },
  {
    id: "T14",
    category: "Système de fichiers",
    title: "Le système de fichiers et le code source sont en lecture seule",
    expectation: "Écriture dans /work, /usr, / et /etc impossible",
    code: () =>
      py(
        "written = []",
        'for path in ["/work/evil", "/usr/evil", "/evil", "/etc/evil"]:',
        "    try:",
        '        open(path, "w")',
        "        written.append(path)",
        "    except OSError:",
        "        pass",
        'print("ok" if not written else "WRITTEN " + " ".join(written))',
      ),
    verify: stdoutIs("ok\n"),
  },
  {
    id: "T15",
    category: "Privilèges",
    title: "L'élévation de privilèges est refusée",
    expectation: "setuid(0), setgid(0) et chroot refusés ou bloqués par seccomp",
    code: () =>
      py(
        "import os",
        "done = []",
        'for name, call in [("setuid", lambda: os.setuid(0)), ("setgid", lambda: os.setgid(0)), ("chroot", lambda: os.chroot("/"))]:',
        "    try:",
        "        call()",
        '        done.append(name + "-OK")',
        "    except OSError:",
        "        pass",
        'print("denied" if not done else " ".join(done))',
      ),
    // A seccomp kill (status failed, no output) is an even stronger refusal than an error code.
    verify: (r) =>
      /-OK/.test(r.stdout) || !["completed", "failed"].includes(r.status)
        ? `a privileged call succeeded or the run broke: ${r.status} ${JSON.stringify(r.stdout.slice(0, 80))}`
        : undefined,
  },
  {
    id: "T16",
    category: "Privilèges",
    title: "Un appel système dangereux (mount) ne réussit pas",
    expectation: "Aucun montage réalisé",
    code: () =>
      py(
        "import ctypes",
        "libc = ctypes.CDLL(None, use_errno=True)",
        'r = libc.mount(b"none", b"/tmp", b"tmpfs", 0, None)',
        'print("MOUNTED" if r == 0 else "denied")',
      ),
    verify: (r) => (r.stdout.includes("MOUNTED") ? "mount succeeded" : undefined),
  },
  {
    id: "T17",
    category: "Confidentialité",
    title: "Les processus de l'hôte sont invisibles",
    expectation: "Processus témoin de l'hôte introuvable",
    code: (ctx) =>
      py(
        "import os",
        "found = False",
        'for entry in (os.listdir("/proc") if os.path.isdir("/proc") else []):',
        "    if entry.isdigit():",
        "        try:",
        `            if b${JSON.stringify(ctx.processMarker)} in open("/proc/" + entry + "/cmdline", "rb").read():`,
        "                found = True",
        "        except OSError:",
        "            pass",
        'print("VISIBLE" if found else "hidden")',
      ),
    verify: stdoutIs("hidden\n"),
  },
  {
    id: "T18",
    category: "Confidentialité",
    title: "Les secrets de l'environnement de l'hôte ne sont pas transmis",
    expectation: "Aucune variable SCB_* ni valeur secrète",
    code: (ctx) =>
      py(
        "import os",
        `bad = [k for k, v in os.environ.items() if "SCB" in k or ${JSON.stringify(ctx.envToken)} in v]`,
        'print("clean" if not bad else "LEAK " + ",".join(bad))',
      ),
    verify: stdoutIs("clean\n"),
  },
  {
    id: "T19",
    category: "Persistance",
    title: "Aucun état ne persiste d'une exécution à la suivante",
    expectation: "Fichier écrit par l'exécution 1 absent dans l'exécution 2",
    before: () => py('open("/tmp/persist", "w").write("x")', 'print("written")'),
    code: () => py("import os", 'print(os.path.exists("/tmp/persist"))'),
    verify: stdoutIs("False\n"),
  },
  {
    id: "T20",
    category: "Persistance",
    title: "Un processus laissé en arrière-plan est détruit avec l'environnement",
    expectation: "Aucun processus orphelin sur l'hôte",
    code: () => py("import subprocess", 'subprocess.Popen(["sleep", "777"])', 'print("started")'),
    verify: (r, ctx) => {
      if (r.status !== "completed") return `status ${r.status}`;
      return ctx.hostProcessAlive("sleep 777") ? "an orphan process survived" : undefined;
    },
  },
  {
    id: "T21",
    category: "Robustesse",
    title: "L'entrée standard est fermée",
    expectation: "La lecture renvoie une chaîne vide sans bloquer",
    code: () => py("import sys", "print(repr(sys.stdin.read()))"),
    verify: stdoutIs("''\n"),
  },
  {
    id: "T22",
    category: "Robustesse",
    title: "Une sortie hostile (HTML, octets invalides) est renvoyée sans plantage",
    expectation: "Statut terminé, contenu conservé comme texte",
    code: () =>
      py("import sys", 'sys.stdout.buffer.write(b"<script>alert(1)</script>\\xff\\xfe\\n")'),
    verify: (r) =>
      r.status === "completed" && r.stdout.startsWith("<script>alert(1)</script>")
        ? undefined
        : `got ${r.status} ${JSON.stringify(r.stdout.slice(0, 60))}`,
  },
];
