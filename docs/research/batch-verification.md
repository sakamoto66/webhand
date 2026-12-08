# 一括検証の前提（Claude Code と agy 対応）

`research/batch.ts` で `tasks/` の研究タスクを一括実行するときの前提と、Claude Code・agy（Antigravity CLI）で同じ検証をするための仕様・制約をまとめる。使い方は [DEVELOPMENT.ja.md](../../DEVELOPMENT.ja.md)、規則の正は [AGENTS.md](../../AGENTS.md)。

2026-11-29 時点。Claude Code の実現方法（§2）は 2026-11-26（コミット `12d5dcf` 時点）の試走をベースとしている（並列実行・WebArena・自動回答・commit 照合と未コミット変更の拒否は、その後の追加で未試走）。**agy 対応（§3）は今回の調査結果、`research/batch.ts` の `--agent agy` 実装、および `hotel_filter` の最小実セッション試走 2 回（1 回目 `8a25c69`・sandbox 起因で `verified: false`、2 回目 `bfe1448`・`always-proceed` で `verified: true`）を反映した。**

## 1. どのエージェントでも共通の前提

「現状」は `batch.ts`（Claude Code 向け）が満たしている度合い。

| 前提 | 現状 |
| --- | --- |
| 成功は `verify()` のみ（`DONE`・`status` は申告） | 満たす。`VERIFIED` は記録されたタスクセッションのいずれかで `verify()` が成功した run を数える。`RUN_CLEAN` はすべてのセッションが `done` かつ `verify()` 成功の場合だけ数える |
| 1 タスク 1 新規セッション | **複数セッションを記録する**。タスク達成とセッション全体の健全性を分け、追加セッションの成功で最初の結果行を上書きしない。並列数は `--parallel`（既定 3、上限 3）、`--serial` のタスクは最後に 1 件ずつ。batch はマシンで起動順に1つずつ実行する（限界は DEVELOPMENT.ja.md）。並列数は行にないので、比較する回ではそろえる |
| `session: new`（使い捨てプロファイル） | 起動文で指定。実際の値（ログの `run_start.session`）は batch が照合しない |
| 質問・権限確認の扱い | AskUserQuestion には固定文を自動回答する（`research/auto-answer.ts`、行の `auto_answers`）。権限確認と文章での質問には回答しない。ただし権限モード auto では判定器がツール呼び出しを許可・拒否し、研究スキルの `allowed-tools` は一部を事前許可する |
| 失敗も記録し、自動再試行しない | 時間切れ・起動失敗も 1 行になる。ただし batch 自体が中断された実行は行が残らず、再実行でやり直される（セッション内の再計画は webhand の試行上限に従う） |
| 変える変数は 1 つ。条件が違う回は比較しない | **commit と agent 混在だけ強制**。DIR に HEAD と違う commit の行や異種 `agent` の行があれば停止し、開始時と各実行の直前に未コミット変更・未追跡ファイル（git の無視対象を除く）があるか、実行の間に HEAD が動いても停止する。再実行で飛ばす判定は `agent`・`task`・`n`・`profile`・`model` で、版や環境変数が違っても同じ DIR の行を流用するので、条件を変えたら新しい `--out` を使う |
| 直接呼び出し（`claude -p`・`codex exec`・`agy -p` など）と各社 API キー・SDK を使わない | 満たす。対話の CLI を端末で起動する |
| ユーザー環境の差を持ち込まない（指示ファイル・hook・プラグイン・ユーザースキル・自動メモリ・MCP を読み込まず、`AGENTS.md` は読む） | **一部**。管理設定、ログイン、リポジトリより上のフォルダの `CLAUDE.md` / `AGENTS.md`、ペインが引き継ぐ環境変数（`TYPESAFE_MODEL`・`WEBHAND_*` など）、端末の Chrome は残る。リポジトリ内の設定（プロジェクトの設定・スキル、`.webhand/runbooks`）は条件の一部で、読まれる |
| 項目を記録する | **一部**。下の表 |
| タスクのソースを読ませない | **指示のみ**（WebArena はデータセット・設定・実行記録の `Read` を拒否する設定を渡すが、実セッションで未確認）。研究スキルが `tasks/` を開くな・一覧するなと書くが、機械的な拒否は batch にもリポジトリの設定にも見当たらず、読んだかの検査もない |

### 記録する項目

