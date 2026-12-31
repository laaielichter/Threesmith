# Threesmith — Démarrage rapide (Français)

> Ceci est la traduction française du README anglais. La version anglaise fait foi : [README.md](../../README.md).

## Démarrage rapide

**1. Voyez ce qui ne va pas.** Rien à installer, à part le paquet :

```sh
npx -y threesmith doctor          # ce qui ne va pas, groupé par cause, le plus urgent d'abord, avec les étapes suivantes
npx -y threesmith review          # note de 0 à 100, `file:line severity [rule] message Fix: ...`
npx -y threesmith check .         # ouvre la page sans affichage, avec les erreurs et une capture d'écran
```

**2. Donnez-le à votre agent**, quel que soit celui que vous utilisez :

```sh
npx -y threesmith setup           # trouve vos agents et montre ce qu'il écrirait
npx -y threesmith setup --write   # écrit la configuration de leurs projets (annulable) ; --client codex,cursor les choisit
```

Dans Claude Code, le plugin ajoute des hooks, des skills et des sous-agents :

```text
/plugin marketplace add laaielichter/Threesmith
/plugin install threesmith@threesmith
```

Ou n'importe quel client MCP : `npx -y threesmith mcp` ([tous les clients](../../README.md#install-in-your-agent)).

**3. Demandez quelque chose.** *« Trouve pourquoi la scène est noire et corrige-la. »* Chaque fichier three.js que
l'agent modifie est vérifié juste après la modification, ses erreurs et les chemins d'assets cassés reviennent
directement à l'agent, et la session commence par un résumé du projet.

## Installer dans votre agent

| Client | Comment |
| --- | --- |
| **L'un des 23 agents** | `npx -y threesmith setup --write` trouve les agents de ce projet et écrit la configuration de projet de 17 d'entre eux ; pour les 6 autres (Cline, Windsurf, Claude Desktop et d'autres), il affiche ce qu'il faut coller. `--list` les nomme tous, `--skills` copie aussi les skills, `threesmith undo` annule le tout |
| **Claude Code** | `/plugin install threesmith@threesmith` après `/plugin marketplace add laaielichter/Threesmith` (serveur MCP, hooks dont les chemins protégés, 13 skills, 3 sous-agents, réglages des ensembles d'outils et du mode lecture seule) |
| **Claude Code, MCP seulement** | `claude mcp add threesmith -- npx -y threesmith mcp` |
| **Codex** | `codex mcp add threesmith -- npx -y threesmith mcp --tier full` |
| **Cursor, VS Code** | les boutons en haut de la page |
| **Gemini CLI** | `gemini extensions install https://github.com/laaielichter/Threesmith` |
| **Cline et les autres** | [llms-install.md](../../llms-install.md), ou `{ "mcpServers": { "threesmith": { "command": "npx", "args": ["-y", "threesmith", "mcp"] } } }` |
| **Docker** | `Dockerfile` |

Lancez l'agent depuis le dossier du projet, ou passez `--project <path>`. Il faut Node.js 22.12 ou plus récent et
`three` installé dans le projet. Les outils de navigateur ont besoin de `playwright-core` et d'un Chromium
(`npx playwright-core install chromium`) ; `threesmith doctor --env` montre ce qui manque.
