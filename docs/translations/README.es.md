# Threesmith — Inicio rápido (Español)

> Esta es la traducción al español del README inglés. La versión inglesa es la que manda: [README.md](../../README.md).

## Inicio rápido

**1. Mira qué está mal.** No hay nada que instalar salvo el paquete:

```sh
npx -y threesmith doctor          # qué está mal, agrupado por causa, lo más urgente primero, con los siguientes pasos
npx -y threesmith review          # puntuación de 0 a 100, `file:line severity [rule] message Fix: ...`
npx -y threesmith check .         # abre la página sin ventana, con los errores y una captura de pantalla
```

**2. Dáselo a tu agente**, uses el que uses:

```sh
npx -y threesmith setup           # encuentra tus agentes y muestra lo que escribiría
npx -y threesmith setup --write   # escribe la configuración de sus proyectos (se puede deshacer); --client codex,cursor los elige
```

En Claude Code el plugin añade hooks, skills y subagentes:

```text
/plugin marketplace add laaielichter/Threesmith
/plugin install threesmith@threesmith
```

O cualquier cliente MCP: `npx -y threesmith mcp` ([todos los clientes](../../README.md#install-in-your-agent)).

**3. Pide algo.** *«Averigua por qué la escena está negra y arréglala.»* Cada archivo three.js que el agente edita se
revisa justo después de la edición, sus errores y las rutas de assets rotas vuelven directamente al agente, y la
sesión empieza con un resumen del proyecto.

## Instalar en tu agente

| Cliente | Cómo |
| --- | --- |
| **Cualquiera de 23 agentes** | `npx -y threesmith setup --write` encuentra los agentes de este proyecto y escribe la configuración de 17 de ellos; para los otros 6 (Cline, Windsurf, Claude Desktop y otros) muestra lo que hay que pegar. `--list` los nombra todos, `--skills` copia también las skills y `threesmith undo` lo deshace todo |
| **Claude Code** | `/plugin install threesmith@threesmith` después de `/plugin marketplace add laaielichter/Threesmith` (servidor MCP, hooks con rutas protegidas incluidas, 13 skills, 3 subagentes, ajustes para conjuntos de herramientas y modo de solo lectura) |
| **Claude Code, solo MCP** | `claude mcp add threesmith -- npx -y threesmith mcp` |
| **Codex** | `codex mcp add threesmith -- npx -y threesmith mcp --tier full` |
| **Cursor, VS Code** | los botones de arriba de la página |
| **Gemini CLI** | `gemini extensions install https://github.com/laaielichter/Threesmith` |
| **Cline y otros** | [llms-install.md](../../llms-install.md), o `{ "mcpServers": { "threesmith": { "command": "npx", "args": ["-y", "threesmith", "mcp"] } } }` |
| **Docker** | `Dockerfile` |

Ejecuta el agente desde la carpeta del proyecto o pasa `--project <path>`. Hace falta Node.js 22.12 o superior y
`three` instalado en el proyecto. Las herramientas de navegador necesitan `playwright-core` y un Chromium
(`npx playwright-core install chromium`); `threesmith doctor --env` muestra lo que falta.
