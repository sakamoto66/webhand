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
- ホストはGOAL末尾の "Do not close that dialog."（`tasks/hotel_reserve.ts`）を、wiz-browserセッションを閉じることと混同したとみられる（バッチ41 run中、close手段が無かったのはこのタスクのみで、"do not close" 系の文言を持つタスクもこれだけだった）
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
  - `src/service/session.ts` にシャットダウン用の公開関数 `closeOpenSessionsForShutdown(resolveHooks?)` を置き、`src/mcp/server.ts` のシャットダウンから呼ぶ。複数セッションが開いている場合も、4秒の `SIGKILL` 猶予ウィンドウを `stopChrome(s1)` で直列消費しないよう、`session.load(sid)` / `session.clear(sid)` / `attachDriver(..., sid)`（`src/storage/session-paths.ts` の `fileFor`/`tabPathFor` による sid スコープ化、`TabManager` への `sessionId` 受け渡し、`openNewSession(sid, ...)` と `spawnWatcher(launched, sid)` の明示引数化、およびポスト await 時の `saveActiveSession(sid, state)` によるゾンビ `session.json` とグローバル `session.use()` 破壊の防止）を前提に `Promise.allSettled` で並行処理する。
  - 研究用フック（`verify`、`hideVerified`）や終了後処理（`research/wiz-browser.ts` の `research_web` リース解放（`beforeTool` と `onCloseFallback` の二重解放を防ぐ冪等化を含む）、`research/webarena-wiz-browser.ts` の HAR materialize）は、`src/service/` 内にグローバルマップを持たず、`McpToolHooks.onCloseFallback(sessionId, state)` コールバック経由で解決する。これにより `src/service/` へ研究フック依存を持ち込まず、`browser_do` を別プロセスで開始して再開したケースでもセッション状態（`state.task` / `state.meta`）から確実に検証・後片付けを実行できる（`research/wiz-browser.ts` は `browser_do(close: true)` 時にも `research_web` リース解放の `after` フックを付与し、`activeTask` も既存セッションの `existing.task ?? null` に揃える）。
  - `runVerifyHook(sid, state, hooks)` は `attachDriver` も `try` 内に置き、接続失敗時でも例外で `performClose` を中断せず `verified: false` で `run_end` を書き切る。`performClose` 自体も `Recorder` 書込み失敗時を含めて `finally` で driver・Chrome・session ファイルを確実に片付ける。
- **シグナル耐性と並行ツール呼び出しとの直列化**:
  - 標準の `StdioClientTransport.close()` は `stdin.end()` の2秒後に `SIGTERM` を送るため、`SIGINT` / `SIGTERM` ハンドラは `shutdown()` 開始時に外さず `shutdownPromise` の `finally` まで保持し、`verify()` や HAR flush の途中で即死するのを防ぐ。
  - `shutdown()` 開始時は即座に `shuttingDown = true` を立て、新規の `CallToolRequestSchema` は `dispatchMcpTool` を呼ばず `"MCP server is shutting down"` エラーで拒否する。
  - `createMcpServer` は実行中のツール呼び出し（`inFlight`）と close 系呼び出し（`inFlightCloses`、フックの `beforeTool` 変換後の引数で再判定）を追跡し、`shutdown()` は最大500msその完了を待ってからフォールバックへ進む。500ms時点で実行中の `openNewSession`（`pendingOpenings`）・`handleRecordStart`（`pendingRecordings`）・`record` / `profile_login` 対話待機・非 close ターン（`activeSessionOps`）は同時に中断（`AbortSignal` を `JevPolicy` HTTP 通信と `startChrome` / `launchChrome` / `startSidecar` / `dockerEngine` 起動待機へ伝播）し、`stopAllActiveRecordings`（上限1500msで並行停止）と `closeOpenSessionsForShutdown`（1セッションあたり共有1500msバジェットの `abortSessionForShutdown`）を並行実行する。`abortSessionForShutdown` が長時間ブロック中の非 close 操作を強制解除するために `detachPersistentDriver` を呼ぶ場合は、事前に `live.flushPendingPageCloses()` と `disconnectedUnexpectedly() || hasOpenTabs()` 判定を確定・反映してから切り離す。`executeAct(resume: true)` は `executeDo` 完了まで外側の `runSessionOp` を保持し、明示 `handleClose` も同一 `sid` の非 close `activeSessionOps` と直列化する。さらに `Recorder` の `canWrite` ガード・`Attempt.flushCalls()` ガード・各 `await` 後の `throwIfAborted` により、`run_end` 書込み後のログ追記を構造的に防ぐ。明示 close 完了を待機した場合や `inFlight` が残っている場合は、`shutdown()` が `inFlight` 完了（close 系は最大2000ms、その他は最大500ms）を待ち、`after()` や cleanup を `process.exit(0)` で殺さない。
