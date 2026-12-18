# wiz-browser リファレンス

[English](reference.md) | 日本語

[README.ja.md](../README.ja.md) の背後にある完全仕様です。保存場所、役割分担、Jev Vision と終了ステータス、セッション、エンジン、7 つの MCP ツール＆9 つの CLI コマンド、経験メモリ（Site Memory と Playbook）、ページ領域、一覧走査、タブ、ログ、アップロード／ダウンロードをまとめます。

## 保存場所

wiz-browser はユーザー単位（`~/.wiz-browser/`）とプロジェクト単位（`.wiz-browser/`）の 2 か所を使います。

| スコープ | パス | 内容 |
| --- | --- | --- |
| ユーザー | `~/.wiz-browser/`（`WIZ_BROWSER_HOME` で変更可能） | `playbooks/<id>.toml`・`playbooks/<site>/_site.toml`（個人用 Playbook とサイトプロファイル）、`playbooks-state/<id>.json`（`0600`、回帰チェック履歴）、`memory/<host>.json`（サイト記憶。旧 `knowledge/` を自動移行）、`runs/`（JSONL 実行／録画ログと任意スクリーンショット）、`state/`（実行中セッション状態、保存 Chrome プロファイル、`auth/` 保存ログイン） |
| プロジェクト | 作業ディレクトリから上に辿った最寄りの `.wiz-browser/playbooks/` | `<id>.toml`・`<site>/_site.toml`（Git でチーム共有。同一 `id` ではプロジェクト側が優先） |

- ローカルのページ（`file://`、ローカルパス、loopback・プライベート IP・`.localhost` のアドレス。`start_url`、`base_url`、`pages[].url`、`domains`）を持つ Playbook とサイトプロファイルは、ユーザー側に保存できません（`--scope user` はエラー。承認と `migrate` も同じ）。プロジェクト側に保存します。
- ログイン状態・保存プロファイル・回帰履歴・実行ログはユーザー側（`~/.wiz-browser/`）にだけ置き、プロジェクトには入りません。サイト記憶もユーザー側ですが、ローカルのページの分だけはプロジェクトの `.wiz-browser/memory/`（Git の対象外）に置きます。
- Jev の API キーはファイルに保存せず、環境変数 `TYPESAFE_API_KEY` からのみ読み込みます。
- 30 日より古い実行フォルダ（`WIZ_BROWSER_RUNS_KEEP_DAYS`）は、新しい `do` セッション開始時に 1 日 1 回まで自動削除されます。削除対象は `runs/` 直下または 1 階層下の日時名フォルダのみで、新しいフォルダ（`0700`）とログ（`0600`）は本人だけが読めます。

```mermaid
flowchart LR
  AG["コーディングエージェント<br>(MCP / CLI)"] -->|"browser_do / wiz-browser do"| RT["wiz-browser ランタイム"]
  PB["Playbooks (.toml)<br>& Site Memory"] -->|"自動マッチ"| RT
  RT -->|"CDP"| BR["ブラウザ<br>(Chrome / headless-shell / Docker / Cloud)"]
  RT -->|"DOM 状態 + Vision JPEG"| JEV["Jev (TypeSafe API)<br>要素番号・値番号・box/noul を選択"]
```

## 役割分担

| 担当 | 役割 |
| --- | --- |
| ホストエージェント | ゴールと手順ヒントの計画、`values` / `files` の提供、実サービス変更の事前確認、`read` / `verify` での結果検証、`act` / `--note` 介入、セッション終了 |
| Jev（TypeSafe API） | ゴールに向けた観測済み要素番号とホスト提供の値番号の選択、および viewport JPEG に対する Vision `box` / `noul` / `choice` 判定 |
| ランタイム（`wiz-browser`） | 選択肢を観測済み要素と許可値に限定、操作直前の鮮度確認、`read_only` / `allow_domains` / `explore` 境界の強制、変更リトライ禁止、研究ラッパー時の `verify()` 実行 |

### `browser_do` / `wiz-browser do` のステータス

