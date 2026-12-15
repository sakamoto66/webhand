# 設計書: session close のフォールバック（MCP終了時・ページ自己close時）

Status: `feat/session-close-fallback` ブランチで実装（レビュー指摘対応済み）
日付: 2026-12-15

## 1. 背景

### 1.1 発端のインシデント

2026-12-15 のバッチ `#132 opencode-all-20261215-075812`（`opencode/opencode-go/muse-ember-1.1-free`、全41タスク）で、唯一のNGは `hotel_reserve #1` だった。

- 結果: `VERIFIED 40/41 (98%)`、`hotel_reserve` は `verified=null task_verified=null end_reason=no_run_end`
- タスクログは step 10「この内容で予約する」クリックで終了し、`run_end` が無い
- acpxログではホスト自身の `browser_verify` が「予約を完了しました」でPASSし、最終文も予約完了を報告して `end_turn` / exit=0 で正常終了している
- しかしツール呼び出しに `browser_session(close)` は0回、`browser_do(close:true)` も無く、**close命令自体が送信されなかった**

つまり予約自体は完了していたのに、タスクの `verify()` が実行されなかったためNGになった。

### 1.2 仕組み上の原因

- `run_end` を書くのは `browser_session(close)` の `handleClose` のみで、研究タスクの `verify()` もそこでしか走らない（`src/service/session.ts`）
- ホストはGOAL末尾の "Do not close that dialog."（`tasks/hotel_reserve.ts`）を、webhandセッションを閉じることと混同したとみられる（バッチ41 run中、close手段が無かったのはこのタスクのみで、"do not close" 系の文言を持つタスクもこれだけだった）
- MCPサーバ終了時の `closeAllPersistentSessions` は「切断→Chrome停止→state削除」のみで、verify・HAR停止・memory確定・`run_end` のいずれも行わない。そのためホストがcloseし損ねると、検証も記録も残らないまま後片付けだけが行われる

### 1.3 過去分の比較

`hotel_reserve` の全51 run（`runs/batch/*/results.jsonl` 集計）:

| 結果 | 件数 | 備考 |
|---|---|---|
| `verified=true`（run_end/done） | 30 | 通常の成功 |
| `verified=false`（run_end/blocked） | 6 | 日付ピッカーで2027年1月に進めず打ち切り（真正の未完了） |
| `verified=null`（no_run_end） | 11 | 今回を含む。予約完了まで到達したのにcloseされなかった |
| launch_failed / herdr_error | 4 | インフラ起因 |

- `no_run_end` 11件の内訳は、2026-12-14 の `v2-cli-sonnet` r（5件）・r2（5件）と今回1件。r/r2の最終文には「セッションを閉じるとダイアログごと消えるおそれがあるため `session close` を実行していません」と理由が明記されていた。
- commit `17393c02` でSKILL.mdに「session closeはダイアログの閉じるボタンを押さない。タスクがダイアログを閉じるなと言っても必ず実行せよ」と明記した直後の r3 では、同モデル・同タスクで5/5成功した。
- その後 commit `92b7553`（2026-12-15 07:49）で `skills/` が削除され、ガイダンスはMCPの `SERVER_INSTRUCTIONS` とツール説明に集約された（「does not click page dialogs」等の文面は残っているが、"even if the task says..." の一節は落ちた）。今回のバッチはその約10分後に始まっている。

### 1.4 確定した事実と推測

確定した事実:

- 直接原因は「close命令が送信されなかった」こと（acpxの中断でも、closeの拒否でもない）
- 同型の失敗が過去10件あり、条件は「タスク指示に do not close 系の文言がある場合に集中」している

推測（断定しない）:

- 今回はモデル変更（既定→`muse-ember-1.1-free`）とガイダンス集約（SKILL→MCP）が同時に起きており、どちらが主因かは切り分けられていない
- 他40タスクでは同一ホストがcloseしているため、MCPガイダンスが全面無効化したわけではない