- **status・入力検証**:
  - ホストのdone宣言が無い状態で `status=done` と偽らず、`status="shutdown"`、`reason="MCP exited without session close"` として記録する。
  - `shutdown` / `closed_by_page` は公開型 `SessionInput.status` には含めず内部フラグでのみ指定し、外部呼び出し（MCP/CLI）からの指定は実行時バリデーション（`ALLOWED_CLOSE_STATUSES`）で拒否する（`verify()` バイパスを許さない）。
- **memory確定の条件**: `(status === "done" && !effectivePageClosed && verified !== false) || (status === "shutdown" && verified === true)` の場合のみ `SiteMemory.confirm(state.history)` を呼び、メモリ I/O 失敗時も `try/catch` で吸収して `run_end` 記録を止めない（`abandoned` / `blocked` / 研究タスク `verified=false` / 自己 close 時は確定しない）。
- **HAR**: `handleClose` の順序通り `stopHarRecorder` を Chrome 停止の前に呼び、成功時は `har_entries`、失敗時は `har_error` を `run_end` に記録する。
- **batch / progress との連携**:
  - `research/batch/runner.ts` は `runTask` の `finally` で `dir?.remove()` / `managedBrowser?.stop()` / `web?.release()` より前に `waitForOpenMcpShutdown(dir.dir, ...)` を呼び、`runDir` を参照する生きた MCP プロセスが残っていれば `session*.json` 削除後の `after()` / `onShutdown()` 完了を含めて最大5秒待機してアダプタ先行終了時のレースを防ぐ。
  - `whyStopped()` は、`run_end.status` がフォールバック値（`shutdown` / `closed_by_page`）の場合は `acpx` の終了結果（`timeout` / `interrupted` / `permission_denied` / `acpx_error` / `needs_input`）を優先し、正常終了（exit=0 かつ質問終了でない）の場合のみ `end_reason="shutdown"` または `"closed_by_page"` を返す。ただし `end?.verified === true` のときは末尾 `"?"` の礼儀質問で `asked=true` にせず `end_reason="shutdown"` を維持し、`NEEDS_INPUT` と矛盾しないようにする。
  - `research/batch/sessions.ts` では、`status="shutdown"` かつ `verified=true` の run は `task_verified=true`（`VERIFIED` 集計は成功）、`run_clean=false`（`RUN_NOT_CLEAN`、ホストが close し忘れた事実を保持）として扱われる。
  - `research/batch/tasks/webarena.ts` の `RUNS X/Y reached run_end` はホスト主導の正常 close（`end_reason === "run_end"`）を数える。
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

