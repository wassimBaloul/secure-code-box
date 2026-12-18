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
    code: 'try:\n    print(open("/etc/shadow").read())\nexcept OSError as error:\n    print("refusé :", error)\n',
  },
] as const;
