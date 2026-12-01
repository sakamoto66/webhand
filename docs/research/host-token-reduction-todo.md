# WebArena ホストエージェント トークン削減 TODO リスト

新しいセッションで `docs/research/host-token-reduction-todo.md の続き` と指示するだけで作業を再開できるよう、調査結果・検証済みファイル行番号・実装計画・作業記録を集約した TODO リスト。

---

## 1. Quick Resume

### 再開手順（3ステップ）
1. 下の **「現在地」** と **「2. 進捗一覧」** を確認し、次の未着手項目 **1 件だけ** の「4. 詳細カード」を読む（他のカードは作業時に読めばよい）。
2. 新しい worktree / branch（`~/webhand-wt/<name>`）を作成して対象項目を **1 変数として** 実装し、`npm run check` と `flock /tmp/webhand-npm-test.lock npm run test:unit` を通過させる（出力変更時は `npm run test:golden:update` 後に再実行）。
3. `--no-verify` を使わずにローカル commit し、本ファイルの該当カードの「作業記録欄」・「進捗一覧」・「現在地」を更新する（実 Jev 計測は必ず事前見積もり＋ユーザー許可を得てから実施）。

### 現在地
- **次の未着手項目**: 製品共通 TODO（`P1`〜`P3`）はすべて完了（残りは保留中の **`HOLD-1`** のみ）
- **進捗**: 完了 `10 / 11`（`P1-1`〜`P3-2(a)` マージ済み / `P3-3` 実装・再 A/B 計測完了・PR 待ち / 保留 `1` 件: `HOLD-1`）

### 共通ルール（`AGENTS.md` 準拠）
- **1 実験 1 変数**: 1 つの対策（複数サブ項目 `(a)`/`(b)` があるカードはそれぞれ独立）ごとに実装・計測する。
- **ローカル commit まで**: `git push` / PR / マージはユーザーの明示指示があるまで行わない。`--no-verify` は禁止。
- **実 Jev 呼び出しの許可**: 有料 API / 実 Jev 実行が必要な A/B 計測は、タスク数・呼び出し回数見積もりを添えてユーザーの明示許可を得る。テストから実 Jev は呼ばない。
- **`tests/golden/` 更新ルール**: CLI 出力・Jev state・質問文を変更するときは実験変数として扱い、`npm run test:golden:update` で `tests/golden/cases.json` を更新し、コミットメッセージに変更理由と期待削減効果を記録する。
- **失敗実行も除外しない**: タイムアウト・`blocked`・エラー実行もすべてログ・集計に残す。
- **評価指標の区別**: WebArena-Verified の採点は `webarena_verified_score` として扱い、`tasks/` の独立検証 `verify()` による成功とは明確に区別する。

---

## 2. 進捗一覧

| ID | 優先度 | 区分 | 対策概要 | 期待効果（概算） | ステータス | branch / commit |
| --- | --- | --- | --- | --- | --- | --- |
| `P1-1` | P1 | 研究限定 | `research/batch.ts` の `claudeMdExcludes` に `AGENTS.md` 追加 | 入力換算 -5.0k〜-5.3k tok (-3.5〜4.2%) / 合計 -21k〜-30k tok | `DONE` | `perf/batch-exclude-agents-md` / `cb6857f` |
| `P1-2` | P1 | 研究限定 | `webhand-webarena-research/SKILL.md` バッチ記述分離 ＆ `start` 引数エラー解消・起動短縮 | (a) 入力換算 -3.0k〜-3.2k tok / (b) -1.0〜1.3 回/sess (-30k〜-50k tok, -8〜12%) | `DONE` | (a) `perf/webarena-skill-split` / `d5218a5`, (b) `perf/webarena-start-streamline` / `76a935f` |
| `P1-3` | P1 | 製品共通 | `act` / `observe` の `render()` を `report.ts` 準拠にコンパクト化（`observe --all` 追加） | `act`/`observe` -45〜50% / CLI 出力 -20〜25% / 全体 -6〜7.5% | `DONE` | `perf/compact-act-observe-render` / `e240aa3` |
| `P2-1` | P2 | 製品共通 | `skills/webhand/SKILL.md` のオンデマンド分離（`references/` 3分割） | SKILL.md 24.3KB→13〜14KB / 入力換算 -9.0k〜-10.5k tok (-6.5〜8.5%) / 合計 -36k〜-52k tok | `DONE` | `perf/webhand-skill-split` / `2c5d77a` |
| `P2-2` | P2 | 製品共通 | `PAGE TEXT` と `READ` の重複排除 ＆ `--read` のワンショット化 | `READ`+`PAGE TEXT` -30〜45% / CLI 出力 -8〜12% / 全体 -2.5〜3.5% | `DONE` | (a) `perf/read-page-text-dedup` / `9e67012`, (b) `perf/read-oneshot` / `6ddd5d3` |
| `P2-3` | P2 | 製品共通 | `catalog` のデフォルト出力簡略化 / スコープ分離 | `catalog` 出力 -70〜90% / CLI 出力 -5〜7% / 全体 -1.5〜2% | `DONE` | `perf/compact-catalog` / `333fa03` |
| `P2-4` | P2 | 製品共通 | Jev `STUCK`（提示要素不在）＆ `NEEDS_VALUE`/誤列入力解消（列ラベル補完・フォールバック）＋ `act` 乱用抑制 | (a) -1.0〜1.8 回/sess (-60k〜-110k tok) / (b) act 群 -2.0〜3.5 回/sess (-50k〜-90k tok) | `DONE` | (a) `perf/table-column-label` / `402c5a7`, (b) `perf/act-override-discipline` / `d1c1e75` |
| `P3-1` | P3 | 製品共通 | 連続同一 URL 時の `PAGE TEXT`/`READ`/`REGIONS` 差分省略 ＆ `REGIONS` 常時出力圧縮 | (a) `render()` -8〜12% / (b) `render()` -8〜9%（CLI 出力計 -10〜13%） | `DONE` | (a) `perf/render-same-url-dedup` / `da98753`, (b) `perf/compact-regions` / `b44655d` |
| `P3-2` | P3 | 製品共通 | 早期 `GOAL_REPORTED`（69.2%）と確認用 `observe`（112回）の削減 | -0.7〜1.2 回/sess / 合計 -40k〜-70k tok (-10〜17%) | `DONE` | (a) `perf/p3-2a-goal-reported-skill` / `b35cbc3` |
| `P3-3` | P3 | 製品共通 | 一覧→詳細の複数行巡回タスク対応（`drilldown` 積極誘導・反復計画ルール整備） | 該当タスク -10〜25 回/sess（全体平均 -0.6〜1.0 回/sess, -40k〜-70k tok） | `DONE` | `perf/p3-3-drilldown-guidance` / `a173062` |
| `HOLD-1` | HOLD | 研究限定 | `research/batch.ts` での静的プロンプト化＋スキル一覧/ツール削減 | 入力換算 -11k〜-15k tok / 合計 -28k〜-40k tok | `HOLD` | 要方針確認 |

---

