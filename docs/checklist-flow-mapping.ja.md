# §3.2b フロー図とMCPツール・関数の対応

`docs/計画手順の見直し.md` §3.2b のフローチャートおよびシーケンス図の各ノードが、現在の実装（実験用worktree `exp-checklist-new`、コミット `fee1042`）でどのMCPツール・関数に対応するかをまとめる。

前提:

- MCPの入口は共通で、`src/mcp/tools.ts` の `dispatchMcpTool` がツール名ごとに振り分ける。研究実行ではその手前で `research/webhand.ts` の `createResearchMcpHooks`（`beforeTool`）がセッションへのタスク名付けと `verify()` フックの注入を行う。
- CLIコマンド（`webhand do` 等）も同じサービス関数を呼ぶが、本レポートはMCP経路で記述する。
- 本番MCPのサーバー指示（`SERVER_INSTRUCTIONS`）には旧回復手順（`stuck` 時に `browser_act` で `resume`）が残るが、制限付き研究実行では `RESEARCH_RESTRICTED_INSTRUCTIONS` に差し替わる。

## フローチャート対応表

| 図のノード | MCPツール（制限付き研究実行） | 関数（実装） | 備考 |
|---|---|---|---|
| ユーザの指示 | —（ホストのプロンプト） | — | 研究実行ではバッチが `Use webhand. ...` とGOAL・開始URL・一時セッション指定を送る |
| ホスト: 初回呼び出し goal と url | `browser_do(goal, url)`（itemsなしが典型） | `dispatchMcpTool` → `executeDo`（`src/service/do.ts`） | itemsを初回から渡せばこの往復は省略できる |
| webhand: ページを開く | （`browser_do` の内部処理） | `openNewSession`（`src/service/do-session.ts`）→ `attachDriver`、`driver.goto`、`observe` | 既存セッションへの再呼び出しでは `applySessionUpdates` がgoal変更・values併合・note追加を行う |
| needs_plan（止まる） | `browser_do` の返却（`status: needs_plan`） | `executeDo` 内のneedsPlan判定（itemsが無い、またはitems検証で差し戻し）→ `planRequest` | Jev呼び出しはない（actions 0）。items検証は数回まで差し戻し、超過すると `plan_invalid` |
| ホスト: チェックリストを書く | `browser_do(items, values, close?)` の再呼び出し | `validateItems`（`src/agent/checklist.ts`）で検証、`mergeValues`（`src/service/do-session.ts`）でvalues併合 | Playbookが一致した場合は `playbookItems` が自動でitemsを作り、この往復を省略しうる |
| webhand: 全項目を評価 | （`browser_do` の内部処理） | `Checklist.evaluate`（`src/agent/checklist.ts`）をループ先頭で実行 | 述語（`text:`等）はコード判定、文は後続のJev質問で判定 |
| 未完了の項目あり → なし | — | `Checklist.allDone`（ループ先頭） | 数値の表示不一致（`mismatch`）がある場合は完了扱いにせず継続する |
| Jev: 最終確認（助言1回） | —（専用のツール呼び出しなし） | **未実装** | 図では全項目完了後にJevへ最終確認する形だが、実装は全項目済み時点で即 `GOAL_REPORTED` とする。Jevの総合判断は `DONE` 選択時の自己検証（下記）に含まれる |
| ホストへ返す（目標到達） | `browser_do` の返却（`status: done`、checklist・text・elements・actionsを含む） | `executeDo` → 結果変換（`OUTCOME_STATUS` で `done` に写像） | `close: true` を付けた場合は返却に続いて自動でセッションを閉じる |
| ホスト: 最終判断 | 判断材料は上記返却。補助として `browser_read`（制限付きではread系項目・再計画の証拠・最終判断用途のみ案内） | 判断自体はホストLLM | `browser_verify` は制限付き研究実行では無効。本番ではここで使える |
| ホスト: 項目の追加・免除・変更 | `browser_do` の再呼び出し（編集後のitems一覧を渡す） | `applySessionUpdates` でitems・goal・valuesを置換／併合。出来事型・human・host型の完了は `Checklist` 構築時に持ち越し。外部完了の登録は `applyExternalChecklistCompletions`（human/host型のみ） | 免除の提案はJevが返しうるが、免除の決定はホスト（次回呼び出しから項目を外す）。agent型項目を外部完了にはできない |
| 停止条件に当たる | — | `Checklist.stop`（進捗なし8手、同じ項目3回、全項目待ちの回復2回）＋ `stopReason`（予算・画面変化なし・繰り返しクリック） | 停止時は免除提案をJevに聞いて（`suggestExemptions`）返却に添える |
| コード: 前提の充足判定と印 | — | `Checklist.marks` / `readyItems` / `waitingItems`（`src/core/checklist.ts` の `unmetRequires`） | ループ反復ごとに再計算される |
| Jev: 項目を先に聞く／操作を聞く | —（`browser_do` の内部でJevへ質問） | `advanceChecklist`（`src/agent/index.ts`）が項目選択を決め、必要時のみ `policy.pickItem`（`src/policies/jev.ts`）を別リクエストで呼ぶ。その後の操作質問は `policy.choose`（1リクエストに操作・対象・値・`done_<id>` 質問を同居） | 着手可が1つなら項目質問はスキップ。項目質問の回答後にページが変わっていれば破棄して再計算する。図に明示はないが、フォーカス項目がcompare/collectなら `runChecklistScan`（`src/service/do.ts`）がスキャンを実行し、底まで到達した場合のみ項目を完了とする |
| 選んだもの: DONE → コード: 再評価 | — | `conclude` → `SelfVerify.rejectsDone`（`src/agent/self-verify.ts`）＋ `applyItemVerdicts` | 未達が残れば理由を加えてループ継続（最大2回の差し戻し後は停止） |
| 選んだもの: 操作 → コードのガード | — | `perform`（`src/agent/index.ts`）内の鮮度確認・読み取り専用拒否・繰り返し検出・値ガード・資格情報拒否 | 資格情報に当たった場合は `needs_human` で停止 |
| 実行 | —（`browser_do` の内部） | `execute`（`src/agent/execute.ts`）→ `Browser.act` | `decided_by` は `jev`（視覚フォールバック時は `jev:vision`）。変更操作は再試行せず、不確実な場合は `uncertain` で停止する |
| コード: 達成判定（次のリクエストに同居） | — | 次反復の `Checklist.evaluate` ＋ 次の `choose` リクエストに付けられる `done_<id>` 質問（`askDone`） | 再評価専用の呼び出しは作らない（図どおり） |
| actor host の項目 | `browser_do` の返却（`status: escalate`、`pending_items`） | `advanceChecklist` の `readyBy("host")` 分岐 | ホストはブラウザ外作業（集計など）を実行し、次回 `browser_do` で `completed_items` と `values` を渡す |
| kind=read の項目（図には個別ノードなし） | `browser_read`（ホストが実施） | `advanceChecklist` のread分岐が `escalate` で返し、ホストが `executeRead`（`src/service/read.ts`）相当の `browser_read` を呼んでから再呼び出しする | 制限付き実行でも `browser_read` は残っているが、用途はこのread項目・actor host項目のデータ取得・再計画の証拠・最終判断に限る案内 |
| NEEDS_HUMAN / BLOCKED / ESCALATE / STUCK / 予算 / 不確実 | `browser_do` の返却（対応する `status`） | `OUTCOME_STATUS` 写像。`needs_human` は人間型項目のready時と資格情報拒否時にも発生する | セッションは開いたまま（`close: true` かつ `done` の場合のみ自動で閉じる） |
| 終了 | `browser_session(action: "close", status: done|blocked|abandoned)`、または `browser_do(close: true)` の自動close | `executeSession`（`src/service/session.ts`）。研究実行ではhookが `verify()` を実行し、結果はホスト応答から隠してログにだけ残す | 制限付き研究実行では `browser_session` を `close`/`list` のみに制限する（profile/auth系は研究hookが拒否） |

