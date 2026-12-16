# Optimiser, Relayer, Caveman, Token Usage & Discussions : mod pour Claude Code

Ce mod ajoute deux boutons au-dessus de la zone de saisie de Claude Code. Leur style « Liquid Glass » reprend la charte de [liquid-glass-ui](https://github.com/Mart1n-R0b1n/liquid-glass-ui) : disque de verre, anneau bleu et lumière de progression.

## Optimiser

Ce bouton est un interrupteur, activé par défaut. Quand il est actif, chaque message que tu envoies passe d'abord par ces étapes :

1. **Lecture du contexte, avant toute question** :
   - l'historique récent de la conversation (les 30 derniers messages) : objectif en cours, décisions, préférences ;
   - le projet : fichiers du dépôt, langages comptés par extension, manifestes (`package.json`, `pyproject.toml`, `go.mod`, `Cargo.toml`, `pom.xml`, `build.gradle`, `pubspec.yaml`…) et début du `CLAUDE.md` ou du `README.md`.
2. L'IA note de 0 à 100 à quel point ta demande est complète, en comptant ce qu'elle a déduit du contexte (langage, stack, fichiers, décisions).
3. Seulement si la note est sous 80, elle pose les questions vraiment indispensables dont la réponse est introuvable dans le contexte : 2 par série au plus, 2 séries au maximum. Tu peux aussi répondre librement.
   - Elle ne demande jamais le langage ou la stack s'ils se déduisent des fichiers.
   - Une question déjà répondue n'est jamais reposée, ni dans la même optimisation ni aux messages suivants de la session (les réponses sont gardées et un filtre écarte les doublons).
4. Le cercle bleu se remplit au fil des réponses, et une lumière marque la progression.
5. Le prompt est réécrit en sections claires : **Objectif**, **Contexte**, **Exigences**, **Contraintes**, **Livrable attendu**, **Critères de réussite**.
6. Tu choisis ensuite ce qui part : **Envoyer l'optimisé**, **Envoyer l'original** ou **Annuler**.

Ne sont pas optimisés : les messages de moins de 20 caractères, les commandes `/…` et les messages envoyés pendant une réponse. Si le mod tombe en panne, ton message d'origine part tel quel.

- `/optimiser` active ou désactive l'optimisation.
- `/optimiser ton texte` optimise seulement ce texte.

## Relayer

Un clic sur ce bouton, quand aucune réponse n'est en cours, enchaîne ces étapes :

1. **Résumé .md par l'IA** : objectif, préférences, décisions prises, état du travail, ce qui reste à faire, problèmes rencontrés et leurs solutions.
2. **Fichier .md** : le résumé est enregistré dans `relais/relais-AAAAMMJJ-HHMMSS.md`, dans le dossier de travail.
3. **Conversation vidée** : la même conversation est vidée (`/clear`), puis le résumé .md y est renvoyé comme seul et premier message.

- Le relais se lance aussi **tout seul** dès que le contexte atteint **400 000 tokens**, une fois que Claude a fini de répondre.
- La commande équivalente est `/relayer`.
- Dans le terminal, les raccourcis sont `o` pour Optimiser et `r` pour Relayer.
- Si une étape échoue, la vraie cause est affichée, et le résumé reste dans le fichier .md.

Les deux boutons font des appels au modèle (Sonnet), qui comptent dans le coût de la session.

## Caveman

Un interrupteur de verre, à droite de Relayer. Quand il est activé, Claude répond avec le moins de mots possible, en phrases normales.
- La réponse vient en première phrase : 1 à 3 phrases pour une question simple, 1 à 3 phrases de bilan en fin de tâche.
- Il supprime les politesses, les préambules, les récapitulatifs et les explications non demandées.
- Le code, les commandes et les commentaires dans le code ne sont pas raccourcis : seule la prose l'est.
- Les avertissements de sécurité restent toujours là (risque et précaution, en une ou deux phrases).
- Deux mécanismes :
  - le bloc `<mode_caveman>` est ajouté à la fin du prompt système à chaque requête, et dit explicitement qu'il prime sur les consignes de longueur du prompt de base ;
  - un court rappel `<rappel_caveman>` est joint, invisible, à chaque message envoyé, pour que l'effet ne s'efface pas dans une longue conversation.
- L'état est gardé d'une session à l'autre (stockage du mod, `$.store`).
- La commande équivalente est `/caveman`. Dans le terminal, le raccourci est `c`.

## Token Usage

Deux barres empilées, à droite de Caveman, qui montrent ce qui reste de tes limites d'utilisation :
- en haut la séance de 5 heures, en bas la semaine (le survol donne le nom de chaque barre) ;
- chaque barre affiche le pourcentage restant et le temps avant le reset (`↻ 1 h 42`, `↻ 3 j 6 h`) ;
- les quatre mods ont la même hauteur et la largeur juste nécessaire ; s'il manque de place, c'est le texte d'état qui est coupé ;
- la barre est bleue, puis orange sous 35 % restants, puis rouge sous 15 % ;
- dans le terminal, chaque barre compte 5 segments.

**Source des données** : la fonction `$.session.usage().rateLimits` de Claude Code, avec les fenêtres `five_hour` et `seven_day` (part utilisée et heure du reset).
- Les jauges se mettent à jour dès qu'une fenêtre bouge d'un point (`session.measure`).
- Le compte à rebours avance chaque minute.
- Ce sont des pourcentages : Claude Code ne donne pas de nombre absolu de tokens.
- Les données n'existent qu'avec un abonnement Claude, et après la première réponse de la session. Avant ça, le mod affiche « en attente ».

## Discussions

Une barre horizontale de widgets, au-dessus des autres mods et de la zone de saisie : un widget par conversation Claude qui demande ton attention.

- Chaque widget montre une icône d'état et le nom de la conversation, sur un fond teinté de la couleur de l'état, avec un bord de verre.
- Deux widgets par ligne : la barre grandit en hauteur avec leur nombre (12 au plus). Sans conversation à montrer, elle disparaît.
- Un clic sur le nom ouvre la conversation (lien `https://claude.ai/code/<id>`).
- La liste est relue toutes les 10 secondes et à chaque changement d'état de la conversation en cours.

**États montrés**, du plus prioritaire au moins prioritaire :

| Couleur | Icône | État | Règle |
| --- | --- | --- | --- |
| orange `#d97757` (orange Claude) | « ! » | à toi | Claude attend ta réponse : une question ou une permission (`BLOCKED`). |
| bleu `#257de0` (bleu de l'app Claude) | point | non lu | Claude a fini et tu n'as pas lu sa réponse (`unread`). |
| gris `#8a8986` | anneau | travaille | Claude travaille en ce moment (`WORKING`). |

**Masquées** : les conversations en attente de ton prochain message, les conversations lues ou terminées sans nouvelle réponse, et la conversation où tu te trouves.

**Source des données** : l'outil `list_sessions` du serveur MCP `claude-code-remote`, que le mod appelle avec `$.mcp.call`. Il rend tes sessions Claude Code avec leur titre, leur état (`status_bucket`), leur marque « non lu » (`unread`) et leurs dates.
- Ce serveur existe dans les conversations Claude Code dans le cloud (app desktop, claude.ai/code). Il liste celles lancées depuis l'app desktop comme depuis le web.
- Dans une session sans ce serveur (par exemple une session locale du terminal), la barre ne montre rien.

### Installer le mod dans toutes les conversations

Tes conversations de l'app desktop tournent dans ton environnement cloud. Son script de configuration, lancé au démarrage de chaque nouvelle conversation, installe le mod pour l'utilisateur, ce qui l'inscrit dans `~/.claude/settings.json` :

```bash
claude plugin marketplace add Mart1n-R0b1n/claude-mod-optimiser
```

```bash
claude plugin install optimiser@claude-mod-optimiser --scope user
```

## Installation

Dans une session Claude Code, dans le terminal :

```
/plugin install optimiser --marketplace Mart1n-R0b1n/claude-mod-optimiser
```

Réponds `y` pour ajouter le marketplace, puis choisis la portée (« user » pour l'avoir dans toutes tes sessions).

Depuis un shell :

```bash
claude plugin install optimiser --marketplace Mart1n-R0b1n/claude-mod-optimiser
```

Dans l'app desktop, où `/plugin` ne fonctionne pas : clique sur **+** à côté de la zone de saisie, puis **Plugins**, **Add marketplace** avec `Mart1n-R0b1n/claude-mod-optimiser`, puis **Add plugin**.

Le dépôt est privé. L'installation ne marche donc que pour les personnes qui ont accès au dépôt sur GitHub et dont la machine a déjà un identifiant git pour github.com (clé SSH, ou `gh auth login` puis `gh auth setup-git`).

## Contenu

| Fichier | Rôle |
| --- | --- |
| `.claude-plugin/plugin.json` | Manifeste du mod |
| `.claude-plugin/marketplace.json` | Permet l'installation avec `/plugin install` |
| `hooks/hooks.json` | Déclare le module de hooks |
| `hooks/register.tsx` | Code du mod : boutons, questions, réécriture, relais, Caveman, Token Usage |
| `hooks/discussions.tsx` | Barre Discussions : lecture des sessions, états, widgets |
| `types/index.d.ts` | Types de l'état du mod |
| `tests/optimiser.test.tsx` | Tests (`claude plugin test .`) |
| `tsconfig.json` | Configuration TypeScript |

## Développement

```bash
claude plugin validate .
```

```bash
claude plugin test .
```