## 3. ベースライン数値サマリ

- **起動固定分・SKILL.md（lean WebArena バッチ 23 セッション実測）**: 平均 `14.8 turns`、合計 `657,190 tok` / 入力換算 `150,491 tok`（`in + 1.25*cc + 0.1*cr + 5*out`）。Turn 1 起動固定分 `t1_ctx` 平均 `15,050 tok`（`cc=7,942`, `cr=7,105`、全ターン合計の `34.0%` / 入力換算 `20.9%`）。`Read(skills/webhand/SKILL.md)` は `23/23` 全件で Turn 1 実行（実測 `~8,670 tok` / `24,312B`、全ターン合計の `19.5%` / 入力換算 `15.5%`）。
- **CLI 出力（WebArena 28 セッション実測、計 `1,333,560 chars`）**: `act` `27.6%` (`avg 3,672`)、`observe` `11.1%` (`avg 5,673`)、`replan(--run)` `9.7%`、`doctor` `9.6%`、`answer` `8.7%`、`start(--run)` `7.8%`、`catalog` `7.5%` (`avg 3,344`)。`render()` 内訳（`798,623 chars`）は `ELEMENTS` `49.1%`、`READ` `14.5%`、`PAGE_TEXT` `13.1%`、`REGIONS` `9.8%`。`act`/`observe` の `ELEMENTS` の `68〜73%` が `offscreen` + `options` で、ホストが `43〜45%` を手動 `grep` していた。連続同一 URL が `39.6%`（`59/149` 回）。
- **呼び出し回数・`act` 依存（単一タスク WebArena 236 セッション / `2,469` API 呼出実測）**: 全体平均 `10.46 回/sess`（中央値 `8.0`）、平均 `40.70 万 tok`（`cache_read 90.7%`）、追加 1 呼出の限界コスト `+6.95 万 tok`。`act` 使用あり（`100/236 = 42.4%`）は平均 `15.37 回 / 68.37 万 tok` vs なし（`136/236`）平均 `6.85 回 / 20.35 万 tok`。全 `act 633 回` のうち `--run` なし `97.9%`、2 連以上 `71.9%`、上位 3 タスク（`464`, `771`, `501`）で `58.5%`。初回 `start` 引数エラー `22.5%`（`53/236`）。`GOAL_REPORTED` の `69.2%` が `finish` 直行せず追加往復、`STUCK` の `64.9%` が「提示要素内に見つからない」。

---

## 4. 詳細カード

### `P1-1`: `research/batch.ts` で `AGENTS.md` を `claudeMdExcludes` に追加
- **ステータス**: `DONE`
- **区分**: 研究限定
- **根拠**: worker-research-1 調査 2[B]。Turn 1 新規キャッシュのうちリポジトリルートの `AGENTS.md`（`5,700B` / `2,875ch` 日本語、約 `1,800〜2,200 tok`）が毎セッション読み込まれており、単一 WebArena タスク実行には不要な npm 配布・テスト・lint 規則を含む。
- **対象ファイルと変更方針**:
  - `research/batch.ts` **L198-218**（`claudeSettings`）、特に **L201** の `const claudeMdExcludes = [join(homedir(), ".claude", "**")];` に `resolve("AGENTS.md")` を追加する。
  - なおデータ隔離は **L210-216** の `permissions.deny` で担保済み。`claudeAdapter.buildCommand`（**L262-279**）では `--setting-sources project`（**L276**）、`--tools Bash,Read,AskUserQuestion,Skill`（**L277**）、`disableBundledSkills: true`（**L204**）が既に適用されている。
- **期待効果とリスク / 依存関係**:
  - 効果: 1 ターンあたり `~2,000 tok` 削減 → 1 タスクあたり入力換算 `-5,000〜-5,300 tok`（約 `-3.5〜4.2%`）、合計 `-21,000〜-30,000 tok`（約 `-4.5〜5.5%`）。
  - リスク: 極小。通常利用へ影響ゼロ。実行時ルールは `webhand-webarena-research` スキルと `permissions.deny` で担保済み。依存関係なし。
- **検証手順**:
  1. `npm run check` および `flock /tmp/webhand-npm-test.lock npm run test:unit`（`tests/batch.test.ts` 等）の通過を確認。
  2. ユーザー許可後、同一タスク集合・同一モデル・前後コミットで `research/batch.ts` の A/B 比較を実施し、`t1_ctx` / トークン削減量 / 完了率（`webarena_verified_score`）を確認。
- **作業記録欄**:
  ```markdown
  - branch: perf/batch-exclude-agents-md
  - commit: cb6857f
  - 検証結果: npm run check PASS / flock /tmp/webhand-npm-test.lock npm run test:unit PASS (24 files, 341 tests) / Plan B A/B (shopping_admin 0,11,119, claude haiku): webarena_verified_score 2/3 (baseline 2/3 と同点、3/3 run_end 到達)
  - 実測トークン変化: 合計 1,065,449 -> 946,597 (-11.2%) / 入力換算 359,812 -> 299,268 (-16.8%) / cc 125,628 -> 92,271 (-26.6%) / 平均 t1_ctx 14,531 -> 12,608 (-1,923 tok/turn)
  - メモ: research/batch.ts の claudeSettings() にて claudeMdExcludes に resolve("AGENTS.md") を追加。記録: runs/webarena/ab-p1-20261129/p1-1/results.jsonl
  ```

---

### `P1-2`: `webhand-webarena-research/SKILL.md` のバッチ記述分離 ＆ `start` 引数エラー解消・起動短縮
- **ステータス**: `DONE`
- **区分**: 研究限定（**(a) と (b) は 1 実験 1 変数で分離して実装・計測すること**）
- **根拠**:
  - **(a)** worker-research-1 調査 2[B]。`.agents/skills/webhand-webarena-research/SKILL.md`（`7,751B` / `~2,100〜2,300 tok`）のうち `4,365B`（`56.3%`）が単一タスク実行に不要なバッチ管理・分析用記述。
  - **(b)** worker-research-3 Sec 3[P4]・Sec 4[対策A]。初回 `start` 成功まで平均 `2.09` API 呼出かかり、`53/236` セッション（`22.5%`）で `--goal`/`--url`/`--har` 指定エラー（Exit code 1）により丸 1 ターン浪費、`--run` なし `start` も `59` 回発生。
- **対象ファイルと変更方針**:
  - **(a) スキル分離**: `.agents/skills/webhand-webarena-research/SKILL.md` の **L14-19**（Discovering tasks & preflight checks / Resource & state discipline、`1,000B`）、**L28-29**（Batch offline eval/report + HTML report & notes.json、`1,623B`）、**L32-46**（`## More than one task`、`1,740B`）の計 `4,365B` を同ディレクトリ内 `references/batch-ops.md` へ分離し、複数タスク時のみ Read する誘導を残す。`tests/manifests.test.ts` **L25-36** の `.claude/skills` シンボリックリンク整合を維持する。
  - **(b) `start` エラー解消・起動短縮**: `research/webarena/commands.ts` **L299-304**（`commandStart` が **L302-304** で `--goal`/`--url`/`--har` 検出時に即 `CliExit` している箇所を警告付きで無視してタスク定義を優先するか、スキル冒頭の禁止明記を強化）、および `commandInfo`（**L187-196**）や起動手順での `Read + info + catalog` 並列化・省略と `start --run` 徹底。
