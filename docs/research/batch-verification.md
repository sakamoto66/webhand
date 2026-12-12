# 一括検証の前提（acpx 経由）

`research/batch.ts` で `tasks/` の研究タスクを一括実行するときの前提と、ホストエージェント（claude・codex・agy・opencode・pi）を **acpx** で起動して同じ検証をするための仕様・制約をまとめる。使い方は [DEVELOPMENT.ja.md](../../DEVELOPMENT.ja.md)、規則の正は [AGENTS.md](../../AGENTS.md)。

2026-12-12 時点。acpx 0.24.0 の実機調査（claude・agy・opencode）をもとにした仕様で、実装後の実機確認は §4 の未確認項目に残す。2026-11 までの端末ペイン経由の実行（対話 CLI の起動、`research/auto-answer.ts`、`blocked`）は廃止した。その `results.jsonl` とは項目が非互換なので、比較せず新しい `--out` を使う。

## 1. どのエージェントでも共通の前提

| 前提 | 現状 |
| --- | --- |
| 成功は `verify()` のみ（`DONE`・`status` は申告） | 満たす。`VERIFIED` は記録されたタスクセッションのいずれかで `verify()` が成功した run を数える。`RUN_CLEAN` はすべてのセッションが `done` かつ `verify()` 成功の場合だけ数える |
| 1 タスク 1 新規セッション | **複数セッションを記録する**。タスク達成とセッション全体の健全性を分け、追加セッションの成功で最初の結果行を上書きしない。並列数は `--parallel`（既定 3、上限 3、子プロセス）、`--serial` のタスクは最後に 1 件ずつ。batch はマシンで起動順に1つずつ実行する（限界は DEVELOPMENT.ja.md）。並列数は行にないので、比較する回ではそろえる |
| `session: new`（使い捨てプロファイル） | 起動文で指定。実際の値（ログの `run_start.session`）は batch が照合しない。acpx は `exec`（保存セッションを作らない1ターン）で起動する |
| 質問・権限確認の扱い | 権限は `--approve-all` で全許可。質問に答える仕組みはない（固定文を送る追加ターンも実装しない）。`run_end` がなく本文が質問で終わった実行は `needs_input` とし、成功に数えない。判定は `run_end` の有無で足り、最終判断は `verify()` |
| 失敗も記録し、自動再試行しない | 時間切れ（acpx の終了コード 3）・起動失敗も 1 行になる。ただし batch 自体が中断された実行は行が残らず、再実行でやり直される（セッション内の再計画は webhand の試行上限に従う） |
| 変える変数は 1 つ。条件が違う回は比較しない | **commit と agent 混在だけ強制**。DIR に HEAD と違う commit の行や異種 `agent` の行があれば停止し、開始時と各実行の直前に未コミット変更・未追跡ファイル（git の無視対象を除く）があるか、実行の間に HEAD が動いても停止する。再実行で飛ばす判定は `agent`・`task`・`n`・`profile`・`model` で、版や環境変数が違っても同じ DIR の行を流用するので、条件を変えたら新しい `--out` を使う |
| 直接呼び出し（`claude -p`・`codex exec`・`agy -p` など）と各社 API キー・SDK を使わない | **研究検証に限り acpx 経由を許可**（AGENTS.md）。サブスクのログインのみ。起動時に `ANTHROPIC_API_KEY`・`OPENAI_API_KEY`・`GEMINI_API_KEY` と同種の `*_API_KEY` を子の環境から外す（この環境のシェルには `OPENAI_API_KEY`・`GEMINI_API_KEY` がある）。配布する CLI とスキルは対象外 |
| ユーザー環境の差を持ち込まない | **エージェントごとに一部**。acpx のオプションと環境変数で可能な範囲だけ分け、残りは行の `isolation` に記録する（§2） |
| 項目を記録する | **一部**。下の表 |
| タスクのソースを読ませない | **指示のみ**（WebArena はデータセット・設定・実行記録の `Read` を拒否する設定を実行 cwd の設定ファイルで渡す計画だが、効くかは未確認）。研究スキルが `tasks/` を開くな・一覧するなと書くが、機械的な拒否は確認できておらず、読んだかの検査もない |

### 記録する項目

`DIR/results.jsonl` の 1 行と、行の `log` が指す実行ログに分かれる。`log` とトップレベルの結果フィールドは、結果行を書いたセッションをそのまま保持する。`tasks/` の行は全セッションを `sessions`、実行の場所を `home` に持つ。論理タスクの `VERIFIED` はトップレベルまたはいずれかの記録セッションで `verify()` が成功したかを示す。`RUN_CLEAN` は全セッションで `run_end`・`status=done`・`verified=true` を要求し、未達のタスクは `RUN_NOT_CLEAN`、セッション記録が読めない run は `RUN_CLEAN_UNCHECKED` に分ける。生ログとトップレベルの結果は変更せず、`MULTI_SESSION n/N` と後からの読み直し（`research/batch-sessions.ts`）は [DEVELOPMENT.ja.md](../../DEVELOPMENT.ja.md) を参照。

