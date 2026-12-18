# ブラウザエンジン（`--engine`）

英語版は [docs/engines.md](engines.md) を参照してください。

`--engine` でセッションを動かすブラウザエンジンを選べます（既定: `WIZ_BROWSER_ENGINE`、未設定時は `auto`）。
`--engine auto` のとき、ウィンドウ（`--headed`）と保存プロファイル（`--profile NAME`）のいずれも不要で、`chrome-headless-shell` が入っていれば `headless-shell`、そうでなければ Linux の `chrome` が選ばれます。
それ以外のエンジン（`chrome:windows` を含む）は `--engine` または `WIZ_BROWSER_ENGINE` で明示指定して使います。

---

## 一覧・比較

| エンジン | 実行場所 | 窓（`--headed`）・`[person]`・`playbook record`・`--profile` | 実際のレイアウトとスクリーンショット | 複数タブ | コマンド間でページが残る | `--auth` | `allow_domains` / `domains` | `--file` / `--download-dir` / `--har` / `--mode explore` |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `chrome` | ローカル Linux（`google-chrome`） | 使える | ある | 使える | 残る | 使える | 使える | 使える |
| `chrome:windows` | WSL Windows（`chrome.exe`） | 使える | ある | 使える | 残る | 使える | 使える | `--file` / `--har` のみ（`--download-dir` / `--mode explore` 不可） |
| `headless-shell` | ローカル（`chrome-headless-shell`） | 使えない | ある | 使える | 残る | 使える | 使える | 使える |
| `lightpanda` | ローカル常駐（`lightpanda serve`） | 使えない | ない（疑似） | 使えない | 常駐プロセスで保つ | 使える | 使える | 使えない |
| `obscura` | ローカル常駐（`obscura serve`） | 使えない | ある | 実際には 1 つ | 常駐プロセスで保つ | 使える | 使えない | 使えない |
| `cloudflare:chrome` | Cloudflare Browser Run | 使えない | ある（Chromium） | 使える | 無操作上限 20 分 | 使える | 使えない | 使えない |
| `cloudflare:kitesurf` | Cloudflare Browser Run（Kitesurf） | 使えない | 非 Chromium | 不安定 | 無操作上限 60 秒 | 使える | 使えない | 使えない |
| `docker:cloakbrowser` | ローカル Docker（`cloakhq/cloakbrowser`） | 使えない | ある（Chromium） | 使える | 常駐プロセスで保つ | 使える | 使えない | 使えない |
| `docker:kitesurf` | ローカル Docker（`ghcr.io/cloudflare/kitesurf`） | 使えない | 非 Chromium | 制限あり | 常駐プロセスで保つ | 使える | 使えない | 使えない |
| `docker` | ローカル Docker（任意の CDP イメージ） | 使えない | イメージ依存 | イメージ依存 | 常駐プロセスで保つ | 使える | 使えない | 使えない |

---

## ローカル Chrome・ヘッドレスシェル