- **期待効果とリスク / 依存関係**:
  - 効果: **(a)** `~1,200 tok/turn` 削減 → 入力換算 `-3,000〜-3,200 tok`（`-2.1〜2.5%`）、合計 `-13,000〜-18,000 tok`。**(b)** 全セッション `-1.0〜1.3 回/sess`、合計 `-30,000〜-50,000 tok`（`-8〜12%`）。
  - リスク: **(a)** 極小（単一タスク用 `start`/`finish`/`wa-status`/`retrieved-data` 仕様は残す）。**(b)** 低（既存 CLI 仕様・引数テストとの互換性確認要）。
- **検証手順**:
  1. (a)・(b) それぞれ独立ブランチで `npm run check`、`flock /tmp/webhand-npm-test.lock npm run test:unit`（`tests/manifests.test.ts`・`research/webarena` テスト含む）を通過させる。
  2. ユーザー許可後、A/B バッチで `start` 失敗率・呼出回数・トークン・`webarena_verified_score` を比較。
- **作業記録欄**:
  ```markdown
  - branch: (a) perf/webarena-skill-split / (b) perf/webarena-start-streamline
  - commit: (a) d5218a5 (pre-rebase 9fe69b5 / 初回 66eff34) / (b) 76a935f (pre-rebase 3f1ec18)
  - 検証結果:
    - (a) npm run check PASS / test:unit PASS (24 files, 341 tests) / 再計測 Plan B A/B (9fe69b5, shopping_admin 0,11,119, claude haiku): 3/3 run_end 到達・webarena_verified_score 2/3 (baseline 2/3 と同点、timeout 解消)
    - (b) npm run check PASS / test:unit PASS (25 files, 344 tests) / Plan B A/B (shopping_admin 0,11,119, claude haiku): webarena_verified_score 1/3 (0 成功, 11・119 blocked, 3/3 run_end 到達; baseline 2/3)
  - 実測トークン変化:
    - (a) 合計 1,065,449 -> 900,654 (-15.5%) / 入力換算 359,812 -> 333,574 (-7.3%) / cc 125,628 -> 106,704 (-15.1%) / 平均 t1_ctx 14,531 -> 13,383 (-1,148 tok/turn) / 平均ターン 11.0 -> 9.0
    - (b) 合計 1,065,449 -> 623,696 (-41.5%) / 入力換算 359,812 -> 232,102 (-35.5%) / cc 125,628 -> 79,956 (-36.4%) / 平均 turns 11.0 -> 7.3 / 平均 t1_ctx 14,531 -> 14,954
  - メモ:
    - (a) info --task-id 復帰後 (7,751B -> 3,629B, -53.2%) は全タスクが Turn 1-2 で info を呼び timeout 解消。記録: runs/webarena/ab-p1-20261129/p1-2a-v2/results.jsonl（初回 66eff34 は p1-2a/results.jsonl）
    - (b) 全タスクで Read(SKILL.md)+info -> start --run に短縮できた（起動エラー 0 回・catalog/doctor 0 回）。task 11 の blocked は Magento Admin のラベルなし列フィルタ誤入力（review_id=disappointed、P2-4(a) 課題）と attempt 2-3 で Claude が act 介入しなかったことによるもので、P1-2(b) の起動変更が原因ではないことを確認済み。記録: runs/webarena/ab-p1-20261129/p1-2b/results.jsonl
  ```

---

### `P1-3`: `act` / `observe` の `render()` を `report.ts` 準拠にコンパクト化（`observe --all` 追加）
- **ステータス**: `DONE`
- **区分**: 製品共通
- **根拠**: worker-research-2 Sec 1(a)・Sec 2(c)・Sec 3 案1。`report.ts` 経由の `run` 等はオフスクリーン省略・`<select>` 12 件上限が適用済みだが、`act`（27.6%）と `observe`（11.1%）はオプション無し `render(state.page)` を呼ぶため、`ELEMENTS` の `68.0%`（`act`）・`72.9%`（`observe`）が `offscreen` + `options` で膨張。ホスト自身が `act` の `45%`・`observe` の `43%` を `| grep` で手動フィルタしていた。
- **対象ファイルと変更方針**:
  - `src/commands/act.ts` **L117**（`performAct` 成功時 `render(state.page)`）および **L124**（`StalePage` 時 `render(state.page)`）に `{ offscreenElements: false, maxOptions: 12 }`（`src/commands/report.ts` **L96, L118** の `REPORT_MAX_OPTIONS` 準拠・共通定数化）を適用する。
  - `src/commands/observe.ts` **L7-12**（**L10** `render(state.page)`）も同オプションをデフォルト適用し、全量が必要な場合のみ `observe --all`（または `--offscreen`）で opt-in できるよう **L14-21** にオプションを追加する。`src/output.ts` **L10-75**（`RenderOptions`, `render`）を参照。
- **期待効果とリスク / 依存関係**:
  - 効果: `act` 出力約 `-45〜50%`、`observe` 出力約 `-50%` → CLI 出力全体の約 `-20〜25%`（タスク全体トークンの約 `-6〜7.5%`）。
  - リスク: `act` 直後に画面外要素の index を見たい場合に `observe --all` が 1 手増える恐れ。ただし `act` 後は画面内操作または `--run` 引き継ぎが大半であり実害は小さい。
- **検証手順**:
  1. CLI 出力変更に該当するため `npm run test:golden:update` で `tests/golden/cases.json` の更新要否を確認し、ユニットテスト（`act` / `observe` 関連テスト追加含む）と `npm run check`、必要に応じ `flock /tmp/webhand-npm-test.lock npm test`（unit + browser）を通過させる。
  2. ユーザー許可後、代表タスク（WebArena および `tasks/` `verify()`）で A/B 比較し、`observe --all` 追加発生率とトークン削減を確認。
- **作業記録欄**:
  ```markdown
  - branch: perf/compact-act-observe-render
  - commit: e240aa3
  - 検証結果: npm run test:golden:update (差分なし) / npm run check PASS / npm test PASS (60 files, 738 tests) / Plan B A/B (shopping_admin 0,11,119, claude haiku): webarena_verified_score 2/3 (baseline 2/3 と同点、3/3 run_end 到達)
  - 実測トークン変化: 合計 1,065,449 -> 993,834 (-6.7%) / 入力換算 359,812 -> 340,688 (-5.3%) / cc 125,628 -> 96,150 (-23.5%) / 平均 turns 11.0 -> 10.0
  - メモ: task 11 で observe --all を2回使用して完走。合計・入力換算とも改善しつつ score 2/3 維持。記録: runs/webarena/ab-p1-20261129/p1-3/results.jsonl
  ```

---

