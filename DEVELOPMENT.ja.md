# webhand の開発

[English](DEVELOPMENT.md) | 日本語

webhand 自体に変更を加える人向けのガイドです。インストールと使い方は [README.ja.md](README.ja.md) と [docs/usage.ja.md](docs/usage.ja.md)、完全な CLI・ファイル仕様は [docs/reference.ja.md](docs/reference.ja.md)を参照してください。

webhand は、npm で CLI を配布する複数エージェント向けプラグイン／スキル群（Claude Code・Antigravity・OpenAI Codex CLI などの Agent Skills 対応ツール）であると同時に、研究基盤でもあります。「人がサービスに慣れるように、使い方を覚えてから操作するほど成功する」という仮説を検証し、成功は独立検証（`verify()`）のみで判定し、失敗実行も除外しません。下の規則の多くは、コードの保守だけでなく実験の妥当性を守るためのものです。

## セットアップ

必要なもの: Node.js 24（パッケージ対応は 22 以上、CI は 24）、Google Chrome、git。

```bash
npm ci                         # husky の pre-commit フックも入る
npm run build && npm link      # webhand コマンドをこの作業ツリーのビルドに向ける
webhand doctor                 # Node・Chrome/WSL・TYPESAFE_API_KEY・環境を診断
claude --plugin-dir .          # Claude Code: このチェックアウトのスキルを読み込む
agy plugin validate .          # Antigravity: プラグイン設定・スキル・ルート hooks.json を検証
agy plugin install .           # Antigravity: このチェックアウトをローカルプラグインとして導入
```

Codex CLI では、このディレクトリをローカルマーケットプレイスとして追加（`codex plugin marketplace add .`）するか、チェックアウト内の `.agents/skills/` を直接使います。なお、このマルチエージェントリポジトリでは `agy plugin validate . --strict` が 2 件の想定内警告（ルートの `AGENTS.md` は開発者向け規則、`hooks/hooks.json` は Claude Code 用で Antigravity はルート `hooks.json` を読む）を出します。

このリポジトリ内でスキルの `npx -y webhand@<版>` を実行すると、`<版>` がこのチェックアウトの版に合う場合は `webhand: not found` になります（npm が、`package.json` の版を持つこのリポジトリ自体で指定が満たされると判断し、ローカル `node_modules/.bin` を探すため）。`npm link`（スキルが `webhand` を直接呼ぶ）か `npx -y webhand@latest` を使ってください。

実行ログをリポジトリ内に残したいときは、シェルの環境変数 `WEBHAND_HOME` にこのリポジトリの絶対パスを設定するか、Claude Code の `.claude/settings.local.json`（コミットしない）に書きます：

```json
{ "env": { "WEBHAND_HOME": "/absolute/path/to/this/repository" } }
```

この設定では、ユーザー側の手順書も `~/.webhand/services/` ではなくリポジトリ内の `services/`（git 管理外）から読まれます。

### 開発・テスト用の環境変数