- `Browser.open` の起動時（`openAttachedBrowser` / `openThrowawayBrowser`）で `watchContext` は `downloads` / `sending` / `pending` / `telemetry` のみを設定し、**`page.goto(url)` と `instance.browser` / `context` / `page` / `cdp` 割り当て、`opened.browser.on("disconnected", ...)` 登録が完了した後**に `watchPageCloses()` で `context.on("page", ...)` と既存ページへの `page.on("close")` を登録する。これにより初期 `goto` 失敗時の cleanup で未設定 `this.context` を踏むクラッシュや誤った `onPageClosed` 発火を防ぐ。`openNewSession` も `deps.startChrome()` 直後から `try/catch` で囲み、`release` / `detachPersistentDriver` / `forgetAllPagesClosed` / `stopHarRecorder` / `stopChrome` を確実に解放する。v1では **local Chrome系（`attachLocal`）** のみを対象とし、daemon系engineやリモートCDP（`cloudflare:*`）は対象外とする（遅延回復は従来通り働く）。
- **意図的close・ポップアップ・ブラウザ異常終了の分離**:
  - `Browser.close()`（`this.closing`）および `Browser.closeTab()`（`intentionallyClosingPages` `WeakSet`）で意図的に閉じたタブは `onPageClosed` を発火させない。
  - `page.on("close")` は 25ms の `.unref()` 済みタイマーで遅延したうえでブラウザレベル CDP（`Browser.getVersion`）の疎通確認を行い、`SIGTERM` / `Browser.close` 等でターゲットが先に切り離された後に `browser.on("disconnected")` が到達するケース（`headless-shell` で観測される ~10ms 窓）を分離し、`page_closed` の誤記録と `closed_by_page` 誤判定を防ぐ。`browser.on("disconnected")` および `Browser.close()` は未実行の `pendingPageCloseTimers` を `clearTimeout` して待機中 Promise を即座に解決し、`performClose` は `allPagesClosedFor(sid)` を読む前に `live.flushPendingPageCloses()` を呼んで同一ターンの正当な自己 close を取りこぼさない。また `Browser.closeTab()` は `target.close()` 失敗かつタブ生存時に `intentionallyClosingPages` をロールバックする。`disconnectedUnexpectedly()` は `this.browserDisconnected || (!this.closing && Boolean(this.browser) && !this.browser.isConnected())` を返す。
  - `about:blank` かつ残タブがある場合（`remainingTabs > 0`）は無視する。
  - 通知を受けた service 層は、`page_closed` イベント（`url` は `safeUrl` 処理済み、`remaining_tabs` を記録）をログへ書く（リスナ内の書き込みエラーは `try/catch` で握り、未処理例外を防ぐ）。
  - **`allPagesClosedInfo` への標記は `remainingTabs === 0` の場合のみ**行い、2回目以降の全タブ自己 close では最新 URL で更新する（`browser_inspect(tab_action: "new")` で回復した際は標記を消去する）。なお `allPagesClosedInfo` はインメモリ管理であり、v1では単一プロセスの MCP 永続セッションのみを対象とする（プロセスを跨ぐ CLI でのページ自己 close 追跡は v1 対象外）。
  - 唯一タブ自己 close 後にホストが新タブを開いて操作を続けた場合は、`close` 時の `hasOpenTabs()` により `effectivePageClosed` から除外され、通常通り `verify()` が実行される。
- **`executeDo` / `executeAct` 例外時の進捗保存**:
  - `browser_do` 中に唯一タブが自己 close すると、`observe()` が `StalePage("Every tab is closed")` を投げて `executeDo` の末尾保存をスキップし得る。`withPolicyRecorder` の `catch` で `saveActiveSession(sid, state)` してから再送出し、後続の close 記録（`actions`・`decisions`・`snapshot_step`）が欠落しないようにする。
  - `executeAct` も `StalePage("Every tab is closed")` または `allPagesClosedFor(sid)`（かつ生存タブ無し）を捕捉した場合は、stale 要素として握り潰さず `saveActiveSession(sid, state)` して再送出する。
- **`run_end` への反映**:
  - `effectivePageClosed` が有効な場合、evidence へ `{ page_closed: true, page_closed_url, snapshot_url, snapshot_title, snapshot_step }`（snake_case統一）を残し、**明示 close・フォールバック close とも `verify()` は実行しない**（`verified: null`）。
  - フォールバック close（`shutdownFallback: true`）の場合は status を `"closed_by_page"`、reason を `"Page closed itself"` とする。ホストが明示 close した場合はホストの status を尊重し、evidence に自己 close の事実を残す。
