# SecureCodeBox

Plateforme d'exécution de code non fiable comparant un sandbox Linux et des MicroVM Firecracker.

> Projet en cours : aucun moteur d'isolation n'est encore implémenté.

## Démarrage

Prérequis : Node.js 22 ou plus.

```bash
npm install
npm test
npm run typecheck
npm run check-host   # KVM, cgroups v2, seccomp, outils
```

## Structure

```
packages/shared/   types, profils, validation, base de données et file de tâches
apps/              interface Web, API et orchestrateur (parties 2 et 3)
engines/           configuration nsjail et Firecracker (partie 4)
scripts/           outils
docs/              documentation
```

## Règles de sécurité

- Le code soumis n'est jamais exécuté par l'API ni directement sur l'hôte.
- Les limites de ressources sont définies côté serveur, dans des profils.
- Toute lecture de résultat est filtrée par propriétaire.

Voir [le plan de développement](docs/plan.md).