## 2. 決定事項（レビューで合意した方針）

1. **汎用ガイダンスの文面追加はしない（旧P1は不要）**。今回の問題は検証の問題であり、文面誘導ではなく仕組み側で保証する。「閉じないでほしい」という要望は、該当タスクの指示文（GOAL）に書くのが責務とする（§6、ただし実験分離のため別コミットで対応）。
2. **「継続中（A）」と「放置（B）」は区別しない**ことを許容する。サーバからは次にコマンドが来るかどうか分からないため、トリガーはホストのターン終了ではなく **MCPプロセス終了時** とする。長時間常駐する通常の対話型MCPセッションでは、即時の後片付けは従来通りホストの明示 close に依存する。
3. **ページが自ら閉じた場合（セッションの全タブが消滅した場合）は、結果に残すが verified のための努力はしない**。発生した場合はテストケース側を修正する（§4）。
4. **HARパスはrun毎に一意化する**（§5）。
5. 不変の方針: 成功判定はタスクの `verify()` のみ（ホストのDONE申告を証拠にしない）。`verify()` を緩めて `filepath` 等の成功条件を変えない。

## 3. 改善1: MCP終了時のフォールバックclose

### 3.1 現状

- `src/mcp/server.ts` のシャットダウン（stdin終了/SIGTERM/`server.onclose`）で `closeAllPersistentSessions()`（`src/service/runtime.ts`）が呼ばれ、「driver切断→Chrome停止→state削除」だけを行う。
- `handleClose` の処理（verify → HAR停止 → memory確定 → `run_end` → Chrome停止 → state削除）は、ホストが明示的にcloseした場合にしか走らない。

### 3.2 設計

- **`closeOpenSessionsForShutdown` と `McpToolHooks.onCloseFallback`**:
  - `src/service/session.ts` にシャットダウン用の公開関数 `closeOpenSessionsForShutdown(resolveHooks?)` を置き、`src/mcp/server.ts` のシャットダウンから呼ぶ。
  - 研究用フック（`verify`、`hideVerified`）や終了後処理（`research/webhand.ts` の `research_web` リース解放、`research/webarena-webhand.ts` の HAR materialize）は、`src/service/` 内にグローバルマップを持たず、`McpToolHooks.onCloseFallback(sessionId, state)` コールバック経由で解決する。これにより `src/service/` へ研究フック依存を持ち込まず、`browser_do` を別プロセスで開始して再開したケースでもセッション状態（`state.task` / `state.meta`）から確実に検証・後片付けを実行できる。
- **シグナル耐性と並行ツール呼び出しとの直列化**:
  - 標準の `StdioClientTransport.close()` は `stdin.end()` の2秒後に `SIGTERM` を送るため、`SIGINT` / `SIGTERM` ハンドラは `shutdown()` 開始時に外さず `shutdownPromise` の `finally` まで保持し、`verify()` や HAR flush の途中で即死するのを防ぐ。
  - `createMcpServer` は実行中のツール呼び出し（`inFlight`）を追跡し、`shutdown()` は最大500msその完了を待ってからフォールバックへ進む。さらに `src/service/session.ts` の `closingSessions` マップにより同一セッションへの明示 close とフォールバック close が重複した場合でも、`verify()` / `run_end` は1回だけ実行される。
- **status・入力検証**:
  - ホストのdone宣言が無い状態で `status=done` と偽らず、`status="shutdown"`、`reason="MCP exited without session close"` として記録する。
  - `shutdown` / `closed_by_page` は公開型 `SessionInput.status` には含めず内部フラグでのみ指定し、外部呼び出し（MCP/CLI）からの指定は実行時バリデーション（`ALLOWED_CLOSE_STATUSES`）で拒否する（`verify()` バイパスを許さない）。
