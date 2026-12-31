# Threesmith — Início rápido (Português do Brasil)

> Esta é a tradução em português do Brasil do README em inglês. A versão em inglês é a que vale: [README.md](../../README.md).

## Início rápido

**1. Veja o que está errado.** Não há nada para instalar além do pacote:

```sh
npx -y threesmith doctor          # o que está errado, agrupado por causa, o mais urgente primeiro, com os próximos passos
npx -y threesmith review          # nota de 0 a 100, `file:line severity [rule] message Fix: ...`
npx -y threesmith check .         # abre a página sem janela, com os erros e uma captura de tela
```

**2. Entregue ao seu agente**, seja qual for o que você usa:

```sh
npx -y threesmith setup           # encontra seus agentes e mostra o que ele escreveria
npx -y threesmith setup --write   # escreve a configuração dos projetos deles (dá para desfazer); --client codex,cursor os escolhe
```

No Claude Code o plugin adiciona hooks, skills e subagentes:

```text
/plugin marketplace add laaielichter/Threesmith
/plugin install threesmith@threesmith
```

Ou qualquer cliente MCP: `npx -y threesmith mcp` ([todos os clientes](../../README.md#install-in-your-agent)).

**3. Peça algo.** *«Descubra por que a cena está preta e conserte.»* Todo arquivo three.js que o agente edita é
revisado logo depois da edição, seus erros e caminhos de assets quebrados voltam direto para o agente, e a sessão
começa com um resumo do projeto.

## Instalar no seu agente

| Cliente | Como |
| --- | --- |
| **Qualquer um de 23 agentes** | `npx -y threesmith setup --write` encontra os agentes deste projeto e escreve a configuração de projeto de 17 deles; para os outros 6 (Cline, Windsurf, Claude Desktop e outros) mostra o que colar. `--list` nomeia todos, `--skills` copia também as skills, `threesmith undo` desfaz tudo |
| **Claude Code** | `/plugin install threesmith@threesmith` depois de `/plugin marketplace add laaielichter/Threesmith` (servidor MCP, hooks incluindo caminhos protegidos, 13 skills, 3 subagentes, ajustes para conjuntos de ferramentas e modo somente leitura) |
| **Claude Code, só MCP** | `claude mcp add threesmith -- npx -y threesmith mcp` |
| **Codex** | `codex mcp add threesmith -- npx -y threesmith mcp --tier full` |
| **Cursor, VS Code** | os botões no topo da página |
| **Gemini CLI** | `gemini extensions install https://github.com/laaielichter/Threesmith` |
| **Cline e outros** | [llms-install.md](../../llms-install.md), ou `{ "mcpServers": { "threesmith": { "command": "npx", "args": ["-y", "threesmith", "mcp"] } } }` |
| **Docker** | `Dockerfile` |

Rode o agente a partir da pasta do projeto ou passe `--project <path>`. Precisa de Node.js 22.12 ou mais recente e de
`three` instalado no projeto. As ferramentas de navegador precisam de `playwright-core` e de um Chromium
(`npx playwright-core install chromium`); `threesmith doctor --env` mostra o que está faltando.