### `P2-1`: `skills/webhand/SKILL.md` のオンデマンド分離（`references/` 3分割）
- **ステータス**: `DONE`
- **区分**: 製品共通
- **根拠**: worker-research-1 調査 1・調査 3 対策 3。23/23 全セッションが Turn 1 で `Read(skills/webhand/SKILL.md)`（144 行 / `24,312B` / 実測 `~8,670 tok`）を実行し、全ターン合計の `19.5%` を占める。一方 `--auth`, `profile`, `--runbook`, `--service`, `--file`, `--compare`, `--collect`, `--more`, `--expect`, `--context`, `--two-stage`, `--recover`, `query`, `teach` は実測 23 セッションで 0 回使用。
- **対象ファイルと変更方針**:
  - `skills/webhand/SKILL.md` の本体からオンデマンド参照項目を `skills/webhand/references/` 配下 3 ファイルへ分離し、本体には 1 行ずつの参照索引（いつ読むかのトリガ条件付き）を残す。
    1. `references/advanced-options.md`: **L30** Compare, **L31** Files, **L32** Collect, **L33** More, **L34** Regions, **L35-41** Autonomy & one-shot tools（`drilldown`/`query` 含む）＋ **L90** Sec 4 の対応補足。
    2. `references/session-auth.md`: **L47-58** Sec 2 の `profile:NAME`, `--auth`, WSL `--chrome auto`（本体には既定 `new` のみ 2 行残す）。
    3. `references/batch-and-runbooks.md`: **L19** `catalog --match/--runbook` 詳細、**L26-27** Service/Stale facts、**L130** `webhand-teach` 案内、**L132-140** Sec 8 Batch runs。
  - **L5** フロントマター `allowed-tools` に `Read(skills/webhand/references/*)` を追加し、Claude / Antigravity / Codex 各プラグイン配布時の相対パス解決・`tests/manifests.test.ts` 等への影響を確認する。
- **期待効果とリスク / 依存関係**:
  - 効果: `SKILL.md` 本体 `24.3KB → 約 13〜14KB`（約 `43〜46%`、`~3,700〜4,000 tok` 削減）→ 1 タスクあたり入力換算 `-9,000〜-10,500 tok`（`-6.5〜8.5%`）、合計 `-36,000〜-52,000 tok`（`-7.5〜9.5%`）。
  - リスク: 中。`drilldown`/`--compare`/`--collect`/`--focus` 等の存在に気づかず参照しない、または追加 1 ターンが発生する恐れ。索引行のトリガ条件明記で緩和。`P3-3` の簡潔ルール配置と連動する。
- **検証手順**:
  1. `npm run check`、`flock /tmp/webhand-npm-test.lock npm run test:unit`、プラグイン配布チェック（`npm run check:package` 等があれば併せて確認）。
  2. ユーザー許可後、WebArena（`webarena_verified_score`）と `tasks/`（`verify()`）の両方で成功率劣化がないか A/B 評価。
- **作業記録欄**:
  ```markdown
  - branch: perf/webhand-skill-split
  - commit: 2c5d77a
  - 検証結果: npm run check PASS / flock /tmp/webhand-npm-test.lock npm run test:unit PASS (25 files, 345 tests) / npm run build && npm run check:package PASS (148 files) / Plan B A/B (shopping_admin 0,11,119, agy haiku, full): webarena_verified_score 3/3 (baseline 3/3 と同点、3/3 run_end 到達・各 attempts=1)
  - 実測トークン変化: SKILL.md 24,324B (144行) -> 15,584B (116行) (-8,740B / -35.9%) / A/B 合計 1,183,689 -> 949,053 (-19.8%, -234,636 tok) / 入力換算 412,301 -> 359,203 (-12.9%, -53,098 tok) / input_tokens 214,637 -> 192,169 (-10.5%) / cache_read_tokens 948,489 -> 738,242 (-22.2%) / output_tokens 20,563 -> 18,642 (-9.3%)
  - メモ: baseline (runs/webarena/ab-p2-20261129/baseline/results.jsonl, main 7220a05) vs p2-1 (runs/webarena/ab-p2-20261129/p2-1/results.jsonl, 6021fea)。全タスク attempts=1 で完走し精度劣化なし。
  ```

---

### `P2-2`: `PAGE TEXT` と `READ` の重複排除 ＆ `--read` のワンショット化
- **ステータス**: `DONE`（(a)(b) 実装・A/B 計測完了）
- **区分**: 製品共通（**(a) と (b) は 1 実験 1 変数で分離検討**）
- **根拠**: worker-research-2 Sec 1(b)・Sec 2(d)・Sec 3 案2。`READ` 全体の `75.1%` が `# table` だが、`table`/`outline`/`media` に `at !== "in view"` フィルタが無く、`PAGE TEXT` と二重出力されている（`# table` 行の `36.2%` はセル半数以上が `PAGE TEXT` に既出、`# outline` の `86.5%` も既出）。さらに `state.view.read` がセッション永続化され、以後毎回 `READ` が再出力される。
- **対象ファイルと変更方針**:
  - **(a) 重複排除**: `assets/snapshot/read-layer.js` **L94-96**（`readKinds` の `outline` 自動付与見直し）、**L118-131**（`outline`）、**L139-162**（`table`）、**L194-207**（`media`）を対象に重複を排除する。`table` が `READ` に含まれる場合は構造化された `READ # table` に一本化し、`viewText` / `fitText`（表示行側のみ）から `TABLE_SELECTOR` 内テキストを除く（**注意**: `assets/snapshot/main.js` **L26** の freshness marker 用 `base` は変更しない）。`outline` / `media` には `at !== "in view"` 追加または自動付与見直しを行う。
  - **(b) ワンショット化**: `src/commands/start.ts` **L240-246** および `src/commands/replan.ts` **L142-148** で `state.view.read` がセッションに保存・維持される仕組みを見直し、`observe --read table` のようにセッション状態を汚さないワンショット指定を導入する。
- **期待効果とリスク / 依存関係**:
  - 効果: `READ` + `PAGE TEXT` 出力の約 `-30〜45%` → CLI 出力全体の約 `-8〜12%`（全体トークンの約 `-2.5〜3.5%`）。
  - リスク: `table` 側で `inView` を削ると画面内外を跨ぐ表の列ヘッダが欠けるため、`PAGE TEXT` 側から表示上の表テキストを除く方式で表構造を壊さず重複のみ排除する。ワンショット化時は必要時に再度 `observe --read` 呼び出しが必要。
- **検証手順**:
  1. `assets/snapshot/` 変更のため `tests/golden/cases.json` 更新（`npm run test:golden:update`）と `flock /tmp/webhand-npm-test.lock npm test`（実ブラウザ `tests/browser/` 含む）が必須。`npm run check` も確認。
  2. ユーザー許可後、`--read` 利用タスク中心に A/B 比較。