| `status` | 意味 | ホストエージェントの次の動き |
| --- | --- | --- |
| `done` | Jev が完了を報告（`GOAL_REPORTED`） | 実画面（`text` / `read` / `verify`）を確認し、完了なら閉じる（`close: true` または `session close`）、不足があれば `--note` で続行 |
| `needs_plan` | 新規セッションに `items` も順序つき `steps` もない。画面・入力欄・項目の書式は `plan_request` に入る | `items`（`id`, `what`, `done_when`, `requires?`, `kind?`, `actor?`, `type?`）を書いて、同じセッションで `do` を呼び直す |
| `needs_value` | 入力欄に合う値がない | `--value "ラベル=値"` を渡して `do` を続行（不明ならユーザーへ確認） |
| `needs_human` | ログイン・2FA・CAPTCHA・`[person]` ステップで人が `--headed` Chrome に入る必要がある | ユーザーに入力を依頼し、完了後に `do --human-done`（`human_done: true`）で再開 |
| `escalate` | Jev が未依頼の取り消せない操作や想定外画面をエスカレーション | `needs.why` を読み、必要ならユーザーに確認して `do --note "..."`（任意で `--value` / `--url`）で続行 |
| `stuck` | 画面無変化の 3 連続、スクロール／クリック／ホバーのループ、見えない領域がある画面での 2 連続 `NOT_VISIBLE`、または副作用クリックの重複拒否 | `--note "..."` を渡すか、`act ... --resume` で 1 手だけ介入 |
| `blocked` | 前に進める操作がない | `do --note` / `--restart` / `--url` で見直すか、`session close --status blocked` で終了 |
| `read_only` | `mode: "read_only"` が GET 以外の送信・添付・フォーム外ボタン・未承認視覚クリックを拒否 | 操作せず読み取りを返すか、ユーザー承認を得て `--allow-control` を指定 |
| `uncertain` | 変更結果が不明（`MutationUncertain`、終了コード `4`） | **自動リトライ厳禁**。`read` で実画面を確認し、`session close --status abandoned` で閉じて報告 |
| `budget` | 1 試行の上限（実行 `30` 操作 / 判断 `60` 回）または `explore` の `--max-total-actions` に到達（終了コード `5`） | `do --restart`（最大 `3` 試行）または `session close --status budget` |
| `jev_failed` | Jev から有効な判断が返らなかった（何も実行されていない） | `do` 再実行、`--note`、または `act` |
| `error` | 実行時エラー | エラー内容を確認してセッションを終了 |

### ハイブリッド DOM + Jev Vision フォールバック

- 通常ステップは軽量 DOM 観測だけで進みます（画像送信なし）。
- DOM で対象が見つからない（`NOT_VISIBLE`）か `STUCK` で止まりそうなとき、`VisionFallback`（`src/agent/vision-fallback.ts`）が viewport JPEG（品質 `70`）を 1 枚取得して Jev Vision `box` + `noul`（`visible`）で位置を特定します（同一 URL あたり最大 `2` 回、同一状態の再試行はスキップ）。
- クリック前に対象座標の DOM 要素（`inspectPoint`）を検査し、`mode: "read_only"` 下の無許可クリックも遮断します。成功して画面が変わった視覚操作は Site Memory の `landmarks` に記憶されます。
- **ホスト LLM への画像トークンは 0**: スクリーンショットは wiz-browser と Jev の間だけでやり取りされます。

### 副作用クリック重複ガード

`GET`・`HEAD`・`OPTIONS` 以外のリクエストを送信して画面が変わらなかったクリックを Jev が続けて選んだ場合、二重送信を防ぐため実行せずに `status: "stuck"`（`REPEATED_CLICK`）で停止します。

## セッション

| 指定 | 説明 |
| --- | --- |
| 既定（`--profile`・`--auth` なし） | 一時プロファイル。未ログインで始まり `session close` / `do --close` で削除 |
| `--profile NAME`（`profile`） | wiz-browser 専用の永続 Chrome プロファイル（`chrome` / `chrome:windows` のみ） |
| `--auth NAME`（`auth`） | `~/.wiz-browser/state/auth/NAME.json` の Cookie と localStorage を使って新セッションを開始（全エンジン対応） |

```bash
wiz-browser session profile_login work --url https://example.com/login   # 人がログインして Chrome を閉じる
wiz-browser session profile_list
wiz-browser session profile_delete work

# または実行中セッションの Cookie + localStorage を保存してヘッドレス／他エンジンで再利用:
wiz-browser do --headed --goal "手動ログイン待ち" --url https://example.com/login --step "[person] ログインする"
wiz-browser session auth_save work
wiz-browser do --auth work --goal "..." --url https://example.com/ --close
wiz-browser session auth_list
wiz-browser session auth_delete work
```

- wiz-browser は普段使いの Chrome プロファイルには接続しません（Chrome 136 以降は既定プロファイルへのデバッグ接続自体も拒否されます）。保存プロファイルは Linux では `~/.wiz-browser/state/profiles/`、Windows では `%LOCALAPPDATA%\wiz-browser\profiles\` に置かれます。
- `--auth` と `--profile` は同じセッションで併用できません。`auth` ファイル（権限 `0600`）は認証情報そのものなので、表示・貼り付け・コミットを禁止します。
- **複数セッションの同時実行**: `--id NAME`（MCP は `session`、英数字・`-`・`_` の 1〜40 文字、既定 `"default"`）を指定します。各セッションは個別のプロセス・ロック（`state/session[-ID].lock`）・状態（`state/session[-ID].json`）・記憶タブ（`state/tab[-ID]`）を持ち、同一 ID への同時実行は排他されます。
- **ログイン状態で開いたページ（および Vision 時の viewport JPEG）は Jev（TypeSafe API）に送られます。** `--profile` または `--auth` を使う前にユーザーへ知らせてください。

## WSL で Windows 側の Chrome を使う

WSL から Windows 側の `chrome.exe` を起動するには `--engine chrome:windows`（または `--chrome windows`、`WIZ_BROWSER_ENGINE=chrome:windows`）を使います。既定（`auto`）は `headless-shell` または Linux `chrome` を使います。

Windows Chrome は Windows 側の `127.0.0.1` でデバッグ待機するため、WSL のネットワークをミラー化する必要があります：

```ini
# %USERPROFILE%\.wslconfig
[wsl2]
networkingMode=mirrored
```

設定後、PowerShell で `wsl --shutdown` を実行してください。ローカルの `file:` URL は `file://wsl.localhost/...` として開かれます。

