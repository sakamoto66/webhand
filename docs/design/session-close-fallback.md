# 設計書: session close のフォールバック（MCP終了時・ページ自己close時）

Status: `feat/session-close-fallback` ブランチで実装（レビュー待ち）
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

### 1.4 確定した事実と推 measurements

確定した事実:

- 直接原因は「close命令が送信されなかった」こと（acpxの中断でも、closeの拒否でもない）
- 同型の失敗が過去10件あり、条件は「タスク指示に do not close 系の文言がある場合に集中」している

推測（断定しない）:

- 今回はモデル変更（既定→`muse-ember-1.1-free`）とガイダンス集約（SKILL→MCP）が同時に起きており、どちらが主因かは切り分けられていない
- 他40タスクでは同一ホストがcloseしているため、MCPガイダンスが全面無効化したわけではない

## 2. 決定事項（レビューで合意した方針）

1. **汎用ガイダンスの文面追加はしない（旧P1は不要）**。今回の問題は検証の問題であり、文面誘導ではなく仕組み側で保証する。「閉じないでほしい」という要望は、該当タスクの指示文（GOAL）に書くのが責務とする（§6）。
2. **「継続中（A）」と「放置（B）」は区別しない**ことを許容する。サーバからは次にコマンドが来るかどうか分からないため、トリガーはホストのターン終了ではなく **MCPプロセス終了時** とする。
3. **ページが自ら閉じた場合は、結果に残すが verified のための努力はしない**。発生した場合はテストケース側を修正する（§4）。
4. **HARパスはrun毎に一意化する**（§5）。
5. 不変の方針: 成功判定はタスクの `verify()` のみ（ホストのDONE申告を証拠にしない）。`verify()` を緩めて `filepath` 等の成功条件を変えない。

## 3. 改善1: MCP終了時のフォールバックclose

### 3.1 現状

- `src/mcp/server.ts` のシャットダウン（stdin終了/SIGTERM/`server.onclose`）で `closeAllPersistentSessions()`（`src/service/runtime.ts`）が呼ばれ、「driver切断→Chrome停止→state削除」だけを行う。
- `handleClose` の処理（verify → HAR停止 → memory確定 → `run_end` → Chrome停止 → state削除）は、ホストが明示的にcloseした場合にしか走らない。

### 3.2 設計

- `closeAllPersistentSessions` を「live sessionごとに `handleClose` 相当を実行してからChrome停止する」形に寄せる（`src/service/session.ts` に shutdown 用の公開関数を置き、`runtime.ts` からは live session の一覧と driver detach だけを受け持つ）。
- **hooksの保持**：verify hookはツール呼び出しごとに `beforeTool` から渡されるため、sessionを新規に作る `browser_do`（および `browser_session(close)`）の呼び出し時に、そのhooksをsession IDとともに `runtime` のマップへ記憶する。以後の `browser_act` 等はhooksを持たないが、記憶したhooksをshutdown時に使う。明示closeが走ったら記憶を消去する。
- **status**：ホストのdone宣言が無い状態で `status=done` と偽らず、`status="shutdown"`、`reason="MCP exited without session close"` として記録する（`SessionInput.status` の内部語彙に追加。ホスト向けMCPスキーマのenumは変更しない）。
- **memory確定の条件**：従来は `status="done"` のみ。shutdown時は `verified===true` の場合のみ確定する（通常のdone時の確定は従来通り。誤ってokが付いてもヒントのノイズに留まる）。
- **HAR**：`handleClose` の順序通り `stopHarRecorder` をChrome停止の前に呼ぶ（現行の「CDP切断でHAR daemonがflush」よりも確実で、entries数も返せる）。
- **適用範囲**：persistent mode（MCP）専用。CLI単発コマンドではプロセス終了時にセッションを閉じない（現行通り、Chromeとstateを残して次回コマンドから再開できる設計を維持する）。

### 3.3 既存挙動との関係

- MCPプロセス終了時にChromeを止めてstateを消す現行挙動は変わらない（記録が増えるだけ）。したがって「MCP再起動を挟んだセッションID再開」は従来通りできない（CLI経路では可能）。
- 研究watcher/reaperとbatchの `cleanLeftSessions` は残る（SIGKILL等でshutdownが走らなかったケースの後片付けとして）。