| 項目 | 場所と注意 |
| --- | --- |
| 結果 | `verified`、`attempts`（`run_end` がなければ null） |
| 時間 | `duration_ms`。acpx の起動から終了まで。順番待ちは含まない |
| ホストのトークン | `usage`（acpx の `--format json` の終端 `result.usage`）。取れなければ null。claude は `inputTokens`・`outputTokens`・`cachedReadTokens`・`cachedWriteTokens`、agy と opencode は `inputTokens`・`outputTokens`・`thoughtTokens`（cache は 0 固定に見える）。区分がエージェントで違うので比較しない。codex・pi は未確認。Jev の分は実行ログの `run_end.providers` |
| 構成・モデル | `agent`（`claude` / `codex` / `agy` / `opencode` / `pi`）、`profile`、`model`。`model` は `[--model MODEL]` の指定値で、実際に応答したモデルではない |
| acpx | acpx の版（定数1か所で `npx acpx@X.Y.Z` に固定）、アダプタの版（固定できたか。固定できなければ「未確認」）、エージェントの起動名、acpx の終了コード（0・1・2・3=時間切れ・5=権限拒否・130）、`stopReason` |
| 分離 | `isolation`。分離できた項目（例: ユーザー設定、ユーザーの `CLAUDE.md`、環境変数）とできなかった項目（例: ユーザー指示、MCP、スキルの範囲、ツールの絞り込み、権限モード）。エージェントごとに異なる。項目名は acx-wk-core の確定後に追記する |
| commit | `commit`（HEAD）。起動直前は未コミット変更なし。実行中の変更は行になく、ログの `run_start.git.dirty` |
| 版 | Chrome の版は行になく、ログの `run_start.chrome`。`batch_node_version` は batch プロセスの Node |
| Jev のモデル | 行になく、ログの `call` の `model`（応答にあればその値）。既定の指定は `jev-latest` で固定されない |
| 終了理由 | `end_reason`（`run_end`・`needs_input`・`timeout`・`launch_failed` など）、`error` |

起動前に失敗した行や `run_end` がない行は `log` が null で、ログ側の項目は取れないことがある。`blocked` は廃止した（権限は全許可、質問は `needs_input`）。

acpx の `--format json` の出力には、claude のアカウントのメールアドレスと組織名（`_auth/status_update`）が出る。保存・共有する前に除去し、`runs/` など git の無視対象に置く。コミットしない。

## 2. acpx での起動と分離

実行は `acpx --approve-all --format json --timeout <秒> --cwd <dir> <agent> exec "<起動文>"`。各実行の標準出力は `--out` 配下の実行ごとのログファイルに保存し、進捗は端末の表（`research/progress.ts`）に出す。

| 目的 | 指定・方法 | 確認 |
| --- | --- | --- |
| 版の固定 | `npx acpx@X.Y.Z`（exact、定数1か所）。行に acpx 版を記録 | 0.24.0 で起動を確認。アダプタ（claude-agent-acp は `^0.95.0` の範囲指定）の固定は未確認 |
| エージェントの起動名 | `claude`=`claude`、`codex`=`codex`、`pi`=`pi`、`agy`=`--agent "agy acp"`、`opencode`=`--agent "<絶対パス> acp"` | claude・agy・opencode は実機で動作。`acpx antigravity`・`acpx opencode` は動かない。codex・pi は**未確認** |
| 研究スキルの起動 | 起動文 `/webhand-research NAME (session: new)`。claude が読むスキルは **cwd の `.claude/skills` だけ**（ユーザースキル・プラグインは読まれない）。実行 cwd にリポジトリの `.claude/skills` を用意する | 簡単なスキルは実機で動作。`/webhand-research NAME` そのものは**未確認** |
| ユーザー設定・ユーザーの `CLAUDE.md` を外す | acpx が claude の設定源を project・local に固定する（`ACPX_CLAUDE_INCLUDE_USER_SETTINGS=1` を付けた場合だけ user を読む）ので既定で外れる | 静的（ソース） |
| 環境変数 | 親の環境がアダプタ→エージェントへ継承される。`WEBHAND_HOME`・`CLAUDE_CODE_DISABLE_AUTO_MEMORY`・`WEBHAND_SCREENSHOTS` などを渡す。`*_API_KEY` は外す | 継承は実機で確認。`HOME`・`CLAUDE_CONFIG_DIR` を分けた場合の認証の持ち越しは**未確認** |
| フック・deny・env の代替 | acpx から `--settings` は渡せない。実行 cwd の `.claude/settings.json`（project 源）に生成する案 | **未確認**（発火の確認が必要） |
| 渡せないもの | `--setting-sources`、`--strict-mcp-config`、`--permission-mode`、`--tools`、`--session-id`。agy・opencode・pi の各設定（agy の `--settings`・`--mode`、opencode の hangup 対策、pi の拒否リスト） | 渡せない（acpx のオプションにない）。代替は cwd の設定ファイルか、できなければ `isolation` に記録 |
| 実行 cwd と guard | 実行ごとの cwd を用意し、期待値ファイルの読み取り拒否（guard）を cwd の設定で代替する案。効かない場合はその事実を `isolation` と本書に記録する | **未確認**（guard は検証の完全性に関わる） |
| 権限と質問 | `--approve-all`。claude には AskUserQuestion がなく本文で質問して `end_turn`、agy は `ask_question` を本文に出して `end_turn`、opencode は `question` が failed で本文に報告して `end_turn` | 実機で確認（claude・agy・opencode）。codex・pi は未確認 |
| 時間切れ | `--timeout <秒>`、終了コード 3 | 実機で確認（短い `--timeout` での応答待ち）。ツール実行中の挙動は**未確認** |
| トークン | 終端 `result.usage`。claude は sessionId があればトランスクリプト集計も流用できる見込み | claude・agy・opencode は実機で確認。codex・pi は未確認 |
| 並列 | 子プロセスで同時に `acpx exec` を起動 | claude の同一 cwd での 3 並列は実機で確認（応答は混ざらず、ロック競合なし）。実行ごとに cwd を分けると、Claude Code 側のプロジェクト設定とトランスクリプトの共有も避けられる |