- **`chrome`**: ローカル Linux の Google Chrome（`google-chrome`）。ウィンドウ表示（`--headed`）、`[person]` ステップ、`playbook record`、保存プロファイル（`--profile NAME`）、`--download-dir`、`--mode explore` に対応します。
- **`chrome:windows`**: WSL ミラーネットワーキング上の Windows `chrome.exe`。ウィンドウ表示（`--headed`）、`[person]` ステップ、`playbook record`、保存プロファイル（`--profile NAME`）に対応します（`--download-dir` / `--mode explore` は非対応）。詳細は [リファレンス — Chrome](reference.ja.md#wsl-で-windows-側の-chrome-を使う) を参照してください。
- **`headless-shell`**: UI のない Chromium ビルド（`chrome-headless-shell`）。`chrome --headless=new` の約半分のメモリ（約 240〜260 MB 対 約 350〜470 MB）で動作します。Playwright キャッシュ（`~/.cache/ms-playwright` / `PLAYWRIGHT_BROWSERS_PATH`）、`WIZ_BROWSER_HEADLESS_SHELL`、または `PATH` から探索します。詳細は [リファレンス — ヘッドレスシェル](reference.ja.md#ヘッドレスシェル) を参照してください。

---

## ローカル常駐エンジン（Lightpanda・Obscura）

CDP 接続終了時にページが消えるため、`src/ipc/daemon.ts` が所有者専用 unix ソケット越しにセッション中ずっと CDP 接続とページを保持します。

- **`lightpanda`**: [Lightpanda](https://lightpanda.io)（`PATH` 上の `lightpanda`）。`allow_domains` / Playbook `allowed_domains` を強制可能。疑似レイアウト、`file:` URL 不可、単一タブ専用（`target="_blank"` / `window.open` は `window_ignored` を記録）。詳細は [リファレンス — Lightpanda](reference.ja.md#lightpanda) を参照してください。
- **`obscura`**: [Obscura](https://github.com/h4ckf0r0day/obscura)（`WIZ_BROWSER_OBSCURA` または `PATH`）。実際のレイアウト・スクリーンショットに対応。ローカルのテストページを開く場合のみ `WIZ_BROWSER_OBSCURA_ALLOW_PRIVATE=1` を指定します。`allow_domains` / Playbook `allowed_domains` は非対応。`compat`（`src/browser/scripts/compat.ts`）を使用。詳細は [リファレンス — Obscura](reference.ja.md#obscura) を参照してください。

---

## Cloudflare Browser Run（`cloudflare:chrome`・`cloudflare:kitesurf`）

[Cloudflare Browser Run](https://developers.cloudflare.com/browser-run/) 上でリモート実行します。`CLOUDFLARE_ACCOUNT_ID` と `CLOUDFLARE_API_TOKEN` を環境変数から読みます（セッション状態には保存しません）。開いたページ（および `--auth` のログイン情報）は Cloudflare に送られます。

- **`cloudflare:chrome`**: Cloudflare 上のヘッドレス Chromium（`keep_alive=1200000`、無操作上限 20 分）。
- **`cloudflare:kitesurf`**: Cloudflare のエージェント向けステートレスブラウザ（ベータ・非 Chromium）のクラウド版。`keep_alive` 不可（無操作上限 60 秒）。どちらも `allow_domains` / Playbook `allowed_domains` は非対応です。詳細は [リファレンス — Browser Run](reference.ja.md#browser-run) を参照してください。

---

## Docker コンテナ型エンジン（`docker:cloakbrowser`・`docker:kitesurf`・`docker`）

ローカルの Docker コンテナをヘッドレスで動かし、`src/ipc/daemon.ts` 経由でセッション中の CDP 接続とページを保持します。

### 2 つの接続モード

1. **管理モード（既定）**: `wiz-browser do` がセッション単位でコンテナ（`docker run -d --rm --name wiz-browser-<engine>-<hex>`）を起動して空きポートの `127.0.0.1` のみにバインドし、`session close`（または `--close`）時や起動失敗時に `docker rm -f` で停止・削除します。
   - Linux 上の `docker:kitesurf` は、コンテナ内からホスト上のローカルサーバー（`127.0.0.1`）にも到達できるよう、`--network host -e KITESURF_HOST=127.0.0.1 -e KITESURF_PORT=<port>` で `127.0.0.1` のみにバインドして起動します（`WIZ_BROWSER_KITESURF_DOCKER_ARGS` で `--network` / `--net` を明示指定した場合を除く）。
2. **外部コンテナ接続モード**: 環境変数 `WIZ_BROWSER_*_URL`（汎用 `docker` は `WIZ_BROWSER_CDP_URL` も可）に `http://`・`https://`・`ws://`・`wss://` の CDP URL を指定すると、`docker run` / `docker rm -f` を行わず起動済みコンテナへ直接接続します。

### 各プリセット

- **`docker:cloakbrowser`**: [CloakBrowser](https://github.com/CloakHQ/cloakbrowser)（`cloakhq/cloakbrowser cloakserve`、コンテナポート `9222`、`--shm-size=1g`）。ホスト環境に `CLOAKBROWSER_LICENSE_KEY` が設定されている場合、コマンド引数やセッション状態に値を残さず `-e CLOAKBROWSER_LICENSE_KEY` で引き継ぎます。
- **`docker:kitesurf`**: [Kitesurf](https://github.com/cloudflare/kitesurf)（`ghcr.io/cloudflare/kitesurf`、ポート `8787`、`ws://127.0.0.1:<port>/devtools/browser`）。`Target.attachToTarget` 時に返る重複 `Target.attachedToTarget` イベントを除去するため、ローカル WebSocket リレー（`src/ipc/cdp-relay.ts`）を経由して接続します。なお、現時点の Kitesurf は iframe 内の要素を公開しないため、`frame_checkout` のような iframe 内フォームは操作できません。
- **`docker`**: 任意の CDP 対応 Docker イメージを指定して起動できる汎用エンジン（管理モード時は `WIZ_BROWSER_DOCKER_IMAGE` が必須、外部接続時は `WIZ_BROWSER_DOCKER_URL` / `WIZ_BROWSER_CDP_URL` を指定）。

### 環境変数

| エンジン | 起動済み接続 URL | イメージ上書き | 追加 `docker run` 引数 | その他 |
| --- | --- | --- | --- | --- |
| `docker:cloakbrowser` | `WIZ_BROWSER_CLOAKBROWSER_URL` | `WIZ_BROWSER_CLOAKBROWSER_IMAGE` | `WIZ_BROWSER_CLOAKBROWSER_ARGS` | `CLOAKBROWSER_LICENSE_KEY`（設定時自動引き継ぎ）、`WIZ_BROWSER_CLOAKBROWSER_SEAT_WAIT_MS`（既定 `300000`） |
| `docker:kitesurf` | `WIZ_BROWSER_KITESURF_DOCKER_URL` | `WIZ_BROWSER_KITESURF_DOCKER_IMAGE` | `WIZ_BROWSER_KITESURF_DOCKER_ARGS` | — |
| `docker` | `WIZ_BROWSER_DOCKER_URL` / `WIZ_BROWSER_CDP_URL` | `WIZ_BROWSER_DOCKER_IMAGE`（管理モード時必須） | `WIZ_BROWSER_DOCKER_ARGS` | `WIZ_BROWSER_DOCKER_PORT`（既定 `9222`）, `WIZ_BROWSER_DOCKER_CMD`, `WIZ_BROWSER_DOCKER_CDP_PATH` |

### 実行例

```bash
# 管理モード（wiz-browser がコンテナの起動・停止を自動管理）
wiz-browser do --engine docker:kitesurf --goal "Example Domain を確認する" --url https://example.com --close
wiz-browser do --engine docker:cloakbrowser --goal "Example Domain を確認する" --url https://example.com --close

# 汎用 Docker イメージを指定して起動
WIZ_BROWSER_DOCKER_IMAGE=myorg/cdp-browser:latest WIZ_BROWSER_DOCKER_PORT=9222 \
  wiz-browser do --engine docker --goal "Example Domain を確認する" --url https://example.com --close

# 起動済みコンテナへ接続（session close / --close してもコンテナは停止しません）
docker run --rm -d -p 127.0.0.1:8787:8787 ghcr.io/cloudflare/kitesurf
WIZ_BROWSER_KITESURF_DOCKER_URL=ws://127.0.0.1:8787/devtools/browser \
  wiz-browser do --engine docker:kitesurf --goal "Example Domain を確認する" --url https://example.com --close
```

### 制約

- ウィンドウ表示および保存プロファイルは非対応です（`--headed`、`[person]` ステップ、`playbook record`、`--profile NAME` は拒否されます）。`--auth` は使用できます。
- `--file`、`--download-dir`、`--har`、`--mode explore` は拒否されます。
- `allow_domains` や `allowed_domains` を持つ Playbook／サイトプロファイルは拒否されます。
