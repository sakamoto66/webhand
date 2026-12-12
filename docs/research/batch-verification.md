# 一括検証の前提（acpx 経由）

`research/batch.ts` で `tasks/` の研究タスクを一括実行するときの前提と、ホストエージェント（claude・codex・agy・opencode・pi）を **acpx** で起動して同じ検証をするための仕様・制約をまとめる。使い方は [DEVELOPMENT.ja.md](../../DEVELOPMENT.ja.md)、規則の正は [AGENTS.md](../../AGENTS.md)。

2026-12-12 時点。acpx 0.24.0 の実機調査（claude・agy・opencode）をもとにした仕様で、実装後の実機確認は §4 の未確認項目に残す。2026-11 までの端末ペイン経由の実行（対話 CLI の起動、`research/auto-answer.ts`、`blocked`）は廃止した。その `results.jsonl` とは項目が非互換なので、比較せず新しい `--out` を使う。

## 1. どのエージェントでも共通の前提

| 前提 | 現状 |
| --- | --- |
| 成功は `verify()` のみ（`DONE`・`status` は申告） | 満たす。`VERIFIED` は記録されたタスクセッションのいずれかで `verify()` が成功した run を数える。`RUN_CLEAN` はすべてのセッションが `done` かつ `verify()` 成功の場合だけ数える |
| 1 タスク 1 新規セッション | **複数セッションを記録する**。タスク達成とセッション全体の健全性を分け、追加セッションの成功で最初の結果行を上書きしない。並列数は `--parallel`（既定 3、上限 3、子プロセス）、`--serial` のタスクは最後に 1 件ずつ。batch はマシンで起動順に1つずつ実行する（限界は DEVELOPMENT.ja.md）。並列数は行にないので、比較する回ではそろえる |
| `session: new`（使い捨てプロファイル） | 起動文で指定。実際の値（ログの `run_start.session`）は batch が照合しない。acpx は `exec`（保存セッションを作らない1ターン）で起動する |
| 質問・権限確認の扱い | 権限は `--approve-all` で全許可。質問に答える仕組みはない（固定文を送る追加ターンも実装しない）。`run_end` がなく、`end_turn` で止まり、最後の発言が `?` か `？` で終わる実行は `needs_input`（コードの判定。実機で質問を起こしていない）とし、成功に数えない。判定は `run_end` の有無で足り、最終判断は `verify()` |
| 失敗も記録し、自動再試行しない | 時間切れ（acpx の終了コード 3、または上限の 2 分後に batch が kill）・起動失敗も 1 行になる。ただし batch 自体が中断された実行は行が残らず、再実行でやり直される（セッション内の再計画は webhand の試行上限に従う） |
| 変える変数は 1 つ。条件が違う回は比較しない | **commit と agent 混在だけ強制**。DIR に HEAD と違う commit の行や異種 `agent` の行があれば停止し、開始時と各実行の直前に未コミット変更・未追跡ファイル（git の無視対象を除く）があるか、実行の間に HEAD が動いても停止する。再実行で飛ばす判定は `agent`・`task`・`n`・`profile`・`model` で（acpx では `profile` の lean は「同梱スキル無効」だけで、旧と同じ意味ではない）、版や環境変数が違っても同じ DIR の行を流用するので、条件を変えたら新しい `--out` を使う |
| 直接呼び出し（`claude -p`・`codex exec`・`agy -p` など）と各社 API キー・SDK を使わない | **研究検証に限り acpx 経由を許可**（AGENTS.md）。サブスクのログインのみ。子の環境は許可リスト方式（モデルの API キー・ライセンスキー・トークン・呼び出し元のセッション印は渡さない。`TYPESAFE_API_KEY`・各ホストの設定フォルダ・プロキシ・システム変数は渡す。この環境のシェルには `OPENAI_API_KEY`・`GEMINI_API_KEY` がある）。配布する CLI とスキルは対象外 |
| ユーザー環境の差を持ち込まない | **エージェントごとに一部**。acpx のオプションと環境変数で可能な範囲だけ分け、残りは行の `isolation` に記録する（§2） |
| 項目を記録する | **一部**。下の表 |
| タスクのソースを読ませない | **ガード付きタスク（WebArena など）は claude で機械的に拒否**（実行 cwd の `.claude/settings.json` の `permissions.deny`。`--approve-all` 付きでも `Read` と `Bash(cat 期待値ファイル)` が拒否されることを実機で確認）。claude 以外ではガードを強制できず、開始時に `WARNING: <agent> cannot enforce the guard` を出す。`tasks/` のタスクには guard がない。実行 cwd はチェックアウトのコピー（`tests`・`docs`・`.git` などは含めないが、`tasks/` と `research/` は含む）なので、`verify()` を含むソースが cwd に残る。研究スキルの指示で読まないようにしているだけで、読んだかの検査もない |

