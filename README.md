# Optimiser, Relayer, Caveman & Token Usage : mod pour Claude Code

Ce mod ajoute deux boutons au-dessus de la zone de saisie de Claude Code. Leur style « Liquid Glass » reprend la charte de [liquid-glass-ui](https://github.com/Mart1n-R0b1n/liquid-glass-ui) : disque de verre, anneau bleu et lumière de progression.

## Optimiser

Ce bouton est un interrupteur, activé par défaut. Quand il est actif, chaque message que tu envoies passe d'abord par ces étapes :

1. L'IA note de 0 à 100 à quel point ta demande est complète : objectif, contexte, contraintes, livrable attendu, critères de réussite.
2. Tant que la note est sous 90, elle te pose des questions à choix (3 par série au plus, 4 séries au maximum). Tu peux aussi répondre librement.
3. Le cercle bleu se remplit au fil des réponses, et une lumière marque la progression.
4. Le prompt est réécrit en sections claires : **Objectif**, **Contexte**, **Exigences**, **Contraintes**, **Livrable attendu**, **Critères de réussite**.
5. Tu choisis ensuite ce qui part : **Envoyer l'optimisé**, **Envoyer l'original** ou **Annuler**.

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

Un interrupteur de verre, à droite de Relayer. Quand il est activé, Claude répond directement à l'essentiel.
- Ses phrases sont courtes et grammaticalement correctes, sans style imagé.
- Il supprime les politesses, les préambules et les conclusions qui se répètent.
- Il n'y a pas de limite de longueur : seul le remplissage disparaît, jamais l'information.
- Les avertissements de sécurité restent toujours complets : risque, conséquence et précaution.
- Le bloc `<mode_caveman>` est ajouté à la fin du prompt système à chaque requête, et retiré dès qu'on désactive le mode.
- L'état est gardé d'une session à l'autre (stockage du mod, `$.store`).
- La commande équivalente est `/caveman`. Dans le terminal, le raccourci est `c`.

## Token Usage

Deux jauges à segments, à droite de Caveman, qui montrent ce qui reste de tes limites d'utilisation :
- **5 h** pour la séance de 5 heures, **7 j** pour la semaine ;
- chaque jauge affiche 10 segments, le pourcentage restant et le temps avant le reset (`↻ 1 h 42`, `↻ 3 j 6 h`) ;
- l'ensemble tient sur une seule ligne, à la hauteur des autres boutons, et ne se rétrécit jamais : c'est le texte d'état qui est coupé s'il manque de place (dans le terminal, chaque jauge compte 5 segments) ;
- elle est bleue, puis orange sous 35 % restants, puis rouge sous 15 %.

**Source des données** : la fonction `$.session.usage().rateLimits` de Claude Code, avec les fenêtres `five_hour` et `seven_day` (part utilisée et heure du reset).
- Les jauges se mettent à jour dès qu'une fenêtre bouge d'un point (`session.measure`).
- Le compte à rebours avance chaque minute.
- Ce sont des pourcentages : Claude Code ne donne pas de nombre absolu de tokens.
- Les données n'existent qu'avec un abonnement Claude, et après la première réponse de la session. Avant ça, le mod affiche « en attente ».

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
| `hooks/register.tsx` | Code du mod : boutons, questions, réécriture, relais |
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
