# webhand CLI コマンド・オプション利用状況調査（整理用）

> **目的**: マーケットプレイス配布スキル（`skills/`）および本リポジトリ内の検証・研究スキル（`.agents/skills/`）から実際に呼び出されている `webhand` コマンド／サブコマンド／オプションを棚卸しし、未利用・整理対象の候補を明確化するための調査レポート。
>
> **調査日**: 2026-12-01  
> **対象バージョン基準**: [`src/commands/index.ts`](../src/commands/index.ts) の現行定義

---

## 1. 調査対象と前提

### 1.1 CLI 定義元（全 21 公開コマンド + 2 hidden エイリアス）

- コマンド登録: [`src/commands/index.ts`](../src/commands/index.ts)
- グローバルオプション（[`src/args.ts`](../src/args.ts)）: `--version` / `--help`
- 公開コマンド数: **21**（位置引数／サブコマンド付きコマンド含む）
- hidden エイリアス数: **2**（`learn` → `record`、`knowledge` → `memory`）
- 公開コマンド 21 個が持つオプション定義数: **延べ 163 個**（公開 162 + hidden 1: `record --headless`、ユニーク名 **73 種**）

### 1.2 呼び出し元スキル・補助コード

1. **マーケットプレイス配布スキル（[`skills/`](../skills/) 配下: 6 スキル + 3 リファレンス）**
   - [`skills/webhand/SKILL.md`](../skills/webhand/SKILL.md)
   - [`skills/webhand/references/advanced-options.md`](../skills/webhand/references/advanced-options.md)
   - [`skills/webhand/references/batch-and-runbooks.md`](../skills/webhand/references/batch-and-runbooks.md)
   - [`skills/webhand/references/session-auth.md`](../skills/webhand/references/session-auth.md)
   - [`skills/webhand-extract/SKILL.md`](../skills/webhand-extract/SKILL.md)
   - [`skills/webhand-explore/SKILL.md`](../skills/webhand-explore/SKILL.md)
   - [`skills/webhand-verify/SKILL.md`](../skills/webhand-verify/SKILL.md)
   - [`skills/webhand-regress/SKILL.md`](../skills/webhand-regress/SKILL.md)
   - [`skills/webhand-teach/SKILL.md`](../skills/webhand-teach/SKILL.md)
2. **本リポジトリ内の検証・研究スキル（[`.agents/skills/`](../.agents/skills/) 配下: 7 スキル + 1 リファレンス）**
   - `webhand-plain-research` / `webhand-extract-research` / `webhand-explore-research` / `webhand-verify-research` / `webhand-regress-research`（対応する `skills/webhand-*` をそのまま参照し、`node research/webhand.ts` 経由で実行）
   - [`webhand-research`](../.agents/skills/webhand-research/SKILL.md)（`skills/webhand` 参照 + `research/webhand.ts` の `--task` / `tasks` を使用）
   - [`webhand-webarena-research`](../.agents/skills/webhand-webarena-research/SKILL.md) + [`references/batch-ops.md`](../.agents/skills/webhand-webarena-research/references/batch-ops.md)（`skills/webhand` 参照 + `research/webarena.ts` を使用）
3. **補助スクリプト・フック**
   - [`hooks/ask-allow-control.mjs`](../hooks/ask-allow-control.mjs): `--allow-control` 検出フック
   - [`research/webhand.ts`](../research/webhand.ts): `tasks` サブコマンドと `start --task` のラッパー
   - [`research/webarena/commands.ts`](../research/webarena/commands.ts): `start` 時に `--har` を自動付与、`finish --status abandoned` を案内等

> **注記**: 本調査では「スキル本文に明記されているか（直接呼ばれるか）」「スキルが呼ぶラッパー経由やマルチセッション基盤（`--id`）等として暗黙に利用されるか」「スキル・ラッパーのどちらからも一切呼ばれないか」を区別しています。

---

## 2. サマリー（集計結果）

### 2.1 コマンド単位

| 区分 | 件数 | 該当コマンド |
| --- | ---: | --- |
| スキルから直接呼ばれる（公開） | **18** | `catalog`, `start`, `run`, `answer`, `replan`, `act`, `observe`, `check`, `extract`, `drilldown`, `query`, `findings`, `check-last`, `finish`, `record`, `auth`, `batch`, `profile` |
| スキルから一切呼ばれない（公開） | **3** | `doctor`, `memory`, `runs` |
| hidden エイリアス（未利用） | **2** | `learn`（`record` の別名）, `knowledge`（`memory` の別名） |
| **合計** | **23** | 公開 21 + hidden エイリアス 2 |

> グローバルフラグは `--version` のみスキル（全6スキル冒頭の `webhand --version`）から利用。`--help` は未利用。

### 2.2 サブコマンド／位置引数単位（選択肢があるコマンド）

| コマンド | 定義されている選択肢 | スキル利用あり | スキル未利用 |
| --- | --- | --- | --- |
| `extract <kind>` | `table`, `list`, `link`, `fields`, `text` | 全 5 種 | なし |
| `finish --status` | `done`, `blocked`, `budget`, `error`, `abandoned` | `done`, `blocked`, `budget`, `error` | **`abandoned`**（`research/webarena/commands.ts` の中断案内メッセージでのみ言及） |
| `auth <action>` | `list`, `save`, `delete` | `list`, `save` | **`delete`** |
| `batch <action>` | `init`, `status`, `list`, `skip`, `clear` | `init`, `status` | **`list`**, **`skip`**, **`clear`** |
| `memory <action>` | `list`, `show`, `clear` | なし | **`list`**, **`show`**, **`clear`**（コマンド自体未使用） |
| `runs <action>` | `list`, `prune` | なし | **`list`**, **`prune`**（コマンド自体未使用） |
| `profile <action>` | `list`, `login`, `delete` | `login` | **`list`**（`catalog` が代替）, **`delete`** |