`--out` はリポジトリ外か git の無視対象でなければ拒否する。未追跡の文書なども未コミット扱いで拒否するので、専用の worktree から実行する。無視対象のファイルと、実行中に変えて戻したファイルは検出しない。

比較する回では `TYPESAFE_MODEL` で Jev のモデルを固定する。acpx は親の環境を子へ継承するので、batch を起動するシェルで指定すれば届く見込みだが、webhand までの到達は実機で未確認なので、実行後に各ログの `call` の `model` を確かめる。モデルは行にも再実行の判定にも含まれないので、変えるときは新しい `--out` を使う。

## 3. エージェントごとの差

| エージェント | 起動 | usage | 質問 | 備考 |
| --- | --- | --- | --- | --- |
| claude | `acpx claude` | 取れる（4 区分、cost あり） | AskUserQuestion なし。本文で質問して `end_turn` | サブスク（Claude Pro）で動作 |
| agy | `--agent "agy acp"` | 取れる（`thoughtTokens` あり） | `ask_question` を本文に出して `end_turn`。回答は待たない | 質問で止まれば `needs_input` |
| opencode | `--agent "<絶対パス> acp"` | 取れる（`thoughtTokens` あり、cost は 0） | `question` が failed、本文で報告して `end_turn` | プロバイダ／モデルの確認は未実施 |
| codex | `acpx codex` | 未確認 | 未確認 | この機械では未ログイン。アダプタの起動は成功し認証で停止 |
| pi | `acpx pi` | 未確認 | 未確認 | この機械では `~/.pi/agent/auth.json` が空で認証で停止 |

エージェントが違う結果は条件が複数違う（トークン区分、設定の分離の程度、ツール構成など）ため、1 変数の比較にはしない。

## 4. 未確認点

実装後の実機で更新する。

- codex と pi の実機動作（この機械にサブスクのログインがない）。起動、usage、質問の挙動。
- `/webhand-research NAME` と `/webhand-webarena-research ID` そのものの ACP 経由実行。
- `HOME` / `CLAUDE_CONFIG_DIR` を別ディレクトリにした場合の認証の持ち越し。
- 実行 cwd の `.claude/settings.json` に書いたフック・deny・env が acpx 越しで効くか。効かなければ guard（期待値ファイルの読み取り拒否）が働かない。
- `--timeout` がツール実行中（長時間コマンド）にどう働くか。
- agy・opencode・pi・codex の並列 3 件。
- `--mcp-config` と `--strict-mcp-config`、`--allowed-tools` と `--tools` の同等性。
- opencode が使うプロバイダ／モデル。
- アダプタの版の固定（`--agent "npx -y @agentclientprotocol/claude-agent-acp@0.95.0"` などの指定。未検証）。
- main の checkout からの実行、実セッションでの複数タスク・複数回の連続実行、他の端末（初回通知、同期プラグイン、上位フォルダの指示ファイル）。
- 時間切れ後に残る Chrome と、batch を Ctrl-C で止めたあとの子プロセス（後始末は未実装）。