## 4. 改善2: ページ自己close（`window.close()`）の検知と記録

### 4.1 現状

- Browser本体に `page.on('close')` リスナは無い（記録専用コード `src/record.ts:124` のみ）。
- 対応は遅延的で、次回 `observe()` 時に `leaveClosedTab` が閉じたタブを検出して残タブへ移動し、残タブが0なら `StalePage("Every tab is closed")` を投げる（`src/browser/tabs.ts:172-185`）。
- ポップアップ側の自己closeはこの遅延回復で実質対応済み。メイン/唯一タブのcloseは回復先が無く、`run_end` なしで止まる。

### 4.2 設計（記録のみ。verifyはしない）

- 既存の `watchContext` 機構（`context.on('page')` で各ページにwatcherを付ける形）に `page.on('close')` を足し、コールバック（`onStuckTabsClosed` と同型の `OpenOptions` 追加）でservice層へ通知する。v1では **in-process Browser（local Chrome系）** のみを対象とし、daemon系engineは対象外とする（daemon側リスナとIPC通知は将来課題。遅延回復は従来通り働く）。
- 通知を受けたservice層は、対象sessionのログへ `page_closed` イベント（URLは `safeUrl` 処理済み）を即時記録し、`runtime` のregistryにsession IDを残す。
- 自分のclose（`handleClose` / driver切断）で発火するcloseイベントは、Browser側の `closing` フラグで除外する（daemonの `stopping` フラグと同型）。
- **`run_end` への反映**：registryに印がある場合、`handleClose` はevidenceへ `page_closed: true` と閉じたURL・直前スナップショットの出典（`state.page` のurl/titleとstep）をマージする。呼び出し側のstatusが `shutdown`（改善1のフォールバック）の場合は、statusを `"closed_by_page"`、`reason="Page closed itself"` に置き換える。ホストが明示的にcloseした場合はホストのstatusを尊重し、事実だけをevidenceに残す。
- **verifyは実行しない**。Playwrightの `close` イベントはpost-closeであり、発火時点でそのページのDOMは読めない。スナップショット（直前observeの表示分テキスト・上限付きactions）で既存 `verify()` を再実行することはできず（全41タスクがライブ `evaluate` 前提）、「頑張ってverifiedにする」ことはしない。batch集計も従来通り `verified=true` のみを成功とするため、記録だけでは誤って成功にはならない。
- このケースに当たったタスクがあれば、**テストケース側を修正する**（自己closeを前提にした作りや期待値に合わせる）。

### 4.3 トリガーと実行中コマンドの競合

- ハンドラ自体は「イベント記録とregistryへの標記」までに留め、実際の `run_end` 書込みは、実行中ループの `StalePage` 終了後またはフォールバックclose時に直列化する。

## 5. 改善3: HARパスの一意化とreap時flush

### 5.1 現状

- WebArenaのHARは `taskDir/network.har`（`config.trace_file_name`）固定。外部評価器（`webarena-verified eval-tasks`）はこの固定名を前提とする。
- session-reaperは、別のrunの `network.har` を遅延flushで上書きしないため、recorderをSIGKILLして保存しない設計（`research/session-reaper.ts`）。

### 5.2 設計

- recorderの書込み先をrun毎に一意な名前にする：`network-<stamp>-<乱数>.har`（`taskDir` 内。既定形 `harPathForLog` と同じ発想）。
- 外部評価器との契約は維持する：評価の直前（`runEvalTasks` の前段）と `finish` 時に、taskDir内の最新の `network*.har` を正準名 `network.har` へ複製（materialize）する。batchのMCP経路（`browser_session close` で終わる）でも評価前に複製される。
- report/htmlは最新の `network*.har` を指すようにする。
- recorderが遅延flushしても自分のファイルにしか書かないため、reaperはSIGKILLせず **SIGTERMでflushしてから終了を待つ**（HAR daemonはSIGTERMでもflushする）。タイムアウト時のみSIGKILLへフォールバックする。
- `tasks/` 側の既定HAR（ログフォルダ直下の一意名）は既にこの形のため変更なし。