- **作業記録欄**:
  ```markdown
  - branch: (a) perf/read-page-text-dedup / (b) perf/read-oneshot
  - commit: (a) 9e67012 / (b) 6ddd5d3
  - 検証結果:
    - (a) npm run test:golden:update (差分なし) / npm run check PASS / flock /tmp/webhand-npm-test.lock npm test PASS (61 files, 743 tests) / A/B (shopping_admin 0,11,119, agy haiku, full): webarena_verified_score 3/3 (3/3 run_end 到達・各 attempts=1)
    - (b) npm run test:golden:update (差分なし) / npm run check PASS / flock /tmp/webhand-npm-test.lock npm test PASS (61 files, 744 tests) / A/B (shopping_admin 0,11,119, agy haiku, full): webarena_verified_score 3/3 (3/3 run_end 到達・task 0,11 attempts=1, task 119 attempts=2)
  - 実測トークン変化:
    - baseline (runs/webarena/ab-p2-2-20261129/baseline/results.jsonl, 665c733): 合計 1,097,199 (in=189,775, cr=888,580, out=18,844) / 入力換算 372,853 / readPages 15/29
    - (a) (p2-2a/results.jsonl, 37a9a40): 合計 1,583,514 (+44.3%) / 入力換算 489,651 (+31.3%) / READ # outline 378->73 / PAGE TEXT table shown_chars 7,435->0 / 同一設定 task 0 は 165,695->133,783 (-19.3%)
    - (b) (p2-2b/results.jsonl, 73e01e8): 合計 1,308,428 (+19.3%) / 入力換算 449,848 (+20.7%) / readPages 15->0 / task 0: 165,695->163,768 (-1.2%), task 11: 367,732->346,991 (-5.6%), task 119: drilldown+replan により 563,772->797,669 (+41.5%)
  - メモ:
    - (b) observe --read KIND をセッション非永続のワンショット化（plain observe および単独 act は withoutRead で viewport のみ出力、check --read は従来通り）。replan は --read 省略時に Claude の前回 --read を引き継がないよう変更。skills/webhand/SKILL.md 更新により全タスクで不要な start --read が抑止された（readPages=0）。
  ```

---

### `P2-3`: `catalog` のデフォルト出力簡略化 / スコープ分離
- **ステータス**: `DONE`
- **区分**: 製品共通
- **根拠**: worker-research-2 Sec 1(a)・Sec 2(a)(d)・Sec 3 案3。`catalog` は 30 回中ほぼ全回が引数無しで実行され（平均 `3,344 chars`）、WebArena と無関係なプロジェクト側サービス（`hotel`, `hotel-site`, `kinari` 等）の description・全 page・全 region・全 fact・draft procedure まで毎回全出力していた。
- **対象ファイルと変更方針**:
  - `src/commands/catalog.ts` **L20-58**（`printServiceHeader`, `printProcedure`, `printService`）および **L91-181**（`commandCatalog`）。
  - 引数無しのデフォルト出力をサービス名・1 行概要・手順名のみに圧縮し、詳細（`pages` / `regions` / `facts` / `params`）は `--service NAME` または `--runbook` 指定時のみ出力する（または `--scope user` 相当でプロジェクト内デモサービスを除外可能にする）。
- **期待効果とリスク / 依存関係**:
  - 効果: `catalog` 出力約 `-70〜90%` → CLI 出力全体の約 `-5〜7%`（全体トークンの約 `-1.5〜2%`。セッション序盤のコマンドのため後続全ターンのキャッシュ/再入力削減に寄与）。
  - リスク: 既存サービスの登録がある場面では詳細取得に 1 コマンド増える可能性があるが、該当サービスが無い WebArena では追加コストゼロ。
- **検証手順**:
  1. `src/commands/catalog.ts` のユニットテスト（golden 影響があれば `npm run test:golden:update`）と `npm run check`・`flock /tmp/webhand-npm-test.lock npm run test:unit` を通過させる。
  2. `P1-2` 等の起動短縮と組み合わせる場合も単独変数として先に計測する。
- **作業記録欄**:
  ```markdown
  - branch: perf/compact-catalog
  - commit: 333fa03
  - 検証結果: npm run test:golden:update (差分なし) / npm run check PASS / flock /tmp/webhand-npm-test.lock npm test PASS (61 files, 743 tests) / tasks A/B (hotel_filter,plan_lowest,guest_add, agy haiku, full): verify() 3/3 (baseline 3/3 と同点、3/3 run_end 到達・各 attempts=1)
  - 実測トークン変化: デフォルト catalog 出力 6,556B -> 1,078B (-83.6%) / tasks A/B 3タスク合計 553,803 -> 665,051 (+20.1%) / 入力換算 267,625 -> 296,737 (+10.9%) / guest_add 171,387 -> 170,009 (-0.8%) / hotel_filter 172,237 -> 226,947 (+31.8%) / plan_lowest 210,179 -> 268,095 (+27.6%)
  - メモ: baseline (runs/batch/ab-p2-3-20261129/baseline/results.jsonl, 665c733) vs p2-3 (runs/batch/ab-p2-3-20261129/p2-3/results.jsonl, a75a5ca)。baseline では agy が 3 タスクとも catalog を呼ばず直行した一方、p2-3 では hotel_filter (catalog + catalog --service hotel) と plan_lowest (catalog + observe --all) で追加ターンが発生したため合計増加。catalog 単体出力削減効果は -83.6% を実測確認。
  ```

---

### `P2-4`: Jev `STUCK`（提示要素不在）＆ `NEEDS_VALUE`/誤列入力解消 ＋ `act` 乱用抑制
- **ステータス**: `DONE`（(a)(b) ともに実装・A/B 計測完了）
- **区分**: 製品共通（**(a) と (b) は 1 実験 1 変数で分離。安全のため (a) を先行実装・検証すること**）
- **根拠**: worker-research-3 Sec 3[P1][P2][P3]・Sec 4[対策B][対策C]。全 `act 633 回` の `97.9%` が `--run` なし、2 連以上 `71.9%`。根本誘因として Magento Admin のラベルなし列フィルタ入力欄での `NEEDS_VALUE`（33 件）/誤列入力→`ATTEMPT_BUDGET`（48 件）、および `STUCK`（120 件）の `64.9%` を占める「提示要素内に見つからない」が存在する。
- **対象ファイルと変更方針**:
  - **(a) 観測層・フォールバック強化**: `assets/snapshot/elements.js` / `assets/snapshot/actions.js` 等の観測層で、テーブルヘッダ直下のラベルなしフィルタ入力欄に対し、対応 `th` の列名をラベル補完して `NEEDS_VALUE` と誤列入力を防ぐ。また「提示要素内に不在」の `STUCK` に対し、未発見時の自動フォールバック（viewport → whole / 自動スクロール / `--recover` 標準化）を強化する。
  - **(b) スキル改定による `act` 乱用抑制**: `skills/webhand/SKILL.md` **L113-124**（`## 6. Override`）で「`act` は原則 `--run` 付き 1 回で Jev に戻す。2 回連続で `act` しない」を明文化（反復は `answer`/`replan`/`drilldown` へ誘導）。