### 2.3 オプション延べ数（公開 21 コマンドの計 163 個）

| 区分 | 件数 | 内訳・備考 |
| --- | ---: | --- |
| **スキル本文に明記あり** | **98** | 当該コマンドのオプションとしてスキル／references 内に明記 |
| **暗黙／ラッパー／拡張用途で保持推奨** | **15** | `start --har`（webarena ラッパー自動付与）、`start --engine` / `query --engine`（`WEBHAND_ENGINE` 等）、セッション共通 `--id` の一部未記載コマンド（`answer`, `check`, `extract`, `drilldown`, `findings`, `auth`）、途中追加用 `--file`（`run`, `answer`, `replan`, `act`）、`record --chrome`, `profile --chrome` |
| **スキル・ラッパーとも完全未利用** | **50** | `query`（28 個）、`start`（4 個）、`batch`（4 個）、`catalog`（3 個）、`doctor`（2 個）、`drilldown`（2 個）、`record`（2 個、うち 1 個 hidden）、`runs`（2 個）、`observe`（1 個）、`check`（1 個：`--allow-draft` は regress で禁止言及のみ）、`profile`（1 個） |
| **合計** | **163** | 公開 21 コマンドのオプション定義総数 |

### 2.4 特に肥大化している箇所のハイライト

1. **`query`（37 オプション中 29 個がスキル未記載：完全未利用 28 + 実験用 `--engine` 1）**:
   [`skills/webhand/references/advanced-options.md`](../skills/webhand/references/advanced-options.md) で紹介されているのはわずか **8 個**（`--goal`, `--url`, `--step`, `--value`, `--expect`, `--answer-for`, `--extract-kind`, `--drilldown-match`）。残りの大半は `start` / `extract` / `drilldown` のオプションを丸ごと転送したもので、スキルからは使われていません。
2. **`start`（36 オプション中 4 個が完全未利用 + 2 個がラッパー／実験用）**:
   `--row`、`--max-attempts`、`--max-actions`、`--max-decisions` が完全未利用です（`--har` は `research/webarena/commands.ts` 専用、`--engine` は実験・env 上書き用）。
3. **`batch`（5 サブコマンド中 3 個、6 オプション中 4 個がスキル未利用）**:
   スキル（[`batch-and-runbooks.md`](../skills/webhand/references/batch-and-runbooks.md)）が使うのは `batch init --runbook ... --input ...` と `batch status ID` のみ。`list` / `skip` / `clear` と `--allow-draft` / `--row` / `--reason` / `--json` は未使用です。

---

## 3. 整理候補の分類（意思決定用）

### カテゴリ A: 削除・非公開化・整理の最有力候補（スキル未利用・代替あり・過剰露出）

| 対象 | 現状の定義 | 未利用の理由・代替手段・整理方針案 |
| --- | --- | --- |
| `learn`（hidden alias） | `record` の後方互換エイリアス | **削除済み**（`src/commands/record.ts` / `index.ts` / `types.ts` から除去）。 |
| `knowledge`（hidden alias） | `memory` の後方互換エイリアス | **削除済み**（`src/commands/memory.ts` / `index.ts` / `types.ts` から除去）。 |
| `query` の未利用・過剰オプション（22 個削除） | `start` / `extract` / `drilldown` の転送オプション + `--no-recover`, `--auto-close`, `--chrome`, `--engine` | **22 個削除済み（37 → 15）**。コア 8 個 + drilldown 連携 4 個（`--drilldown-link-text`, `--fields`, `--max-items`, `--more`）+ セッション/認証 3 個（`--id`, `--session`, `--auth`）のみ維持し、残り 22 個を `src/commands/query.ts` から除去。 |
| `start --row` | `--batch` 時の行番号指定 | **削除済み（`--batch ID[:N]` へ統合）**。`src/commands/start.ts` から `--row` を除去し、`--batch ID:N` で行指定できるよう統合。 |
| `start --max-attempts`, `--max-actions`, `--max-decisions` | 試行・操作・判断回数上限 | すべてのスキルがデフォルト（`3 / 30 / 60`）固定で運用。外部露出不要であれば内部定数または env 化候補。 |
| `catalog --min-score` | `--match` の警告しきい値（既定 `0.2`） | **維持（決定）**: `--match` 時のしきい値調整用として残す。 |
| `catalog --all`, `--chrome` | 全詳細表示 / Chrome 検出 | **削除済み**（`src/commands/catalog.ts` から除去。`--chrome` は `WEBHAND_CHROME` 既定／`start`/`doctor`/`profile` 側で解決）。 |
| `observe --regions` | リージョン一覧のみ表示 | **維持（決定）**: 画面外要素を出さずに（省トークンで）`REGIONS` キー一覧だけ確認する用途として残す。 |
| `drilldown --format`, `--out` | 出力形式（既定 `json`）・ファイル保存 | `advanced-options.md` では無指定（標準出力 JSON）のみ。`extract` のみ `--format`/`--out` を使用。 |
| `batch list`, `skip`, `clear` / `--allow-draft`, `--row`, `--reason`, `--json` | バッチ管理サブコマンド群と付随オプション | **`batch --row` は削除済み（`batch skip ID:N` へ統一）**。`batch list/skip/clear`、`--reason`、`--allow-draft`、`--json` は維持。 |
| `profile list`, `profile --max-minutes` | プロファイル一覧 / ログイン待機分 | **維持（決定）**: プロファイル管理および待機時間調整用として残す。 |
| `record --max-minutes`, `record --headless` (hidden) | 録画待機分 / テスト用 headless | `--max-minutes` は既定 30 分固定。`--headless` はテスト専用フラグ。 |
| `check --allow-draft` | draft チェックの試行許可 | `webhand-regress` では使用禁止を明記、`webhand-verify` でも未使用。 |