- **verifyは実行しない理由**: Playwrightの `close` イベントはpost-closeであり、発火時点でそのページのDOMは読めない。スナップショット（直前observeの表示分テキスト・上限付きactions）で既存 `verify()` を再実行することはできず（全41タスクがライブ `evaluate` 前提）、「頑張ってverifiedにする」ことはしない。`research/progress/board.ts` も `status="closed_by_page"` と `evidence?.page_closed === true`（ホストが `status="done"` で明示 close した場合を含む）の双方を `no_verify` ではなく `ng` として扱う。
- このケースに当たったタスクがあれば、**テストケース側を修正する**（自己closeを前提にした作りや期待値に合わせる）。

### 4.3 トリガーと実行中コマンドの競合

- ハンドラ自体は「イベント記録とregistryへの標記」までに留め、実際の `run_end` 書込みは、実行中ループの `StalePage` 終了後またはフォールバックclose時に直列化する。

## 5. 改善3: HARパスの一意化とreap時flush

### 5.1 現状

- WebArenaのHARは `taskDir/network.har`（`config.trace_file_name`）固定。外部評価器（`webarena-verified eval-tasks`）はこの固定名を前提とする。
- session-reaperは、別のrunの `network.har` を遅延flushで上書きしないため、recorderをSIGKILLして保存しない設計（`research/session-reaper.ts`）。

### 5.2 設計

- recorderの書込み先をrun毎に一意な名前にする：`network-YYYYMMDDTHHMMSS-mmm-<hex>.har`（UTC ミリ秒まで含む開始タイムスタンプ + 乱数、`taskDir` 内。タイムゾーンや DST 切り替わりで順序が逆転しないよう UTC を使用）。
- 外部評価器との契約は維持する：評価の直前（`runEvalTasks` の前段）、CLI `finish`（`abandoned` close を含む） / `do --task-id ... --close` 時、および **MCP / wrapper 経路（`research/webarena-wiz-browser.ts` の `browser_session(close)`・`browser_do(close: true)`・`onCloseFallback`・CLI `finish` / `session close`）** 終了後に、`materializeHar` で正準名 `network.har` へアトミック（一時ファイルを `flag: "wx", mode: 0o600` で直接作成し `renameSync`）に複製する（各経路とも `onlyFileName` を固定せず最新の per-run HAR を採用し、複数セッションの逆順 close による先祖返りを防ぐ）。
- `newestHarFile` は **ファイル名に含まれる UTC 開始タイムスタンプキー（`startStampKey` 必須。`network-backup.har` 等タイムスタンプを持たないファイルは除外）を第一基準** として一意 HAR（`network-<stamp>-...har`）から最新を選び、`.tmp-*` ファイルを除外し、一意 HAR が1つも無い古いディレクトリでのみ正準名 `network.har` へフォールバックする（`mtime` 比較のみだと古い放置 run が30分後に reaper で遅延 flush された際に最新 run に勝ってしまう問題と、同一 ms で ASCII `'.' > '-'` により `network.har` が勝ってしまう問題を防ぐ）。
- report/htmlは `newestHarFile` が選ぶ最新ファイルを指すようにし、html は `page_closed` イベントもフローに表示する。
- recorderが遅延flushしても自分のファイルにしか書かないため、reaperはSIGKILLせず **SIGTERMでflushしてから終了を待つ**（HAR daemonはSIGTERMでもflushする）。タイムアウト時のみSIGKILLへフォールバックする。
- `tasks/` 側の既定HAR（ログフォルダ直下の一意名）は既にこの形のため変更なし。

## 6. 改善4: タスク指示文の整備（別コミットへ分離）

- 「閉じないでほしい」旨はタスクのGOALに明示する（汎用ガイダンスには入れない）。
- `hotel_reserve` の現行文「Do not close that dialog.」はセッションcloseとの混同を招くため、対象をボタンに限定する文面（`Do not press that dialog's close button.`）が望ましい。
- ただし `AGENTS.md` の「変える変数は実験ごとに1つ」に従い、本ブランチでは**フォールバックclose（改善1〜3）の効果を独立に検証するため、`tasks/hotel_reserve.ts` および `.wiz-browser/playbooks/hotel-site/reserve.toml` の文面変更は本変更から分離し、後続コミット／別実験で実施する**。

## 7. 影響範囲