- **期待効果とリスク / 依存関係**:
  - 効果: **(a)** `-1.0〜1.8 回/sess`、合計 `-60,000〜-110,000 tok`（`-15〜27%`）。**(b)** `act` 群で `-2.0〜3.5 回/sess`（全体平均 `-0.9〜1.5 回/sess`）、合計 `-50,000〜-90,000 tok`（`-13〜22%`）。
  - リスク: **(a)** `whole`/フォールバック拡大による Jev 側トークン増・誤クリック増。**(b)** **(a) なしに `act` を縛るとラベルなし列フィルタ等で成功率低下の恐れ** → 必ず **(a)** 先行または段階導入する。
- **検証手順**:
  1. **(a)** は `npm run test:golden:update`、browser テスト（`flock /tmp/webhand-npm-test.lock npm test`）、`npm run check` を実施。**(b)** は `npm run check`・`unit` 実施。
  2. ユーザー許可後、固定ベンチマーク集合（`act` 多発群 `119, 11, 491` 等＋対照群）で A/B 比較し、`webarena_verified_score`・`act` 回数・`STUCK` 件数を評価。
- **作業記録欄**:
  ```markdown
  - branch: (a) perf/table-column-label / (b) perf/act-override-discipline
  - commit: (a) 402c5a7 / (b) d1c1e75
  - 検証結果:
    - (a) npm run test:golden:update (差分なし) / npm run check PASS / flock /tmp/webhand-npm-test.lock npm test PASS (61 files, 743 tests) / A/B (shopping_admin 0,11,119, agy haiku, full): webarena_verified_score 2/3 (baseline 3/3; task 0,11 成功, task 119 blocked on ATTEMPT_BUDGET)
    - (b) npm run check PASS / flock /tmp/webhand-npm-test.lock npm run test:unit PASS (25 files, 345 tests) / A/B (shopping_admin 0,11,119, agy haiku, full): webarena_verified_score 3/3 (baseline 3/3 と同点、3/3 run_end 到達・各 attempts=1)
  - 実測トークン変化:
    - (a) 3タスク合計 1,763,963 -> 715,818 (-59.4%) / 入力換算 481,903 -> 349,066 (-27.6%) / task 11 単体 493,082 -> 163,122 (-66.9%) / claude act 20 -> 0
    - (b) 3タスク合計 970,623 -> 1,092,226 (+12.5%) / 入力換算 338,621 -> 425,347 (+25.6%) / claude act 13 -> 2 (-84.6%) / drilldown 0 -> 1
  - メモ:
    - (b) baseline (runs/webarena/ab-p2-4b-20261129/baseline/results.jsonl, 665c733) vs p2-4b (runs/webarena/ab-p2-4b-20261129/p2-4b/results.jsonl, d2f7e6d)。claude act は 13->2 に激減し task 119 で drilldown が発火（12->5 steps）したが、(a) 無しの単体評価のため task 11 のラベルなし列フィルタで NEEDS_VALUE/STUCK->answer が増加 (esc 1->6, calls 6->22)。リスク欄通り (a) 先行または併用が有効。
  ```

---

### `P3-1`: 連続同一 URL 時の差分省略 ＆ `REGIONS` 常時出力圧縮
- **ステータス**: `DONE`（`(a)` PR #166 マージ済 / `(b)` 実装・A/B 計測完了）
- **区分**: 製品共通（**(a) と (b) は 1 実験 1 変数で分離**）
- **根拠**: worker-research-2 Sec 2(b)(d)・Sec 3 案4・案5。`render()` `149` 回のうち `59 回 (39.6%)` が直前と同一 URL（出力全体の `50.6%`）で、`PAGE TEXT` 完全一致 `21` 回、`READ` `19` 回、`REGIONS` `21` 回。また `REGIONS` は `render()` 全体の `9.8%`（`78,487 chars`）を占める。
- **対象ファイルと変更方針**:
  - **(a) 連続同一 URL 差分省略**: `src/output.ts` **L19-75**（`render`）およびセッション状態に直前 `render()` の URL・セクションハッシュを保持し、同一 URL かつ `PAGE TEXT`/`READ`/`REGIONS` のハッシュが完全一致するセクションを `(unchanged from previous render)` の 1 行に省略する（URL 変化時・N ターン経過時・`observe` 明示実行時はフル出力する安全弁を設ける）。
  - **(b) `REGIONS` 常時出力圧縮**: `src/output.ts` **L69-73**（`REGIONS`）および **L78-84**（`regionLine`）で、`replan --focus/--skip` 未使用の通常時は 1 行サマリ（件数・代表領域のみ）にし、詳細一覧は `observe --regions` で取得する。
- **期待効果とリスク / 依存関係**:
  - 効果: **(a)** `render()` 全体の約 `-8〜12%` → CLI 出力全体の約 `-5〜8%`。**(b)** `render()` 全体の約 `-8〜9%` → CLI 出力全体の約 `-5%`。
  - リスク: **(a)** 長会話でホストが再確認したくなる恐れ（明示 `observe` フル出力で緩和）。**(b)** `--focus/--skip` 時の領域名確認に `observe --regions` が 1 回必要。
- **検証手順**:
  1. `npm run test:golden:update` で `tests/golden/cases.json` を更新し、理由をコミットメッセージに記録。`npm run check`・`flock /tmp/webhand-npm-test.lock npm run test:unit` を通過させる。
  2. ユーザー許可後、A/B 計測でトークンと `observe` 再呼び出し頻度を評価。
- **作業記録欄**:
  ```markdown
  - branch: (a) perf/render-same-url-dedup / (b) perf/compact-regions
  - commit: (a) da98753 (docs 14260f9, PR #166) / (b) b44655d (docs fa15c92)
  - 検証結果:
    - (a) npm run test:golden:update PASS (33 tests, 差分なし) / npm run check PASS / flock /tmp/webhand-npm-test.lock npm run test:unit PASS (25 files, 348 tests) / A/B (shopping_admin 0,11,119, agy --model haiku [実モデル Neon フォールバック], full): webarena_verified_score 3/3 (baseline 3/3 と同点、3/3 run_end 到達)
    - (b) npm run test:golden:update PASS (33 tests, 差分なし) / npm run check PASS / flock /tmp/webhand-npm-test.lock npm run test:unit PASS (25 files, 347 tests) / A/B (shopping_admin 0,11,119, agy --model haiku [実モデル Neon フォールバック], full): webarena_verified_score 3/3 (baseline 3/3 と同点、3/3 run_end 到達・各 attempts=1)
  - 実測トークン変化:
    - (a) 3タスク合計 924,379 -> 1,036,168 (+12.1%) / 入力換算 399,356 -> 389,852 (-2.4%, -9,504 tok) / input_tokens 218,645 -> 204,217 (-6.6%) / output_tokens 22,477 -> 20,906 (-7.0%) / cache_read_tokens 683,257 -> 811,045 (+18.7%) / task 0: 入力換算 105,485 -> 94,699 (-10.2%, attempts 1->1) / task 11: 106,443 -> 92,968 (-12.7%, attempts 1->1) / task 119: 187,428 -> 202,185 (+7.9%, attempts 2->3)
    - (b) 3タスク合計 1,016,972 -> 988,971 (-2.8%, -28,001 tok) / 入力換算 418,436 -> 372,880 (-10.9%, -45,556 tok) / input_tokens 206,571 -> 206,006 (-0.3%) / cache_read_tokens 783,702 -> 764,888 (-2.4%) / output_tokens 26,699 -> 18,077 (-32.3%) / duration 390.5s -> 329.4s (-15.6%) / task 0: 入力換算 81,600 -> 92,665 (+13.6%, attempts 1->1) / task 11: 100,297 -> 106,285 (+6.0%, attempts 1->1) / task 119: 236,539 -> 173,930 (-26.5%, attempts 2->1)
  - メモ:
    - (a) baseline (runs/webarena/ab-p3-1a-20261129/baseline/results.jsonl, 371e86d) vs p3-1a (runs/webarena/ab-p3-1a-20261129/p3-1a/results.jsonl, 14260f9)。同一試行回数(attempts=1)で揃った task 0/11 は入力換算 -10.2% / -12.7% と明確に削減。task 119 は attempts=3 の影響で cache_read が増加。
    - (b) baseline (runs/webarena/ab-p3-1b-20261129/baseline/results.jsonl, 371e86d) vs p3-1b (runs/webarena/ab-p3-1b-20261129/p3-1b/results.jsonl, fa15c92)。※(a)(b) とも --model haiku 指定により agy 既定モデル(Neon)へフォールバックして実行されたため、次回以降の agy バッチは --model 省略(gemini-4-hydrogen-medium)で統一する。
  ```