### カテゴリ B: 人間向け保守・手動 CLI 用途として残すか要判断

スキルからは一切呼ばれないものの、**ユーザー（人間）がターミナルで直接叩くメンテナンス用途**として意図的に作られた可能性があるコマンド・オプション群です。「スキル経由専用 CLI」と割り切るなら削除・別ツール化、「人間も CLI を触る」なら維持対象になります。

| 対象 | 用途 | 備考 |
| --- | --- | --- |
| `doctor`（`--chrome`, `--json`） | Node / Chrome / `TYPESAFE_API_KEY` / ワークスペース診断 | `webhand --version` と異なりスキルからは未呼出。トラブルシュート用。 |
| `memory`（`list`, `show`, `clear`） | サイト記憶（`memory`）の閲覧・削除 | スキルから自動参照はされるが管理コマンドは未呼出。 |
| `runs`（`list`, `prune`, `--older-than`, `--yes`） | 古い実行ログの一覧・削除 | 保守用コマンド。スキルからは未呼出。 |
| `auth delete` / `profile delete` | 保存済みログイン／プロファイルの削除 | `auth list`/`save`、`profile login` のみスキル利用。 |
| `finish --status abandoned` | 中断セッションの強制終了 | スキルは `done\|blocked\|budget\|error` のみ使用。エラーメッセージ内で案内。 |

### カテゴリ C: スキル本文に未明記だが実利用・構造上必要なもの（保持推奨）