`DIR/results.jsonl` の 1 行と、行の `log` が指す実行ログに分かれる。`log` とトップレベルの結果フィールドは、結果行を書いたセッションをそのまま保持する。`tasks/` の行は全セッションを `sessions`、実行の場所を `home` に持つ。論理タスクの`VERIFIED`はトップレベルまたはいずれかの記録セッションで`verify()`が成功したかを示す。`RUN_CLEAN`は全セッションで`run_end`・`status=done`・`verified=true`を要求し、未達のタスクは`RUN_NOT_CLEAN`、セッション記録が読めないrunは`RUN_CLEAN_UNCHECKED`に分ける。生ログとトップレベルの結果は変更せず、`MULTI_SESSION n/N`と後からの読み直し（`research/batch-sessions.ts`）は[DEVELOPMENT.ja.md](../../DEVELOPMENT.ja.md)を参照。

| 項目 | 場所と注意 |
| --- | --- |
| 結果 | `verified`、`attempts`（`run_end` がなければ null） |
| 時間 | `duration_ms`。タブ作成から、`run_end` 後の応答待ち（最大 60 秒）の終わりまで。5 秒間隔の確認 |
| ホストのトークン | `tokens`。取れなければ null。Claude Code は 4 区分（`input_tokens`・`output_tokens`・`cache_creation_input_tokens`・`cache_read_input_tokens`）、agy は 3 区分（`input_tokens`・`output_tokens`・`cache_read_tokens`、`cache_creation_input_tokens` は存在せず 0 埋めしない）で、両者は比較しない。Jev の分は実行ログの `run_end.providers` |
| 構成・モデル | `agent`（`claude` / `agy`、未指定時は呼び出し元から自動判定: Antigravity → `agy`、Claude Code → `claude`、通常端末 → `claude`）、`profile`（lean / full、agy は full のみ）、`model`。`model` は `[--model MODEL]` の指定値（省略時の既定は `claude`: `haiku`、`agy`: `gemini-4-hydrogen-medium`）で、実際に応答したモデルではない |
| commit | `commit`（HEAD）。起動直前は未コミット変更なし。実行中の変更は行になく、ログの `run_start.git.dirty` |
| 版 | `agent_version`（`claude` 時は `claude_version` も後方互換で併記）と `batch_node_version` は **batch プロセス側**の値。ペイン内の CLI・Node と同じとは限らない。Chrome の版は行になく、ログの `run_start.chrome` |
| Jev のモデル | 行になく、ログの `call` の `model`（応答にあればその値）。既定の指定は `jev-latest` で固定されない |
| 終了理由 | `end_reason`（`run_end`・`needs_input`・`timeout`・`herdr_error`・`launch_failed`）、`error` |
| 停止の有無 | `blocked`。5 秒間隔で herdr の状態を見るため、短い停止は漏れ得る |

起動前に失敗した行や `run_end` がない行は `log` が null で、ログ側の項目は取れないことがある。

## 2. Claude Code での実現方法

確認の欄: **試走** = CC 2.1.332・Claude Sonnet 5.5 の `hotel_filter`。1 回の試走は lean と full 各 1 実行で、`5ed9b5a`・`825cf59`・`12d5dcf` の 3 回（条件が違い、回の間は比較できない）。**静的** = CC 2.1.332 の実体を読んだ確認。**コード** = `batch.ts` が渡していることだけ（テストは偽の herdr）。