ユーザー向けの全環境変数（`TYPESAFE_API_KEY`・`TYPESAFE_MODEL`・`WEBHAND_HOME`・`WEBHAND_ENGINE`・`WEBHAND_MEMORY`・`CLOUDFLARE_*` 等）は [リファレンス — 環境変数](docs/reference.ja.md#環境変数) を参照してください。開発・テスト専用の変数は次のとおりです：

| 変数 | 用途 |
| --- | --- |
| `TYPESAFE_API_KEY`, `CLOUDFLARE_API_TOKEN` | `vitest.config.ts` で空文字 `""` に固定し、親シェルのトークンがテストへ漏れるのを防ぐ（トークン処理を検証するテストは明示的にスタブする） |
| `WEBHAND_LOG` | ログファイル出力先の上書き（テスト用） |
| `WEBHAND_SCREENSHOTS` | `1` にすると開始時・各操作後・`replan --restart` 後に `<log>-screenshots/` へ PNG を保存（既定オフ。stdout や Jev 入力は不変） |
| `WEBHAND_SETTLE_QUIET_MS` | 観測ごとの静定待ち時間（ms）。`vitest.config.ts` は `40`、製品の既定は `150` |
| `WEBHAND_STARTUP_MS` | ブラウザ起動タイムアウト（ms）。`vitest.config.ts` は `45000`、製品の既定は `15000` |

## リポジトリ構成

```text
src/                 CLI 本体（`npm run build` で dist/ として配布）
  bin.ts             エントリポイント。CliExit / UsageError を終了コードに変換
  cli.ts             トップレベルのコマンド振り分け、セッションロック、handoff 計測
  args.ts            宣言的なオプション／位置引数パーサとヘルプ生成
  output.ts          エージェント向けの画面・計画・操作履歴の整形
  explore.ts         ホスト許可リスト（parseHostList/parseAllow/hostAllowed）と探索 findings
  record.ts          人の実演操作の録画
  agent/             Jev ループ（観測→選択→実行）。結果コードのみ返し、成功を主張しない
  browser/           Playwright + CDP セッション（観測、操作、鮮度確認、DL、タブ、探索監視）
  check/             決定的な受け入れ照合（`webhand check`）
  commands/          各 CLI コマンド定義（`catalog`, `doctor`, `start`, `run`, `answer`, `replan`,
                     `act`, `observe`, `check`, `extract`, `findings`, `checklast`, `finish`, `record`,
                     `auth`, `batch`, `memory`, `profile`）。`commands/index.ts` に登録
  core/              共通エラー、型、整形、原子的ファイル書込、JSONL メトリクス、ワークスペース解決
  engines/           ブラウザエンジン（`chrome`, `chrome:windows`, `headless-shell`, `lightpanda`, `obscura`, `cloudflare:*`, `docker:*`）
  extract/           決定的な DOM 抽出器（`table`, `list`, `link`, `fields`, `text`）と出力形式（`table`, `json`, `csv`, `markdown`）
  har/               セッション単位の常駐 CDP HAR 1.2 記録（`--har`）
  ipc/               ステートレスエンジン（Lightpanda・Obscura）向けの常駐デーモン＋Unix ソケット
  policies/          行動空間・モデル state（`base.ts`）、Jev クライアント（`jev*.ts`）、用途ごとの質問と回答の読み取り（`tasks/`）、テスト用ダブル
  scans/             一覧全体のスキャン（`--compare`, `--collect`, `--more`）、ドリルダウン（`drilldown.ts`、部品は `drilldown/`）
  storage/           TOML 手順書（`runbook/`）、保存チェック（`checkfile.ts`）、バッチキュー（`batch.ts`）、
                     保存ログイン（`auth.ts`）、サイト記憶（`memory.ts`）、セッション状態（`session.ts`、パスは `session-paths.ts`、型は `state.ts`）
assets/              Chrome に注入するスクリプト（`snapshot/`, `extract.js`, `recorder.js`）
skills/              配布スキル（`webhand`, `webhand-teach`, `webhand-extract`,
                     `webhand-explore`, `webhand-verify`, `webhand-regress`）
examples/services/   コピーしてすぐ使えるスターター `service.toml`・`draft` 手順書・サンプル CSV
hooks.json           Antigravity ネイティブプラグインの PreToolUse フック（`--allow-control` 確認）
hooks/               Claude Code の `hooks.json` と共通スクリプト `ask-allow-control.mjs`
.claude-plugin/      Claude Code プラグイン／マーケットプレイス設定
.antigravity-plugin/ Antigravity ネイティブプラグイン設定
.codex-plugin/       Codex プラグイン設定
.agents/             Codex マーケットプレイス設定とリポジトリ専用スキル（研究とリファクタリング。`.claude/skills/` からシンボリックリンク）
.webhand/services/   このリポジトリ自身の手順書
research/            研究専用エントリポイント（`webhand.ts`, `tasks.ts`, `batch.ts`, `smoke.ts`, `progress.ts`, `webarena/`）。配布外
tasks/               独立検証 `verify()` つき研究タスクとローカル HTML フィクスチャ。配布外
tests/               vitest 単体テスト（`tests/*.test.ts`）、ブラウザテスト（`tests/browser/`）、golden 基準出力（`tests/golden/`）、テストダブル（`tests/jev.ts`）
scripts/             CI・パッケージ検証スクリプト（`check-package.ts`, `coverage-summary.ts`）
docs/                案内図（`README.md`）、ユーザー文書（`usage*.md`, `reference*.md`）、
                     メディア（`media/`）、設計記録（`design/`）、研究記録（`research/`）
```

## 実行の流れ

各 CLI 呼び出しは 1 回ごとに終わる短いプロセスです。コマンド間で保つ状態（Chrome のデバッグ接続先、計画、操作履歴、試行回数、現在のタブ。`--id` ごとに独立）はユーザーフォルダの `state/` に保存します。

1. `start` が計画（`--runbook`・`--batch`・`--service`・`allowed_domains` の解決を含む）を保存し、`session.startChrome` でブラウザを開きます。
2. `run` がそのブラウザに接続し、`agent.runAgent` が `Browser.observe` → `Policy.choose` → `agent.execute` → `Browser.act` を回します。
3. ループはいずれかの結果（`GOAL_REPORTED`, `NEEDS_VALUE`, `NEEDS_HUMAN`, `ESCALATE`, `BLOCKED`, `STUCK`, `ATTEMPT_BUDGET`, `JEV_FAILED`, `UNCERTAIN`）を返し、`commands/report.ts` がエージェント向けに出力します。
4. エージェントは `answer`、`replan`、`act`、`observe`、`check`、`extract`、`findings`、`run --value`、`run --human-done`、または `finish` を呼びます。`finish` は（研究ラッパーが `verify()` を渡したとき）独立検証を走らせ、紐づくバッチ行を更新し、HAR をフラッシュして `run_end` を記録し、ブラウザを閉じます。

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

## チェック

```bash
npm run lint             # Biome（フォーマット＋リント）
npm run typecheck        # tsc --noEmit
npm run knip             # 未使用ファイル・export・依存関係の検出
npm run check            # 上の 3 つを一括実行
npm run test:unit        # vitest `unit` プロジェクト（`tests/*.test.ts`、Chrome なし）
npm run test:browser     # vitest `browser` プロジェクト（`tests/browser/**/*.test.ts`、実 Chrome 使用）
npm test                 # vitest（`unit` + `browser`、Linux Chrome 使用、有料 API 呼び出しなし）
npm run test:coverage    # coverage/index.html（`unit` + `browser` 合算の合格ライン: 各 70%）
npm run build && npm run check:package   # npm 配布物の内容検証
npm run smoke -- --task hotel_filter     # モデルなしの SCRIPT スモーク実行
```

- husky の pre-commit フックでは `npm run check` と `npm run test:unit` が走り、GitHub Actions（`check.yml`）と `release.yml` では `unit` と `browser` の両プロジェクト（`npm test` / `npm run test:coverage`）が必ず走ります。`--no-verify` で回避しないでください。
- 例外は `check.yml` の `test` ジョブの2つです。ルートの `*.md` と `docs/` だけを変える PR は `unit` のみを実行し、`main` への push はマージ後のツリーが PR の先頭と同じならテストを省きます。`check` と `test` は必須チェックで Pending のままになるため、ワークフローを `paths` / `paths-ignore` で絞らないでください。
- テストファイルは並列実行されます（`vitest.config.ts` で `fileParallelism: true`、ローカル最大 6 ワーカー / CI 最大 3 ワーカー）。各テストファイルは 1 テーマに絞り、ワーカー間で偏らないようにしてください。
- `vitest.config.ts` は `WEBHAND_SETTLE_QUIET_MS=40` を設定してフィクスチャの静定待ちを短縮しています（製品の既定は `150` ms）。静定挙動そのものを検証するテストでは自分で `WEBHAND_SETTLE_QUIET_MS=150` を指定してください。
- カバレッジの合格ラインは `unit` と `browser` の合算で lines・statements・functions・branches とも 70%（`vitest.config.ts`）で、下回ると CI が失敗します。

### コードスタイル

- TypeScript、ES modules、`strict`。import には `.ts` 拡張子を付け、`tsc` が `dist/` 用に書き換えます。
- `erasableSyntaxOnly`：enum・namespace・parameter properties は使いません（`tasks/` は Node の型ストリッピングで直接読むため同様）。
- Biome：インデント 2、行幅 120、import 整列。`biome-ignore` には理由を添えます。
- 各モジュールの先頭に責務を 1〜2 文のコメントで書き、コメントは「なぜ」を中心にします。

## テスト

- `vitest.config.ts` はテストを 2 つのプロジェクトに分離しています（`unit`: ブラウザを起動しない `tests/*.test.ts`、`browser`: 実 Chrome を使う `tests/browser/**/*.test.ts`）。両方とも `extends: true` でルートの `setupFiles`・`pool`・`env`・タイムアウトを継承します。
- テストからの Jev 呼び出しは 3 層で構造的に遮断しています: (1) `vitest.config.ts` が `TYPESAFE_API_KEY` と `CLOUDFLARE_API_TOKEN` を `""` に固定、(2) `new JevPolicy()` が `VITEST` 下で明示的な `fetch` スタブなしの作成を `Agent` 生成・`undiciFetch` 到達前に拒否、(3) `tests/setup.ts` がモジュール読み込み時および `beforeEach` / `afterEach` で `deps.policy` を例外送出関数に差し替え（あわせて各テストへ専用の `WEBHAND_HOME` と `WEBHAND_ENGINE=chrome` を設定）。
- `tests/jev.ts` は `ScriptedJev` と `isolate()` を提供します。`ScriptedJev.moves` に `[操作, 要素ラベル, 値ラベル]` を設定し、`ScriptedJev.plans` / `states` で Jev に渡った内容を検証します。
- `tests/helpers.ts` は `cli(...)`、`cliExit(...)`、`research(...)` / `researchExit(...)`、`readEvents(log)`、`tmpPath()`、`inDirectory(dir, fn)` を提供します。
- ブラウザテストは実際の Linux Chrome を並列（`fileParallelism: true`、タイムアウト 60 秒）で動かします。Chrome がリークしないよう、必ず `isolate()` の `cleanup()` を呼んでください。
- フィクスチャは `tasks/fixtures/` 配下のローカルファイルです。外部ネットワークや有料 API は使いません。
- `finish` に到達しない研究の実行は、ブラウザを残しません。`research/batch.ts` は、実行の acpx プロセスが終わった後、残ったセッションのブラウザ（と HAR レコーダー）を停止します。また、研究のコマンドが開くブラウザ（`start`、`query`）にはすべて見張り（`research/session-reaper.ts`）が付き、セッションと実行ログが30分間更新されず、実行中のコマンドもなければブラウザを停止します（`WEBHAND_RESEARCH_SESSION_IDLE_MS` はテストで上限を短くするためのもので、batch の実行には渡りません）。セッションの記録と実行ログは残ります。この場合 HAR は保存しません（出力先が別の実行の `network.har` と共有されることがあるため）。30分を超えて放置され、見張りがブラウザを止めた後の `finish` は、`verify()` がページに届かないので `verified=false` になります。
- `node research/webhand.ts start --task NAME` はリポジトリ内のタスクページを loopback HTTP で自動配信するため、`file:` URL を開けないエンジンでも同じタスクを実行できます。ポートは OS が空きものを選び、`/` には `tasks/fixtures/` と `research/sites/` の HTML ページへのリンクを表示します。最後のアクティブなタスクが終わるとサーバも停止します。`research/batch.ts` は、`finish` されないまま残ったセッションの分も、その実行の acpx プロセスが終わった後に解放します。また、自動起動のサーバは30分間リクエストがなければ、未 finish のセッションがあっても自分で停止します（`WEBHAND_RESEARCH_WEB_IDLE_MS` はテストで上限を短くするためのもので、batch の実行には渡りません）。手動では `npm run research-web up` / `npm run research-web down` を使い、起動済みの手動サーバは再利用して終了時にも残します。

### golden 出力

`tests/golden/cases.json` は基準出力を保持し、`tests/golden.test.ts` が文字単位で比較します（`render`・`report`・`describePlan`・Jev の state と質問・リポジトリ内手順書一覧など）。エージェントや Jev が読む文字列は実験の変数の一部です。

- エージェント表示や Jev 送信に使う値はテンプレート文字列の既定変換に頼らず、`src/core/format.ts` の `quote`・`show`・`toJson` を使ってください（`toJson` は `Map` の順序を保ちます）。
- 意図的に変更する場合は実験の変数として扱い、`npm run test:golden:update` で更新し、`cases.json` の差分を確認して理由をコミットメッセージに残してください。`tests/golden/pages.json` は固定入力です。

## 追加するとき

- **CLI コマンド・オプション**: `src/commands/` に `CommandDef` を定義して `src/commands/index.ts` に登録し、`tests/`（実 Chrome が必要な場合は `tests/browser/`）にテストを追加したうえで、`docs/reference.md`・`docs/reference.ja.md`・`docs/usage.md`・`docs/usage.ja.md` と対応する `skills/` を更新します。
- **研究タスク**: `tasks/<name>.ts` を作り、`GOAL`・`startUrl(root)`・`{ success, evidence }` を返す `verify(browser)`・`SCRIPT`（`npm run smoke` 用）を export します。フィクスチャは `tasks/fixtures/` へ置き、Node 22.18+ の型ストリッピングで動く構文のみ使います。実行は `/webhand-research NAME`（`.agents/skills/webhand-research`、`.claude/skills/` へシンボリックリンク）。バッチのホストには、タスクの GOAL と開始 URL を書いた普通の `/webhand` の依頼を渡すので、測るのは `webhand` スキルそのものです。`tasks/` と `research/` は npm 配布物に含めません。
- **タスクの一括実行**: リポジトリのルートから `npm run batch -- [--tasks A,B,webarena/0] [--webarena 0,11]（どちらか一方または両方） [--model MODEL] --out DIR [--agent claude|codex|agy|opencode|pi] [--repeat N] [--parallel N] [--serial A,B,webarena/0] [--full]`（`node research/batch.ts …` でも同じです）。スラッシュのない `--tasks` の項目は `tasks/` のタスク（`verify()` で検証）、`webarena/ID` は WebArena-Verified のタスクです。`--webarena ID` は `--tasks webarena/ID` と同じで、両方を 1 回のバッチで実行できます。`--agent` 未指定時は呼び出し元から自動判定します（Antigravity → `agy`、Claude Code → `claude`、OpenCode → `opencode`、Pi → `pi`、通常端末 → `claude`。Codex は判定されないので `--agent codex` で指定します）。`--model` 未指定時は `claude` と `agy` が既定モデル（`claude`: `haiku`、`agy`: `gemini-4-hydrogen-low`）を使い、`opencode` は依頼元の OpenCode セッションが選択中のモデルを使い、`codex` と `pi` はモデルを渡しません。ホストごとに違う処理（起動引数、guard のファイル、isolation、既定モデル、呼び出し元の判定）は `research/batch/agents/<tool>.ts` に1ツール1ファイルで置き、`agents/index.ts` に登録します。共通のコードはホストの名前を知りません。実行ごとにホストエージェントを **acpx**（Agent Client Protocol のクライアント。バージョンは `research/batch/acpx.ts` の定数 `ACPX_VERSION` で、`npx -y acpx@0.24.0` として実行します。何かを書く前に `npx -y acpx@0.24.0 --version` を実行して `ACPX 0.24.0` を出し、不一致や起動失敗なら停止します）の `acpx --approve-all --format json --timeout <秒> --cwd <dir> <agent> exec "<起動文>"` で起動します（`exec` は保存セッションを作らない1ターンの実行）。起動文は `/webhand-research NAME (session: new)` か `/webhand-webarena-research ID (session: new) …`（`pi` ではスキルは `/skill:NAME`）、`WEBHAND_HOME` は DIR 下の実行専用です。起動指定は `claude`=`--agent "npx -y @agentclientprotocol/claude-agent-acp@0.95.0"`（アダプタを固定。行の `adapter_pinned=true`）、`codex`=`codex`・`pi`=`pi`（acpx 内蔵名で、アダプタは範囲指定のまま。`adapter_pinned=false`）、`agy`=`--agent "agy acp"`、`opencode`=`--agent "<which の結果> acp"`（この2つの版は本体の `--version` を `agent_version` に記録）です（`acpx antigravity`・`acpx opencode` はこの機械で起動しません）。子の環境は許可リスト方式で、ライセンスキー・トークン・呼び出し元のセッション印は渡しません。ホストの認証方式（ログインか API キーか）は AI ツール側に一任し、webhand は制御・検査・記録しないので、`*_API_KEY` は渡します（`TYPESAFE_API_KEY`、`CLAUDE_CONFIG_DIR`、`ANTIGRAVITY_APP_DATA_DIR`、`PI_CODING_AGENT_DIR`、`HTTP(S)_PROXY`、`NO_PROXY`、`SSL_CERT_*`、`NODE_EXTRA_CA_CERTS`、システム変数は渡します）。それ以外は渡さないので、`CODEX_HOME`・`OPENCODE_*`・`GEMINI_CLI_HOME`・`npm_config_*`・`CLOUDFLARE_*`（browser-run エンジン）は実行に届きません。呼び出し側の `WEBHAND_*` で引き継ぐのは `SCREENSHOTS`・`ENGINE`・`OBSCURA*`・`CLOAKBROWSER_*`・`STARTUP_MS` だけです。保存する acpx のログでは、アカウントのメールアドレスと組織名を含む `_auth/status_update` の行を落とし、他のメールアドレスは `[email]` に置換します。組織名が他の行に出ないことは未確認です。並列実行は子プロセスで、各実行の `acpx exec` の出力は `--out` 配下の実行ごとのログファイルに保存し、実行が終わるたびに、batch は自分の端末にダッシュボードの表（`research/progress.ts`、下記）を出します。ダッシュボードは自動で開かないので、常時表示したい場合は別の端末で `npm run progress` を実行します。各実行はチェックアウトのコピー（`AGENTS.md`・`CLAUDE.md`・`tests`・`docs`・`state`・`runs`・`.git` は含めず、`node_modules` はリンク。`tasks/` と `research/` はコピーされるので、`tasks/` のタスクでは各タスクの `verify()` を含むコピーが実行の cwd に残り、guard があるのは WebArena だけです）で動きます。claude がスラッシュコマンドとして読むスキルは cwd の `.claude/skills` だけで、cwd がシンボリックリンクだと `node research/webhand.ts` が動かないためです。呼び出し側の `WEBHAND_SCREENSHOTS`（画面は実行ログの横の `<log>-screenshots/` に保存）は各セッションに渡します。`--serial` のタスクは他がすべて終わってから 1 件ずつ実行します（サイトのデータを変えるタスク）。**batch はマシンで1つずつ**です。起動順に流し、次の batch は前の batch の実行がすべて終わってから始まります（枠が空いていても待ちます）。実行の後の `eval` と `report` は次の batch を待たせません。1つの batch が同時に動かす実行は 3 件までです（`--parallel` に 4 以上を指定すると 3 になり `NOTE:` を出します）。待つ batch は `WAIT:` を1行出し、順番が来てから準備処理をします。順番待ちの時間は、実行の 20 分の制限にも `duration_ms` にも含みません。同じ `--out` の batch が終わっていない間は、2つ目の起動をエラーにします。順番待ちと各 batch の実行の記録は SQLite の1ファイル `~/.webhand/research/batches.db` で、すべての checkout と worktree で共有し、`WEBHAND_HOME` では動きません（`WEBHAND_RESEARCH_BATCHES` はテスト用に別のファイルを指定します）。常駐プロセスはなく、プロセスがなくなった batch の順番は、次に確認した batch が回収します。順番待ちの限界: この機能がない版の batch は待たず、待たれもしません。batch を使わない実行は数えません。停止（Ctrl+Z）した batch は順番を持ち続けます。別のユーザー、別の `HOME`、コンテナ、別のマシンの batch は別の順番待ちになります。待っている間に checkout の HEAD や内容が変わると、これまでと同じく batch は停止します。質問と権限: 権限は `--approve-all` で全許可し、質問に答える仕組みはありません（ACP 経由の claude には AskUserQuestion がなく、本文で質問して `end_turn` で終わり、agy・opencode も質問を本文に出して終わります）。固定文を送る追加ターンも行いません。batch の kill（上限の 2 分後、SIGTERM のあと SIGKILL）、SIGINT・SIGTERM での後始末（実行の停止、作業ディレクトリの削除、終了コード 130・143）、固定したアダプタを実行前に1回取得する処理は、ユニットテストだけで、実プロセスでは未確認です。`run_end` がなく、`end_turn` で止まり、最後の発言が `?` か `？` で終わる実行は `needs_input` として記録し、成功に数えません（成功の判定は `verify()` だけです）。`end_reason` は `run_end`・`timeout`（acpx の終了コード 3、または上限の 2 分後に batch が kill）・`interrupted`（130）・`permission_denied`（5）・`acpx_error`（その他の非 0）・`needs_input`・`no_run_end`（終了コード 0 で `run_end` なし）・`launch_failed` のいずれかで、`run_end` があれば終了コードが非 0 でも `run_end` です。2 つの研究スキルは、複数タスクを指定するとこれを使います。WebArena のタスクは `--repeat` を指定できず、`WEBARENA_DATASET`・`WEBARENA_CONFIG` を各セッションに渡し、データセット・設定・他の実行記録の読み取りを拒否し、最後に `eval` と `report` を実行します。20 分で `run_end` がない実行は記録して次へ進み、再試行しません。結果は `DIR/results.jsonl` に 1 実行 1 行（`tasks/` の成功は `verified` のみ。WebArena の行の `verified` は null で、得点は別の指標です）。再実行すると行のある実行は飛ばします。行には `verified`・`status`・`attempts`・`duration_ms`・`home`・`sessions` のほか、`acpx_version`、`adapter`、`adapter_pinned`、`agent_launch`、`agent_version`（agy・opencode のみ）、`agent_confirmed`、`batch_node_version`、`exit_code`、`stop_reason`、`usage`（acpx の `result.usage` そのまま。取れなければ null）、`acp_session_id`、`acpx_log`（`DIR/acpx/TASK-N.ndjson`）、`acpx_error`、`end_reason`、`isolation` を記録します。`blocked`・`tokens`・`auto_answers`・`session_id`・`restarts`・`claude_version`・`opencode_version`・`launch` は廃止しました。`agent_confirmed` は、batch でタスクを実行したことのあるホスト（今のところ `claude`）だけ true です。過去の `results.jsonl`（2026-11 までの端末ペイン経由の実行）とは非互換なので、比較せず、新しい `--out` を使います。`tasks/` の行には実行の `home` と、そのタスクの全セッション `sessions`（ログ、status、verified、操作数、`run_end` の有無。`run_end` のないセッションも含み、`webhand query` と `--task` なしの `start` が書く `adhoc.jsonl` は含まない）も記録します。`verified`・`status`・`attempts`・`log` の決め方は変わりません。バッチの終了時にすべての home を読み直して `sessions` を更新し、`MULTI_SESSION n/N` を表示します（N はセッションのログを1つ以上読めた実行、n はそのうちセッションが2つ以上の実行。読めない実行は `SESSIONS_UNCHECKED`）。セッションはバッチの終了後に始まることもあるので、`npm run batch-sessions -- DIR [DIR...]` で後から読み直せます（読むだけで書き換えません）。バッチがエラーで途中停止した場合は終了時の読み直しがないので、これを使います。セッションのログを読めない実行は `sessions` なしで記録し、未確認と数えます。`home` のない古い行はログのパスから home を決め、ログもなければ `homes/` に該当するタスクと回のフォルダが1つだけの場合に使い、それ以外は未確認と数えます。WebArena の行は数えません（ログが home ではなくバッチの出力フォルダの1ファイルへの追記のため）。バッチの途中で`--eval-every N`（既定 10 件ごと、`0` で最後だけ）に採点し、`--max-ng N` を指定すると NG が N 件に達した時点でそれ以上の実行を始めません。行の `isolation` は `{applied, not_applied}` で、各キーに説明文が入ります。`claude` の `applied` は `api_keys`、`cwd`、`user_settings`（acpx が設定源を project・local に固定）、`user_instructions`（`~/.claude/**` の `claudeMdExcludes`）、`skills_scope`（cwd の `.claude/skills` のみ）、`auto_memory`、`guard`（ガード付きタスクのみ。実行 cwd の `.claude/settings.json` の `permissions.deny`。`--approve-all` 付きでも `Read` と `Bash(cat …)` を拒否することを実機で確認。フックは不要）、`bundled_skills`（lean のみ）です。このうち `user_settings`・`user_instructions`・`auto_memory` は実機で個別には確認していません（コードが渡す設定源と `claudeMdExcludes` の指定どおり、という記述です）。`not_applied` は `tools`（acpx から `--tools` を渡せない）、`permission_mode`（`--approve-all` で、ホストの auto ではない）、`ask_user_question`、`mcp`（`--strict-mcp-config` 相当なし）です。`codex`・`agy`・`opencode`・`pi` で `applied` になるのは `api_keys` と `cwd` だけで、`not_applied` には `user_settings`・`user_instructions`・`guard`・`skills_scope`・`tools`・`permission_mode`・`ask_user_question`・`mcp` も入ります。ただしガード付きタスク（WebArena）では `agy`・`opencode`・`pi`・`codex` も `guard` を `applied` にします（batch が実行 cwd に書くファイルで渡す。`agy` は `.agents/hooks.json` の PreToolUse フック、`opencode` は `opencode.json` の `permission`、`pi` は `PI_ACP_PI_COMMAND` で読み込む拡張、`codex` は `CODEX_CONFIG` の PreToolUse フックで、codex は `agent-full-access`（OS サンドボックスなし）で動かすため、拒否は claude の deny より弱く既知の穴があります。研究機で `agy`・`opencode`・`codex` は acpx 経由で実機確認、`pi` はローカルのダミーモデルでのみ確認。[docs/research/batch-verification.md](docs/research/batch-verification.md) の §3）。guard を実装していないホストでガード付きタスクを動かすと、開始時に `WARNING: <agent> cannot enforce the guard` を出します。`--full` は claude の同梱スキルを残すだけの意味に縮みました。lean は「同梱スキルを無効にする」だけで、ツールの絞り込みと MCP の厳格化は acpx から渡せないため効きません（`isolation.not_applied` の `tools`・`mcp`）。そのため行と再実行の判定キーの `profile`（`lean` / `full`）は acpx 以前と同じ意味ではないので、新しい `--out` を使い、過去の結果と比べません。未コミット変更・未追跡ファイルがある場合と、DIR の行や次の実行の commit が違う場合は停止します。DIR はリポジトリ外か git の無視対象にします。前提と他のエージェント向けの未確認項目は[一括検証の前提](docs/research/batch-verification.md)を参照してください。
- **ダッシュボード**: `npm run progress -- [--once] [--stall MIN]`（他のオプションなし。以前この形で表示していた1つの checkout の画面は、これに置き換わりました）は、マシン全体で1つの画面です。実行中と順番待ちの件数、終わっていない各 batch（順番待ちの順。ホストとモデル、開始時刻、予定に対する完了数、OK と NG、実行中の実行の最後の step・経過時間・ログが止まっている時間（`--stall MIN`、既定 5）、待ちの件数）、直近1時間の batch を使わない実行（`$WEBHAND_HOME`、`~/.webhand`、リポジトリの全 worktree を探します。順番待ちには数えません）、直近に終了した batch 5件を表示します。読むのは batch のデータベース、各 batch の `results.jsonl`、実行ログの step 番号と更新時刻、WebArena の `eval_result.json` の得点だけです。OK は `verify()` が true の `tasks/` の実行、NG は行のあるそれ以外の `tasks/` の実行です。WebArena の得点は別に数え、batch の `eval` の後に出ます。batch は自分の端末に表として出し、手で開いたものも数えます。画面は、開いた checkout のコードで動きます。限界: 順番待ちより前の版の batch は、出る場合も batch を使わない実行として出ます。`--out` のフォルダを消した batch の結果は表示できません。
- **直近の batch の OK/NG**: `npm run batches -- [--last N]`（既定 10）は `--out` のフォルダごとに1行を新しい順に表示します（ID、名前、開始日時、ホストとモデル、件数、OK、NG、未完了、WebArena の得点、最新の起動の終わり方、フォルダ）。`npm run batches -- ID` は実行ごとの結果、`end_reason`、`status` を表示します。読むだけです。同じ `--out` で `research/batch.ts` を起動し直すと行のない実行だけが走りますが、このスクリプトはそれらの起動を最新の ID の1件にまとめます。行はすべて数え（同じタスクと回の行が2つあるのは別のモデルか構成で実行したもので、実行ごとの行にそれを表示します）、行のない実行は1回だけ数えます。ダッシュボードは起動ごとに別の batch として表示します。
- **実行の進捗を見る**: 別の端末で `npm run progress -- [--tasks LIST | --research N --webarena N | --total N] [--since WHEN] [--dir DIR]...` （これらのオプションを1つ以上指定）を実行すると、起動後（または `--since` 以降）に始まった `/webhand-research` と `/webhand-webarena-research` のランを一覧で表示する。スキルごとの予定・完了・実行中・未開始、`verify()` の結果（`verified` が true のときだけ OK）と WebArena の得点（`eval_result.json` の score だけ）を別に数え、OK でなかったランの種別、実行中のランごとに動いているか止まっていそうか、予定を渡したときは完了予定時刻を出す。`run_end` もセッションもないランは中断として数え、再実行は予定の枠を使わない。`--events` か `--log FILE` ではイベントを1行ずつ表示する。読むのはセッション状態とそのロック、実行ログ、その得点だけ。`--dir` を省くと `$WEBHAND_HOME`、`~/.webhand`、checkout を探す。ページ本文、値、verify() の evidence、正解は表示しない。
- **手順書**: `.webhand/services/<service>/runbooks/`（またはスターター例は `examples/services/`）に置きます。初期状態は `status = "draft"` とし、承認はユーザーのみが行います。
- **ポリシー（実験アーム）**: `src/core/types.ts` の `Policy` を実装し、`src/policies/base.ts` の `actionSpace`・`modelState`・`resolve` を再利用して全アームが同じ行動空間と state を見るようにします。

## コミットとプルリクエスト

- `main` からブランチを切り、CI を通します。
- `.env`、`runs/`、`state/`（保存プロファイル・ログイン・バッチ状態を含む）、`.claude/settings.local.json` はコミットしません（`.gitignore` 済み）。
- 日英ドキュメントは常に同期を保ちます：`README.md` / `README.ja.md`、`docs/usage.md` / `docs/usage.ja.md`、`docs/reference.md` / `docs/reference.ja.md`、`DEVELOPMENT.md` / `DEVELOPMENT.ja.md`。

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

途中で止まると、何が残っていて次に何をするかを表示します。同じコマンドをもう一度実行すると、すでにある branch・pull request・マージ・タグから続けます。削除や force push はしません。公開そのものが失敗したときは失敗した job を再実行し、コードが原因ならタグは動かさず、直して次の patch 版をリリースします。

`npm version` は `package.json`、`package-lock.json`、3つの `plugin.json`、スキルが実行する版をまとめて更新します（`scripts/sync-version.ts`）。手で実行するときはフラグを外さないでください。外すと npm は `package.json` と lock だけを commit します。`node scripts/sync-version.ts --check` で版がずれたファイルを確認でき、ずれがあれば `tests/version.test.ts` が失敗します。他のページは `webhand@latest` と書きます。

`release.yml` はタグと全マニフェストの一致・`main` ブランチであることを確認し、テスト実行後に npm trusted publishing で公開します（ローカルから `npm publish` しないでください）。`prepublishOnly` が `npm run check && npm run build && npm run check:package` を実行し、配布物が `dist/`・`assets/`・ライセンス・README だけであることを保証します。

## サードパーティのコード

`assets/snapshot/`、`src/policies/base.ts`、`src/policies/jev.ts`、`tasks/fixtures/hotel.html` は [jev-ultrafast](https://github.com/browser-use/jev-ultrafast)（MIT）を改変したものです。帰属コメントと `THIRD_PARTY_LICENSE_jev-ultrafast.txt` を保持してください。