## シーケンス図との対応

ループ内の矢印は次のとおり実装される。

1. `Wh->Wh 前提判定` … `advanceChecklist` 内の `evaluate` ＋ `marks`/`readyItems`/`waitingItems`
2. `Wh->Jev 項目の質問` … `policy.pickItem`（着手可が2つ以上または0のときのみ、次の操作質問とは別リクエスト）
3. `Wh->Jev 操作質問` … `policy.choose`（1リクエスト）
4. `Wh->Wh ガード` … `perform` 内の各ガード
5. `Wh->Br 操作実行` … `execute` → `Browser.act`
6. `Wh->Wh 達成判定` … 次反復の `evaluate` ＋ 次回 `choose` への `done_<id>` 同居質問
7. ループ終了後の `Wh->Jev 最終確認` … 実装では専用呼び出しなし（上表のとおり）。全項目済みで即 `GOAL_REPORTED`、Jevが `DONE` を選んだ場合は自己検証で最終確認相当を行う

## ツール別の入り口位置（まとめ）

| ツール | フロー上の位置 | 制限付き研究実行 |
|---|---|---|
| `browser_do` | H1（初回）／H2（項目提示）／H3（編集再呼び出し）／RH（host項目完了の登録）の全て。Jevループ自体もこの内部で動く | 利用可（唯一の操作入口） |
| `browser_read` | read項目の実施、H3前の証拠確認、HJの最終判断の補助 | 利用可（用途を案内文で限定） |
| `browser_session` | HJの後の終了（close）と、セッション一覧確認（list） | close/listのみ利用可 |
| `browser_act` | フロー外。既存の単発上書き操作（`executeAct`、`decided_by: host`）で、`stuck` 時の `resume` は旧回復手順 | 無効 |
| `browser_verify` | フロー外。本番ではHJ（最終判断）の補助に使える | 無効 |
| `browser_inspect` | フロー外の診断（タブ操作を含む） | 無効 |
| `browser_playbook` | W1/H2の代替経路。一致したPlaybookは項目に変換され、ホストが項目を書く過程を省略しうる | 無効 |

## 図に描かれていない実装要素

- `needs_value`: 数値が必要な入力欄が事前に不足している場合、`executeDo` がループに入らずに返し、ホストが `values` を追加して再呼び出しする
- Visionフォールバック: Jevが要素を見つけられない場合、ループ内で視覚位置特定（`jev:vision`）に切り替える。途中レイテンシなしに戻るのは `browser_do` の内部処理
- スキャンの未完了ゲート: compare/collectスキャンが底まで到達しなかった場合は項目を完了とせず、停止理由を証拠に付けて `stuck` で返す
- 試行（attempt）: 更新時に `restart: true` を付けた場合のみattemptが進み判断回数がリセットされる。通常の再呼び出しは同一attemptを継続する
- サイト記憶: `browser_do` 実行時に保存済みのヒント・教訓がJevへのstateに同居する（H2の項目作成には影響しない）
