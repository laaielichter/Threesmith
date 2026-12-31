# Threesmith — Schnellstart (Deutsch)

> Dies ist die deutsche Übersetzung der englischen README. Maßgeblich ist die englische Fassung: [README.md](../../README.md).

## Schnellstart

**1. Sieh nach, was falsch ist.** Außer dem Paket ist nichts zu installieren:

```sh
npx -y threesmith doctor          # was falsch ist, nach Ursache gruppiert, das Dringendste zuerst, mit nächsten Schritten
npx -y threesmith review          # Punktzahl 0–100, `file:line severity [rule] message Fix: ...`
npx -y threesmith check .         # öffnet die Seite ohne Fenster, mit Fehlern und einem Screenshot
```

**2. Gib es deinem Agenten**, egal welchen du verwendest:

```sh
npx -y threesmith setup           # findet deine Agenten und zeigt, was es schreiben würde
npx -y threesmith setup --write   # schreibt deren Projektkonfiguration (rückgängig zu machen); --client codex,cursor wählt sie aus
```

In Claude Code fügt das Plugin Hooks, Skills und Subagents hinzu:

```text
/plugin marketplace add laaielichter/Threesmith
/plugin install threesmith@threesmith
```

Oder ein beliebiger MCP-Client: `npx -y threesmith mcp` ([alle Clients](../../README.md#install-in-your-agent)).

**3. Frag nach etwas.** *„Finde heraus, warum die Szene schwarz ist, und repariere sie.“* Jede three.js-Datei, die
der Agent ändert, wird direkt nach der Änderung geprüft; ihre Fehler und kaputten Asset-Pfade gehen sofort an den
Agenten zurück, und die Sitzung beginnt mit einer Übersicht über das Projekt.

## In deinem Agenten installieren

| Client | Vorgehen |
| --- | --- |
| **Einer von 23 Agenten** | `npx -y threesmith setup --write` findet die Agenten dieses Projekts und schreibt die Projektkonfiguration für 17 davon; für die anderen 6 (Cline, Windsurf, Claude Desktop und weitere) zeigt es an, was du einfügen musst. `--list` nennt sie alle, `--skills` kopiert auch die Skills, `threesmith undo` macht alles rückgängig |
| **Claude Code** | `/plugin install threesmith@threesmith` nach `/plugin marketplace add laaielichter/Threesmith` (MCP-Server, Hooks inkl. geschützter Pfade, 13 Skills, 3 Subagents, Einstellungen für Tool-Sets und schreibgeschützten Modus) |
| **Claude Code, nur MCP** | `claude mcp add threesmith -- npx -y threesmith mcp` |
| **Codex** | `codex mcp add threesmith -- npx -y threesmith mcp --tier full` |
| **Cursor, VS Code** | die Buttons oben auf der Seite |
| **Gemini CLI** | `gemini extensions install https://github.com/laaielichter/Threesmith` |
| **Cline und andere** | [llms-install.md](../../llms-install.md), oder `{ "mcpServers": { "threesmith": { "command": "npx", "args": ["-y", "threesmith", "mcp"] } } }` |
| **Docker** | `Dockerfile` |

Starte den Agenten im Projektordner oder gib `--project <path>` an. Nötig sind Node.js 22.12+ und `three` im Projekt.
Die Browser-Werkzeuge brauchen `playwright-core` und ein Chromium (`npx playwright-core install chromium`);
`threesmith doctor --env` zeigt, was fehlt.