- **memory確定の条件**: 従来は `status="done"` のみ。shutdown時は `verified===true` の場合のみ確定する（通常のdone時の確定は従来通り。誤ってokが付いてもヒントのノイズに留まる）。
- **HAR**: `handleClose` の順序通り `stopHarRecorder` を Chrome 停止の前に呼び、成功時は `har_entries` を `run_end` に記録する。
- **batch / progress との連携**:
  - `research/batch/runner.ts` の `whyStopped()` は、`run_end.status` がフォールバック値（`shutdown` / `closed_by_page`）の場合は `acpx` の終了結果（`timeout` / `interrupted` / `permission_denied` / `acpx_error` / `needs_input`）を優先し、正常終了（exit=0 かつ質問終了でない）の場合のみ `end_reason="shutdown"` または `"closed_by_page"` を返す。これによりタイムアウトや質問停止が `end_reason="run_end"` に化けない。
  - `research/batch/sessions.ts` では、`status="shutdown"` かつ `verified=true` の run は `task_verified=true`（`VERIFIED` 集計は成功）、`run_clean=false`（`RUN_NOT_CLEAN`、ホストが close し忘れた事実を保持）として扱われる。
- **適用範囲**: persistent mode（MCP）専用。CLI単発コマンドではプロセス終了時にセッションを閉じない（現行通り、Chromeとstateを残して次回コマンドから再開できる設計を維持する）。

### 3.3 既存挙動との関係

- MCPプロセス終了時にChromeを止めてstateを消す現行挙動は変わらない（記録が増えるだけ）。したがって「MCP再起動を挟んだセッションID再開」は従来通りできない（CLI経路では可能）。
- 研究watcher/reaperとbatchの `cleanLeftSessions` は残る（SIGKILL等でshutdownが走らなかったケースの後片付けとして）。

## 4. 改善2: ページ自己close（`window.close()`）の検知と記録

### 4.1 現状

- Browser本体に `page.on('close')` リスナは無い（記録専用コード `src/record.ts:124` のみ）。
- 対応は遅延的で、次回 `observe()` 時に `leaveClosedTab` が閉じたタブを検出して残タブへ移動し、残タブが0なら `StalePage("Every tab is closed")` を投げる（`src/browser/tabs.ts:172-185`）。
- ポップアップ側の自己closeはこの遅延回復で実質対応済み。メイン/唯一タブのcloseは回復先が無く、`run_end` なしで止まる。

### 4.2 設計（記録のみ。verifyはしない）

- 既存の `watchContext` 機構（`context.on('page')` で各ページにwatcherを付ける形）に `page.on('close')` を足し、コールバック（`onPageClosed?: (info: PageClosedInfo) => void`、`{ url, remainingTabs }`）で service 層へ通知する。v1では **local Chrome系（`attachLocal`）** のみを対象とし、daemon系engineやリモートCDP（`cloudflare:*`）は対象外とする（遅延回復は従来通り働く）。
- **意図的close・ポップアップ・ブラウザ異常終了の分離**:
  - `Browser.close()`（`this.closing`）および `Browser.closeTab()`（`intentionallyClosingPages` `WeakSet`）で意図的に閉じたタブは `onPageClosed` を発火させない。
  - `about:blank` かつ残タブがある場合（`remainingTabs > 0`）は無視する。
  - 通知を受けた service 層は、`page_closed` イベント（`url` は `safeUrl` 処理済み、`remaining_tabs` を記録）をログへ書く（リスナ内の書き込みエラーは `try/catch` で握り、未処理例外を防ぐ）。
  - **`allPagesClosedInfo` への標記は `remainingTabs === 0` の場合のみ**行う（ポップアップ1枚が閉じただけでセッション全体を `closed_by_page` 扱いして `verify()` を潰さない）。
  - Chrome プロセスのクラッシュや外部 `SIGKILL` でも Playwright は `disconnected` 直前に `page.on('close')` を発火するため、`Browser` が `disconnected`（`!closing`）を検知した場合は `disconnectedUnexpectedly() === true` とし、`close` 時に生存タブが残っている場合（`hasOpenTabs()`）と合わせて `effectivePageClosed` から除外する（外部強制終了を `closed_by_page` と誤記録しない）。