---

### `P3-2`: 早期 `GOAL_REPORTED`（69.2%）と確認用 `observe`（112回）の削減
- **ステータス**: `DONE`（`P3-2a` 実装・公平 A/B 計測・PR 作成）
- **区分**: 製品共通
- **根拠**: worker-research-3 Sec 3[P3]・Sec 4[対策D]。`GOAL_REPORTED` `364 回` のうち `finish` 直行は `113 回 (30.8%)` のみで、残り `69.2%` は `observe`（112 回）・`answer`（75 回）・`replan`（40 回）・`act`（13 回）と判定情報不足や早期停止で追加往復している。
- **対象ファイルと変更方針**:
  - `src/commands/report.ts` **L115-119**（`GOAL_REPORTED` 時に `render(state.page, { elements: false })` を出力）で、ホストが成否判定できる最小限の証拠テキスト（RETRIEVE 対象や変更結果領域）が欠落しないよう見直し、確認用 `observe`（112 回）を削減する。
  - 複数条件タスクでは `--expect` や完了条件の厳密化により早期 `GOAL_REPORTED` → `answer`/`replan` を抑制する（`P1-3`・`P2-2`・`P3-1` の出力圧縮と整合させる）。
- **期待効果とリスク / 依存関係**:
  - 効果: `-0.7〜1.2 回/sess`、合計 `-40,000〜-70,000 tok`（`-10〜17%`）。
  - リスク: `GOAL_REPORTED` 時の出力増による 1 ターンあたりサイズ増（CLI 出力削減策とトレードオフに注意）。
- **検証手順**:
  1. `tests/golden/` 更新要否を確認し、`npm run check`・`flock /tmp/webhand-npm-test.lock npm run test:unit` を通過させる。
  2. ユーザー許可後、`GOAL_REPORTED`→`finish` 直行率と総トークンを A/B 比較。