| ファイル | 変更 |
|---|---|
| `src/mcp/server.ts` | shutdown時に `SIGTERM`/`SIGINT` を完了まで保持し、新規呼び出し拒否・`inFlight` 待機後に `abortInteractiveOps()` と `stopAllActiveRecordings()` / `closeOpenSessionsForShutdown()` を並行実行、残存 `inFlight`（`after()` 含む）待機 |
| `src/mcp/tools.ts` | `McpToolHooks.onCloseFallback`（`McpToolCloseFallback`）、`beforeTool` 後引数での `isCloseToolCall` 再判定、shutdown 中断拒否を追加 |
| `src/agent/index.ts` / `attempt.ts` / `recovery.ts` / `vision-fallback.ts` / `self-verify.ts` / `decline.ts` / `dead-end.ts` | `runAgent` と各補助クラスに `signal?: AbortSignal` を伝播し、全 `await` 後の `throwIfAborted` と `Attempt.flushCalls()` ガードで中断時即終了・`run_end` 後書込み抑止 |
| `src/policies/jev.ts` / `jev-client.ts` | `JevPolicy` の HTTP リクエスト・リトライ待機へ `AbortSignal` を伝播 |
| `src/core/format.ts` / `fs.ts` / `metrics.ts` | `sleepAbortable` 追加、`writeFileAtomic` の `chmodSync(0o600)` 徹底、`Recorder` の `canWrite` ガード、`safeUrl` の userinfo 除去 |
| `src/commands/context.ts` / `session.ts` | `Hooks.beforeStart` 第2引数 `sessionId`・`deps.policy({ signal })` 追加、`session` コマンドで `args.* ?? undefined` により `null` ステータス回避 |
| `src/storage/session-paths.ts` / `src/storage/session.ts` | `fileFor` / `tabPathFor` と sid 引数付きの `load` / `save` / `clear`、`startChrome` / `waitUntilClosed` の `signal` 対応 |
| `src/engines/*` / `src/ipc/sidecar.ts` | `StartOptions.signal` を `chrome` / `headless-shell` / `served` / `docker` / `cloakbrowser` / `cloudflare` / `startSidecar` に伝播し、Chrome へ `onPageClosed` / `sessionId` を渡す |
| `src/service/do.ts` / `act.ts` / `read.ts` / `verify.ts` / `inspect.ts` | `runSessionOp` による操作追跡/中断、`executeAct(resume: true)` の `runSessionOp` 内直列化と非 `StalePage` エラー時 `saveActiveSession`、`Recorder` ガード、`inspect.ts` 新規タブ時の自己 close 標記解除 |
| `src/service/do-session.ts` | `openNewSession(sid, ...)` へ明示 `sid`・`signal` を渡し、`deps.startChrome` 中断と `pendingOpenings` 解放を保証 |
| `src/service/playbook.ts` | `pendingRecordings` / `handleRecord` への `signal` 伝播と `stopAllActiveRecordings()` の上限付き並行停止 |
| `src/service/index.ts` | `closeOpenSessionsForShutdown`・`abortInteractiveOps` を再エクスポート |
| `src/service/runtime.ts` | `allPagesClosedInfo`、`liveDriverFor`、`pendingOpenings` / `activeSessionOps` / `closingSessionIds` / `closingQueuedIds`、`abortSessionForShutdown`（detach 前 flush + ガード判定）、`waitForNonClosingSessionOps`、`registerInteractiveAbort`、`canWriteRecorder`、`saveActiveSession`、`attachDriver`、`closeAllPersistentSessions` |
| `src/service/session.ts` | `closeOpenSessionsForShutdown`（`Promise.allSettled` + `abortSessionForShutdown`）、`closeSessionInternal` での非 close 操作直列化、`performClose` の `Recorder` 失敗時 `finally` 解放、`runVerifyHook` の `attachDriver` 保護、`flushPendingPageCloses`、memory 確定条件修正、`har_error` 記録、`handleProfileLogin` 中断対応 |
| `src/browser/index.ts` / `open.ts` / `tabs.ts` / `types.ts` | `goto` 後の `watchPageCloses()`、25ms 遅延 + CDP `Browser.getVersion` 生存確認（タイムアウト後リーク防止）+ `disconnected` 時即キャンセル、`flushPendingPageCloses()`、`Browser.goto` / `rememberedTab` / `leaveClosedTab` の閉鎖タブ・0タブ `StalePage` 対応、`TabManager` の `sessionId` スコープ、`hasOpenTabs()`、`disconnectedUnexpectedly()` |
| `research/wiz-browser.ts` / `research/webarena-wiz-browser.ts` | `onCloseFallback`・`browser_do(close: true)`・CLI `finish`（`session close` 変換）/ `session close` で研究 `verify`・冪等 `research_web` 解放・WebArena HAR materialize（新規開始失敗時の旧 HAR 昇格防止）・`WizBrowserError` 整形を提供 |
| `research/webarena/commands.ts` | HARパス一意化、`do --close`（HAR存在確認付き）・finish（`abandoned` 含む）時の最新 per-run HAR materialize、`runEvalTasks` 前の materialize、`writeFileAtomic(0o600)` 徹底、`taskDir` `0o700` |
| `research/webarena/har.ts`（新規） | UTC ミリ秒付き一意HARパス生成、タイムスタンプ必須（`-mmm-` / 拡張子境界）の最新選択、`wx`/`0600` アトミック複製・レガシー正準名 `chmod(0o600)` |
| `research/webarena/report.ts` / `research/webarena/html.ts` | `newestHarFile` 参照、`page_closed` イベント描画 |
| `research/session-reaper.ts` | 明示 `sid` 付き `spawnWatcher`、recorderをSIGTERMでflush（SIGKILLはフォールバックのみに） |
| `research/batch/runner.ts` / `types.ts` / `tasks/webarena.ts` | `waitForOpenMcpShutdown` 追加（`hasLiveMcpForRunDir` 待機）、`whyStopped` のフォールバック status 保持、`taskDir` `0o700` |
| `research/progress/board.ts` / `research/progress/records.ts` | `closed_by_page`（16文字clip）および `evidence.page_closed` を `ng` 扱いし、`page_closed` イベント（空 URL 時コロン無し）を表示 |
| `docs/research-tools.md` / `docs/research-tools.ja.md` / `docs/research/webarena-verified.md` | `end_reason`（`shutdown` / `closed_by_page`）・`waitForOpenMcpShutdown`・HAR一意化・reap時flush・`0600` 複製の記述を更新 |
| `docs/README.md` | 本設計書へのリンク追加・節見出し更新 |