## ヘッドレスシェル

`--engine headless-shell`（または `--headed` と `--profile` が未指定で導入済みの場合の `--engine auto`）は、UI なしの Chromium ビルド `chrome-headless-shell` を使います。Chrome と同じエンジン（実レイアウト・複数タブ・コマンド間の状態維持）のため常駐デーモン不要で、メモリ消費は `chrome --headless=new` の約半分（約 240〜260 MB 対 約 350〜470 MB）です。

- **探索順**: `WIZ_BROWSER_HEADLESS_SHELL`、`PATH`、Playwright キャッシュ（`~/.cache/ms-playwright` / `PLAYWRIGHT_BROWSERS_PATH`）。
- **ビューポート**: 全エンジン共通の既定ビューポートは **`1280x720`**（`WIZ_BROWSER_VIEWPORT=WIDTHxHEIGHT` または Playbook の `viewport` で変更可能、範囲 `200..8192`）です。Chrome はブラウザ UI 分 `87px` を足した `--window-size=1280,807` で起動し、UI のない `headless-shell` は `1280,720` で起動して表示領域を一致させます。
- **制約**: ウィンドウ表示と保存プロファイルは使えません（`--headed`、`[person]`、`playbook record`、`--profile` は拒否）。ログインが必要なら `--auth` を使います。

## Lightpanda