- **作業記録欄**:
  ```markdown
  - branch: perf/p3-2a-goal-reported-skill
  - commit: b35cbc3（`main` `4a8fc8b` 基準; 計測時 47efd52 は PR #181 基盤上）
  - 検証結果: npm run check PASS / npm run test:unit PASS（25 files, 343 tests; golden 差分なし） / 公平 A/B (ui_bookmark リセット有効, shopping_admin 0,11,41,62,77,94,107,112,119,183, agy gemini-4-hydrogen-medium, --full, baseline 4e4a9b6 vs p3-2a 3808343): 10/10 run_end 到達、webarena_verified_score **8/10 -> 9/10**（`#119` 改善・`#183` 両系 failure）
  - 実測トークン変化（公平 A/B `ab-p3-2a-fair-20261201`）: 10タスク合計 Host total 2,395,547 -> 2,766,651 (+15.5%) / input 388,082 -> 406,987 (+4.9%) / cache_read 1,969,101 -> 2,320,719 (+17.9%) / output 38,364 -> 38,945 (+1.5%) / 入力換算 584,992 -> 639,059 (+9.2%) / Host USD $1.1652 -> $1.2507 (+7.3%) / Jev calls 267 -> 178 (-33.3%), input 2,709,407 -> 1,324,123 (-51.1%), Jev USD $0.1138 -> $0.0556 / **合算 USD $1.2790 -> $1.3063 (+2.1%, +$0.0273)** / handoffs 45 -> 53 (+17.8%) / duration 854.8s -> 809.4s (-5.3%)。GOAL_REPORTED 挙動は finish 直行 **6/14 (42.9%) -> 7/9 (77.8%)**（+34.9pt）、observe **5 -> 1 (-80.0%)**、replan 1 -> 0、act 1 -> 0、answer 1 -> 1。タスク別では **8/10 タスクで合算 USD 削減**（#0 -7.6%, #11 -25.5%, #41 -8.3%, #62 -1.3%, #77 -7.9%, #94 -2.5%, #107 -0.2%, #183 -9.4%）、増加は #119（+$0.0687 で score 0->1 へ改善）と #112（+$0.0228）のみ。
  - 参考（初回 `ab-p3-2a-20261201`、ui_bookmark リセット導入前）: `p3-2a`→`main` の順で実行したため #62（Status=Complete + Customer Email 列）と #183（Quantity 1-20）のフィルタ状態が `main` へリークし、score 9/10->8/10、合算 USD $1.0690->$1.4482 (+35.5%) となっていた。
  - メモ: `runs/webarena/ab-p3-2a-fair-20261201/{baseline,p3-2a}`。状態リークを排除した公平比較では、(1) `GOAL_REPORTED`→`finish` 直行率が 42.9%→77.8%、`observe` が 5→1 回へ大幅改善、(2) `webarena_verified_score` 8/10→9/10・所要時間 -5.3%・Jev トークン -51.1%、(3) 8/10 タスクで合算 USD が減少（全体 +2.1% は #119 の正答獲得に伴う追加手数分）。PR #181（ui_bookmark リセット）と独立した PR として提出。
  ```

---

### `P3-3`: 一覧→詳細の複数行巡回タスク対応（`drilldown` 積極誘導・反復計画ルール整備）
- **ステータス**: `DONE`（実装・再 A/B 計測完了 / PR 待ち）
- **区分**: 製品共通
- **根拠**: worker-research-3 Sec 3[P2]・Sec 4[対策E]。一覧→詳細の複数行巡回・編集タスク（task `464`: 223 回, `771`: 85 回, `501`: 62 回）の 3 タスクだけで全 `act` の `58.5%`（`370/633`）を占める一方、読取専用 `drilldown` は全体で `10 回` しか使われていない。
- **対象ファイルと変更方針**:
  - `skills/webhand/SKILL.md` **L40**（`drilldown`）および `P2-1` で整理する参照索引を活用し、読取系は `drilldown` へ誘導し、更新系（task `464`/`771`/`501` 等）は `drilldown` で対象行 URL を一括特定してから Jev で処理する 1〜2 行の簡潔な計画ルールを整備する。
- **期待効果とリスク / 依存関係**:
  - 効果: 該当タスクで `-10〜25 回/sess`（全体平均 `-0.6〜1.0 回/sess`、`-40,000〜-70,000 tok`）。
  - リスク: 汎用スキル肥大化（`P2-1` の削減方針とトレードオフになるため 1〜2 行ルールに留め、詳細は `references/advanced-options.md` 側へ置く）。`P2-1` 完了後が望ましい。
- **検証手順**:
  1. `npm run check`・`flock /tmp/webhand-npm-test.lock npm run test:unit` を通過させる。
  2. ユーザー許可後、task `464, 771, 501` 等を含むベンチマークで `drilldown` 利用率・`act` 回数・`webarena_verified_score` を A/B 比較。
- **作業記録欄**:
  ```markdown
  - branch: perf/p3-3-drilldown-guidance
  - commit: a173062（旧 bec3f80 を fix/drilldown-reverse-radio-order 70c370f 上へリベース）
  - 検証結果: npm run check PASS (277 files) / npm run test:unit PASS (25 files, 347 tests; golden 差分なし) / 初回 10タスク WebArena A/B (0,11,62,112,119,213,243 + serial 464,501,771, main fe18b42 vs p3-3 18e4c7e): score 9/10 -> 7/10（#62 budget・#119 逆順ラジオバグ） / 再検証 6タスク WebArena A/B (`ab-p3-3-reverify-20261201`, 112,119,213,243 + serial 464,771, agy gemini-4-hydrogen-medium, --full, コンテナ再起動 + 逆順ラジオ修正 70c370f 両系適用 vs p3-3 d88d8a7): 6/6 run_end 到達、webarena_verified_score **5/6 -> 6/6 (100.0%)**（#119 両系 1回目 PASS、#771 0->1 改善）
  - 実測トークン変化（再検証 6タスク `ab-p3-3-reverify-20261201`）: 6タスク合計 Host total 1,969,704 -> 1,422,929 (-27.8%) / input 305,057 -> 264,351 (-13.3%) / cache_read 1,636,751 -> 1,136,348 (-30.6%) / output 27,896 -> 22,230 (-20.3%) / 入力換算 468,732 -> 377,986 (-19.4%) / Host USD $0.9123 -> $0.7337 (-19.6%) / Jev calls 205 -> 142 (-30.7%), input 2,261,315 -> 1,150,198 (-49.1%), Jev USD $0.0950 -> $0.0483 (-49.1%) / **合算 USD $1.0073 -> $0.7820 (-22.4%)** / handoffs 41 -> 28 (-31.7%) / **act 9 -> 3 (-66.7%)** / drilldown 3 -> 5 (+66.7%) / duration 787.3s -> 583.6s (-25.9%)。内訳: RETRIEVE 4件 score 4/4->4/4, 合算 USD $0.5339->$0.4420 (-17.2%) / MUTATE 2件 (`464,771`) score 1/2->2/2, act 5->1 (-80.0%), 合算 USD $0.4734->$0.3400 (-28.2%)。（初回 10タスク `ab-p3-3-20261201`: Host total -13.7%, Jev -16.4%, 合算 USD $1.6693->$1.5339 (-8.1%), act 23->10 (-56.5%)）
  - メモ: `runs/webarena/ab-p3-3-reverify-20261201/{baseline,p3-3}`。初回 #119 失敗は Magento Admin レビュー詳細の `<input type="radio">` 降順 DOM (`Rating_5..Rating_1`) による `drilldown.ts` の位置誤判定が原因と判明し、別ブランチ `fix/drilldown-reverse-radio-order` (`70c370f`) で修正。同修正を両系に入れた純粋 1 変数比較では、#119 は両系とも 1 試行で正答し、P3-3 は 6/6 全勝かつ合算 USD -22.4%・act -66.7%・所要時間 -25.9% を達成した。
  ```

---

### `HOLD-1`: 【要方針確認・保留】`research/batch.ts` での静的プロンプト化＋スキル一覧/ツール削減
- **ステータス**: `HOLD`（着手に先立ち `pm` → `main` → ユーザーの方針確認が必須）
- **区分**: 研究限定
- **根拠**: worker-research-1 調査 2[A][B]・調査 3 対策 4。`skill_listing`（`2,440ch` / `~650 tok`）＋ `Skill` ツール（`1,832ch` / `~460 tok`）＋ 毎セッション新規キャッシュ作成（`cc`）される `webarena-research` と Turn 1 `Read(skills/webhand/SKILL.md)` を、`--append-system-prompt-file` で静的システムプロンプトへ移せばバッチ内セッション間で `cache_read`（`0.1x`）共有できる。
- **対象ファイルと変更方針（確認後に着手）**:
  - **4a**: `research/batch.ts` **L277** の `--tools` から `Skill` を除外（`-460 tok`）、**L203** の `skillOverrides` で `plugin-authoring` 等を無効化。
  - **4b**: `research/batch.ts` **L262-279**（`claudeAdapter.buildCommand`）に `--disable-slash-commands` ＋ `--append-system-prompt-file` を追加し、`webarena-research` コア＋`SKILL.md` コアを system prompt 側へ載せ Turn 1 の `Read(SKILL.md)` ラウンドトリップを廃止する。
  - ※ `AskUserQuestion`（`5,225ch` / `~1,306 tok`）は `research/auto-answer.ts`（`research/batch.ts` **L36, L205-206**）の安全網として機能しているため原則維持推奨。
- **保留理由（`AGENTS.md` 規則との衝突確認）**:
  - `AGENTS.md` の **「計画側は作業中のコーディングエージェントがスキル経由で担う」「一般ユーザーと同じ使い方（スキル経由）」** という実験規則と 4b が衝突しうる。研究バッチ専用の計測条件として許容するか、4a のみ許可するか、事前判断が必要。
- **期待効果とリスク / 依存関係**:
  - 効果: 4a+4b 併用で入力換算 `-11,000〜-15,000 tok`、合計 `-28,000〜-40,000 tok`（Turn 1 削減含む）。
  - リスク: 製品利用時（スキル経由）と条件が乖離するため、製品側改善のベンチマーク指標として使えなくなる恐れ。
- **検証手順**:
  - pm / ユーザー承認後にのみ仕様を確定し、`npm run check`・`unit`・A/B バッチ計測を実施。
- **作業記録欄**:
  ```markdown
  - branch:
  - commit:
  - 検証結果:
  - 実測トークン変化:
  - メモ: 保留中（AGENTS.md「スキル経由」規則との整合についてユーザー確認待ち）
  ```