- **`executeDo` 例外時の進捗保存**:
  - `browser_do` 中に唯一タブが自己 close すると、`observe()` が `StalePage("Every tab is closed")` を投げて `executeDo` の末尾 `session.save(state)` をスキップし得る。`withPolicyRecorder` の `catch` でセッションファイルがまだ存在すれば `session.save(state)` してから再送出し、後続の close 記録（`actions`・`decisions`・`snapshot_step`）が欠落しないようにする。
- **`run_end` への反映**:
  - `effectivePageClosed` が有効な場合、evidence へ `{ page_closed: true, page_closed_url, snapshot_url, snapshot_title, snapshot_step }`（snake_case統一）を残し、**明示 close・フォールバック close とも `verify()` は実行しない**（`verified: null`）。
  - フォールバック close（`shutdownFallback: true`）の場合は status を `"closed_by_page"`、reason を `"Page closed itself"` とする。ホストが明示 close した場合はホストの status を尊重し、evidence に自己 close の事実を残す。
- **verifyは実行しない理由**: Playwrightの `close` イベントはpost-closeであり、発火時点でそのページのDOMは読めない。スナップショット（直前observeの表示分テキスト・上限付きactions）で既存 `verify()` を再実行することはできず（全41タスクがライブ `evaluate` 前提）、「頑張ってverifiedにする」ことはしない。`research/progress/board.ts` も `status="closed_by_page"` を `no_verify` ではなく `ng` として扱う。
- このケースに当たったタスクがあれば、**テストケース側を修正する**（自己closeを前提にした作りや期待値に合わせる）。

### 4.3 トリガーと実行中コマンドの競合

- ハンドラ自体は「イベント記録とregistryへの標記」までに留め、実際の `run_end` 書込みは、実行中ループの `StalePage` 終了後またはフォールバックclose時に直列化する。

## 5. 改善3: HARパスの一意化とreap時flush

### 5.1 現状

- WebArenaのHARは `taskDir/network.har`（`config.trace_file_name`）固定。外部評価器（`webarena-verified eval-tasks`）はこの固定名を前提とする。
- session-reaperは、別のrunの `network.har` を遅延flushで上書きしないため、recorderをSIGKILLして保存しない設計（`research/session-reaper.ts`）。

### 5.2 設計

- recorderの書込み先をrun毎に一意な名前にする：`network-YYYYMMDDTHHMMSS-mmm-<hex>.har`（ミリ秒まで含む開始タイムスタンプ + 乱数、`taskDir` 内）。
- 外部評価器との契約は維持する：評価の直前（`runEvalTasks` の前段）、CLI `finish` 時、および **MCP 経路（`research/webarena-webhand.ts` の `browser_session(close)`・`browser_do(close: true)`・`onCloseFallback`）** 終了後に、`materializeHar` で正準名 `network.har` へアトミック（一時ファイル経由 + `0600` 権限）に複製する。
- `newestHarFile` は **ファイル名に含まれる開始タイムスタンプを第一基準** として一意 HAR（`network-<stamp>-...har`）から最新を選び、`.tmp-*` ファイルを除外し、一意 HAR が1つも無い古いディレクトリでのみ正準名 `network.har` へフォールバックする（`mtime` 比較のみだと古い放置 run が30分後に reaper で遅延 flush された際に最新 run に勝ってしまう問題と、同一 ms で ASCII `'.' > '-'` により `network.har` が勝ってしまう問題を防ぐ）。
- report/htmlは `newestHarFile` が選ぶ最新ファイルを指すようにし、html は `page_closed` イベントもフローに表示する。
- recorderが遅延flushしても自分のファイルにしか書かないため、reaperはSIGKILLせず **SIGTERMでflushしてから終了を待つ**（HAR daemonはSIGTERMでもflushする）。タイムアウト時のみSIGKILLへフォールバックする。
- `tasks/` 側の既定HAR（ログフォルダ直下の一意名）は既にこの形のため変更なし。