| 目的 | 指定・方法 | 確認 |
| --- | --- | --- |
| ユーザー・ローカル設定を外す（設定の env・hook・権限、プラグイン、ユーザー／同期スキル） | `--setting-sources project` | 静的。試走でスキル一覧にユーザー・同期・プラグイン由来がないことを確認。同期プラグインのダウンロード済み分は未確認 |
| 権限モードを固定 | `--permission-mode auto` | 試走。auto 非対応モデルは未確認（既定モデル `haiku` での `--permission-mode auto` 動作も実セッション未確認） |
| ユーザーの指示ファイルを外す | `--settings` の `claudeMdExcludes`（`~/.claude/**`） | 静的 + 試走（読み込んだ指示は `AGENTS.md` のみ） |
| MCP を外す | `--strict-mcp-config`（`--mcp-config` は渡さない） | コード |
| 自動メモリを切る | `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`（`env` コマンドと `--settings` の `env` の両方） | コード |
| 軽量構成（lean、既定） | `--tools Bash,Read,AskUserQuestion,Skill` と `disableBundledSkills`。`--full` は両方とも付けない | 試走（スキル一覧は lean 8 件、full 26 件） |
| 作業後の auto mode 設定の質問を出さない | `skillOverrides: {"auto-mode-setup": "off"}` | 静的 + 試走（12d5dcf で表示なし）。サーバー側の条件変化は否定できない |
| 研究スキルの起動 | 起動文 `/webhand-research NAME (session: new)`。`.claude/skills/` は `.agents/skills/` へのシンボリックリンク | 試走 |
| 実行ごとの状態の分離（ログ、サイト記憶、ユーザー手順書） | `WEBHAND_HOME` を `DIR/homes/` の実行専用フォルダにする | コード |
| セッションの特定とトークン | `--session-id` に UUID。`$CLAUDE_CONFIG_DIR`（既定 `~/.claude`）の `projects/*/ID.jsonl` と `ID/subagents/` の usage を message ID ごとに 1 回数える | 試走（値を記録） |
| 起動・状態・終了 | herdr の `tab create`（起動元のワークスペース）と `pane split`（リポジトリを cwd）、`pane run`、`pane get` の `agent_status`、`pane close`（自分のペインだけ）。終了はログの `run_end`、上限 20 分 | 試走（hook なしで `working`・`blocked` を検出） |
| 版の取得 | `claude --version`、`process.version` | 試走 |
| 認証と Jev のキー | 端末のログインと、ペインの `TYPESAFE_API_KEY` を使う | 試走 |

`--out` はリポジトリ外か git の無視対象でなければ拒否する。未追跡の文書なども未コミット扱いで拒否するので、専用の worktree から実行する。無視対象のファイルと、実行中に変えて戻したファイルは検出しない。

比較する回では `TYPESAFE_MODEL` で Jev のモデルを固定する。batch の起動時に指定してもペインには届かない（`batch.ts` がペインに渡す環境変数は `WEBHAND_HOME`、`CLAUDE_CODE_DISABLE_AUTO_MEMORY`、呼び出し側で指定した `WEBHAND_SCREENSHOTS`、WebArena の `WEBARENA_DATASET`・`WEBARENA_CONFIG` だけで、`pane split` に `--env` を付けない。herdr 0.9.3 では、呼び出し側だけに設定した値は新しいペインで未設定だった）。指定はペインのシェルが読む起動ファイル（例: `~/.bashrc` の `export`）で実行前に行う。webhand は `process.env.TYPESAFE_MODEL`（なければ `jev-latest`）を使うが、ペインの値が `claude` を経て webhand に届くことは実セッションで未確認、herdr サーバー側の環境変数で指定する方法も未確認なので、実行後に各ログの `call` の `model` を確かめる。モデルは行にも再実行の判定にも含まれないので、変えるときは新しい `--out` を使う。

## 3. agy 対応の調査結果と採用仕様

リポジトリ内の構成と、今回の agy（Antigravity CLI）調査で確認した前提:

- `.antigravity-plugin/plugin.json`: プラグインのマニフェスト（名前・版・説明など）。
- `hooks.json`（ルート）と `hooks/ask-allow-control.mjs`: `run_command` の PreToolUse で `--allow-control` を含む webhand コマンドに `force_ask` を返す（`tests/hook.test.ts` は入力を模した単体テスト）。ただし、プラグイン未導入のプロジェクト単体実行ではルートの `hooks.json` は読み込まれない（探索先は `.agents/hooks.json`）。
- `.agents/skills/webhand-research/SKILL.md` などの研究スキル本体: プラグイン未導入でも `.agents/skills/` から自動読込される。ただし frontmatter の `allowed-tools` は Antigravity 仕様外のため効かず、本文の `AskUserQuestion`（agy では `ask_question`）も `research/auto-answer.ts` と互換性がない。
- `DEVELOPMENT.ja.md`: `agy plugin validate .` と `agy plugin install .` の手順。`--strict` の想定内警告として、ルートの `AGENTS.md`（開発者向け規則）と `hooks/hooks.json`（Claude Code 用）が挙がる。