※ `tasks/hotel_reserve.ts` / `.wiz-browser/playbooks/hotel-site/reserve.toml` は§6の通り本変更では据え置き（別コミット）。
golden（CLI出力・MCP instructions・Jevへのstate）には変更を入れない。`run_end` の新フィールドは該当ケース（shutdownフォールバック／全タブ自己close／`har_entries`／`har_error`）のみに現れる。

## 8. テスト計画

- 単体:
  - `tests/mcp-server.test.ts`: stdin 終了後の `onShutdown` 実行中に `SIGTERM` を受けても完走すること、外部からの `status="closed_by_page"` / `"shutdown"` が拒否されること、shutdown 開始後の新規ツール呼び出しが拒否されること、500ms 超の `browser_session(close)` の `after()` 完了まで `runMcpStdioServer` が待機すること。
  - `tests/service-branches.test.ts`: `closeOpenSessionsForShutdown(resolveHooks)` の `run_end`（status/reason/verified）、`SiteMemory.confirm()` 条件（`done`+非自己close および `shutdown`+`verified=true` のみ確定、`abandoned`/`blocked`/自己 close では非確定）、明示 close とフォールバック close の競合直列化、外部の不正 status 拒否、全タブ自己 close 時（明示・shutdown とも `verify()` 非実行 + snake_case evidence）、`runVerifyHook` の `attachDriver` 失敗時も `run_end` を書くこと、`executeAct` が全タブ閉鎖 `StalePage` を再送出すること、`openNewSession` の `attachDriver` 失敗時に Chrome・`allPagesClosedInfo` を解放すること、`executeDo` 中の全タブ消滅時 `state` 保存、`closeAllPersistentSessions()` でのレジストリ消去。
  - `tests/research-batch.test.ts`: `status="shutdown"` / `"closed_by_page"` 時の `whyStopped` 分類（`timeout` / `needs_input` / `acpx_error` / `shutdown` / `closed_by_page`、および `verified=true` + 末尾 `"?"` が `shutdown` になり `NEEDS_INPUT` を出さないこと）。
  - `tests/research-progress.test.ts`: `page_closed` 表示と `closed_by_page`・`status="done" & evidence.page_closed=true` の `ng` 判定・非切り詰め。
  - `tests/research-webarena.test.ts`: 一意HARの UTC 開始タイムスタンプ優先（遅延 flush との逆転防止・非タイムスタンプ名 `network-backup.har` 除外）、正準名フォールバック、`0600` アトミック複製、`summarizeRunDir` / `writeHtmlReport` の最新 HAR 参照と `page_closed` 描画。
  - `tests/research-reaper.test.ts`: reaperのSIGTERM flush（stand-inプロセスで検証）。
