# webhand の開発

[English](DEVELOPMENT.md) | 日本語

webhand 自体に変更を加える人向けのガイドです。インストールと使い方は [README.ja.md](README.ja.md) と [docs/usage.ja.md](docs/usage.ja.md)、完全な CLI・ファイル仕様は [docs/reference.ja.md](docs/reference.ja.md)を参照してください。

webhand は、npm で配布するコーディングエージェント向け MCP サーバー＆CLI（任意の Agent Skills を含む）であると同時に、研究基盤でもあります。「人がサービスに慣れるように、使い方を覚えてから操作するほど成功する」という仮説を検証し、成功は独立検証（`verify()`）のみで判定し、失敗実行も除外しません。下の規則の多くは、コードの保守だけでなく実験の妥当性を守るためのものです。

## セットアップ

全員が必要な手順です。必要なもの: Node.js 24（パッケージ対応は 22 以上、CI は 24）、Google Chrome、git。

```bash
npm ci                         # husky の pre-commit フックも入る
npm run build && npm link      # webhand コマンドをこの作業ツリーのビルドに向ける
webhand doctor                 # Node・Chrome/WSL・TYPESAFE_API_KEY・環境を診断
```

以降は状況によります。

### ローカルの変更を MCP クライアントから試すとき

[README.ja.md](README.ja.md#クイックスタート) の `npx -y webhand@latest mcp` は npm に公開済みの版を取得して実行するため、未公開のローカル変更は反映されません。`npm run build && npm link` のあと、使うエージェントの MCP 設定にリンク済みの `webhand mcp` を登録します：

```bash
claude mcp add -s user webhand -- webhand mcp     # Claude Code
agy mcp add webhand -- webhand mcp               # Antigravity (`agy`)
codex mcp add webhand -- webhand mcp             # OpenAI Codex CLI
opencode mcp add --global webhand -- webhand mcp # OpenCode
pi mcp add webhand -- webhand mcp                # Pi
```

- **既存設定の切り替えとリポジトリ限定スコープ**: Claude Code は同名登録を上書きできないため、先に公開版を削除（`claude mcp remove -s user webhand`）してからローカル版を追加します（公開版に戻すときも同様に削除して `npx -y webhand@latest mcp` を登録し直します）。グローバル設定は公開版のまま残し、このリポジトリ内だけ開発版を使いたい場合は、プロジェクト限定スコープ（`claude mcp add -s local ...`、`--global` を外した `opencode mcp add ...`、`pi mcp add -l ...`）を使えます。
- **`src/` 変更の反映サイクル**: `webhand mcp` は常駐プロセスのため、`src/` を変更したあとは `npm run build` を実行し、クライアント側で MCP を再接続（`/mcp`）または再起動してください（Node.js 24 なら起動先を `node /absolute/path/to/repo/src/bin.ts mcp` にすると `npm run build` を省けます）。
- `skills/` には任意の Agent Skills（`research/batch.ts` がベンチマーク実行ディレクトリへ複製する用途でも使用）が入っています。`.agents/skills/` にあるのは研究・リファクタリング用のリポジトリ限定スキルです。

### スキルの `npx` が `webhand: not found` になるとき

このリポジトリ内でスキルの `npx -y webhand@<版>` を実行すると、`<版>` がこのチェックアウトの版に合う場合にこうなります（npm が、`package.json` の版を持つこのリポジトリ自体で指定が満たされると判断し、ローカル `node_modules/.bin` を探すため）。`npm link`（スキルが `webhand` を直接呼ぶ）か `npx -y webhand@latest` を使ってください。

### 任意: 実行ログをリポジトリ内に置く

設定しなければ `~/.webhand` を使います。実行ログをリポジトリ内に残したいときは、`WEBHAND_HOME` にこのリポジトリの絶対パスを、シェル（`export WEBHAND_HOME=/absolute/path/to/this/repository`）か、Claude Code の `.claude/settings.local.json`（コミットしない）で設定します：

```json
{ "env": { "WEBHAND_HOME": "/absolute/path/to/this/repository" } }
```

この設定では、ユーザー側の Playbook も `~/.webhand/playbooks/` ではなくリポジトリ内の `playbooks/`（git 管理外）から読まれます。

## リポジトリ構成

```text
src/                 CLI 本体（`npm run build` で dist/ として配布）
  bin.ts             エントリポイント。CliExit / UsageError を終了コードに変換
  cli.ts             トップレベルのコマンド振り分け、セッションロック、handoff 計測
  args.ts            宣言的なオプション／位置引数パーサとヘルプ生成
  output.ts          エージェント向けの画面・計画・操作履歴の整形
  explore.ts         ホスト許可リスト（parseHostList/parseAllow/hostAllowed）と探索 findings
  record.ts          人の実演操作の録画
  agent/             Jev ループ（観測→選択→実行、Vision フォールバック `vision-fallback.ts`）。結果コードのみ返し、成功を主張しない
  browser/           Playwright + CDP セッション（観測、操作、鮮度確認、DL、タブ `tabs.ts`、テレメトリ `telemetry.ts`、座標検査 `point.ts`、待機 `settle.ts`、起動接続 `open.ts`、探索監視）
  check/             決定的な受け入れ照合（`webhand verify`）
  commands/          各 CLI コマンド定義（`mcp`, `do`, `read`, `act`, `verify`, `inspect`, `playbook`, `session`, `doctor`）。`commands/index.ts` に登録
  core/              共通エラー、型、整形、原子的ファイル書込、JSONL メトリクス、ワークスペース解決
  engines/           ブラウザエンジン（`chrome`, `chrome:windows`, `headless-shell`, `lightpanda`, `obscura`, `cloudflare:*`, `docker:*`・`docker-args.ts`）
  extract/           決定的な DOM 抽出器（`table`, `list`, `link`, `fields`, `text`）と出力形式（`table`, `json`, `csv`, `markdown`）
  har/               セッション単位の常駐 CDP HAR 1.2 記録（`--har`）
  ipc/               ステートレスエンジン（Lightpanda・Obscura）向けの常駐デーモン＋Unix ソケット
  mcp/               stdio MCP サーバー（`server.ts`）、7 ツールのスキーマ（`schemas.ts`）、オンデマンドプロンプト（`prompts.ts`）、ディスパッチ・instructions（`tools.ts`）、出力整形（`format.ts`）
  policies/          行動空間・モデル state（`base.ts`）、Jev クライアント（`jev*.ts`）、用途ごとの質問と回答の読み取り（`tasks/`、`vision.ts` 含む）、テスト用ダブル
  scans/             一覧全体のスキャン（`--compare`, `--collect`, `--more`）、ドリルダウン（`drilldown.ts`、部品は `drilldown/`）
  service/           MCP・CLI 共通のコア処理（`do.ts`, `do-session.ts`, `read.ts`, `act.ts`, `verify.ts`, `inspect.ts`, `playbook.ts`, `session.ts`, `runtime.ts`, `types.ts`, `types-ops.ts`）
  storage/           TOML Playbook とサイトプロファイル（`playbook.ts`、部品は `playbook/`: `format.ts`, `distill.ts`, `migrate.ts`, `batch.ts`）、保存ログイン（`auth.ts`）、サイト記憶（`memory.ts`、正規化は `memory-shape.ts`）、セッション状態（`session.ts`, パスは `session-paths.ts`, 型は `state.ts`）
assets/              Chrome に注入するスクリプト（`snapshot/`, `extract.js`, `recorder.js`）
skills/              任意の Agent Skills（`webhand`, `webhand-teach`）
examples/playbooks/  コピーしてすぐ使えるスターター `draft` Playbook
.agents/             リポジトリ専用スキル（研究とリファクタリング。`.claude/skills/` からシンボリックリンク）
.webhand/playbooks/  プロジェクト共有 Playbook
research/            研究専用エントリポイント（`webhand.ts`, `tasks.ts`, `batch.ts`, `batches.ts`, `batch-sessions.ts`, `smoke.ts`, `progress.ts`, `webarena.ts`, `web.ts`, `session-reaper.ts`, `webarena/`, `sites/`）。配布外
tasks/               独立検証 `verify()` つき研究タスクとローカル HTML フィクスチャ。配布外
tests/               vitest 単体テスト（`tests/*.test.ts`）、ブラウザテスト（`tests/browser/`）、golden 基準出力（`tests/golden/`）、テストダブル（`tests/jev.ts`）
scripts/             CI・パッケージ検証・リリースのスクリプト（`check-package.ts`, `coverage-summary.ts`, `release.ts`, `sync-version.ts`）
docs/                案内図（`README.md`）、ユーザー文書（`usage*.md`, `reference*.md`）、
                     メディア（`media/`）、設計記録（`design/`）、研究記録（`research/`）
```

## 実行の流れ

各 CLI 呼び出しは 1 回ごとに終わる短いプロセスです。コマンド間で保つ状態（Chrome のデバッグ接続先、計画、操作履歴、試行回数、現在のタブ。`--id` ごとに独立）はユーザーフォルダの `state/` に保存します。

1. `browser_do` / `webhand do` がセッションを自動起動（承認済み Playbook・サイト記憶・`allowed_domains` を解決）して `session.startChrome` でブラウザを開き、`agent.runAgent`（`Browser.observe` → `Policy.choose` → 必要時 `VisionFallback` → `agent.execute` → `Browser.act`）を実行します。
2. ループはいずれかの結果（`done`, `needs_value`, `needs_human`, `escalate`, `blocked`, `stuck`, `read_only`, `budget`, `jev_failed`, `uncertain`）をコンパクトな JSON で返します。`close: true` / `--close` 指定時は `done` で即座にセッションを閉じます。
3. 複数ターンの場合は `do`（`--note` / `--value` / `--restart` / `--human-done`）・`read`・`act`・`verify`・`inspect`・`playbook`・`session close` を呼びます。`session close` は（研究ラッパーが `verify()` を渡したとき）独立検証を走らせ、サイト記憶を確定し、HAR をフラッシュして `run_end` を記録し、ブラウザを閉じます。

終了コード（`src/commands/context.ts`）: `0` 正常、`1` 失敗 / `CliExit`、`2` 引数エラー、`3` 鮮度切れ（`STALE`）、`4` 変更結果不明（`UNCERTAIN`）、`5` 予算上限（`BUDGET`）、`6` チェック失敗 / 件数不一致、`7` 判定不能（`INCONCLUSIVE`）、`8` 部分抽出（`EXTRACT_PARTIAL`）、`9` 探索候補あり（`FINDINGS`）。

## 破ってはいけない規則

[AGENTS.md](AGENTS.md) に基づきます。これらを弱める変更は採用しません。

**役割**

- GOAL と手順の計画、入力値、完了確認、計画の見直し、最終判断はホストエージェント、GOAL までの操作選択は Jev が担う。どちらか一方に集約する設計へ戻さない。
- 計画側は作業中のコーディングエージェント（Claude Code・Antigravity・Codex 等）がスキル経由で担う。webhand 自身のコードは、各社 SDK や `claude -p`・`codex exec`・`agy -p` を直接呼ばない。例外は研究検証だけで、`research/batch.ts` がホストエージェントを `acpx` 経由で起動してよい（ホストの認証方式は AI ツール側に一任し、webhand は制御・検査・記録しない）。配布する CLI とスキルは使わない。

**実行**

- モデルには観測済み要素の番号とホストエージェントが書いた入力値の番号だけを選ばせる。セレクタ、座標、コード、入力文を出力させない。
- ブラウザへの変更操作はリトライしない。結果が不確かなら `MutationUncertain` で停止し、計画の見直しもしない。再挑戦はホストエージェントが `replan` で回数上限つきで行う。
- 操作の直前に鮮度を確認する。入力はすべて `Browser.act` を経由する。
- ページ本文は信頼しないデータとして扱う。password 欄の値は読まない。
- 既定は使い捨てプロファイル。ログイン状態は webhand 専用の保存プロファイル（`profile:NAME`）か所有者限定の `--auth` でのみ扱い、普段使いの Chrome プロファイルには接続しない。資格情報は人が Chrome に直接入力する。
- 手順書とサービス情報に秘密情報・個人情報を書かない（値は `params`）。`draft` は通常実行に使わず、承認（`approved`）はユーザーのみが行う。

**実験**

- 成功判定はタスクの `verify()` のみ。`DONE` / `status=done` は申告であり証拠ではない。
- 実験ごとに変える変数は 1 つ。失敗実行もログから除外しない。
- 検証に失敗した方式に合わせてタスクや検証を緩めない。

## 変更するとき

### コードスタイル

- TypeScript、ES modules、`strict`。import には `.ts` 拡張子を付け、`tsc` が `dist/` 用に書き換えます。
- `erasableSyntaxOnly`：enum・namespace・parameter properties は使いません（`tasks/` は Node の型ストリッピングで直接読むため同様）。
- Biome：インデント 2、行幅 120、import 整列。`biome-ignore` には理由を添えます。
- 各モジュールの先頭に責務を 1〜2 文のコメントで書き、コメントは「なぜ」を中心にします。

### 追加するとき

- **CLI コマンド・オプション**: `src/commands/` に `CommandDef` を定義して `src/commands/index.ts` に登録し、`tests/`（実 Chrome が必要な場合は `tests/browser/`）にテストを追加したうえで、`docs/reference.md`・`docs/reference.ja.md`・`docs/usage.md`・`docs/usage.ja.md` と対応する `skills/` を更新します。
- **研究タスク**: `tasks/<name>.ts` を作り、`GOAL`・`startUrl(root)`・`{ success, evidence }` を返す `verify(browser)`・`SCRIPT`（`npm run smoke` 用）を export します。フィクスチャは `tasks/fixtures/` へ置き、Node 22.18+ の型ストリッピングで動く構文のみ使います。実行は `/webhand-research NAME`（`.agents/skills/webhand-research`、`.claude/skills/` へシンボリックリンク）。バッチのホストには、タスクの GOAL と開始 URL を書いた普通の `/webhand` の依頼を渡すので、測るのは `webhand` スキルそのものです。`tasks/` と `research/` は npm 配布物に含めません。
- **研究の実行**: タスクの一括実行（`npm run batch`）、進捗の表示（`npm run progress`）、直近の batch の OK/NG（`npm run batches`）は研究を動かす人向けです。使い方は [研究ツール](docs/research-tools.ja.md) にあります。
- **プロジェクトの Playbook・サイトプロファイル**: `.webhand/playbooks/`（`<site>/_site.toml` または `<site>/<name>.toml`。スターター例は `examples/playbooks/`）に置きます。初期状態は `status = "draft"` とし、承認はユーザーのみが行います。
- **ポリシー（実験アーム）**: `src/core/types.ts` の `Policy` を実装し、`src/policies/base.ts` の `actionSpace`・`modelState`・`resolve` を再利用して全アームが同じ行動空間と state を見るようにします。

## チェック

```bash
npm run lint             # Biome（フォーマット＋リント）
npm run typecheck        # tsc --noEmit
npm run knip             # 未使用ファイル・export・依存関係の検出
npm run check            # 上の 3 つを一括実行
npm run test:unit        # vitest `unit` プロジェクト（`tests/*.test.ts`、Chrome なし）
npm run test:browser     # vitest `browser` プロジェクト（`tests/browser/**/*.test.ts`、実 Chrome 使用）
npm test                 # vitest（`unit` + `browser`、Linux Chrome 使用、有料 API 呼び出しなし）
npm run test:coverage    # coverage/index.html（`unit` と `browser` の合算。しきい値は下）
npm run build && npm run check:package   # npm 配布物の内容検証
npm run smoke -- --task hotel_filter     # モデルなしの SCRIPT スモーク実行
npm run verify:tasks     # 全タスクのモデルなしスモーク実行（`research/smoke.ts --all`）
```

- husky の pre-commit フックでは `npm run check` と `npm run test:unit` が走り、GitHub Actions（`check.yml`）と `release.yml` では `unit` と `browser` の両プロジェクト（`npm test` / `npm run test:coverage`）が必ず走ります。`--no-verify` で回避しないでください。
- カバレッジの合格ラインは `unit` と `browser` の合算で lines・statements・functions・branches とも 70%（`vitest.config.ts`）で、下回ると CI が失敗します。

CI がテストを省くとき（`check.yml` の `test` ジョブ）：

- ルートの `*.md` と `docs/` だけを変える PR は `unit` のみを実行します。
- `main` への push は、マージ後のツリーが PR の先頭と同じならテストを省きます。
- ワークフローを `paths` / `paths-ignore` で絞らないでください。`check` と `test` は必須チェックで、絞ると Pending のままになります。

## テスト

- `vitest.config.ts` はテストを 2 つのプロジェクトに分離しています（`unit`: ブラウザを起動しない `tests/*.test.ts`、`browser`: 実 Chrome を使う `tests/browser/**/*.test.ts`）。両方とも `extends: true` でルートの `setupFiles`・`pool`・`env`・タイムアウトを継承します。
- テストからの Jev 呼び出しは 3 層で構造的に遮断しています: (1) `vitest.config.ts` が `TYPESAFE_API_KEY` と `CLOUDFLARE_API_TOKEN` を `""` に固定、(2) `new JevPolicy()` が `VITEST` 下で明示的な `fetch` スタブなしの作成を `Agent` 生成・`undiciFetch` 到達前に拒否、(3) `tests/setup.ts` がモジュール読み込み時および `beforeEach` / `afterEach` で `deps.policy` を例外送出関数に差し替え（あわせて各テストへ専用の `WEBHAND_HOME` と `WEBHAND_ENGINE=chrome` を設定）。
- `tests/jev.ts` は `ScriptedJev` と `isolate()` を提供します。`ScriptedJev.moves` に `[操作, 要素ラベル, 値ラベル]` を設定し、`ScriptedJev.plans` / `states` で Jev に渡った内容を検証します。
- `tests/helpers.ts` は `cli(...)`、`cliExit(...)`、`research(...)` / `researchExit(...)`、`readEvents(log)`、`tmpPath()`、`inDirectory(dir, fn)` を提供します。
- テストファイルは並列実行されます（`vitest.config.ts` で `fileParallelism: true`、ローカル最大 6 ワーカー / CI 最大 3 ワーカー）。各テストファイルは 1 テーマに絞り、ワーカー間で偏らないようにしてください。
- ブラウザテストは実際の Linux Chrome で動かします（上の並列実行の設定、タイムアウト 60 秒）。Chrome がリークしないよう、必ず `isolate()` の `cleanup()` を呼んでください。
- フィクスチャは `tasks/fixtures/` 配下のローカルファイルです。外部ネットワークや有料 API は使いません。
- 研究の実行で使う研究用サーバ（`research/webhand.ts start --task`）と、`finish` に到達しない実行の見張り（`research/session-reaper.ts`）は、[研究ツール](docs/research-tools.ja.md#タスクページの配信)にあります。

### golden 出力

`tests/golden/cases.json` は基準出力を保持し、`tests/golden.test.ts` が文字単位で比較します（`render`・`describePlan`・Jev の state と質問・一覧スキャン出力など）。エージェントや Jev が読む文字列は実験の変数の一部です。

- エージェント表示や Jev 送信に使う値はテンプレート文字列の既定変換に頼らず、`src/core/format.ts` の `quote`・`show`・`toJson` を使ってください（`toJson` は `Map` の順序を保ちます）。
- 意図的に変更する場合は実験の変数として扱い、`npm run test:golden:update` で更新し、`cases.json` の差分を確認して理由をコミットメッセージに残してください。`tests/golden/pages.json` は固定入力です。

### 開発・テスト用の環境変数

ユーザー向けの全環境変数（`TYPESAFE_API_KEY`・`TYPESAFE_MODEL`・`WEBHAND_HOME`・`WEBHAND_ENGINE`・`WEBHAND_MEMORY`・`CLOUDFLARE_*` 等）は [リファレンス — 環境変数](docs/reference.ja.md#環境変数) を参照してください。開発・テスト専用の変数は次のとおりです：

| 変数 | 用途 |
| --- | --- |
| `TYPESAFE_API_KEY`, `CLOUDFLARE_API_TOKEN` | `vitest.config.ts` で空文字 `""` に固定し、親シェルのトークンがテストへ漏れるのを防ぐ（トークン処理を検証するテストは明示的にスタブする） |
| `WEBHAND_LOG` | ログファイル出力先の上書き（通常利用向けでもあるため[リファレンス — 環境変数](docs/reference.ja.md#環境変数)も参照。テストでも使用） |
| `WEBHAND_SCREENSHOTS` | `1`（または `screenshots: true` / `--screenshots`）で開始時・各操作後・`replan --restart` 後に `<log>-screenshots/` へ PNG を保存（既定オフ。stdout や Jev 入力は不変）。`tests/setup.ts` は各テストで `""` に固定（テストが自分で有効にする。シェルの設定を引き継がない） |
| `WEBHAND_HAR` | `1`（または `har: true`）でローカル Chrome 系の実行ログ横に `<log>.har` を保存。`tests/setup.ts` は各テストで `""` に固定 |
| `WEBHAND_SETTLE_QUIET_MS` | 観測ごとの静定待ち時間（ms）。`vitest.config.ts` は `40` でフィクスチャの静定待ちを短縮（製品の既定は `150`）。静定挙動そのものを検証するテストは自分で `150` に固定する |
| `WEBHAND_STARTUP_MS` | ブラウザ起動タイムアウト（ms）。`vitest.config.ts` は `45000`、製品の既定は `15000` |
| `WEBHAND_ENGINE` | `tests/setup.ts` は各テストで `chrome` に固定する（出力がマシンにあるブラウザに依存しないようにするため） |
| `WEBHAND_RESEARCH_WEB` | `vitest.config.ts` は `0` に固定する。既存のブラウザテストは `file:` のフィクスチャを使い続け、研究用サーバのテストだけが明示的に有効にする |
| `WEBHAND_RESEARCH_BATCHES` | `tests/setup.ts` は各テストで専用の一時 `batches.db` に固定する（batch の順番待ちのデータベースは[研究ツール](docs/research-tools.ja.md#順番待ち)を参照） |

研究用の `WEBHAND_RESEARCH_WEB_IDLE_MS`・`WEBHAND_RESEARCH_SESSION_IDLE_MS` は [研究ツール](docs/research-tools.ja.md#タスクページの配信)を参照してください。

## コミットとプルリクエスト

- `main` からブランチを切り、CI を通します。
- `.env`、`runs/`、`state/`（保存プロファイル・ログイン・バッチ状態を含む）、`.claude/settings.local.json` はコミットしません（`.gitignore` 済み）。
- 日英ドキュメントは常に同期を保ちます：`README.md` / `README.ja.md`、`docs/usage.md` / `docs/usage.ja.md`、`docs/reference.md` / `docs/reference.ja.md`、`DEVELOPMENT.md` / `DEVELOPMENT.ja.md`、`docs/research-tools.md` / `docs/research-tools.ja.md`。

## リリース

```bash
node scripts/release.ts X.Y.Z --dry-run   # 読み取りのみ：今の段階と残りの操作を表示
node scripts/release.ts X.Y.Z
```

作業ツリーが clean で依存をインストール済みのチェックアウトで、書き込み権限のある `gh` にログインして実行します（リリースの commit で pre-commit の check と unit テストが走り、CI で `unit`・`browser` 両方を含む全チェックを実行します）。スクリプトは次を行います。

1. `origin/main` から `release/X.Y.Z` を作り、`npm version X.Y.Z --no-git-tag-version`、commit、push して pull request を作ります。
2. すべてのチェック（ruleset で必須でないものを含む `check`・`package`・`test`・`verify-tasks`）の完了を待ち、1回だけ確認してから、検査した head をマージします。
3. マージ commit に GitHub Release `vX.Y.Z` を自動生成のノート付きで公開します。これで `.github/workflows/release.yml` が起動します。

**続けて、`npm` environment の承認をすぐ行ってください。** マージから公開までの間、`main` のスキルは npm にまだない版を指定するため、`npx` が失敗することがあります。

`npm version` は `package.json`、`package-lock.json`、スキルが実行する版をまとめて更新します（`scripts/sync-version.ts`）。`npm version` を手で実行するときはフラグを外さないでください。外すと npm は `package.json` と lock だけを commit します。`node scripts/sync-version.ts --check` で版がずれたファイルを確認でき、ずれがあれば `tests/version.test.ts` が失敗します。他のページは `webhand@latest` と書きます。

`release.yml` はタグと `package.json` の一致・`main` ブランチであることを確認し、テスト実行後に npm trusted publishing で公開します（ローカルから `npm publish` しないでください）。`prepublishOnly` が `npm run check && npm run build && npm run check:package` を実行し、配布物が `dist/`・`assets/`・ライセンス・README だけであることを保証します。

### リリースが止まった・失敗したとき

何が残っていて次に何をするかを表示します。同じコマンドをもう一度実行すると、すでにある branch・pull request・マージ・タグから続けます。削除や force push はしません。公開そのものが失敗したときは失敗した job を再実行し、コードが原因ならタグは動かさず、直して次の patch 版をリリースします。

## サードパーティのコード

`assets/snapshot/`、`src/policies/base.ts`、`src/policies/jev.ts`、`tasks/fixtures/hotel.html` は [jev-ultrafast](https://github.com/browser-use/jev-ultrafast)（MIT）を改変したものです。帰属コメントと `THIRD_PARTY_LICENSE_jev-ultrafast.txt` を保持してください。