確認区分: **試走** = agy 1.5.20・`gemini-4-neon-medium` による `hotel_filter` 2 回（1 回目 `8a25c69` は `proceed-in-sandbox` での失敗記録、2 回目 `bfe1448` は `always-proceed` での成功記録）。**静的** = CLI 仕様・ヘルプ・設定挙動・リポジトリ構成の確認。**コード** = `research/batch.ts` の採用仕様（単体テスト・モック前提）。**実セッション試走で要確認** = 未実施で今後確認が必要な点。

| 項目 | 調査結果と採用仕様 | 確認区分 |
| --- | --- | --- |
| 起動と指示の渡し方 | `agy -i "<起動文>"`（`--prompt-interactive`）、`--model <ID>`、`--mode auto`、`--settings "<JSON>"` を使用する（`agy -p` は使用禁止）。 | 試走（`/webhand-research hotel_filter (session: new)` 展開・完走を確認） |
| スキルの配置と呼び出し | `.agents/skills/webhand-*` はプラグイン未導入で自動読込される。`SKILL.md` の `allowed-tools` は Antigravity 仕様外のため効かず、`--settings` の `permissions.allow`（`command(...)`）で代替する。 | 静的 + 試走（プラグイン未導入でのスキル自動展開・完走を確認） |
| `AGENTS.md` を読む | リポジトリの `AGENTS.md` はプラグイン未導入で自動読込される。 | 静的 |
| 設定の分離（最重要制約） | Claude Code の `--setting-sources project`・`--strict-mcp-config`・`claudeMdExcludes`・`CLAUDE_CODE_DISABLE_AUTO_MEMORY` に相当する公式指定がない。ユーザー側の `~/.gemini/GEMINI.md`・導入済みプラグイン（rtk 等）・ユーザースキル・ユーザーフック（`~/.gemini/config/hooks.json` 等）・MCP は残る。リポジトリルートの `hooks.json` はプラグイン未導入では無効（探索先は `.agents/hooks.json`）。 | 静的 |
| 権限モード・保護・`ask_question` | `--mode auto` に加え、`--settings` で `toolPermission`（`"always-proceed"`）、`artifactReviewPolicy`（`"always-proceed"`）、`trustedWorkspaces`、`permissions.allow`（`command(...)`）を指定する。`proceed-in-sandbox` では Linux の terminal sandbox が `127.0.0.1` loopback を隔離し Chrome CDP 接続（特に `finish` 内の `verify()`）を阻害したため `always-proceed` を採用する（`Deny > Ask > Allow` により `permissions.deny` は有効）。`ask_question` は `research/auto-answer.ts` と非互換のため初期対応では自動回答を入れず、herdr の `blocked` 検出（`end_reason: "needs_input"`）に任せる。 | 試走（`trust_prompt` 回避、`blocked: false`、`always-proceed` での `verified: true` 完走を確認。`ask_question` 停止は未試走） |
| ツール限定（lean 相当） | `--tools` 等のツール限定 CLI 指定がないため、agy は単一構成（`--full` 相当、`profile: "full"`）として運用する。 | 静的 / コード |
| タスクのソースを読ませない | WebArena 実行時は `--settings` の `permissions.deny` に `read_file(...)` と `command(regex:...)` を指定してデータセット・設定・実行記録の参照を拒否する。`tasks/` は指示のみ。 | 静的 / コード（実セッションでの拒否動作は未確認） |
| セッション ID とトークン | `--session-id` 指定不可のため、`herdr pane get` の `agent_session.value` から取得する。`${ANTIGRAVITY_APP_DATA_DIR}/brain/<id>/.system_generated/logs/transcript.jsonl` の `PLANNER_RESPONSE`（`step_index` で重複排除）と、親 transcript 内の `invoke_subagent` 結果に含まれる `conversationId` を再帰走査し、`input_tokens`・`output_tokens`・`cache_read_tokens` の 3 区分を集計する（`cache_creation_input_tokens` は存在せず 0 埋めしない）。Claude Code の 4 区分とは比較しない。 | 試走（`agent_session` 取得と親 `transcript.jsonl` 10 行の 3 区分集計を確認。subagent 再帰は単体テストのみ） |
| 状態検出と終了 | herdr の画面認識ベースの `agent_status`（`working` / `idle` / `done` / `blocked`）を利用する。質問・権限待ちは `blocked`（`end_reason: "needs_input"`）として扱う。 | 試走（`working` / `done` と `run_end` 終了を確認。`blocked` 停止は未試走） |
| 版の取得 | `agy --version` で取得する（Claude Code 同様、batch プロセス側の値）。 | 試走（`1.5.20` 記録） |