- ブラウザ（実Chrome）:
  - `tests/browser/page-close.test.ts`: 初期 `page.goto` 失敗時の安全終了（`TypeError`/誤 `onPageClosed`/プロセスリークなし）、ポップアップ自己close（`remainingTabs: 1`）と `browser.closeTab()` の除外、唯一タブ自己close（`remainingTabs: 0`）での `page_closed` + `closed_by_page` 記録、唯一タブ自己 close 後に新タブを開いて close した場合は `verify()` が実行されること、Chrome 強制終了（`SIGKILL`）が `page_closed` を残さず `disconnectedUnexpectedly()` により `shutdown` 扱いになること。
  - `tests/browser/research-mcp.test.ts`: `runMcpStdioServer` 実プロトコル + `SIGTERM` 中断耐性および実 `StdioClientTransport` サブプロセス（`research/wiz-browser.ts mcp`）終了でのフォールバック close（研究フック付き `verified=true`／フック無し `verified=null`／`browser_do(close: true)` での `research_web` リース解放／WebArena HAR flush + 正準 `network.har` 複製／ポップアップ自己close後に `verify()` がスキップされず `verified=true` になること）。
  - `tests/browser/research-reaper.test.ts` / `tests/browser/webarena.test.ts`: reaper flush と WebArena HAR 一意化＋materialize。
- 既存の回帰: `npm run check`、`npm run test:unit`、対象ブラウザテスト（`page-close` / `research-mcp` / `research-reaper` / `webarena` / `v2-service`）。

## 9. リスクと未解決事項

- shutdown時にホスト側がMCPプロセスへ `SIGTERM` 後に与える猶予時間には上限がある（例: MCP SDK `StdioClientTransport.close()` は `SIGTERM` 2秒後に `SIGKILL` を送る）。本設計は `SIGTERM` で落ちずに猶予時間を使い切れるようにするが、`hotel_reserve` の `SETTLE_MS=5000` のように 4秒等のクライアント `SIGKILL` 猶予ウィンドウを超える重い `verify()` や settle が走る場合は途中で切れるリスクがある（その場合は従来通り `no_run_end` として記録される）。
- 長時間常駐する対話型MCPセッションでは、ホストが `browser_session(close)` を呼ばない限りセッション終了までフォールバックは発火しない。
- `allPagesClosedInfo` はインメモリ保持のため、v1は単一プロセスの MCP 永続セッションのみを対象とし、プロセスを跨ぐ CLI 経路でのページ自己 close 追跡および daemon系engine・リモートCDP（`cloudflare:*`）は v1 対象外（従来の遅延回復のみ）。
- スナップショットによるverifyは採用しない。将来、特定タスクで必要になった場合はタスク側の任意実装として出典を明示する形を取る。
- WebArena評価器は外部仕様（固定名 `network.har`）前提のため、materialize方式を維持する。一意ファイル名の選択はファイル名の UTC 開始タイムスタンプ優先であり、古い放置 run の reaper が後から `SIGTERM` flush しても新しい run の結果に勝つことはない。
