# wiz-browser 利用ガイド

[English](usage.md) | 日本語

コーディングエージェント（**Claude Code**・**Antigravity**・**OpenAI Codex CLI**・**OpenCode**・**Pi** などの MCP クライアント）から wiz-browser を使って日々の Web 作業を任せるための、目的別の実践ガイドです。

- 初回インストールとクイックスタート: [README.ja.md](../README.ja.md#クイックスタート)
- 全 MCP ツール・CLI コマンド・終了コード・TOML 仕様・環境変数の完全仕様: [リファレンス](reference.ja.md)
- ドキュメント全体の案内図: [docs/README.md](README.md)

---

## 1. 最初に環境を診断する

`wiz-browser` を MCP サーバーとして追加し `TYPESAFE_API_KEY` を設定したら（[クイックスタート](../README.ja.md#クイックスタート)）、まず環境を確認します：

```bash
npx -y wiz-browser@latest doctor           # Node.js >= 22・Chrome/WSL・headless-shell・TYPESAFE_API_KEY・状態を一括診断
npx -y wiz-browser@latest doctor --vision  # 任意: 320x320 テスト画像で Jev Vision box API の疎通を確認
npx -y wiz-browser@latest playbook list    # 保存済み Playbook とサイト記憶のあるホスト一覧を表示
```

`doctor` で `[FAIL]` が出た場合は、表示された `fix:` の手順どおりに直してから再実行してください（`npm i -g wiz-browser` でグローバル導入すると `npx -y wiz-browser@latest` を省略できます）。

---

## 2. 仕事別の実践ワークフロー

`wiz-browser` MCP サーバーが接続されている場合は **7 つの MCP ツール**（`browser_do`・`browser_read`・`browser_act`・`browser_verify`・`browser_inspect`・`browser_playbook`・`browser_session`）を使います。1 対 1 対応の `wiz-browser` CLI コマンドでも同じ操作を実行できます。

### 作業を任せる（`browser_do` / `wiz-browser do`）

```text
HOTEL PLANISPHERE で来月の第1土曜から2泊、2名で予約して
```

進み方：
1. **計画と事前確認**: エージェントが Playbook 一覧（`browser_playbook` / `wiz-browser playbook list`）を確認し、GOAL・手順ヒント・入力値（`values` / `--value LABEL=VALUE`）を組み立て、不足している値を質問します。予約・購入・送信・削除など実サービスを変更する操作の前にはユーザーに確認します。
2. **自動起動と自動マッチ**: `browser_do` / `wiz-browser do` は分離された使い捨てセッション（または指定した `--profile` / `--auth`）を自動で開き、ドメイン・目的に合う承認済み Playbook を自動適用し、Site Memory（`~/.wiz-browser/memory/`）を記録します。
3. **操作（ハイブリッド DOM + Vision）**: Jev は観測済み要素と渡された `values` の番号だけを使って操作します。DOM で見えない要素（Canvas・アイコンボタン・ラベルなし入力欄）があるときは viewport JPEG から Jev Vision `box` へ自動フォールバックし、ホスト LLM には画像を送りません。パスワード・2FA・CAPTCHA が必要な場面（`needs_human`）では `--headed` の Chrome を人に渡し、入力後に `human_done: true` / `--human-done` で再開します。
4. **ワンショットと複数ターン**: 単純な単発タスクは `close: true` / `--close` を付けると `done` 時に 1 ターンで自動終了します。複数ターンの作業は `--note "..."`（または `--restart --note "..."`）で続行し、`status: "stuck"` 時は `browser_act` / `wiz-browser act ... --resume` を 1 回だけ挟んで再開し、最後は必ず `browser_session(action: "close")` / `wiz-browser session close` で閉じます。

---

### 読み取り・データ抽出・視覚質問（`browser_read` / `wiz-browser read`）

`browser_read` / `wiz-browser read` はページを変更せずに 5 つのモードで読み取ります：

- **概要（`summary`）**: 画面内の本文とリージョン一覧を取得します（`--read KIND` で `table`・`list`・`outline`・`link`・`text` などの単発読み取りレイヤーを追加可能）。
- **要素検索（`elements`）**: キーワード／ロールで操作可能要素を絞り込み（`--query "checkout"`）、画面外の要素も含めたいときは `--all` を付けます。
- **決定的 DOM 抽出（`extract`）**: 表・一覧・リンク・フォーム項目・本文を LLM の書き写しなしで DOM から直接構造化抽出し、`COMPLETE` / `PARTIAL` と取得元を返します：
  ```bash
  wiz-browser read extract --kind table --within main --format markdown --out plans.md
  ```
- **一覧から詳細への巡回抽出（`drilldown`）**: 一覧行を Jev で並列判定し、該当行の詳細ページを GET 遷移で巡回して指定 `--fields` を構造化抽出します（`--match`・`--link-text`・`--fields`・`--max-items`・`--more`）。
- **Jev Vision Q&A（`visual`）**: 圧縮 viewport JPEG に対する視覚質問（または離散選択肢 `--choice`）を Jev Vision `noul`/`choice` で判定します。**ホスト LLM へは画像を送らないため画像トークンは 0** です：
  ```bash
  wiz-browser read visual --question "グラフは右肩上がりですか？" --choice yes --choice no
  ```

厳格な読み取り専用にしたい場合は `browser_do(mode: "read_only")` / `wiz-browser do --mode read_only` を使います。GET 以外のフォーム送信・ファイル添付・フォーム外のボタンは拒否され、必要なボタンだけユーザーの明示的な承認を得たうえで `allow_controls` / `--allow-control "名前"` で許可できます。

---

### 受け入れ条件の検証と Playbook 回帰チェック（`browser_verify` / `wiz-browser verify`）

`status: "done"` だけを根拠にせず、実際の画面を検証します：

- **決定的 DOM チェック**: `text:`、`no-text:`、`field:ラベル=値`、`checked:ラベル=true|false`、`count:role=row=3`、`url:`、`title:` を照合します。期待要素が画面外にある場合は `--read-whole`（`read_whole: true`）を付けます。
- **Jev Vision チェック**: `visual:` を付けると Jev Vision `noul` で視覚的アサーションを評価します（ホスト画像トークン 0）：
  ```bash
  wiz-browser verify --check "text:予約を完了しました" --check "visual:緑色のチェックマークが表示されている"
  ```
- **Playbook 回帰チェック**: 承認済み Playbook 内の `checks` を一括検証し、`~/.wiz-browser/playbooks-state/` に記録された前回結果と比較します：
  ```bash
  wiz-browser verify --playbook hotel-planisphere/reserve --param checkin=2026/05/02 --read-whole
  ```
  各項目の結果は `PASS`・`NEW FAIL`・`STILL FAILING`・`RECOVERED`・`INCONCLUSIVE`・`CHANGED`（Playbook の digest 変更時）に分類されます。本番サービスでは `--production`（`production: true`）を付けることで `mode = "read_only"` 以外の Playbook を拒否できます。

---

### タブ・コンソール・ネットワーク・ダウンロード確認と探索テスト（`browser_inspect` / `wiz-browser inspect`）

アクティブなセッションの内部状態を確認・操作します：

- `tabs`: タブの一覧・切替・新規作成・終了（`--tab-action list|switch|new|close --tab 2 --url ...`）。
- `console` / `network`: コンソールメッセージ／エラーや HTTP 応答／失敗のリングバッファを確認（`--filter 500`）。
- `downloads`: `--download-dir DIR` 指定時に保存されたファイル一覧を取得。
- `findings`: 探索モードで収集された異常候補（`console_error`・`pageerror`・`http_5xx`・`request_failed`・`dead_end`・`out_of_scope`）を取得。

**テスト環境専用**で不具合を探索するときは次のように使います：

```bash
wiz-browser do --mode explore --allow-domain localhost:3000 --max-total-actions 30 \
  --url http://localhost:3000/checkout --goal "不正なクーポンコードや境界数量を試す"
wiz-browser inspect findings
```

`mode: "explore"` は `--profile` を拒否し（使い捨てセッションまたはテストアカウント用 `--auth` のみ許可）、`--allow-domain` 外へのリクエストをリダイレクトも含めて遮断します。得られた候補は新しいセッションで再現確認してから報告します。

---

### Playbook・サイトプロファイル（`_site.toml`）・Teaching・CSV/JSON バッチ実行（`browser_playbook` / `wiz-browser playbook`）

```mermaid
flowchart LR
  S["セッション履歴・JSONL ログ<br/>または Chrome 実演録画"] --> D["draft Playbook / _site.toml<br/>(.wiz-browser/playbooks/*.toml)"]
  D --> T["--allow-draft で試行"]
  T --> A["ユーザー承認<br/>(playbook approve)"]
  A --> R["do での自動マッチ<br/>＆ CLI バッチ実行"]
```

- **サイトプロファイル（`<site>/_site.toml`）と手順 Playbook（`<site>/<name>.toml`）**: サイト共通の `base_url`・`domains`・`[login]`・`[[pages]]`・`viewport`・`facts` は `_site.toml`（`kind: "site"` / `--kind site`）に、個別手順の `start_url`・`steps`・`params`・`checks`・`focus`/`skip` は `<name>.toml` に分けます。[`examples/playbooks/`](../examples/playbooks/)（`hotel-planisphere/_site.toml`・`hotel-planisphere/reserve.toml`・`hotel-planisphere/guests.sample.csv`・`internal-form/submit.toml`）を `.wiz-browser/playbooks/`（Git 共有）または `~/.wiz-browser/playbooks/`（個人用）にコピーしてすぐ使えます。
- **新しいサイトや手順を教える（`browser_playbook` / MCP プロンプト `teach_playbook`）**:
  - 実行中セッション（`--from-session`）または録画／実行ログ（`--from-log`、失敗ログも可）から `draft` を自動蒸留：
    ```bash
    wiz-browser playbook save myservice/search --from-session
    wiz-browser playbook save myservice/search --from-log ~/.wiz-browser/runs/.../run.jsonl
    ```
  - Chrome 上の人の操作録画から作成：
    - MCP クライアント: `browser_playbook(action: "record_start", id: "myservice/search", url: "https://example.com")` で録画開始 → 人が操作後に `browser_playbook(action: "record_stop", id: "myservice/search")` で停止＆`draft` 自動生成。
    - CLI: `wiz-browser playbook record myservice/search --url https://example.com --save`。
  - 試行は `wiz-browser do --playbook myservice/search --param q=hello --allow-draft` で行い、TOML を確認したうえでユーザー承認後に `wiz-browser playbook approve myservice/search` で `approved` にします。
- **自動マッチとドメイン境界**: `domains` は自動マッチ用のホスト名です（相対パス／`file://` のローカルファイルパスでも一致）。ドキュメント遷移やリダイレクトを厳格に遮断したい場合のみ、明示的に `allowed_domains = ["app.example.com"]` を設定します（詳細は[許可ドメイン](reference.ja.md#許可ドメイン)）。
- **0.x `services/` からの移行**: 1.0 では旧 `services/` フォルダは読み込まれません（存在時は `wiz-browser doctor` と `playbook list` が警告）。`wiz-browser playbook migrate [--dry-run] [--keep-approved]` で `service.toml` を `<site>/_site.toml` に、`runbooks/`＋`checks/` を Playbook に変換できます。
- **CSV / JSON バッチ実行（CLI）**: 承認済み Playbook を CSV または JSON の各行に対して順番に実行します（各行は独立セッション＆`close: true` で実行）：
  ```bash
  wiz-browser playbook run hotel-planisphere/reserve --input examples/playbooks/hotel-planisphere/guests.sample.csv
  ```
- **自動 Site Memory**: 成功遷移と Vision ランドマークをページ形状ごとに自動記録し、通常の操作では使いません。ランドマークは Vision で探すときにだけ提示し、成功遷移は人が確認するための記録（`playbook memory`）です。保存先は `~/.wiz-browser/memory/<host>.json` で、プロジェクト内で開いたローカルのページはそのプロジェクトの `.wiz-browser/memory/` です。ホストが `do --lesson` / `session close --lesson` で渡した非 PII の教訓は候補として保存するだけで、ユーザーが `wiz-browser playbook approve --url URL --lesson "…"` で承認すると Site Profile の facts になります（却下は `playbook memory --clear --url URL --lesson "…"`）。`wiz-browser playbook memory [HOST] [--clear]` で確認・消去できます。

---

## 3. セッションとログインの選び方

| 方式 | 保持期間 | 対応エンジン | 向いている場面 |
| --- | --- | --- | --- |
| 既定（`--profile`・`--auth` なし） | `session close` / `--close` 時に削除 | すべて | 公開サイト、クリーン状態での検証 |
| `--profile NAME` | 永続（専用フォルダ） | Chrome（`chrome` / `chrome:windows`）のみ | 日常のログイン済み業務画面（`wiz-browser session profile_login NAME --url ...`） |
| `--auth NAME` | `wiz-browser session auth_save NAME` 時点の Cookie / localStorage | すべて（`headless-shell` 含む） | ヘッドレス実行、`--mode explore`（テストアカウント）、バッチ実行（`--profile` と併用不可） |

> **プライバシー上の注意:** ログイン状態で開いたページ（および視覚フォールバック・`visual_target`・`mode: "visual"`・`visual:` 検証時の viewport JPEG）は Jev（TypeSafe API）に送られます。普段使いの Chrome プロファイルには接続せず、資格情報は常に人が Chrome に直接入力します。

---

## 4. 人が直接使う CLI チートシート

普段はコーディングエージェントが 7 つの MCP ツール（または対応 CLI）を呼び出しますが、次のコマンドは人が直接実行する場面があります：

```bash
wiz-browser doctor                                                     # 環境診断（Node・Chrome/WSL・APIキー・状態）
wiz-browser doctor --vision                                            # Jev Vision box API の疎通テスト
wiz-browser playbook list                                              # サイト・Playbook・記憶ホスト一覧
wiz-browser playbook memory example.com                                # サイト記憶の表示（`--clear` で消去）
wiz-browser playbook record svc/proc --url https://example.com --save  # Chrome 上で人の操作を録画＆下書き生成
wiz-browser playbook save svc/proc --from-log ~/.wiz-browser/runs/...      # 録画／実行 JSONL ログから下書き生成
wiz-browser playbook approve svc/proc                                  # レビュー済みの draft Playbook/サイトを承認
wiz-browser playbook migrate                                           # 旧 0.x services/ を playbooks/ へ変換
wiz-browser playbook run svc/proc --input rows.csv                     # 承認済み Playbook を CSV/JSON で一括実行
wiz-browser session list                                               # 実行中セッション一覧
wiz-browser session profile_login work --url https://example.com/login # 専用保存プロファイルへの初回ログイン
wiz-browser session auth_list                                          # 保存済みログイン名一覧（中身は非表示）
wiz-browser mcp                                                        # MCP stdio サーバーを起動
```

全 7 MCP ツール・9 CLI コマンド・終了コード・環境変数の完全仕様は[リファレンス](reference.ja.md#コマンド)を参照してください。

---

## 5. よくあるつまずき

| 症状 | 対処 |
| --- | --- |
| 環境の何が足りないか分からない | まず `wiz-browser doctor` を実行し、`fix:` の案内どおりに直す |
| `TYPESAFE_API_KEY` が未設定と言われる | シェルの設定ファイル（`~/.bashrc`・`~/.zshrc` 等）で export し、コーディングエージェントを再起動する（`.env` には置かない） |
| `doctor --vision` が失敗する | `TYPESAFE_API_KEY` と Vision 対応の `TYPESAFE_MODEL`（既定 `jev-1.16.0`）を確認する |
| WSL で Windows 側の Chrome が使われない | `%USERPROFILE%\.wslconfig` に `networkingMode=mirrored` を設定して `wsl --shutdown` し、`--chrome windows` または `WIZ_BROWSER_ENGINE=chrome:windows` を使う（[WSL 設定](reference.ja.md#wsl-で-windows-側の-chrome-を使う)） |
| このリポジトリ内で `npx -y wiz-browser@<版>` が `not found` になる | `npm run build && npm link` するか、`npx -y wiz-browser@latest` を使う |
| `draft` の Playbook が拒否される | 試行時のみ `--allow-draft` を付け、内容確認後に `playbook approve <id>` で承認する |
| `allowed_domains` / `--allow-domain` で移動が拒否された | 遷移先（SSO リダイレクト先を含む）のホスト名が `allowed_domains` または `--allow-domain` に入っているか確認する |
| `do` が `status: "stuck"` で止まった | `browser_act` / `wiz-browser act ... --resume` で 1 手だけ介入するか、`do --note "..."` でヒントを渡す |
| 実行が `uncertain` で止まった | やみくもに再実行せず、`read` で実際の画面を確認し、`session close --status abandoned` で閉じて報告する |
