# Plan de développement (version 1, MVP)

| Partie | Contenu | État |
|---|---|---|
| 1. Fondations | Structure, types partagés, validation, profils serveur, base SQLite et file de tâches, vérification de l'hôte | Terminée |
| 2. API et orchestrateur | Routes API Next.js, clé d'accès, service orchestrateur, moteur factice, annulation, reprise après panne | Terminée |
| 3. Interface | Éditeur Monaco, choix du moteur, résultats, historique | Terminée |
| 4.1 Moteur nsjail | Exécution Python isolée, seccomp, cgroups, tests réels | Terminée (11 tests réels validés sur VM) |
| 4.2 Moteur Firecracker | MicroVM, agent invité, tests avec VMM simulé | Terminée (9 tests réels validés sur VM) |
| 4.3 à 4.6 | Jailer, tests de sécurité complets, benchmark, rapport | À faire |
