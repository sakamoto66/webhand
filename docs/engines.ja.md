# ブラウザ（`browsers.json`）

[English](engines.md) | 日本語

wiz-browser が内蔵するのは Chrome 系だけです。`chrome`・`chrome:windows`・`headless-shell` は [`assets/browsers.json`](../assets/browsers.json) の `local` の定義です。それ以外のブラウザは、MCP のサーバー一覧と同じ形の `browsers.json` で定義します。

## 内蔵

| 名前 | 実行するもの | 窓・`[person]`・録画・`profile` | `files`・`download_dir`・`har` | `allowed_domains` |
| --- | --- | --- | --- | --- |
| `chrome` | Linux の `google-chrome` | 使える | 使える | 使える |
| `chrome:windows` | WSL から Windows の `chrome.exe`（[設定](reference.ja.md#wsl-で-windows-側の-chrome-を使う)） | 使える | `files`・`har` のみ | 使える |
| `headless-shell` | `chrome-headless-shell` | 使えない | 使える | 使える |

`auto`（既定）は、窓もプロファイルも不要で `headless-shell` が入っているか定義されていればそれを、そうでなければ `chrome` を選びます。

## ブラウザの追加

```bash
npx skills add sakamoto66/wiz-browser
```

そのうえで、コーディングエージェントに「wiz-browser に Lightpanda を追加して」のように頼みます。スキルの[テンプレート](../skills/wiz-browser-setup/references/)に、Lightpanda・Obscura・Kitesurf・CloakBrowser・任意の Docker イメージ・CDP アドレス・Cloudflare Browser Run があります。切り替え・削除や、起動できないときの `doctor` での切り分けも、同じスキルに頼めます。手で書くこともできます。

## ファイル

- 自分用は `~/.wiz-browser/browsers.json`、プロジェクト用は `.wiz-browser/browsers.json` です。同名のエントリは、プロジェクト側がユーザー側を丸ごと置き換えます。どちらも同名の内蔵定義を置き換えます。
- 使うブラウザの指定順は、`browser_do(browser)`、`WIZ_BROWSER_ENGINE`、`default`、`auto` です。
- 型は2つです。`local`（手元で起動するもの。CDP を提供するコマンドや `docker run`。`"ref": "chrome"` などを付けると内蔵ブラウザを元にした設定）、`remote`（CDP アドレス、またはセッションごとにブラウザを作る API）。全キーは [`browsers.json` 仕様](browsers-json.ja.md)にあります。
- `${VAR}` と `${VAR:-既定値}` は、ブラウザの起動時と接続時に展開します。セッション状態には展開前の定義を保存します。
- `local`（`ref` なし）と `remote` には窓も保存プロファイルもありません（`local` は `headed`・`profile` を書けば使えます）。録画には人が操作できる窓（`headed`）が必要です。`files`・`download_dir`・`har` は `local` で使えます（できるかはブラウザしだい）。`remote` で使えるのは `har` だけです。`auth` は使えます。`allowed_domains` を使う実行ができるのは、`allowed_domains: true` を書いた `local` だけです。
- 最初の文書が届かないタブのせいで接続がタイムアウトしたときは、そのタブを閉じて一度だけ接続し直します（`Target.closeTarget` に応じるブラウザすべて）。

> プロジェクトの `browsers.json` は承認なしで使われます。このファイルを書き換えられる人は、あなたのマシンでコマンドを実行でき、環境変数を外部へ送れます。clone したリポジトリでは内容を確認してください。

## 確認

```bash
wiz-browser doctor                    # ファイルの構文とキー、未定義の変数、見つからないコマンド
wiz-browser doctor --browser NAME     # 起動し、クリック、2つ目のタブ、window.open、allowed_domains（宣言がある場合）、アップロード・ダウンロード・HAR を試して停止する（Jev は呼ばない）
```

## 1.0 のエンジン名からの移行

`--engine` とエンジン別の環境変数はなくなりました。`WIZ_BROWSER_ENGINE` にはブラウザ名を指定するので、エントリに旧名を付ければそのまま使えます。

| 1.0 | 現在 |
| --- | --- |
| `chrome`・`chrome:windows`・`headless-shell` | 内蔵のまま |
| `lightpanda`・`obscura`・`cloudflare:chrome`・`cloudflare:kitesurf`・`docker:cloakbrowser`・`docker:kitesurf`・`docker` | テンプレートからエントリを作る |
| `WIZ_BROWSER_OBSCURA`・`WIZ_BROWSER_OBSCURA_ALLOW_PRIVATE` | エントリの `command` と `args` |
| `WIZ_BROWSER_*_IMAGE`・`WIZ_BROWSER_*_ARGS`・`WIZ_BROWSER_DOCKER_PORT` / `CMD` / `CDP_PATH` | エントリの `args` と `url` |
| `WIZ_BROWSER_*_URL`・`WIZ_BROWSER_CDP_URL` | `url` を持つ `remote` エントリ |

CloakBrowser のライセンス席の空き待ちに相当する機能はありません。
