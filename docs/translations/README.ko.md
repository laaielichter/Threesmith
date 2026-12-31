# Threesmith — 빠른 시작 (한국어)

> 이 문서는 영어 README의 한국어 번역입니다. 기준은 영어 원문입니다: [README.md](../../README.md).

## 빠른 시작

**1. 무엇이 잘못됐는지 확인합니다.** 패키지 외에 설치할 것은 없습니다:

```sh
npx -y threesmith doctor          # 무엇이 잘못됐는지 원인별로 묶어 가장 급한 것부터, 다음 단계와 함께 표시
npx -y threesmith review          # 0–100 점수, `file:line severity [rule] message Fix: ...`
npx -y threesmith check .         # 페이지를 창 없이 열어 오류와 스크린샷을 표시
```

**2. 사용하는 에이전트에 전달합니다:**

```sh
npx -y threesmith setup           # 에이전트를 찾고 무엇을 작성할지 보여 줌
npx -y threesmith setup --write   # 프로젝트 설정을 작성(되돌리기 가능); --client codex,cursor 로 대상 선택
```

Claude Code에서는 플러그인이 훅, 스킬, 서브에이전트를 추가합니다:

```text
/plugin marketplace add laaielichter/Threesmith
/plugin install threesmith@threesmith
```

다른 MCP 클라이언트에서도 됩니다: `npx -y threesmith mcp` ([모든 클라이언트](../../README.md#install-in-your-agent)).

**3. 무언가를 요청합니다.** *“장면이 검은 이유를 찾아서 고쳐 줘.”* 에이전트가 편집한 three.js 파일은 편집 직후
바로 검토됩니다. 오류와 깨진 에셋 경로는 에이전트에게 곧바로 돌아가고, 세션은 프로젝트 요약으로 시작합니다.

## 에이전트에 설치하기

| 클라이언트 | 방법 |
| --- | --- |
| **23개 에이전트 중 하나** | `npx -y threesmith setup --write`가 이 프로젝트의 에이전트를 찾아 그중 17개의 프로젝트 설정을 작성합니다. 나머지 6개(Cline, Windsurf, Claude Desktop 등)에는 붙여넣을 내용을 보여 줍니다. `--list`는 모든 이름을 보여 주고, `--skills`는 스킬도 복사하며, `threesmith undo`는 전부 되돌립니다 |
| **Claude Code** | `/plugin marketplace add laaielichter/Threesmith` 후 `/plugin install threesmith@threesmith` (MCP 서버, 보호 경로를 포함한 훅, 스킬 13개, 서브에이전트 3개, 도구 세트와 읽기 전용 모드 설정) |
| **Claude Code, MCP만** | `claude mcp add threesmith -- npx -y threesmith mcp` |
| **Codex** | `codex mcp add threesmith -- npx -y threesmith mcp --tier full` |
| **Cursor, VS Code** | 페이지 상단의 버튼 |
| **Gemini CLI** | `gemini extensions install https://github.com/laaielichter/Threesmith` |
| **Cline 등** | [llms-install.md](../../llms-install.md), 또는 `{ "mcpServers": { "threesmith": { "command": "npx", "args": ["-y", "threesmith", "mcp"] } } }` |
| **Docker** | `Dockerfile` |

에이전트는 프로젝트 폴더에서 실행하거나 `--project <path>`를 넘기세요. Node.js 22.12 이상과 프로젝트에 설치된
`three`가 필요합니다. 브라우저 도구에는 `playwright-core`와 Chromium이 필요합니다
(`npx playwright-core install chromium`). 빠진 것은 `threesmith doctor --env`가 보여 줍니다.