`--engine lightpanda` は [Lightpanda](https://lightpanda.io)（`PATH` 上の `lightpanda`）で実行します。CDP 接続を切るとページが消えるため、`src/ipc/daemon.ts` が `lightpanda serve` を起動し、所有者専用 unix ソケット越しに `session close` / `--close` まで 1 本の接続を保持します。

制約:
- `--profile`、`--headed`、`[person]`、`playbook record`、`--file`、`--download-dir`、`--har`、`--mode explore` は不可（`--auth` は可）。
- `file:` URL 不可（HTTP 配信が必要）、単一タブのみ（`target="_blank"` / `window.open` は `window_ignored` を記録）。
- 疑似レイアウト＆プレースホルダー画像のため、Vision フォールバック・`read visual`・`visual:` 検証は利用不可／判定不能になります。
- `allow_domains` / Playbook `allowed_domains` はドキュメント遷移とリダイレクトで強制されます。

## Obscura

`--engine obscura` は [Obscura](https://github.com/h4ckf0r0day/obscura)（Rust・V8）を `src/ipc/daemon.ts` 経由で動かします（`WIZ_BROWSER_OBSCURA` または `PATH`）。Lightpanda と異なり実際のレイアウトとスクリーンショットを持ちます。

- ローカル／プライベートアドレスのテストページを開く場合のみ `WIZ_BROWSER_OBSCURA_ALLOW_PRIVATE=1` を設定します（既定の SSRF ガードがループバック等を拒否するため）。
- ウィンドウ／プロファイル／ファイル系の制約は Lightpanda と同様で、さらに `allow_domains` / Playbook `allowed_domains` もリダイレクト事前遮断不可のため拒否されます。
- 互換シム（`src/browser/scripts/compat.ts`）で `select.selectedOptions`・`isContentEditable`・名前付きフォーム要素等を補います。`window.open` は `window_ignored`、`target="_blank"` は同一タブ遷移になります。

## Browser Run

`--engine cloudflare:chrome` および `--engine cloudflare:kitesurf` は [Cloudflare Browser Run](https://developers.cloudflare.com/browser-run/) 上でリモート実行します（`CLOUDFLARE_ACCOUNT_ID` と `CLOUDFLARE_API_TOKEN`（"Browser Rendering - Edit" 権限）が必要）。

- **開いたページと `--auth` のログイン情報は Cloudflare に送信されます。** 実行前にユーザーへ伝えてください。
- `cloudflare:chrome`: ヘッドレス Chromium（`keep_alive=1200000`、無操作上限 20 分）。
- `cloudflare:kitesurf`: ステートレス非 Chromium（ベータ版、無操作上限 60 秒、`keep_alive` 不可）。
- どちらも `--profile`、`--headed`、`[person]`、`playbook record`、`--file`、`--download-dir`、`--har`、`--mode explore`、`allow_domains` / Playbook `allowed_domains` を拒否します。

## Docker コンテナ型エンジン（`docker:cloakbrowser`・`docker:kitesurf`・`docker`）

管理モード・外部接続モード・環境変数・制約の詳細は [ブラウザエンジン](engines.ja.md#docker-コンテナ型エンジンdockercloakbrowserdockerkitesurfdocker) を参照してください。

## 許可ドメイン

Playbook / サイトプロファイルの `allowed_domains`（任意・明示指定時のみ）と `do --allow-domain HOST`（`allow_domains`）はドキュメント遷移の宛先ホストを制限します（通常の `domains` は自動マッチ専用で、遷移を遮断しません）。指定ホストとそのサブドメイン（ポート指定時はポートも一致）が許可され、範囲外は開始 URL・`--note` / `--url` 遷移・リダイレクト（SSO / IdP 含むためログイン経由先もすべて列挙）で拒否されます。通常モードで検査するのは `Document` リクエストのみで、スクリプトや画像・fetch/XHR は通ります。

| エンジン | 遮断される範囲 |
| --- | --- |
| `lightpanda` | 開始から終了までの全ドキュメント要求・リダイレクト |
| `chrome`・`chrome:windows`・`headless-shell` | コマンド実行中の全タブ・全フレームのドキュメント要求とリダイレクト（コマンド間の自動遷移は非対象） |
| `obscura`・`cloudflare:*`・`docker:*` | 起動時に拒否（`allowedDomains: false`） |

これは安全ガードでありネットワークファイアウォールではないため、厳格な通信遮断にはプロキシやファイアウォールを併用してください。

### `explore` モードの境界

`do --mode explore --allow-domain HOST --max-total-actions N` は、開始時から `--allow-domain` 範囲外の**すべての**リクエスト（スクリプト・画像・fetch/XHR・リダイレクト含む）を遮断し、`inspect findings` に `out_of_scope` として記録します。**遮断対象外**: WebSocket 接続、既存 Service Worker / Shared Worker によるリダイレクト、コマンド実行外のバックグラウンド通信。

## コマンド

wiz-browser は **7 つの MCP ツール**（`wiz-browser mcp`）と 1 対 1 対応の **9 つの CLI コマンド** を提供します。グローバル未導入時は `wiz-browser` を `npx -y wiz-browser@latest` に読み替えてください。各コマンドの詳細は `wiz-browser COMMAND --help` で確認できます。

| MCP ツール | CLI コマンド | 用途 |
| --- | --- | --- |
| *(サーバー)* | `wiz-browser mcp` | 7 つの `browser_*` ツールを公開する MCP stdio サーバーを起動 |
| `browser_do` | `wiz-browser do` | Jev によるゴール単位の自律実行（セッション自動起動・Playbook/Site Memory 自動適用・DOM+Vision フォールバック・任意 `--close`） |
| `browser_read` | `wiz-browser read [MODE]` | `summary`、キーワード絞込 `elements`（`--query` / `--all`）、決定的 DOM 抽出 `extract`、`drilldown`、Jev `visual` Q&A |
| `browser_act` | `wiz-browser act ACTION [TARGET]` | 単発の DOM または `--visual` 操作（`navigate` / `click` / `fill` / `select` / `scroll` / `press` / `wait` / `upload` / `tab`、任意 `--resume`） |
| `browser_verify` | `wiz-browser verify` | 決定的 DOM 検証（`text:` / `no-text:` / `field:` / `checked:` / `count:` / `url:` / `title:`）、Jev Vision `visual:` 検証、Playbook 回帰差分 |
| `browser_inspect` | `wiz-browser inspect WHAT` | `tabs`（`--tab-action list\|switch\|new\|close`）、`console`、`network`、`findings`、`downloads` |
| `browser_playbook` | `wiz-browser playbook ACTION [TARGET]` | `list` / `get` / `save`（`--from-session`・`--from-log`・`--kind site`）/ `approve` / `record`・`record_start`・`record_stop` / `migrate` / `memory`（`--clear`）、および CLI 専用 `run <id> [--input FILE]` |
| `browser_session` | `wiz-browser session ACTION [NAME]` | `close`（`--status done\|blocked\|budget\|error\|abandoned`）/ `list` / `profile_login\|profile_list\|profile_delete` / `auth_save\|auth_list\|auth_delete` |
| *(診断)* | `wiz-browser doctor` | 読み取り専用の環境診断（`--engine`・`--vision`・`--json`） |

- `steps` / `--step` の先頭に `[person] ` を付けると人の操作ステップになります（`--headed` 必須）。
- `items`（MCP）/ `--items JSON`（CLI）は順序つき `steps` を順序なしのチェックリストに置き換えます。`done_when` が `check` の書式（`field:`・`url:`・`text:` など）ならコードが判定し、それ以外の文は Jev が判定します。着手可の項目が複数あるときは Jev が次に進める項目を選びます。`requires` は ID の AND で、配列の要素は OR です。`actor: "human"` と `actor: "host"` の項目は、人またはホストエージェントのために停止します。`type: "event"` は試行をまたいで済みのまま、`type: "state"` は毎ページ判定し直します。
- 新規セッションで `items` がない場合は必ず `needs_plan` を返し、観測した画面・入力欄・項目の書式を返します。チェックリストのない既存セッションも同様に計画待ちになります。順序つき `steps`、独立した `expect`、`list_mode` は廃止しました。`kind: "compare"` / `"collect"` と `done_when` をチェックリスト項目に指定してください。
- `actor: "human"` は人の操作後に `human_done: true` で再開します。`actor: "host"` と `kind: "read"` は `escalate` でホストに返り、作業後は `completed_items` に完了 ID を渡します。
- `do --har PATH`（または `WIZ_BROWSER_HAR=1` / MCP `har: true`、Chrome または `headless-shell` のみ）はセッション全体を監視する独立 CDP HAR 1.2 レコーダーを起動し、`session close` / `do --close` 時に権限 `0600` で原子的保存します（`WIZ_BROWSER_HAR=1`・`har: true` 時はログ横の `<log>.har` に保存）。HAR には Cookie・クエリ・本文が含まれるため共有・コミット厳禁です。

### コマンド別の主なオプション

- **`do`**: `--id`, `--goal`, `--url`, `--items JSON`, `--completed-item ID`, `--value LABEL=VALUE`, `--file LABEL=PATH`, `--playbook ID`, `--param K=V`, `--allow-draft`, `--mode normal|read_only|explore`, `--allow-domain HOST`, `--allow-control LABEL`, `--focus REGION`, `--skip REGION`, `--read KIND`, `--note TEXT`, `--lesson TEXT`, `--restart`, `--human-done`, `--profile NAME`, `--auth NAME`, `--headed`, `--engine ENGINE`, `--chrome auto|linux|windows`, `--har PATH`, `--screenshots`, `--download-dir DIR`, `--max-actions N`, `--max-total-actions N`, `--recover`, `--close`.
- **`read [summary|elements|extract|drilldown|visual]`**: `--id`, `--query KW`, `--all`, `--read KIND`, `--kind table|list|link|fields|text`, `--within REGION`, `--columns A,B`, `--table N`, `--rows raw|data`, `--expect-count N`, `--format json|table|csv|markdown`, `--out PATH`, `--match COND`, `--link-text TEXT`, `--fields A,B`, `--max-items N`, `--more LABEL`, `--question Q`, `--choice OPT`.
- **`act <navigate|click|fill|select|scroll|press|wait|upload|tab> [TARGET]`**: `--id`, `--visual DESC`, `--text STR`, `--url URL`, `--direction down|up`, `--key NAME`, `--file PATH`, `--tab N`, `--resume`.
- **`verify`**: `--id`, `--check SPEC`, `--playbook ID`, `--param K=V`, `--allow-draft`, `--production`, `--read-whole`.
- **`inspect <tabs|console|network|findings|downloads>`**: `--id`, `--tab-action list|switch|new|close`, `--tab N`, `--url URL`, `--filter STR`.
- **`playbook <list|get|save|approve|record|record_start|record_stop|migrate|memory|run> [TARGET]`**: `--id`, `--kind playbook|site`, `--scope project|user`, `--from-session`, `--from-log PATH`, `--title`, `--description`, `--url`, `--domain`, `--allow-domain`, `--mode normal|read_only`, `--viewport`, `--focus`, `--skip`, `--fact`, `--param`, `--step`, `--check`, `--page URL=PURPOSE`, `--login-required`, `--login-url`, `--input FILE.csv|FILE.json`, `--allow-draft`, `--save`, `--max-minutes N`, `--dry-run`, `--keep-approved`, `--profile`, `--auth`, `--headed`, `--engine`, `--chrome`, `--clear`.
- **`session <close|list|profile_login|profile_list|profile_delete|auth_save|auth_list|auth_delete> [NAME]`**: `--id`, `--status done|blocked|budget|error|abandoned`, `--reason`, `--url`, `--chrome`.

### 終了コード

| コード | 名称 | 意味 |
| --- | --- | --- |
| `0` | `OK` | 成功（`doctor` 準備完了、`verify` 全件 PASS、`extract` COMPLETE、`findings` 0 件） |
| `1` | `FAILED` | 一般エラーまたは `CliExit`（`doctor` 準備未完） |
| `2` | `USAGE` | CLI 引数エラー（`UsageError`） |
| `3` | `STALE` | `act` 実行直前にページが変化した（未実行） |
| `4` | `UNCERTAIN` | ブラウザ変更結果が不明（`MutationUncertain`、リトライ禁止） |
| `5` | `BUDGET` | 試行予算または `explore` 総操作上限に到達 |
| `6` | `CHECK_FAIL` | `verify` に `FAIL` あり、または `extract --expect-count` 不一致 |
| `7` | `CHECK_INCONCLUSIVE` | `verify` に `INCONCLUSIVE` あり |
| `8` | `EXTRACT_PARTIAL` | `extract` が `PARTIAL`（列欠落または部分取得） |
| `9` | `FINDINGS` | `inspect findings` で 1 件以上の異常候補を検出 |

### 環境変数

| 変数 | 既定値 | 用途 |
| --- | --- | --- |
| `TYPESAFE_API_KEY` | *(do / read visual / act --visual / verify visual: / doctor --vision で必須)* | Jev（TypeSafe API）のキー。環境変数のみから読み、`.env` からは読まない |
| `TYPESAFE_MODEL` | `jev-1.16.0` | TypeSafe API に送るモデル名 |
| `WIZ_BROWSER_HOME` | `~/.wiz-browser` | ユーザーデータ保存先（`playbooks/`, `playbooks-state/`, `memory/`, `runs/`, `state/`） |
| `WIZ_BROWSER_LOG` | `~/.wiz-browser/runs/<stamp>/<name>.jsonl` | 実行ログ（JSONL）の出力先ファイルパスを上書き（既定は `runs/` 配下に実行ごとのフォルダを作成） |
| `WIZ_BROWSER_RUNS_KEEP_DAYS` | `30` | 新規 `do` 時にこの日数より古いログフォルダを 1 日 1 回自動削除（`0` で無期限保持） |
| `WIZ_BROWSER_ENGINE` | `auto` | `--engine` の既定値（`auto`, `chrome`, `chrome:windows`, `headless-shell`, `lightpanda`, `obscura`, `cloudflare:chrome`, `cloudflare:kitesurf`, `docker:cloakbrowser`, `docker:kitesurf`, `docker`） |
| `WIZ_BROWSER_VIEWPORT` | `1280x720` | ビューポート指定 `WIDTHxHEIGHT`（`200..8192`。Playbook の `viewport` が優先） |
| `WIZ_BROWSER_MEMORY` | `1` | `0` でサイト記憶の記録・提示を無効化（旧名互換: `WIZ_BROWSER_KNOWLEDGE`） |
| `WIZ_BROWSER_MEMORY_USE` | `1` | `0` で記録のみ続け、提示を停止（停止の返答の `worked` と Vision の landmarks。旧名互換: `WIZ_BROWSER_KNOWLEDGE_USE`） |
| `WIZ_BROWSER_MEMORY_SITE` | 未設定 | ローカルのアドレス（loopback、プライベート IP、`file://`）のサイト記憶を、ポートによらずこの site id のキーにする。未設定なら、承認済みの Site Profile の id、なければ host:port。指定した場合はユーザー側、未指定ならプロジェクト側に保存 |
| `WIZ_BROWSER_PLAN_KNOWLEDGE` | `1` | `0` で `needs_plan` と停止の返答（ホストへ）から `site_knowledge` を外す。Jev の facts はそのまま |
| `WIZ_BROWSER_REVIEW` | `1` | `0` で close の返答の `review` を省略 |
| `WIZ_BROWSER_SCREENSHOTS` | *(無効)* | `1`（または `screenshots: true` / `--screenshots`）で実行ログ横に PNG スクリーンショットを保存（`<log>-screenshots/`、Jev には送らない） |
| `WIZ_BROWSER_HAR` | *(無効)* | `1`（または MCP の `har: true` / CLI の `--har PATH`）で実行ログ横に CDP HAR 1.2 を記録（`<log>.har`、ローカル Chrome 系のみ。共有・コミット厳禁） |
| `WIZ_BROWSER_HEADLESS_SHELL` | *(自動検出)* | `chrome-headless-shell` バイナリの明示パス |
| `WIZ_BROWSER_OBSCURA` | *(PATH)* | `obscura` バイナリの明示パス |
| `WIZ_BROWSER_OBSCURA_ALLOW_PRIVATE` | *(無効)* | `1` で Obscura にループバック／プライベートアドレスを許可（ローカルテスト専用） |
| `CLOUDFLARE_ACCOUNT_ID` | — | `cloudflare:chrome` / `cloudflare:kitesurf` 用 |
| `CLOUDFLARE_API_TOKEN` | — | `cloudflare:chrome` / `cloudflare:kitesurf` 用（"Browser Rendering - Edit"） |

Docker CDP 系の環境変数（`WIZ_BROWSER_CLOAKBROWSER_*`, `CLOAKBROWSER_LICENSE_KEY`, `WIZ_BROWSER_KITESURF_DOCKER_*`, `WIZ_BROWSER_DOCKER_*`, `WIZ_BROWSER_CDP_URL`）は[ブラウザエンジン — 環境変数](engines.ja.md#環境変数)を参照してください。

## 経験メモリ: Site Memory と Playbook

### Site Memory

wiz-browser は自動学習した操作経験を `~/.wiz-browser/memory/<host>.json`（`0600`。初回利用時に旧 `~/.wiz-browser/knowledge/` から自動移行）に保存します。ローカルのページ（`file://`、loopback、プライベート IP）は、プロジェクト（既存の `.wiz-browser/`、なければ git ルート）の中で開いたときはその `.wiz-browser/memory/` に保存し、`.gitignore` を置いて Git の対象外にします。パス上の数値は `:n`、UUID/16 進 ID は `:id`、クエリ値は除去してページ形状ごとに管理します：

- **遷移（`transitions`）**: `click`・`select`・`hover` の操作対象（一覧行・カード内の項目やメール／URL／長大数値を含むラベルは除外）と `tried`・`changed`・`ok`（`session close --status done` / `do --close` で確定）・遷移先形状（`to`）。1 ホストあたり `200` ページ・1 ページあたり `30` 遷移まで。
- **教訓の候補（`lessons`）**: `do --lesson`・`session close --lesson` で渡す非 PII の短い教訓（140 文字以内、1 ページ `15` 件まで。`--note` は記録しません）。**Jev にもホストにも提示しません。** `playbook memory HOST` で確認し、ユーザーが `playbook approve --url URL --lesson TEXT` で承認すると Site Profile の `facts` になります（プロファイルがなければ作成。下書きのプロファイルがある場合は先にその承認が必要）。却下は `playbook memory --clear --url URL --lesson TEXT`。MCP では `browser_playbook` の `approve` / `memory` に `url` と `lesson` を渡します。
- **ホストが読む知識（`site_knowledge`）**: `needs_plan` の返答には、今のページの承認済み facts が入ります。停止の返答には、facts に加えて、同じ形のページで以前うまくいった操作（`worked`、最大5件）が入ります。`worked` は通常の操作選びでは Jev にもホストにも渡しません。信じる順は、今のページ、facts、`worked` です。MCP の新規セッションは、承認済みの手順書が一致しても `needs_plan` を返し、手順は `suggested_items`（下書き）になります。CLI の手順書の実行は、手順をそのまま実行します。
- **振り返り（`review`）**: `session close`（と `close: true`）の返答が、共有する経験の材料を返します。成功なら実行した手順（手順書と `facts` の下書きを提案する）、失敗なら実行した手順と、承認済みの手順書か同じサイトの成功ログの手順（比べて原因と対策を lesson にする）。何も書き込まず、保存と承認はユーザーの同意の後、コミットはユーザーが行います。`WIZ_BROWSER_REVIEW=0` で省略します。
- **視覚ランドマーク（`landmarks`）**: Vision フォールバックまたは `act --visual` 成功時に記録される正規化矩形（1 ページ `15` 件まで）。

### Playbook とサイトプロファイル（`_site.toml`）

Playbook（`<id>.toml`）と任意のサイトプロファイル（`<site>/_site.toml`）は、最寄りの `<project>/.wiz-browser/playbooks/` または `~/.wiz-browser/playbooks/` に置きます。スターター例は [`examples/playbooks/`](../examples/playbooks/) にあります。

```toml
# <site>/_site.toml（任意のサイト共通プロファイル）
site = "hotel-planisphere"
title = "Hotel Planisphere"
status = "draft" # "draft" | "approved"
domains = ["hotel-example-site.takeyaqa.dev"]
base_url = "https://hotel-example-site.takeyaqa.dev/ja/"
facts = ["Check-in date takes YYYY/MM/DD"]

[login]
required = false
url = "https://hotel-example-site.takeyaqa.dev/ja/login.html"

[[pages]]
url = "https://hotel-example-site.takeyaqa.dev/ja/plans.html"
purpose = "Plan list"
```

```toml
id = "hotel-planisphere/reserve"
title = "Reserve a room on Hotel Planisphere"
status = "draft" # "draft" | "approved"
domains = ["hotel-example-site.takeyaqa.dev"]
# allowed_domains = ["hotel-example-site.takeyaqa.dev"] # 任意の厳格な遷移境界
start_url = "https://hotel-example-site.takeyaqa.dev/ja/plans.html"
mode = "normal" # "normal" | "read_only"
# viewport = "1280x720" # 任意: Playbook 単位のビューポート指定
# focus = ["main"]
# skip = ["header"]
facts = [
  "Check-in date takes YYYY/MM/DD",
]
steps = [
  "Open the selected plan and switch to the new tab",
  "Fill check-in={checkin}, nights={nights}",
]
checks = [
  "text:予約を完了しました",
]

[params]
checkin = "Check-in date (YYYY/MM/DD)"
nights = "Number of nights"
```

- **自動マッチ**: `--playbook` 未指定で `do` を始めると、開始 URL のホスト名または解決済みローカル `file://` パスに一致する `approved` サイトプロファイル／Playbook から `domainFacts`・任意の `allowed_domains`・`viewport` が適用されます。手順 Playbook の自動選択は、必須の `{param}` プレースホルダーが揃っている（または不要な）候補のうち、1 件のみかタイトル／手順が `goal` と一致する場合にだけ行われます。`draft` は `--allow-draft` なしでは自動適用・実行されません。相対パスの `start_url` は `.wiz-browser/` の親ディレクトリ（または `$WIZ_BROWSER_HOME`）基準で解決されます。
- **保存・ログ蒸留・録画**: `playbook save <id> --from-session` は実行中セッションから、`--from-log PATH` は録画ログまたは終了済み実行 JSONL ログから値マスク済み `draft` を生成します（`<redacted>`・`unsupported` は `[person]` 化、クエリ値除去）。`playbook record`（CLI、任意 `--save`）と `record_start` / `record_stop`（MCP 常駐モード、非ブロッキング）は `--headed` Chrome で人の実演を録画します。
- **承認と移行**: `playbook approve <id>` はユーザー確認後に Playbook またはサイトプロファイル（`--kind site`）を `draft` から `approved` へ変更します。`playbook migrate` は旧 0.x `services/` を `playbooks/` へ変換します。
- **バッチ実行**: `wiz-browser playbook run <id> --input rows.csv`（または `.json`）は RFC-4180 CSV 行または JSON オブジェクト配列を先頭から順に対象セッション独立・`close: true` で実行します。
- **回帰検証**: `verify --playbook <id>` は全 `checks`（DOM および `visual:`）を検証し、TOML の `digest` と前回の結果（ユーザー側の Playbook は `~/.wiz-browser/playbooks-state/<id>.json`、プロジェクトの Playbook は `.wiz-browser/playbooks-state/<id>.json`。後者は Git の対象外）を突き合わせて `PASS`・`NEW FAIL`・`STILL FAILING`・`RECOVERED`・`INCONCLUSIVE`・`CHANGED` を返します。

## ページの領域

1 回の観測は画面本文 `6,000` 文字・操作要素 `250` 件（画面外要素は近い順に `200` 件）・領域 `40` 個（`header`、`nav`、`main`、`form`、`fieldset`、`table`、`dialog`、`section` 等）までに制限されます。

```text
main/form:Reservation/fieldset:Add-ons
nav#2
```

- `--focus` 領域は優先してページ全体から本文を取り、`--skip` 領域はサマリのみになります。開いている `dialog` は常に最優先されます。
- 操作対象と鮮度確認（`marker`・`page_key`・`guards`）は `--focus` / `--skip` に関係なく同じ入力から計算されます。

## 画面外テキストの読み取り

`do` または `read` に `--read KIND` を指定すると、最大 `12,000` 文字の読み取りレイヤー（`outline`・`text`・`table`・`list`・`link`・`control`・`media`、無効化は `none`）を追加できます。読み取り専用で `@ below Npx` の位置手がかりが付き、入力欄の値は読みません。

## 長い一覧の比較・収集

- **`--compare CRITERION`（`list_mode.kind = "compare"`）**: 先頭から 1 画面ずつ（`120px` 重ね・最大 `100` スクロール・最下部 `2` 秒待機）スクロールしながら Jev に最良項目（`KEEP` / `NONE`）を選ばせ、完了後に該当項目へ戻って操作します。
- **`--collect CRITERION`（`list_mode.kind = "collect"`）**: 画面内の行・カード・リスト項目を最大 `100` スクロール・最大 `100` 件まで走査し、40 件単位で Jev に条件一致（`MATCH` / `NO`）を判定させます。`steps` がない場合は収集後に `collected.items` を返して停止します。
- **`--more CONTROL`（`list_mode.more`）**: リスト末尾や最下部で指定コントロールを最大 `10` 回まで押して追加読み込みを行います（`uncertain` 時はリトライせず、`read_only` 規則に従います）。

## タブ

- 複数タブが開いていると観測に `TABS: N open, this is tab K` と `TAB_n` が現れます。`act tab N` または `inspect tabs --tab-action list|switch|new|close` で一覧・切替・作成・終了ができます。
- 観測は新規タブの読み込みを最大 `5` 秒待ち、Chrome / `headless-shell` で接続が `30` 秒詰まった場合は未ロードの空白タブを閉じて `stuck_tabs_closed` を記録します。現在のタブは `state/tab[-ID]` に保持されます。タブのタイトルは信頼しないデータとして扱います。

## ログ

ログは `~/.wiz-browser/runs/<stamp>-<hex>/` 配下に追記型 JSONL（権限 `0600`）として保存されます。

| `type` | 内容 |
| --- | --- |
| `run_start` | ゴール、マスク済み開始 URL、タスク名、Playbook、安全モード |
| `page` | 開始時および画面変化後の領域サマリ（件数のみ、本文なし） |
| `call` | Jev API 呼び出しごとのトークン数とレイテンシ |
| `step` / `step_result` | 実行操作、領域、入力値のラベルと `text_chars`（入力本文なし）、`decided_by`、確信度、`page_changed` |
| `into_view` / `not_visible` / `stale` / `decision_dropped` | 要素へのスクロール、見つからない選択、鮮度切れ拒否（`changed` 箇所）、再取得による破棄 |
| `vision_fallback` | Jev Vision フォールバックの `attempt`・`visible`・`confidence`・`found` |
| `self_verify` / `tactical_recovery` / `known_offered` | `--expect` 自己検証、`--recover` 回復結果、停止の返答でホストに示した操作の件数 |
| `read_only_refused` / `repeat_refused` | `read_only` または副作用クリック重複ガードによる拒否 |
| `finding` | 異常候補シグナル（`console_error`・`pageerror`・`http_5xx`・`request_failed`・`dead_end`・`out_of_scope`） |
| `window_ignored` | 単一タブエンジンで無視されたポップアップ URL |
| `compare_round` / `compare_end` / `collect_round` / `collect_end` / `more` | 一覧走査の経過とページ送り操作 |
| `drilldown_link` / `drilldown_fields` / `drilldown_end` | 一覧→詳細巡回の判定とサマリ |
| `screenshot` / `screenshot_failed` | `WIZ_BROWSER_SCREENSHOTS=1`・`--screenshots`・MCP `screenshots: true` 時のみ `<log>-screenshots/` への PNG 保存とマスク済み URL |
| `page_check` / `page_check_failed` | HTTP ステータス、タイトル（先頭 120 文字）、ボット検知マーカー（`cloudflare` 等）、可視テキスト長 |
| `jev_failed` / `error` | Jev 診断または実行時エラー |
| `run_end` | 最終 `status`、`reason`、`attempts`、`actions`、`decisions`、`verified`（研究ラッパー以外は `null`） |

## アップロードとダウンロード

- **アップロード**: `do --file LABEL=PATH`（`files`）または `act upload TARGET --file PATH` で指定します。カレントディレクトリ配下のファイルのみ許可され、秘密情報らしいファイル名（`.env*`・`id_rsa`・`*.pem`・`*.key`・`credentials`・`secrets*.json`）は拒否されます。Jev に渡るのは `LABEL` のみでパスは渡りません。
- **ダウンロード**: `do --download-dir DIR`（Linux Chrome / `headless-shell` のみ、`chrome:windows` 不可）で保存し、同名ファイルには ` (1)` を付けます。`act` は開始まで最大 `1.5` 秒待機し、`inspect downloads` で保存ファイルを取得できます。
