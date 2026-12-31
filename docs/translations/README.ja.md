# Threesmith — クイックスタート（日本語）

> これは英語版 README の日本語訳です。正本は英語版です：[README.md](../../README.md)。

## クイックスタート

**1. 何が問題かを見る。** パッケージ以外にインストールするものはありません：

```sh
npx -y threesmith doctor          # 何が問題か。原因ごとにグループ化し、緊急度の高い順に次の手順とともに表示
npx -y threesmith review          # 0〜100 のスコア。`file:line severity [rule] message Fix: ...`
npx -y threesmith check .         # ページをヘッドレスで開き、エラーとスクリーンショットを表示
```

**2. 使っているエージェントに渡す：**

```sh
npx -y threesmith setup           # エージェントを見つけ、何を書き込むかを表示
npx -y threesmith setup --write   # プロジェクトの設定を書き込む（取り消し可能）。--client codex,cursor で対象を選ぶ
```

Claude Code では、プラグインがフック、スキル、サブエージェントを追加します：

```text
/plugin marketplace add laaielichter/Threesmith
/plugin install threesmith@threesmith
```

その他の MCP クライアントでも使えます：`npx -y threesmith mcp`（[すべてのクライアント](../../README.md#install-in-your-agent)）。

**3. 何か頼む。** *「シーンが真っ黒な原因を調べて直して。」* エージェントが編集した three.js ファイルは、編集直後にレビューされます。エラーや壊れたアセットのパスはエージェントに直接返り、セッションはプロジェクトの概要から始まります。

## エージェントにインストールする

| クライアント | 方法 |
| --- | --- |
| **23 種類のエージェントのいずれか** | `npx -y threesmith setup --write` がこのプロジェクトのエージェントを見つけ、そのうち 17 種類のプロジェクト設定を書き込みます。残りの 6 種類（Cline、Windsurf、Claude Desktop など）には貼り付ける内容を表示します。`--list` はすべての名前を表示し、`--skills` はスキルもコピーし、`threesmith undo` ですべて取り消せます |
| **Claude Code** | `/plugin marketplace add laaielichter/Threesmith` の後で `/plugin install threesmith@threesmith`（MCP サーバー、保護パスを含むフック、13 スキル、3 サブエージェント、ツールセットと読み取り専用モードの設定） |
| **Claude Code（MCP のみ）** | `claude mcp add threesmith -- npx -y threesmith mcp` |
| **Codex** | `codex mcp add threesmith -- npx -y threesmith mcp --tier full` |
| **Cursor、VS Code** | ページ上部のボタン |
| **Gemini CLI** | `gemini extensions install https://github.com/laaielichter/Threesmith` |
| **Cline など** | [llms-install.md](../../llms-install.md)、または `{ "mcpServers": { "threesmith": { "command": "npx", "args": ["-y", "threesmith", "mcp"] } } }` |
| **Docker** | `Dockerfile` |

エージェントはプロジェクトのフォルダーから実行するか、`--project <path>` を渡します。Node.js 22.12 以上と、プロジェクトにインストールされた `three` が必要です。ブラウザーツールには `playwright-core` と Chromium が必要です（`npx playwright-core install chromium`）。不足しているものは `threesmith doctor --env` が表示します。