## 6. 改善4: タスク指示文の整備（別コミットへ分離）

- 「閉じないでほしい」旨はタスクのGOALに明示する（汎用ガイダンスには入れない）。
- `hotel_reserve` の現行文「Do not close that dialog.」はセッションcloseとの混同を招くため、対象をボタンに限定する文面（`Do not press that dialog's close button.`）が望ましい。
- ただし `AGENTS.md` の「変える変数は実験ごとに1つ」に従い、本ブランチでは**フォールバックclose（改善1〜3）の効果を独立に検証するため、`tasks/hotel_reserve.ts` および `.webhand/playbooks/hotel-site/reserve.toml` の文面変更は本変更から分離し、後続コミット／別実験で実施する**。

## 7. 影響範囲

| ファイル | 変更 |
|---|---|
| `src/mcp/server.ts` | shutdown時に `SIGTERM`/`SIGINT` を完了まで保持し、実行中ツール待機後に `closeOpenSessionsForShutdown` を呼ぶ |
| `src/mcp/tools.ts` | `McpToolHooks.onCloseFallback`（`McpToolCloseFallback`）を追加 |
| `src/service/do.ts` | 実行エラー時にも既存セッションがあれば `session.save(state)` して進捗を保持 |
| `src/service/do-session.ts` | `openNewSession` 失敗時に persistent driver を確実にデタッチ |
| `src/service/index.ts` | `closeOpenSessionsForShutdown` を再エクスポート |
| `src/service/runtime.ts` | `allPagesClosedInfo`（全タブ消滅のみ標記）、`liveDriverFor`、`closeAllPersistentSessions` のクリーンアップ |
| `src/service/session.ts` | `closeOpenSessionsForShutdown`、セッション単位close直列化、外部status実行時検証、memory確定条件拡張、snake_case `page_closed` evidence、`har_entries` 記録 |
| `src/browser/index.ts` / `src/browser/tabs.ts` / `src/browser/types.ts` | `page.on('close')`（`PageClosedInfo`）・`closeTab` 除外・`hasOpenTabs()`・`disconnectedUnexpectedly()` |
| `src/engines/chrome.ts` / `src/engines/types.ts` | `attachLocal` から `onPageClosed` を `Browser.open` へ渡す |
| `research/webhand.ts` / `research/webarena-webhand.ts` | `onCloseFallback` で研究 `verify`・`research_web` 解放・WebArena HAR materialize を提供 |
| `research/webarena/commands.ts` | HARパス一意化、finish時materialize、`runEvalTasks` 前のmaterialize |
| `research/webarena/har.ts`（新規） | ミリ秒付き一意HARパス生成、開始時刻基準の最新選択、アトミック `0600` 複製 |
| `research/webarena/report.ts` / `research/webarena/html.ts` | `newestHarFile` 参照、`page_closed` イベント描画 |
| `research/session-reaper.ts` | recorderをSIGTERMでflush（SIGKILLはフォールバックのみに） |
| `research/batch/runner.ts` | `whyStopped` でフォールバックstatus時の `timeout`/`needs_input`/`acpx_error` 等を保持 |
| `research/progress/board.ts` / `research/progress/records.ts` | `closed_by_page`（16文字clip）を `ng` 扱いし、`page_closed` イベントを表示 |
| `docs/research-tools.md` / `docs/research-tools.ja.md` / `docs/research/webarena-verified.md` | HAR一意化・reap時flush・`0600` 複製の記述を更新 |
| `docs/README.md` | 本設計書へのリンク追加 |

※ `tasks/hotel_reserve.ts` / `.webhand/playbooks/hotel-site/reserve.toml` は§6の通り本変更では据え置き（別コミット）。
golden（CLI出力・MCP instructions・Jevへのstate）には変更を入れない。`run_end` の新フィールドは該当ケース（shutdownフォールバック／全タブ自己close／`har_entries`）のみに現れる。