### 記録する項目

`DIR/results.jsonl` の 1 行と、行の `log` が指す実行ログに分かれる。`log` とトップレベルの結果フィールドは、結果行を書いたセッションをそのまま保持する。`tasks/` の行は全セッションを `sessions`、実行の場所を `home` に持つ。論理タスクの `VERIFIED` はトップレベルまたはいずれかの記録セッションで `verify()` が成功したかを示す。`RUN_CLEAN` は全セッションで `run_end`・`status=done`・`verified=true` を要求し、未達のタスクは `RUN_NOT_CLEAN`、セッション記録が読めない run は `RUN_CLEAN_UNCHECKED` に分ける。生ログとトップレベルの結果は変更せず、`MULTI_SESSION n/N` と後からの読み直し（`research/batch-sessions.ts`）は [DEVELOPMENT.ja.md](../../DEVELOPMENT.ja.md) を参照。

| 項目 | 場所と注意 |
| --- | --- |
| 結果 | `verified`、`attempts`（`run_end` がなければ null） |
| 時間 | `duration_ms`。acpx の起動から終了まで。順番待ちは含まない。上限は acpx の `--timeout` 20 分で、batch は 2 分後に kill する |
| ホストのトークン | `usage`（acpx の `--format json` の終端 `result.usage` をそのまま。取れなければ null。`USAGE` 行に合計と取れなかった run 数）。claude は `inputTokens`・`outputTokens`・`cachedReadTokens`・`cachedWriteTokens`、agy と opencode は `inputTokens`・`outputTokens`・`thoughtTokens`（cache は 0 固定に見える）。区分がエージェントで違うので比較しない。codex・pi は未確認。Jev の分は実行ログの `run_end.providers` |
| 構成・モデル | `agent`（`claude` / `codex` / `agy` / `opencode` / `pi`）、`profile`、`model`。`model` は `[--model MODEL]` の指定値で、実際に応答したモデルではない |
| acpx | `acpx_version`（`research/batch/acpx.ts` の `ACPX_VERSION`＝0.24.0、開始時に `--version` で照合）、`adapter`・`adapter_pinned`（claude は 0.95.0 に固定、codex・pi は範囲指定のまま）、`agent_launch`、`agent_version`（agy・opencode のみ）、`agent_confirmed`（batch でタスクを実行した実績があるホストだけ true）、`exit_code`（0・1・2・3=時間切れ・5=権限拒否・130）、`stop_reason`、`acp_session_id`、`acpx_log`（`DIR/acpx/TASK-N.ndjson`）、`acpx_error` |
| 分離 | `isolation` = `{applied, not_applied}`（§2）。エージェントごとに異なる |
| commit | `commit`（HEAD）。起動直前は未コミット変更なし。実行中の変更は行になく、ログの `run_start.git.dirty` |
| 版 | Chrome の版は行になく、ログの `run_start.chrome`。`batch_node_version` は batch プロセスの Node |
| Jev のモデル | 行になく、ログの `call` の `model`（応答にあればその値）。既定の指定は `jev-latest` で固定されない |
| 終了理由 | `end_reason`（`run_end`・`timeout`・`interrupted`・`permission_denied`・`acpx_error`・`needs_input`・`no_run_end`・`launch_failed`）、`error`。`run_end` があれば終了コードが非 0 でも `run_end` |