## 6. 改善4: タスク指示文の整備

- 「閉じないでほしい」旨はタスクのGOALに明示する（汎用ガイダンスには入れない）。
- `hotel_reserve` の現行文「Do not close that dialog.」はセッションcloseとの混同を招くため、対象をボタンに限定する形に直す：

  > Stop when 予約を完了しました is shown. Do not press that dialog's close button.

- `verify()` 自体は変更しない（モーダルが表示されたままであることを検証する条件は維持する）。

## 7. 影響範囲

| ファイル | 変更 |
|---|---|
| `src/mcp/server.ts` | shutdown時にフォールバックcloseを呼ぶ |
| `src/service/do.ts` | `browser_do` 時のhooksをsession単位で記憶 |
| `src/service/runtime.ts` | hooks記憶マップ、pageClosedレジストリ、live session一覧の公開 |
| `src/service/session.ts` | フォールバックclose関数、memory確定条件の拡張、page_closed evidenceのマージ、status語彙追加 |
| `src/service/types-ops.ts` | `SessionInput.status` へ内部status（`shutdown` / `closed_by_page`）を追加 |
| `src/browser/index.ts` / `src/browser/open.ts` / `src/browser/types.ts` | `page.on('close')` リスナとコールバック（local engineのみ） |
| `src/engines/chrome.ts` | `attachLocal` からcloseコールバックをBrowser.openへ渡す |
| `tasks/hotel_reserve.ts` | GOAL末尾の文面を明確化 |
| `research/webarena/commands.ts` | HARパス一意化、finish時materialize、`runEvalTasks` 前のmaterialize |
| `research/webarena/har.ts`（新規） | 一意HARパスの生成、最新ファイル選択、正準名への複製 |
| `research/webarena/report.ts` / `research/webarena/html.ts` | 最新の `network*.har` を参照 |
| `research/session-reaper.ts` | recorderをSIGTERMでflush（SIGKILLはフォールバックのみに） |
| `docs/research-tools.md` / `docs/research-tools.ja.md` | 「HARは保存しない」の記述を更新 |
| `docs/README.md` | 本設計書へのリンク追加 |

golden（CLI出力・MCP instructions・Jevへのstate）には、意図しない変更を入れない。`run_end` の新フィールドは該当ケース（shutdownフォールバック／ページ自己close）のみに現れる。

## 8. テスト計画

- 単体: フォールバックclose時の `run_end`（status/reason/verified）、hooks記憶と消去、memory確定条件（done / verified=true の両経路）、page_closed evidenceのマージ（既定closeではevidence形状が従来通りであること）。
- ブラウザ: MCPサーバを終了させてshutdownフォールバックが走ること（研究フック付き＝verifyが記録されること／フック無し＝verified=nullで `run_end` が残ること）、ページ自己close時の `page_closed` イベントと `closed_by_page` の記録。
- WebArena: 一意HARのmaterialize（正準名への複製）、report/htmlの参照先、reaperのSIGTERM flush（stand-inプロセスで検証）。
- 既存の回帰: `npm run check`、`npm run test:unit`、対象ブラウザテスト（research-mcp / webarena / v2-service / har）。

## 9. リスクと未解決事項

- shutdown時にホスト側がMCPプロセスへSIGTERM後の猶予を与えるかはホスト実装依存。SIGKILLされればフォールバックは途中で切れる（その場合は従来通り `no_run_end` として記録される）。
- daemon系engineではページ自己closeの即時検知はv1対象外（従来の遅延回復のみ）。
- スナップショットによるverifyは採用しない。将来、特定タスクで必要になった場合はタスク側の任意実装として出典を明示する形を取る。
- WebArena評価器は外部仕様（固定名 `network.har`）前提のため、materialize方式を維持する。一意ファイル名の選択はtaskDir内の最新mtime基準であり、同一taskDirへの連続再実行時はsession activeガードにより前runのrecorderが残留しないことを前提とする。