### `research/batch.ts` の agy 対応仕様

- `--agent claude|agy` を追加（未指定時は呼び出し元から自動判定: Antigravity → `agy`、Claude Code → `claude`、通常端末 → `claude`）。
- `[--model MODEL]` を省略可能にし、未指定時はエージェントごとの既定モデル（`claude`: `haiku`、`agy`: `gemini-4-hydrogen-medium`）を使用する（`--model ""` の空文字指定は拒否。なお `haiku` での `--permission-mode auto` 動作は実セッション未確認）。
- `results.jsonl` の各行に `agent`・`agent_version` を記録する（`agent` が `claude` のときは後方互換のため `claude_version` も併記）。
- 既存の `results.jsonl` に異種 `agent` が含まれる `--out` は起動時に拒否する（同一 `--out` 内での混在を禁止）。
- 再実行スキップ判定キーに `agent` を追加する（`agent`・`task`・`n`・`profile`・`model`）。
- agy 実行時は単一構成（`profile: "full"`）として扱う。

エージェントが違う結果は条件が複数違う（トークン区分、ユーザー環境設定・フック・プラグインの残存、lean 構成の有無など）ため、Claude Code の回と 1 変数の比較にはしない。

### 最小実セッション試走の記録（2026-11-29）

1. **1 回目（`8a25c69`、`toolPermission: "proceed-in-sandbox"`）**
   - 条件: `node research/batch.ts --agent agy --tasks hotel_filter --model gemini-4-neon-medium --out /tmp/webhand-agy-trial-20261129-125945 --parallel 1`（`agy 1.5.20`）
   - 結果: `status: "done"`、`end_reason: "run_end"`、`blocked: false`、**`verified: false`**、`attempts: 1`、`duration_ms: 160226`、実 Jev 呼び出し 6 回で `GOAL_REPORTED` 到達。
   - 取得値: `session_id: "f1ad6f5b-4ac1-436c-9bc7-e170115a4eb5"`、`tokens: {"input_tokens": 61327, "output_tokens": 3598, "cache_read_tokens": 166940}`（`transcript.jsonl` の `PLANNER_RESPONSE` 10 行と一致）。
   - 原因と修正: `proceed-in-sandbox` 下では Linux terminal sandbox が `127.0.0.1` loopback を隔離するため、`start`・`observe`・`replan` の初回が失敗してホスト側が `BypassSandbox: true` で再実行した一方、`finish` が sandbox 内で実行され `verify()` の CDP 接続（`127.0.0.1:45467`）が `ECONNREFUSED` で失敗した。これを踏まえ `toolPermission: "always-proceed"` へ修正した。
2. **2 回目（`bfe1448`、`toolPermission: "always-proceed"`）**
   - 条件: `node research/batch.ts --agent agy --tasks hotel_filter --model gemini-4-neon-medium --out /tmp/webhand-agy-retrial-20261129-133045 --parallel 1`（`agy 1.5.20`）
   - 結果: `status: "done"`、`end_reason: "run_end"`、`blocked: false`、**`verified: true`**、`attempts: 1`、`duration_ms: 65099`、実 Jev 呼び出し 6 回（5 操作で `GOAL_REPORTED` 到達）。
   - 取得値: `session_id: "3a9a1593-740a-4428-b2a4-a8434ca89d45"`、`tokens: {"input_tokens": 52185, "output_tokens": 2848, "cache_read_tokens": 94798}`。

### 引き続き実セッションで未確認の点

- WebArena 実走時の `permissions.deny`（`read_file(...)`・`command(regex:...)`）による参照拒否の挙動（`always-proceed` 下での `Deny > Ask > Allow` 適用含む）。
- `ask_question`・権限確認・タイムアウト発生時の herdr `blocked` 検出と `needs_input` / `timeout` 終了。
- subagent（`invoke_subagent`）が起動した実セッションでの再帰トークン集計。

## 4. 未確認点（Claude Code）

- main の checkout からの実行（試走は worktree）。
- 実セッションでの時間切れと、質問・権限確認での停止。
- 実セッションでの複数タスク・複数回の連続実行。
- 他の端末（初回通知、同期プラグイン、上位フォルダの指示ファイル）。
- 時間切れ後に残る Chrome と、batch を Ctrl-C で止めたあとのペイン（どちらも後始末は未実装）。