| 対象 | 根拠・利用箇所 |
| --- | --- |
| `start --har` | [`research/webarena/commands.ts`](../research/webarena/commands.ts#L352) が `/webhand-webarena-research` 実行時に `network.har` 出力パスとして自動注入。 |
| `start --engine` / `query --engine` | 環境変数 `WEBHAND_ENGINE`（`auto\|chrome\|headless-shell\|lightpanda\|obscura\|browser-run\|kitesurf`）の CLI オーバーライド・エンジン比較実験用。 |
| セッションコマンドの `--id`（`answer`, `check`, `extract`, `drilldown`, `findings`, `auth`） | [`skills/webhand/SKILL.md`](../skills/webhand/SKILL.md#L10) は複数セッション同時実行を前提としており、`run`/`replan`/`act`/`observe`/`finish` には `--id` を明記。残りのセッションコマンドでも並列実行時に必須のため統一保持が妥当（スキル側の記載漏れ）。 |
| `run --file`, `answer --file`, `replan --file`, `act --file` | `start --file` と同じ仕組みで、実行途中（`NEEDS_VALUE` / `ESCALATE` / `replan` / `act`）にアップロードファイルを渡すために必要。 |
| `record --chrome`, `profile --chrome` | WSL 環境で Windows Chrome を使う場合に `start --chrome` と同様に必要（`session-auth.md` では `start` 側の `--chrome auto` のみ記載）。 |

---

## 4. コマンド別 詳細一覧表（全 21 公開コマンド + 2 hidden エイリアス）

記号の意味:
- **スキル明記**: `skills/` または `.agents/skills/` にオプション名／引数名が明記されている
- **暗黙・ラッパー**: ラッパー（`research/*.ts`）やマルチセッション共通機構（`--id` 等）として実質利用
- **未利用**: スキル・ラッパーのどちらにも登場しない

### 4.1 `catalog`
- **説明**: 既知のサービス・runbook・保存済みプロファイル一覧表示
- **呼び出し元スキル**: `webhand`, `webhand-extract`, `webhand-verify`, `webhand-regress`, `webhand-teach`, `batch-and-runbooks.md`
- **位置引数**: なし

| オプション | 型・既定値 | 区分 | 呼び出し元・備考 |
| --- | --- | --- | --- |
| `--service` | `string` | スキル明記 | `webhand`, `batch-and-runbooks.md` |
| `--runbook` | `string` | スキル明記 | `webhand`, `batch-and-runbooks.md` |
| `--match` | `string` | スキル明記 | `batch-and-runbooks.md` |
| `--top` | `int` (def: `5`) | スキル明記 | `batch-and-runbooks.md` |
| `--chrome` | `string` (`auto\|linux\|windows`, def: `auto`) | **未利用** | `catalog` での指定箇所なし |
| `--all` | `boolean` | **未利用** | `--service`/`--runbook` で個別参照するため未使用 |
| `--min-score` | `float` (def: `0.2`) | **未利用** | 規定値固定 |

---

### 4.2 `doctor`
- **説明**: Node.js / Chrome / `TYPESAFE_API_KEY` / ローカル環境チェック
- **呼び出し元スキル**: **なし（コマンド自体が未利用）**
- **位置引数**: なし

| オプション | 型・既定値 | 区分 | 呼び出し元・備考 |
| --- | --- | --- | --- |
| `--chrome` | `string` (`auto\|linux\|windows`, def: `auto`) | **未利用** | コマンド未使用 |
| `--json` | `boolean` (def: `false`) | **未利用** | コマンド未使用 |

---

### 4.3 `start`
- **説明**: 計画の記録と開始ページのオープン（`--run` 指定時は即実行）
- **呼び出し元スキル**: `webhand`, `webhand-extract`, `webhand-explore`, `webhand-verify`, `webhand-regress`, `webhand-teach`, `webhand-research`, `webhand-webarena-research`
- **位置引数**: なし
- **ラッパー専用追加オプション**: `research/webhand.ts` が `--task`、`research/webarena.ts` が `--task-id`, `--out-dir`, `--dataset`, `--config` を独自に受け取る（本体 CLI には存在しない）。

| オプション | 型・既定値 | 区分 | 呼び出し元・備考 |
| --- | --- | --- | --- |
| `--id` | `string` (def: `default`) | スキル明記 | `webhand` |
| `--goal` | `string` | スキル明記 | `webhand`, `webhand-extract`, `webhand-explore`, `webhand-verify`, `webhand-regress`（`research` 時はタスクから自動注入） |
| `--url` | `string` | スキル明記 | 同上 |
| `--step` | `string[]` | スキル明記 | `webhand` 等（複数回指定可） |
| `--value` | `string[]` | スキル明記 | `webhand` 等 |
| `--file` | `string[]` | スキル明記 | `advanced-options.md`, `webhand-explore` |
| `--download-dir` | `string` | スキル明記 | `advanced-options.md` |
| `--har` | `string` | 暗黙・ラッパー | `research/webarena/commands.ts` が自動注入 |
| `--read-only` | `boolean` | スキル明記 | `webhand-extract` |
| `--allow-control` | `string[]` | スキル明記 | `webhand-extract`（`hooks/ask-allow-control.mjs` も監視） |
| `--explore` | `boolean` | スキル明記 | `webhand-explore` |
| `--allow-domain` | `string[]` | スキル明記 | `webhand-explore` |
| `--max-total-actions` | `int` | スキル明記 | `webhand-explore` |
| `--service` | `string` | スキル明記 | `webhand`, `webhand-extract`, `webhand-verify`, `webhand-regress`, `batch-and-runbooks.md` |
| `--runbook` | `string` | スキル明記 | `webhand`, `webhand-teach` |
| `--batch` | `string` | スキル明記 | `batch-and-runbooks.md` |
| `--row` | `int` | **未利用** | `batch-and-runbooks.md` は `--batch ID` のみ使用 |
| `--param` | `string[]` | スキル明記 | `webhand`, `webhand-teach` |
| `--allow-draft` | `boolean` | スキル明記 | `webhand`, `webhand-teach` |
| `--focus` | `string[]` | スキル明記 | `advanced-options.md` |
| `--skip` | `string[]` | スキル明記 | `advanced-options.md` |
| `--read` | `string[]` (`outline\|text\|table\|list\|link\|control\|media\|none`) | スキル明記 | `webhand`, `webhand-verify` |
| `--compare` | `string` | スキル明記 | `advanced-options.md` |
| `--collect` | `string` | スキル明記 | `webhand`, `webhand-extract`, `advanced-options.md` |
| `--more` | `string` | スキル明記 | `webhand-extract`, `advanced-options.md` |
| `--expect` | `string[]` | スキル明記 | `advanced-options.md` |
| `--recover` | `boolean` | スキル明記 | `advanced-options.md` |
| `--session` | `string` (def: `new`) | スキル明記 | `webhand`, `webhand-extract`, `webhand-verify`, `webhand-regress`, `webhand-teach` |
| `--auth` | `string` | スキル明記 | `session-auth.md`, `webhand-explore`, `webhand-extract`, `webhand-verify` |
| `--chrome` | `string` (`auto\|linux\|windows`, def: `auto`) | スキル明記 | `session-auth.md` (`--chrome auto`), `webhand-explore` (`--chrome linux`) |
| `--engine` | `string` (`auto\|chrome\|headless-shell\|lightpanda\|obscura\|browser-run\|kitesurf`, def: `auto`) | 暗黙・ラッパー | スキル未明記（`WEBHAND_ENGINE` またはエンジン実験用） |
| `--headed` | `boolean` | スキル明記 | `webhand`, `webhand-verify`, `webhand-teach` |
| `--run` | `boolean` | スキル明記 | `webhand`, `webhand-webarena-research` |
| `--max-attempts` | `int` (def: `3`) | **未利用** | 全スキル既定値 3 を前提に記述 |
| `--max-actions` | `int` (def: `30`) | **未利用** | 全スキル既定値固定 |
| `--max-decisions` | `int` (def: `60`) | **未利用** | 全スキル既定値固定 |

---

### 4.4 `run`
- **説明**: セッションを Jev に渡して実行する
- **呼び出し元スキル**: `webhand` ほか実行系スキル全般
- **位置引数**: なし

| オプション | 型・既定値 | 区分 | 呼び出し元・備考 |
| --- | --- | --- | --- |
| `--id` | `string` (def: `default`) | スキル明記 | `webhand` |
| `--value` | `string[]` | スキル明記 | `webhand`, `advanced-options.md` |
| `--file` | `string[]` | 暗黙・保持推奨 | `NEEDS_VALUE` / 途中ファイル追加用だがスキル未明記 |
| `--human-done` | `boolean` | スキル明記 | `webhand` |

---

### 4.5 `answer`
- **説明**: `ESCALATE` / `STUCK` 等に対して同一試行のまま指示を返して再開する
- **呼び出し元スキル**: `webhand`（他スキルも `webhand` 経由で再利用）
- **位置引数**: なし

| オプション | 型・既定値 | 区分 | 呼び出し元・備考 |
| --- | --- | --- | --- |
| `--id` | `string` (def: `default`) | 暗黙・保持推奨 | `webhand` 冒頭で共通ルールとして言及（`answer` 例では省略） |
| `--note` | `string` (**必須**) | スキル明記 | `webhand` |
| `--value` | `string[]` | スキル明記 | `webhand` |
| `--file` | `string[]` | 暗黙・保持推奨 | 途中ファイル追加用だがスキル未明記 |
| `--url` | `string` | スキル明記 | `webhand`, `webhand-webarena-research` |

---

### 4.6 `replan`
- **説明**: 試行が失敗・不足した際に理由と計画を更新し、次試行（または再実行）を行う
- **呼び出し元スキル**: `webhand`（他スキルも `webhand` 経由で再利用）
- **位置引数**: なし

| オプション | 型・既定値 | 区分 | 呼び出し元・備考 |
| --- | --- | --- | --- |
| `--id` | `string` (def: `default`) | スキル明記 | `webhand` |
| `--reason` | `string` (**必須**) | スキル明記 | `webhand` |
| `--step` | `string[]` | スキル明記 | `webhand` |
| `--value` | `string[]` | スキル明記 | `webhand` |
| `--file` | `string[]` | 暗黙・保持推奨 | 途中ファイル追加用だがスキル未明記 |
| `--service` | `string` | スキル明記 | `batch-and-runbooks.md` |
| `--restart` | `boolean` | スキル明記 | `webhand` |
| `--url` | `string` | スキル明記 | `webhand`, `webhand-webarena-research` |
| `--focus` | `string[]` | スキル明記 | `webhand`, `advanced-options.md` |
| `--skip` | `string[]` | スキル明記 | `webhand`, `advanced-options.md` |
| `--read` | `string[]` (`outline\|text\|table\|list\|link\|control\|media\|none`) | スキル明記 | `webhand`（`--read none` 含む） |
| `--compare` | `string` | スキル明記 | `advanced-options.md`（`--compare none` 含む） |
| `--collect` | `string` | スキル明記 | `webhand`, `advanced-options.md`（`--collect none` 含む） |
| `--more` | `string` | スキル明記 | `advanced-options.md`（`--more none` 含む） |
| `--expect` | `string[]` | スキル明記 | `advanced-options.md` |
| `--recover` | `boolean` | スキル明記 | `advanced-options.md` |
| `--allow-control` | `string[]` | スキル明記 | `webhand-extract` |
| `--run` | `boolean` | スキル明記 | `webhand` |

---

### 4.7 `act`
- **説明**: 単発操作をエージェントが直接実行する
- **呼び出し元スキル**: `webhand`, `webhand-verify`, `webhand-regress`, `webhand-explore`, `webhand-extract`
- **位置引数**: `operation`（必須: `CLICK`, `TYPE_TEXT`, `SELECT`, `SCROLL_DOWN`, `SCROLL_UP`, `WAIT`, `TAB_n` 等）、`target`（任意） — スキル明記

| オプション | 型・既定値 | 区分 | 呼び出し元・備考 |
| --- | --- | --- | --- |
| `--id` | `string` (def: `default`) | スキル明記 | `webhand` |
| `--text` | `string` | スキル明記 | `webhand`, `webhand-verify` |
| `--file` | `string` | 暗黙・保持推奨 | 単発アップロード用だがスキル未明記 |
| `--run` | `boolean` | スキル明記 | `webhand` |

---

### 4.8 `observe`
- **説明**: 現在ページの観測結果を再出力する
- **呼び出し元スキル**: `webhand`, `webhand-verify`, `webhand-regress`, `webhand-explore`, `webhand-extract`
- **位置引数**: なし

| オプション | 型・既定値 | 区分 | 呼び出し元・備考 |
| --- | --- | --- | --- |
| `--id` | `string` (def: `default`) | スキル明記 | `webhand` |
| `--all` | `boolean` | スキル明記 | `webhand` |
| `--regions` | `boolean` | **未利用** | スキルでの利用なし |
| `--read` | `string[]` (`outline\|text\|table\|list\|link\|control\|media\|none`) | スキル明記 | `webhand`, `webhand-verify` |

---

### 4.9 `check`
- **説明**: 期待値（`--expect` または保存済み `--saved`）と現在ページを決定的に照合する
- **呼び出し元スキル**: `webhand-verify`, `webhand-regress`
- **位置引数**: なし

| オプション | 型・既定値 | 区分 | 呼び出し元・備考 |
| --- | --- | --- | --- |
| `--id` | `string` (def: `default`) | 暗黙・保持推奨 | セッション指定用（スキル例では省略） |
| `--expect` | `string[]` | スキル明記 | `webhand-verify` |
| `--saved` | `string` | スキル明記 | `webhand-regress` |
| `--param` | `string[]` | スキル明記 | `webhand-regress` |
| `--allow-draft` | `boolean` | **未利用** | `webhand-regress` で使用禁止として言及されるのみ |
| `--production` | `boolean` | スキル明記 | `webhand-regress` |
| `--read` | `boolean` | スキル明記 | `webhand-verify`, `webhand-regress` |

---

### 4.10 `extract`
- **説明**: ページの DOM からテーブル／リスト／リンク／フィールド／テキストを改変なく構造化抽出する
- **呼び出し元スキル**: `webhand-extract`
- **位置引数**: `kind`（必須: `table`, `list`, `link`, `fields`, `text`） — 全 5 種ともスキル明記

| オプション | 型・既定値 | 区分 | 呼び出し元・備考 |
| --- | --- | --- | --- |
| `--id` | `string` (def: `default`) | 暗黙・保持推奨 | セッション指定用（スキル例では省略） |
| `--within` | `string` | スキル明記 | `webhand-extract` |
| `--columns` | `string` | スキル明記 | `webhand-extract` |
| `--table` | `int` | スキル明記 | `webhand-extract` |
| `--expect-count` | `int` | スキル明記 | `webhand-extract` |
| `--rows` | `string` (`raw\|data`, def: `raw`) | スキル明記 | `webhand-extract` |
| `--format` | `string` (`table\|json\|csv\|markdown`, def: `table`) | スキル明記 | `webhand-extract` |
| `--out` | `string` | スキル明記 | `webhand-extract` |

---

### 4.11 `drilldown`
- **説明**: 一覧行から詳細ページへ読み取り専用で辿り、項目を抽出する
- **呼び出し元スキル**: `webhand`（`references/advanced-options.md`）
- **位置引数**: なし

| オプション | 型・既定値 | 区分 | 呼び出し元・備考 |
| --- | --- | --- | --- |
| `--id` | `string` (def: `default`) | 暗黙・保持推奨 | セッション指定用（スキル例では省略） |
| `--match` | `string` | スキル明記 | `advanced-options.md` |
| `--link-text` | `string` | スキル明記 | `advanced-options.md` |
| `--fields` | `string` | スキル明記 | `advanced-options.md` |
| `--max-items` | `int` (def: `20`) | スキル明記 | `advanced-options.md` |
| `--more` | `string` | スキル明記 | `advanced-options.md` |
| `--format` | `string` (`json\|table\|markdown`, def: `json`) | **未利用** | スキルでは既定 `json` 前提で無指定 |
| `--out` | `string` | **未利用** | スキルでの利用なし |

---

### 4.12 `query`
- **説明**: 読み取り専用で開始→Jev実行→抽出/回答抽出→完了までをワンショットで行う
- **呼び出し元スキル**: `webhand`（`references/advanced-options.md`）
- **位置引数**: なし
- **備考**: **全コマンド中で最も未利用オプションが多い（37 個中 29 個がスキル未記載）**。

| オプション | 型・既定値 | 区分 | 呼び出し元・備考 |
| --- | --- | --- | --- |
| `--goal` | `string` | スキル明記 | `advanced-options.md` |
| `--url` | `string` | スキル明記 | `advanced-options.md` |
| `--step` | `string[]` | スキル明記 | `advanced-options.md` |
| `--value` | `string[]` | スキル明記 | `advanced-options.md` |
| `--expect` | `string[]` | スキル明記 | `advanced-options.md` |
| `--answer-for` | `string` | スキル明記 | `advanced-options.md` |
| `--extract-kind` | `string` (`table\|list\|link\|fields\|text`) | スキル明記 | `advanced-options.md` |
| `--drilldown-match` | `string` | スキル明記 | `advanced-options.md` |
| `--engine` | `string` (`auto\|chrome\|headless-shell\|lightpanda\|obscura\|browser-run\|kitesurf`, def: `auto`) | 暗黙・ラッパー | `WEBHAND_ENGINE` / 実験用 |
| `--id` | `string` (def: `default`) | **未利用** | 並列実行しないワンショット用途のため未使用 |
| `--allow-control` | `string[]` | **未利用** | `query` 経由では未使用 |
| `--service` | `string` | **未利用** | 同上 |
| `--runbook` | `string` | **未利用** | 同上 |
| `--param` | `string[]` | **未利用** | 同上 |
| `--allow-draft` | `boolean` | **未利用** | 同上 |
| `--focus` | `string[]` | **未利用** | 同上 |
| `--skip` | `string[]` | **未利用** | 同上 |
| `--read` | `string[]` (`outline\|text\|table\|list\|link\|control\|media\|none`) | **未利用** | 同上 |
| `--more` | `string` | **未利用** | 同上 |
| `--no-recover` | `boolean` | **未利用** | `query` 固有オプションだが未利用 |
| `--within` | `string` | **未利用** | `extract` 用オプションの転送 |
| `--columns` | `string` | **未利用** | 同上 |
| `--table` | `int` | **未利用** | 同上 |
| `--rows` | `string` (`raw\|data`, def: `raw`) | **未利用** | 同上 |
| `--drilldown-link-text` | `string` | **未利用** | `drilldown` 用オプションの転送 |
| `--fields` | `string` | **未利用** | 同上 |
| `--max-items` | `int` (def: `20`) | **未利用** | 同上 |
| `--format` | `string` (`table\|json\|csv\|markdown`, def: `json`) | **未利用** | 同上 |
| `--auto-close` | `boolean` | **未利用** | `query` 固有オプションだが未利用 |
| `--har` | `string` | **未利用** | `start` 用オプションの転送 |
| `--session` | `string` (def: `new`) | **未利用** | 同上 |
| `--auth` | `string` | **未利用** | 同上 |
| `--chrome` | `string` (`auto\|linux\|windows`, def: `auto`) | **未利用** | 同上 |
| `--headed` | `boolean` | **未利用** | 同上 |
| `--max-attempts` | `int` (def: `3`) | **未利用** | 同上 |
| `--max-actions` | `int` (def: `30`) | **未利用** | 同上 |
| `--max-decisions` | `int` (def: `60`) | **未利用** | 同上 |

---

### 4.13 `findings`
- **説明**: `--explore` セッションで記録された異常シグナル候補を表示する
- **呼び出し元スキル**: `webhand-explore`
- **位置引数**: なし

| オプション | 型・既定値 | 区分 | 呼び出し元・備考 |
| --- | --- | --- | --- |
| `--id` | `string` (def: `default`) | 暗黙・保持推奨 | セッション指定用（スキル例では省略） |

---

### 4.14 `check-last`
- **説明**: 保存済みチェックの前回結果とダイジェストを表示する
- **呼び出し元スキル**: `webhand-regress`
- **位置引数**: `name`（必須: `service/name`） — スキル明記
- **オプション**: なし

---

### 4.15 `finish`
- **説明**: セッションを終了し、ブラウザを閉じ、ログを確定する
- **呼び出し元スキル**: `webhand`, `webhand-extract`, `webhand-explore`, `webhand-verify`, `webhand-regress`, `batch-and-runbooks.md`, `webhand-research`, `webhand-webarena-research`
- **位置引数**: なし
- **ラッパー専用追加オプション**: `research/webarena.ts` が `--task-type`, `--wa-status`, `--retrieved-data`, `--error-details`, `--eval`, `--verbose` を独自に受け取る。

| オプション | 型・既定値 | 区分 | 呼び出し元・備考 |
| --- | --- | --- | --- |
| `--id` | `string` (def: `default`) | スキル明記 | `webhand` |
| `--status` | `string` (**必須**, `done\|blocked\|budget\|error\|abandoned`) | スキル明記（一部未利用） | `done\|blocked\|budget\|error` はスキル明記。**`abandoned`** はスキル未利用（`research/webarena/commands.ts` の案内文でのみ言及） |
| `--reason` | `string` | スキル明記 | `webhand` 等 |

---

### 4.16 `record`（および hidden エイリアス `learn`）
- **説明**: 人の操作を録画してサービス情報・手順書の元データを記録する
- **呼び出し元スキル**: `webhand-teach`（`learn` は完全未利用）
- **位置引数**: なし

| オプション | 型・既定値 | 区分 | 呼び出し元・備考 |
| --- | --- | --- | --- |
| `--name` | `string` (**必須**) | スキル明記 | `webhand-teach` |
| `--url` | `string` (**必須**) | スキル明記 | `webhand-teach` |
| `--scope` | `string` (`project\|user`, def: `project`) | スキル明記 | `webhand-teach` |
| `--session` | `string` (def: `new`) | スキル明記 | `webhand-teach` |
| `--chrome` | `string` (`auto\|linux\|windows`, def: `auto`) | 暗黙・保持推奨 | スキル未明記だが WSL Chrome 指定で必要 |
| `--max-minutes` | `float` (def: `30`) | **未利用** | 既定値固定 |
| `--headless` (hidden) | `boolean` | **未利用** | テスト用 hidden オプション |

---

### 4.17 `auth`
- **説明**: 保存済みログイン状態（storageState）の管理
- **呼び出し元スキル**: `webhand`（`references/session-auth.md`）
- **位置引数**:
  - `action`（必須: `list\|save\|delete`）: `list`, `save` はスキル明記 / **`delete` は未利用**
  - `name`（任意）: `save NAME` で利用

| オプション | 型・既定値 | 区分 | 呼び出し元・備考 |
| --- | --- | --- | --- |
| `--id` | `string` (def: `default`) | 暗黙・保持推奨 | `auth save` 時にセッション指定が可能だがスキル未明記 |

---

### 4.18 `batch`
- **説明**: CSV / JSON 行ごとに承認済み runbook を繰り返すバッチの管理
- **呼び出し元スキル**: `webhand`（`references/batch-and-runbooks.md`）
- **位置引数**:
  - `action`（必須: `init\|status\|list\|skip\|clear`）: `init`, `status` はスキル明記 / **`list`, `skip`, `clear` は未利用**
  - `name`（任意）: `status ID` で利用

| オプション | 型・既定値 | 区分 | 呼び出し元・備考 |
| --- | --- | --- | --- |
| `--runbook` | `string` | スキル明記 | `batch-and-runbooks.md` (`batch init`) |
| `--input` | `string` | スキル明記 | `batch-and-runbooks.md` (`batch init`) |
| `--allow-draft` | `boolean` | **未利用** | スキルでは「approved のみ」としている |
| `--row` | `int` | **未利用** | `batch skip` 用だが `skip` 自体が未利用 |
| `--reason` | `string` | **未利用** | `batch skip` 用（`finish --reason` は別コマンド） |
| `--json` | `boolean` (def: `false`) | **未利用** | スキルでの利用なし |

---

### 4.19 `memory`（および hidden エイリアス `knowledge`）
- **説明**: 過去の実行から自動蓄積したサイト記憶の一覧・表示・消去
- **呼び出し元スキル**: **なし（コマンド自体が未利用）**
- **位置引数**: `action`（必須: `list\|show\|clear`）、`name`（任意） — すべて未利用
- **オプション**: なし

---

### 4.20 `runs`
- **説明**: 過去の実行ログの一覧・削除
- **呼び出し元スキル**: **なし（コマンド自体が未利用）**
- **位置引数**: `action`（必須: `list\|prune`） — すべて未利用

| オプション | 型・既定値 | 区分 | 呼び出し元・備考 |
| --- | --- | --- | --- |
| `--older-than` | `int` | **未利用** | コマンド未使用 |
| `--yes` | `boolean` | **未利用** | コマンド未使用 |

---

### 4.21 `profile`
- **説明**: 永続保存プロファイル（`profile:NAME`）の管理
- **呼び出し元スキル**: `webhand`（`references/session-auth.md`）, `webhand-teach`
- **位置引数**:
  - `action`（必須: `list\|login\|delete`）: `login` はスキル明記 / **`list`, `delete` は未利用**（一覧は `catalog` で代替）
  - `name`（任意）: `login NAME` で利用

| オプション | 型・既定値 | 区分 | 呼び出し元・備考 |
| --- | --- | --- | --- |
| `--url` | `string` | スキル明記 | `session-auth.md`, `webhand-teach` |
| `--chrome` | `string` (`auto\|linux\|windows`, def: `auto`) | 暗黙・保持推奨 | WSL Chrome 指定用だがスキル未明記 |
| `--max-minutes` | `float` (def: `15`) | **未利用** | 既定値固定 |

---

## 5. 研究ラッパー専用コマンド・オプション（配布 CLI 本体外）

以下は配布用 `webhand` パッケージには含まれず、本リポジトリ内の研究スキル（`.agents/skills/`）のみが呼ぶラッパー側の拡張です。本体の整理対象とは切り分けて扱います。

- **[`research/webhand.ts`](../research/webhand.ts)**（`webhand-research` 等から呼出）
  - `tasks`: 利用可能なタスク名一覧を出力
  - `start --task NAME`: `tasks/NAME.ts` から `--goal` / `--url` を注入
- **[`research/webarena.ts`](../research/webarena.ts) / [`research/webarena/commands.ts`](../research/webarena/commands.ts)**（`webhand-webarena-research` から呼出）
  - 独自サブコマンド: `info`, `list`, `doctor`, `eval`, `report`, `html`
  - `start` 拡張オプション: `--task-id`, `--out-dir`, `--dataset`, `--config`（内部で本体 `start --goal --url --har` に変換）
  - `finish` 拡張オプション: `--task-type`, `--wa-status`, `--retrieved-data`, `--error-details`, `--eval`, `--verbose`

---

## 6. 参考: `src/` が参照する環境変数とスキル上の言及

`src/` 全体で読み込まれている主な環境変数のうち、スキル本文で言及されているのは **3 個のみ** です。

| 環境変数 | スキル言及 | 主な用途・参照元 |
| --- | --- | --- |
| `TYPESAFE_API_KEY` | あり（`webhand`） | Jev API キー（`doctor`, `start`, `policies/jev.ts`） |
| `WEBHAND_RECOVER` | あり（`advanced-options.md`） | `=1` で `--recover` 相当を既定有効化（`start.ts`） |
| `WEBHAND_SCREENSHOTS` | あり（`webhand-research`, `batch-ops.md`） | `=1` で各ステップのスクリーンショット保存（`agent/execute.ts`, `commands/shared.ts`） |
| `WEBHAND_ENGINE` | なし | `--engine` の既定値（`options.ts`） |
| `WEBHAND_CHROME` | なし | `--chrome` の既定値（`options.ts`） |
| `WEBHAND_HOME` | なし | `~/.webhand` の保存先上書き（`core/workspace.ts`） |
| `WEBHAND_LOG` | なし | ログ出力先パス上書き（`commands/shared.ts`） |
| `WEBHAND_MEMORY` / `WEBHAND_KNOWLEDGE` | なし | `=0` でサイト記憶保存を無効化（`storage/memory.ts`、`KNOWLEDGE` は旧名互換） |
| `WEBHAND_MEMORY_USE` / `WEBHAND_KNOWLEDGE_USE` | なし | `=0` でサイト記憶の参照を無効化（`storage/memory.ts`、`KNOWLEDGE` は旧名互換） |
| `WEBHAND_RUNS_KEEP_DAYS` | なし | `runs prune` の既定保持日数（`storage/runs.ts`） |
| `WEBHAND_STARTUP_MS` | なし | ブラウザ起動タイムアウト ms（`har/session.ts`, `storage/session.ts`） |
| `WEBHAND_SETTLE_QUIET_MS` | なし | ページ静止判定 ms（`browser/scripts/settle.ts`） |
| `WEBHAND_HEADLESS_SHELL` | なし | headless-shell バイナリパス（`engines/headless-shell.ts`） |
| `WEBHAND_OBSCURA_ALLOW_PRIVATE` | なし | `=1` で Obscura にプライベートネットワーク許可（`engines/obscura.ts`） |
| `TYPESAFE_MODEL` | なし | Jev モデル名の上書き（`policies/jev.ts`, `doctor.ts`） |
| `CLOUDFLARE_ACCOUNT_ID` / `CLOUDFLARE_API_TOKEN` | なし | `browser-run` / `kitesurf` エンジン用（`engines/cloudflare.ts`） |