## 8. テスト計画

- 単体:
  - `tests/mcp-server.test.ts`: stdin 終了後の `onShutdown` 実行中に `SIGTERM` を受けても完走すること、外部からの `status="closed_by_page"` / `"shutdown"` が拒否されること。
  - `tests/service-branches.test.ts`: `closeOpenSessionsForShutdown(resolveHooks)` の `run_end`（status/reason/verified）、`SiteMemory.confirm()` 条件（`verified=true` のみ確定、false/null では非確定）、明示 close とフォールバック close の競合直列化、外部の不正 status 拒否、全タブ自己 close 時（明示・shutdown とも `verify()` 非実行 + snake_case evidence）、`executeDo` 中の全タブ消滅時 `state` 保存、`closeAllPersistentSessions()` でのレジストリ消去。
  - `tests/research-batch.test.ts`: `status="shutdown"` / `"closed_by_page"` 時の `whyStopped` 分類（`timeout` / `needs_input` / `acpx_error` / `shutdown` / `closed_by_page`）。
  - `tests/research-progress.test.ts`: `page_closed` 表示と `closed_by_page` の `ng` 判定・非切り詰め。
  - `tests/research-webarena.test.ts`: 一意HARの開始タイムスタンプ優先（遅延 flush との逆転防止）、正準名フォールバック、`0600` アトミック複製、`summarizeRunDir` / `writeHtmlReport` の最新 HAR 参照と `page_closed` 描画。
  - `tests/research-reaper.test.ts`: reaperのSIGTERM flush（stand-inプロセスで検証）。
- ブラウザ（実Chrome）:
  - `tests/browser/page-close.test.ts`: ポップアップ自己close（`remainingTabs: 1`）と `browser.closeTab()` の除外、唯一タブ自己close（`remainingTabs: 0`）での `page_closed` + `closed_by_page` 記録、Chrome 強制終了（`SIGKILL`）が `disconnectedUnexpectedly()` により `shutdown` 扱いになること。
  - `tests/browser/research-mcp.test.ts`: `runMcpStdioServer` 実プロトコル + `SIGTERM` 中断耐性でのフォールバック close（研究フック付き `verified=true`／フック無し `verified=null`／WebArena HAR flush + 正準 `network.har` 複製／ポップアップ自己close後に `verify()` がスキップされず `verified=true` になること）。
  - `tests/browser/research-reaper.test.ts` / `tests/browser/webarena.test.ts` / `tests/browser/v2-service.test.ts`: reaper flush と WebArena HAR 一意化＋materialize。
- 既存の回帰: `npm run check`、`npm run test:unit`、対象ブラウザテスト（`page-close` / `research-mcp` / `research-reaper` / `webarena` / `v2-service`）。

## 9. リスクと未解決事項

- shutdown時にホスト側がMCPプロセスへ `SIGTERM` 後に与える猶予時間には上限がある（例: MCP SDK `StdioClientTransport.close()` は `SIGTERM` 2秒後に `SIGKILL` を送る）。本設計は `SIGTERM` で落ちずに猶予時間を使い切れるようにするが、`SIGKILL` まで間に合わない重い `verify()` の場合は途中で切れる（その場合は従来通り `no_run_end` として記録される）。
- 長時間常駐する対話型MCPセッションでは、ホストが `browser_session(close)` を呼ばない限りセッション終了までフォールバックは発火しない。
- daemon系engineおよびリモートCDP（`cloudflare:*`）ではページ自己closeの即時検知はv1対象外（従来の遅延回復のみ）。
- スナップショットによるverifyは採用しない。将来、特定タスクで必要になった場合はタスク側の任意実装として出典を明示する形を取る。
- WebArena評価器は外部仕様（固定名 `network.har`）前提のため、materialize方式を維持する。一意ファイル名の選択はファイル名の開始タイムスタンプ優先であり、古い放置 run の reaper が後から `SIGTERM` flush しても新しい run の結果に勝つことはない。
