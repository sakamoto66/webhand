---
name: wiz-browser-refactor
description: wiz-browser を9観点（エンジン型のファイル分割、if、ネスト、循環参照、長いファイル、YAGNI、KISS、DRY、SOLID）で調査し、動作と golden を変えずにリファクタリングする手順とルール。リファクタリング、循環参照の解消、大きいファイルの分割、観点別の見直しを頼まれたときに使う。このリポジトリ専用で、配布物には含めない。
argument-hint: "[観点番号やディレクトリで範囲を絞る場合に指定]"
metadata:
  internal: true
---

# wiz-browser リファクタリング

引数がなければ `src/` 全体を9観点すべてで見る。`AGENTS.md` のルールが常に優先。

ユーザー側の `wiz-browser-team` スキルでチームを組むときは、その役割と連絡経路に従う（依頼は main → pm、実装は worker）。ユーザーがチームや worker を指示していなければ、1つのセッションで進める。

## 観点

1. `src/engines/` のように、エンジンや種別ごとにファイル分割できる機能
2. if が多い関数
3. インデントが深い関数
4. 循環参照しているファイル
5. 長いファイル（`*.ts` のみ。目安は300行以上）
6. YAGNI 違反
7. KISS 違反
8. DRY 違反
9. SOLID 違反

## 変えてよい範囲

確認せず進める:

- 内部構造の変更（分割、移動、重複の統合、循環の解消、ガード節化）
- 未使用コード、到達しない分岐、未使用オプションの削除
- 研究でしか使わないコードの `research/` への移設
- 構成が変わった分の `DEVELOPMENT.md` / `DEVELOPMENT.ja.md` の更新

今回の対象から除外し、一覧にして報告する（含めるならユーザーの承認が必要）:

- `tests/golden/**` の変更を伴う項目（`npm run test:golden:update` は実行しない）
- 利用者に見える動作や仕様の変更（終了コード、エラー文言、互換シムの削除を含む）
- `src/check/**` と `src/extract/**` の統合
- 上の「確認せず進める」に当てはまらない削除

動作が変わる可能性のある置き換え（暗黙の既定処理を例外にするなど）は、到達しないと判断しても、動作の変更として報告と PR 本文に書く。

## 壊してはいけないもの

- `tests/golden.test.ts` は出力と Jev への HTTP ボディを文字単位で比べる。空白、改行、キー順も変えない。
- ブラウザへの操作はリトライしない。`MutationUncertain` は即停止。`StalePage` の判定と、`finally` でのモデル呼び出し記録の順序を保つ。`Browser.act` を経由しない入力を作らない。
- `fn.toString()` でページに注入する関数は、外の変数や関数を参照させない。
- テストの Jev 誤呼出の遮断（`vitest.config.ts`、`tests/setup.ts`、`deps.policy`）の構造を変えない。
- 公開シンボルを移すときは、re-export を残すか、`tests/` と `research/` の import を追従する。
- 循環の解消はモジュールの評価順を変える。unit と browser の両方のテストで確認する。
- テストの変更は、移設の追従など必要な最小限にする。検証を緩めない。

## 手順

### 1. 調査（読み取り専用）

- 現在の HEAD で調べる。前回の調査結果や引継ぎ資料は参考にとどめる。
- 数値は測る（AST の解析、行数、import の循環の解析、`npx knip`）。
- 「未使用」「到達しない」は、削除の前に参照を検索して確認する（過去の調査で、使用中の関数を未使用と誤った例がある）。
- 調査を分けるときは、観点 1〜5 と 6〜9 の2名が目安。

### 2. 計画

- 項目ごとに「確認せず進める」か「除外」かを分ける。除外だけでは止まらず、残りを実装する。
- 実装は、ファイルの所有範囲が重ならない Track に分ける。標準の分け方:
  - A: 循環の解消、`engines/`、`mcp/`（子プロセス）、`ipc/`（CDP の中継）
  - B: 大きい関数やファイルの分割（`scans/`、`agent/`、`storage/`）
  - C: `commands/`、`browser/`
  - D: `policies/`
- 各 Track に、担当ファイルと触らないファイルを書く。
- 順序は A → B / C / D。ほかの Track の変更に依存するものは、その上に積む。利用上限があるので、同時の実装は2名ずつの2波を目安にする。

### 3. 実装

- 作業は `~/wiz-browser-wt/refactor-<track>` の worktree（branch `refactor/<track>`）で行い、`npm ci` する。main のチェックアウトでは行わない。
- commit はまとまりごとに分ける。`--no-verify` は使わない。
- `npm test` は同時に1つ: `flock ~/wiz-browser-wt/.npm-test.lock npm test`
- 分割の前後で出力が同じことを、可能な箇所は入力を並べて比較する。

### 4. 統合と検証

`refactor/integration` にまとめ、最新の `main` の上に載せて、次を確認する。

- `npm run check`
- `npm run test:coverage`（4指標とも70%以上）
- `npm run build && npm run check:package`
- `src/` の import の循環の数
- `git diff main...HEAD -- tests/golden` が空
- `git diff --stat main...HEAD -- tests` の内容が説明できる

失敗が今回の変更が原因でないと言うときは、変更前の HEAD で同じコマンドを実行して示す。

### 5. 報告

- 成果: branch、HEAD、commit 数、循環と300行以上のファイル数の前後
- 自分で確認したこと、worker の報告だけのこと、未検証（実 Jev、実 Windows Chrome、実サイトなど）を分ける
- 動作の変更、除外した項目、不安定だったテスト
- 判断待ち（push と PR）

## 許可

- このスキルが許すのはローカル commit まで。push、PR、マージ、実 Jev などの有料 API、worker や worktree の片付けは、そのつどユーザーの許可を取る。
- PR は1本にまとめる（commit は Track ごとに分ける）。本文には、動作の変更、確認したこと、未検証、既知の失敗、対象外を書く。
- PR 本文はファイルに書き出してから、push と PR 作成に進む。
- worker の push や PR が権限の判定で拒否されたら、迂回も代行もしない。本文ファイルと実行する1行コマンドを添えて、ユーザーに頼む。

## 中断するとき

利用上限などで止めるときは、`docs/refactor-handoff.md` に、依頼の原文、許可と禁止、進捗、調査結果の要点、Track の担当範囲、次の手順を書く。このファイルは PR に含めない。