起動前に失敗した行や `run_end` がない行は `log` が null で、ログ側の項目は取れないことがある。`blocked`・`tokens`・`auto_answers`・`session_id`・`restarts`・`claude_version`・`opencode_version`・`launch` は廃止した（権限は全許可、質問は `needs_input`）。

acpx の `--format json` の出力には、claude のアカウントのメールアドレスと組織名（`_auth/status_update`）が出る。保存・共有する前に除去し、`runs/` など git の無視対象に置く。コミットしない。

## 2. acpx での起動と分離

実行は `acpx --approve-all --format json --timeout <秒> --cwd <dir> <agent> exec "<起動文>"`。各実行の標準出力は `--out` 配下の実行ごとのログファイルに保存し、進捗は端末の表（`research/progress.ts`）に出す。

| 目的 | 指定・方法 | 確認 |
| --- | --- | --- |
| 版の固定 | `ACPX_VERSION`（0.24.0）を `npx -y acpx@0.24.0` で実行し、開始時に `--version` で照合。claude のアダプタは `--agent "npx -y @agentclientprotocol/claude-agent-acp@0.95.0"` で固定（`^0.95.0` の解決先は 0.95.0 のみ） | claude で実機確認 |
| エージェントの起動 | `claude`（上記）、`codex`=`codex`、`pi`=`pi`（アダプタは acpx 内蔵の範囲指定）、`agy`=`--agent "agy acp"`、`opencode`=`--agent "<which の絶対パス> acp"`。`acpx antigravity`・`acpx opencode` は動かない | claude は batch 経由で実機確認。agy・opencode は probe で起動のみ、batch 経由は**未実行**。codex・pi は**未確認** |
| 研究スキルの起動 | 起動文 `/webhand-research NAME (session: new)`（`pi` は `/skill:NAME`）。実行 cwd は実行ごとのチェックアウトのコピー（`AGENTS.md`・`CLAUDE.md`・`tests`・`docs`・`state`・`runs`・`.git` を含めず、`node_modules` はリンク）。シンボリックリンクだと `node research/webhand.ts` が動かないのでコピー | claude で実機確認（tasks/ 3 件、WebArena 1 件） |
| ユーザー設定・ユーザー指示 | acpx が設定源を project・local に固定。`~/.claude/**` は `claudeMdExcludes`。スキルは cwd の `.claude/skills` のみ。自動メモリは切る | claude で `applied`（コードの指定。個別の実機確認は**未実施**） |
| 環境変数 | 許可リスト方式で子に渡す。モデル API キー等は渡さない（子の環境にモデル API キー 0 個、`TYPESAFE_API_KEY` 1 個を実機確認） | claude で実機確認 |
| guard | 実行 cwd の `.claude/settings.json` の `permissions.deny`（ガード付きタスクのみ） | claude で実機確認（`--approve-all` 付きでも `Read`・`Bash(cat …)` を拒否、フック不要）。claude 以外では**不可**（警告） |
| 渡せないもの | `--setting-sources`、`--strict-mcp-config`、`--permission-mode`、`--tools`、`--session-id`、agy・opencode・pi の各設定 | `isolation.not_applied`（`tools`・`permission_mode`・`ask_user_question`・`mcp`）に記録。`--full` は claude の同梱スキルを残すだけの意味に縮小 |
| 権限と質問 | `--approve-all`。claude は AskUserQuestion がなく本文で質問して `end_turn`、agy は `ask_question` を本文に出して `end_turn`、opencode は `question` が failed で `end_turn` | probe で確認（batch 経由は未実行）。codex・pi は未確認 |
| 時間切れ | acpx `--timeout 1200`（終了コード 3）。batch は 2 分後に kill | 短い `--timeout` で終了コード 3 を確認。ツール実行中の挙動と kill の実機は**未確認**（kill はユニットのみ） |
| トークン | 終端 `result.usage` をそのまま `usage` に記録 | claude は batch 経由で確認。agy・opencode は probe。codex・pi は未確認 |
| 並列 | 子プロセスで `acpx exec` を同時に起動（最大 3） | claude の 3 並列を batch 経由で実機確認（衝突なし） |
| ログ | `--format json` を `DIR/acpx/TASK-N.ndjson` に保存。`_auth/status_update` 行を落とし、他のメールは `[email]` に置換。stderr も同様 | `_auth/status_update` 以外の行に組織名が出ないことは**未確認**（メールは正規表現で置換）。保存ログにメールがないことは確認 |
| 進捗 | run ごとにダッシュボードの表を端末に出す。ダッシュボードは自動で開かない（別端末で `node research/progress.ts`） | コード |

