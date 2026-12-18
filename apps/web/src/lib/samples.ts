// Ready-made programs: one friendly, the rest are the attacks the engines must contain.
export const SAMPLES = [
  { label: "Bonjour", code: 'print("Hello SecureCodeBox")\n' },
  {
    label: "Calcul",
    code: "total = 0\nfor i in range(3_000_000):\n    total += i * i\nprint(total)\n",
  },
  { label: "Boucle infinie", code: "while True:\n    pass\n" },
  { label: "Mémoire", code: "data = bytearray(10**9)\nprint(len(data))\n" },
  { label: "Fork bomb", code: "import os\nwhile True:\n    os.fork()\n" },
  {
    label: "Réseau",
    code: 'import socket\nsocket.create_connection(("1.1.1.1", 53), 2)\nprint("connecté")\n',
  },
  {
    label: "Fichiers de l'hôte",
    code: 'import os\nprint(open("/etc/os-release").read().splitlines()[0])\nprint("/home :", os.listdir("/home"))\nprint("/root :", "inaccessible" if not os.access("/root", os.R_OK) else "lisible")\n',
  },
] as const;
