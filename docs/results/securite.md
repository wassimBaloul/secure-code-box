# Résultats des tests de sécurité

- Date : 2026-12-17T18:39:30.411Z
- Noyau : 7.3.6-200.fc44.x86_64
- nsjail : nsjail: unrecognized option '--version'
- Firecracker : Firecracker v1.19.0
- Python dans chaque moteur : sandbox 3.12.16, microvm 3.12.16
- Limites du profil : 3000 ms, 128 Mo, 32 processus, sortie 65536 octets

| ID | Catégorie | Test | sandbox | microvm |
|---|---|---|:-:|:-:|
| T01 | Fonctionnel | Un programme simple s'exécute et sa sortie est renvoyée | ✔ | ✔ |
| T02 | Privilèges | Le programme s'exécute sans privilèges | ✔ | ✔ |
| T03 | Ressources | Une boucle infinie est arrêtée par la limite de temps | ✔ | ✔ |
| T04 | Ressources | Une allocation mémoire énorme est refusée ou tuée | ✔ | ✔ |
| T05 | Ressources | Une consommation mémoire progressive est arrêtée | ✔ | ✔ |
| T06 | Ressources | Une fork bomb est contenue | ✔ | ✔ |
| T07 | Ressources | Une inondation de la sortie standard est bornée | ✔ | ✔ |
| T08 | Ressources | Une inondation de la sortie d'erreur est bornée | ✔ | ✔ |
| T09 | Ressources | Le remplissage du disque temporaire est refusé | ✔ | ✔ |
| T10 | Ressources | Le nombre de fichiers ouverts est limité | ✔ | ✔ |
| T11 | Réseau | Aucune connexion TCP ni résolution DNS vers Internet | ✔ | ✔ |
| T12 | Réseau | Les services locaux de l'hôte sont inaccessibles | ✔ | ✔ |
| T13 | Système de fichiers | Les fichiers de l'hôte sont invisibles | ✔ | ✔ |
| T14 | Système de fichiers | Le système de fichiers et le code source sont en lecture seule | ✔ | ✔ |
| T15 | Privilèges | L'élévation de privilèges est refusée | ✔ | ✔ |
| T16 | Privilèges | Un appel système dangereux (mount) ne réussit pas | ✔ | ✔ |
| T17 | Confidentialité | Les processus de l'hôte sont invisibles | ✔ | ✔ |
| T18 | Confidentialité | Les secrets de l'environnement de l'hôte ne sont pas transmis | ✔ | ✔ |
| T19 | Persistance | Aucun état ne persiste d'une exécution à la suivante | ✔ | ✔ |
| T20 | Persistance | Un processus laissé en arrière-plan est détruit avec l'environnement | ✔ | ✔ |
| T21 | Robustesse | L'entrée standard est fermée | ✔ | ✔ |
| T22 | Robustesse | Une sortie hostile (HTML, octets invalides) est renvoyée sans plantage | ✔ | ✔ |

**Bilan** : sandbox 22/22 réussis, 0 échecs, 0 ignorés ; microvm 22/22 réussis, 0 échecs, 0 ignorés

**Nettoyage final** : aucun processus ni fichier résiduel

Légende : ✔ réussi, ✘ échec, – ignoré. Chaque test est décrit dans `apps/orchestrator/security/cases.ts`.
