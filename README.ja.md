<div align="center">
  <img src="docs/media/icon.png" alt="webhand icon" width="132" />
  <h1>webhand</h1>
  <p><strong>Claude in Chrome の使いやすさ × Jev（DOM + Vision）による省トークンブラウザ MCP サーバー＆CLI</strong></p>
  <p>
    <a href="README.md">English</a> | 日本語
  </p>
  <p>
    <a href="https://www.npmjs.com/package/webhand"><img src="https://img.shields.io/npm/v/webhand.svg" alt="npm version" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT License" /></a>
    <img src="https://img.shields.io/badge/node-%3E%3D22-brightgreen.svg" alt="Node.js >= 22" />
  </p>
</div>

**webhand v2** は、コーディングエージェント（**Claude Code**・**Antigravity**・**OpenAI Codex CLI** ほか MCP クライアント）から分離 Chrome ブラウザを操作するための **7 つのコンパクトな MCP ツール**（および 1 対 1 の **9 コマンド CLI**）を提供します。

1 クリックごとに高価なホスト LLM がスクリーンショットや巨大な A11y ツリーを読んで往復したり、巨大なスキル文書を読み込んだりする代わりに、**複数ステップの操作と視覚認識を Jev（TypeSafe System One + Vision `box`/`noul`）へ委譲**し、ホスト LLM は目的・入力値・最終判断だけに集中することでトークン消費を大幅に抑えます。

> [!NOTE]
> **外部送信されるデータ:** webhand が操作するページのテキスト・要素情報、および視覚フォールバック／視覚質問／視覚検証時の viewport JPEG 画像は **Jev（TypeSafe API）** に送信されます（`profile` や `auth` でログイン済みのページも含みます）。

---

## webhand v2 の特徴

- **Claude in Chrome の操作感 × 圧倒的な省トークン**: 巨大な 6 スキルや 21 コマンドを廃止し、型安全な **7 つの MCP ツール** と ~250 トークンの最小 `instructions` に集約。単純なタスクは `browser_do(..., close: true)` の **1 ターン** で完結します。
- **ハイブリッド DOM + Jev Vision（`box` / `noul`）**: 通常操作は軽量 DOM で高速・低コストに実行し、DOM で見えない要素（Canvas・アイコンボタン・ラベルなし入力欄）や視覚検証（`visual:` / `mode: "visual"` / `visual_target`）だけ Jev の画像認識を使用。**ホスト LLM へ画像は送信しないため画像トークンは 0** です。
- **2 層の過去経験（ホストトークン 0 で自動活用）**:
  1. **Site Memory v2**（`~/.webhand/memory/<host>.json`）: 成功遷移・非 PII レッスン・視覚ランドマークを自動学習し、Jev にだけ自動注入。
  2. **Playbooks**（プロジェクト共有 `.webhand/playbooks/<id>.toml` / 個人用 `~/.webhand/playbooks/`）: Claude in Chrome の `shortcuts` 風の軽量手順書。ドメイン・目的から自動マッチし、組み込み `checks` で回帰差分（`NEW FAIL` / `RECOVERED`）も追跡。
- **コードで担保する安全性**: 既定は使い捨て分離プロファイル。`draft` Playbook は承認まで通常実行拒否、`mode: "read_only"`・`allow_domains`・鮮度確認・`uncertain` リトライ禁止・人手ログイン（`needs_human`）をランタイムで強制します。

---

## 7 つの MCP ツール（と対応 CLI）

| MCP ツール | CLI コマンド | 用途 |
| --- | --- | --- |
| `browser_do` | `webhand do` | Jev による目的単位の自律実行（セッション自動起動・Playbook/記憶自動適用・DOM+Vision フォールバック・`close: true` ワンショット対応）。 |
| `browser_read` | `webhand read` | `summary`、キーワード絞込 `elements`（`query`）、決定的 DOM 抽出 `extract`、`drilldown`、Jev `visual` Q&A。 |
| `browser_act` | `webhand act` | 単発の DOM または `visual_target` 操作（`navigate` / `click` / `fill` / `select` / `scroll` / `press` / `wait` / `upload` / `tab`、`resume: true` 対応）。 |
| `browser_verify` | `webhand verify` | 決定的 DOM 検証（`text:` 等）＋ Jev Vision 検証（`visual:`）＋ Playbook 回帰差分。 |
| `browser_inspect` | `webhand inspect` | `tabs` 操作、`console` ログ/エラー、`network` 失敗/5xx、`findings`、`downloads`。 |
| `browser_playbook` | `webhand playbook` | `list` / `get` / `save`（セッションから値マスク済み draft 自動生成）/ `approve` / `record` / `memory`（CLI は `run <id> --input rows.csv` 一括実行対応）。 |
| `browser_session` | `webhand session` | `close` / `list` / `profile_*` / `auth_*`。 |

セットアップ・起動用コマンド: `webhand mcp`（MCP stdio サーバー起動）、`webhand doctor [--vision]`（環境・Vision 疎通診断）。

---

## クイックスタート

```bash
export TYPESAFE_API_KEY=...
npx -y webhand@latest doctor
npx -y webhand@latest doctor --vision   # 任意: 1x1 テスト画像で Jev Vision API を確認
```

各プラグイン（Claude Code: `/plugin install webhand@webhand`、Antigravity: `agy plugin install https://github.com/sakamoto66/webhand`）を導入すると `.mcp.json` / `mcp_config.json` により `webhand mcp` が自動登録されます。

---

## ライセンス

MIT License（[LICENSE](LICENSE)）。
