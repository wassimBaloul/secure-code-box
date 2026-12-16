# SecureCodeBox

Plateforme d'exécution de code non fiable comparant un sandbox Linux et des MicroVM Firecracker.

> Projet en cours : l'interface, l'API et l'orchestrateur fonctionnent avec un **moteur factice** qui n'exécute aucun code. Les moteurs d'isolation arrivent en partie 4.

## Démarrage

Prérequis : Node.js 22.13 ou plus (SQLite intégré, aucune compilation native).

```bash
npm install
npm run setup          # crée .env avec une clé d'accès aléatoire
npm run build
npm run start:web      # terminal 1 : http://127.0.0.1:3000
npm run orchestrator   # terminal 2
```

Connectez-vous avec la valeur de `SCB_API_KEY` du fichier `.env`. En développement, `npm run dev:web` remplace `build` et `start:web`.

### Moteur factice

Des commentaires dans le code simulent un comportement : `# mock:sleep=4000`, `# mock:fail`, `# mock:flood`.

### Vérifications

```bash
npm test
npm run typecheck
npm run check-host     # KVM, cgroups v2, seccomp, outils
```

## Moteur sandbox Linux (nsjail)

Il exige Linux, cgroups v2, nsjail et les droits root pour l'orchestrateur (le serveur Web reste sans privilèges). À faire dans une machine virtuelle.

```bash
# .env
SCB_ENGINES=mock,sandbox

# terminal 1 : serveur Web (utilisateur normal)
npm run start:web
# terminal 2 : orchestrateur en root
sudo env "PATH=$PATH" npm run orchestrator

# tests d'isolation réels (10 cas)
sudo env "PATH=$PATH" SCB_TEST_NSJAIL=$(which nsjail) npm run test:integration -w apps/orchestrator
```

Le dossier de travail (`SCB_WORK_DIR`, par défaut `/var/tmp/securecodebox`) ne doit pas se trouver dans un dossier privé comme `/home`.

Protections : espaces de noms (utilisateur, PID, réseau vide, montages, IPC), système de fichiers en lecture seule, `/tmp` limité, politique seccomp, limites cgroups (mémoire, processus, CPU), temps et sortie bornés.

## Moteur MicroVM (Firecracker)

Chaque exécution démarre une MicroVM Firecracker sans réseau, avec un disque système en lecture seule. Un agent invité exécute le programme sous un utilisateur non privilégié et renvoie le résultat par la console série. Nécessite `/dev/kvm`, Docker (pour construire l'image invitée) et les droits root pour l'orchestrateur.

```bash
bash engines/firecracker/setup.sh      # télécharge Firecracker et le noyau, construit rootfs.ext4
# .env : SCB_ENGINES=mock,sandbox,microvm
sudo env "PATH=$PATH" npm run orchestrator

# tests réels (9 cas)
sudo env "PATH=$PATH" SCB_TEST_FC_DIR=$PWD/data/firecracker npm run test:integration:vm -w apps/orchestrator
```

Mémoire d'une VM : limite du profil + 64 Mo pour le noyau et l'agent. Le Jailer n'est pas encore utilisé.

## Tests de sécurité communs (22 cas)

Les mêmes programmes hostiles sont exécutés sur chaque moteur (ressources, réseau, système de fichiers, privilèges, confidentialité, persistance, robustesse) et un rapport est écrit dans `docs/results/securite.md`.

```bash
sudo apt install time                   # mesure CPU et mémoire du sandbox
bash engines/firecracker/setup.sh       # image invitée : même Python dans les deux moteurs
sudo env "PATH=$PATH" SCB_ENGINES=sandbox,microvm npm run security -w apps/orchestrator
```

Chaque cas est défini dans `apps/orchestrator/security/cases.ts` (identifiant, catégorie, attendu, code Python et vérification).

## API

Authentification : en-tête `Authorization: Bearer <SCB_API_KEY>` ou cookie de session.

| Méthode | Route | Description |
|---|---|---|
| POST / DELETE | `/api/session` | Ouvrir / fermer une session |
| GET | `/api/meta` | Profils et moteurs disponibles |
| POST / GET | `/api/executions` | Soumettre / lister |
| GET | `/api/executions/{id}` | Statut et code source |
| GET | `/api/executions/{id}/results` | Résultats |
| GET | `/api/executions/{id}/metrics` | Métriques |
| POST | `/api/executions/{id}/cancel` | Annuler |
| GET | `/api/security/events` | Événements de sécurité |

## Structure

```
packages/shared/    types, profils, validation, base de données et file de tâches
apps/web/           interface Next.js et API
apps/orchestrator/  service qui traite la file et pilote les moteurs
engines/            configuration nsjail et Firecracker (partie 4)
scripts/            outils
docs/               documentation
```

## Règles de sécurité

- Le code soumis n'est jamais exécuté par l'API ni directement sur l'hôte.
- Les limites de ressources sont définies côté serveur, dans des profils.
- Toute lecture de résultat est filtrée par propriétaire.
- La version 1 est mono-utilisateur (une clé d'accès) et écoute uniquement sur `127.0.0.1`.
- Un seul orchestrateur par base de données.

Voir [le plan de développement](docs/plan.md).