`--out` はリポジトリ外か git の無視対象でなければ拒否する。未追跡の文書なども未コミット扱いで拒否するので、専用の worktree から実行する。無視対象のファイルと、実行中に変えて戻したファイルは検出しない。

比較する回では `TYPESAFE_MODEL` で Jev のモデルを固定する。acpx は親の環境を子へ継承するので、batch を起動するシェルで指定すれば届く見込みだが、webhand までの到達は実機で未確認なので、実行後に各ログの `call` の `model` を確かめる。モデルは行にも再実行の判定にも含まれないので、変えるときは新しい `--out` を使う。

## 3. エージェントごとの差

| エージェント | 起動 | usage | 質問 | 備考 |
| --- | --- | --- | --- | --- |
| claude | claude-agent-acp 0.95.0（固定） | 取れる（4 区分、cost あり） | AskUserQuestion なし。本文で質問して `end_turn` | サブスク（Claude Pro）で動作 |
| agy | `--agent "agy acp"` | 取れる（`thoughtTokens` あり） | `ask_question` を本文に出して `end_turn`。回答は待たない | 質問で止まれば `needs_input`。batch 経由は未実行。既定モデル `gemini-4-hydrogen-low` |
| opencode | `--agent "<絶対パス> acp"` | 取れる（`thoughtTokens` あり、cost は 0） | `question` が failed、本文で報告して `end_turn` | batch 経由は未実行。モデルは依頼元セッションの選択（プロバイダの確認は未実施） |
| codex | `acpx codex` | 未確認 | 未確認 | この機械では未ログイン。アダプタの起動は成功し認証で停止 |
| pi | `acpx pi` | 未確認 | 未確認 | この機械では `~/.pi/agent/auth.json` が空で認証で停止 |

エージェントが違う結果は条件が複数違う（トークン区分、設定の分離の程度、ツール構成など）ため、1 変数の比較にはしない。

## 4. 未確認点

2026-12-12 の実機は claude のみ（サブスクのログイン）。

- codex・pi の実機（この機械は未ログイン。コードと表だけ）。
- agy・opencode は probe では `--agent` で起動できたが、**本実装（batch）経由のタスク実行は未実行**（行は `agent_confirmed=false`）。agy・opencode・pi でのスラッシュコマンドと、質問時の挙動の batch 経由の確認も未実施。
- `--timeout`（20 分）がツール実行中にどう働くか。batch の kill（上限 + 2 分、SIGTERM のあと残っていれば SIGKILL）、SIGINT・SIGTERM での後始末（実行の停止、作業ディレクトリの削除、終了コード 130・143）、アダプタの事前取得（並列で同時に取得しないため。失敗しても無視する）は、実プロセスでは未確認（ユニットのみ）。
- `needs_input` の判定（最後の発言が質問で終わる）は、実機で質問を起こしていない（ユニットのみ）。
- `HOME` / `CLAUDE_CONFIG_DIR` を分けた場合の認証の持ち越し（使っていない。分けない）。
- agy・opencode・pi・codex の並列。`--mcp-config` と `--strict-mcp-config`、`--allowed-tools` と `--tools` の同等性（使っていない）。
- 親の環境に `CLAUDE_CONFIG_DIR` 等が無い他ユーザーの環境、Windows。
- guard は claude 以外で不可。ガード付きタスクを claude 以外で動かすと警告だけを出す。
- npx のキャッシュが無い環境での初回起動時間（約 14 秒）。ネットワークとサブスクのログインが必要。
- main の checkout からの実行、他の端末（初回通知、同期プラグイン）。
- 時間切れ後に残る Chrome と、batch を Ctrl-C で止めたあとの子プロセス（後始末は未実装）。
