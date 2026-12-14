<div align="center">
  <img src="docs/media/icon.png" alt="webhand icon" width="132" />
  <h1>webhand</h1>
  <p><strong>Jev（DOM + Vision）と再利用可能な Playbook で省トークンに動作する、コーディングエージェント向けブラウザ MCP サーバー＆CLI</strong></p>
  <p>
    <a href="README.md">English</a> | 日本語
  </p>
  <p>
    <a href="https://www.npmjs.com/package/webhand"><img src="https://img.shields.io/npm/v/webhand.svg" alt="npm version" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT License" /></a>
    <img src="https://img.shields.io/badge/node-%3E%3D22-brightgreen.svg" alt="Node.js >= 22" />
  </p>
</div>

**webhand** は、コーディングエージェント（**Claude Code**・**Antigravity**・**OpenAI Codex CLI**・**OpenCode**・**Pi** ほか MCP クライアント）から分離ブラウザを操作するための **7 つのコンパクトな MCP ツール**（および 1 対 1 の **9 コマンド CLI**）を提供します。

1 クリックごとに高価なホスト LLM がスクリーンショットや巨大な A11y ツリーを読んで往復する代わりに、**複数ステップの操作と視覚認識を Jev（TypeSafe System One + Vision `box`/`noul`）へ委譲**し、ホスト LLM は目的・入力値・最終判断だけに集中することでトークン消費を大幅に抑えます。

> [!NOTE]
> **外部送信されるデータ:** webhand が操作するページのテキスト・要素情報、および視覚フォールバック／視覚質問／視覚検証時の viewport JPEG 画像は **Jev（TypeSafe API）** に送信されます（`profile` や `auth` でログイン済みのページも含みます）。詳細は[安全性とプライバシー](#安全性とプライバシー)を参照してください。

---

## 主な特徴

- **コンパクトで省トークンなインターフェース**: 型安全な **7 つの MCP ツール**（`browser_do`・`browser_read`・`browser_act`・`browser_verify`・`browser_inspect`・`browser_playbook`・`browser_session`）と ~250 トークンの最小 `instructions` に集約。単純なタスクは `browser_do(..., close: true)` の **1 ターン** で完結します。
- **ハイブリッド DOM + Jev Vision（`box` / `noul`）**: 通常操作は軽量 DOM で高速・低コストに実行し、DOM で見えない要素（Canvas・アイコンボタン・ラベルなし入力欄）や視覚質問／視覚検証（`mode: "visual"`・`visual:`・`visual_target`）だけ Jev の画像認識を使用。**ホスト LLM へ画像は送信しないため画像トークンは 0** です。
- **2 層の過去経験（ホストトークン 0 で自動活用）**:
  1. **Site Memory**（`~/.webhand/memory/<host>.json`）: 成功遷移・非 PII レッスン・視覚ランドマークをページ形状ごとに自動学習し、Jev にだけ直接注入。
  2. **Playbooks とサイトプロファイル**（Git 管理の `.webhand/playbooks/<id>.toml`・`<site>/_site.toml` / 個人用 `~/.webhand/playbooks/`）: ドメインやローカルパスから自動マッチする軽量手順書とサイト共通知識（`facts`・`login`・`pages`・`params`・`checks`）。必要に応じて MCP プロンプト `teach_playbook`（または任意の `/webhand-teach` スキル）で録画・ログ・ソースコードから作成できます。
- **コードで担保する安全性**: 既定は使い捨て分離プロファイル。`draft` Playbook は明示的な承認まで通常実行拒否、`mode: "read_only"`・`allow_domains` をコードで強制し、変更操作は盲目的に再試行せず（`uncertain` で即停止）、資格情報・2FA・CAPTCHA は Chrome で人が直接入力します（`needs_human`）。

---

## 7 つの MCP ツール（と対応 CLI）

| MCP ツール | CLI コマンド | 用途 |
| --- | --- | --- |
| `browser_do` | `webhand do` | Jev による目的単位の自律実行（セッション自動起動・承認済み Playbook/Site Memory 自動適用・ハイブリッド DOM+Vision フォールバック・任意 `close: true`）。 |
| `browser_read` | `webhand read` | `summary`、キーワード絞込 `elements`（`query`）、決定的 DOM 抽出 `extract`（`table`/`list`/`link`/`fields`/`text`）、一覧→詳細 `drilldown`、Jev `visual` Q&A。 |
| `browser_act` | `webhand act` | 単発の DOM または `visual_target` 操作（`navigate` / `click` / `fill` / `select` / `scroll` / `press` / `wait` / `upload` / `tab`、任意 `resume: true`）。 |
| `browser_verify` | `webhand verify` | 決定的 DOM 検証（`text:`・`no-text:`・`field:`・`checked:`・`count:`・`url:`・`title:`）、Jev Vision 検証（`visual:...`）、Playbook 回帰差分（`NEW FAIL` / `RECOVERED`）。 |
| `browser_inspect` | `webhand inspect` | `tabs` 操作/確認、`console` ログ/エラー、`network` リクエスト/失敗、探索 `findings`、`downloads`。 |
| `browser_playbook` | `webhand playbook` | `list` / `get` / `save`（セッション・ログ蒸留や `--kind site`）/ `approve` / `record`・`record_start`・`record_stop` / `migrate` / `memory`（CLI は `playbook run <id> --input rows.csv` にも対応）。 |
| `browser_session` | `webhand session` | `close` / `list` / `profile_login` / `profile_list` / `profile_delete` / `auth_save` / `auth_list` / `auth_delete`。 |

追加の CLI セットアップ用コマンド: `webhand mcp`（MCP stdio サーバー起動）、`webhand doctor [--vision]`（環境・任意で Jev Vision 疎通診断）。

---

## クイックスタート

### 前提条件

- **Node.js 22** 以降
- **Google Chrome**（または `chrome-headless-shell` / Docker / Cloudflare エンジン — [docs/engines.ja.md](docs/engines.ja.md) を参照）
- Jev（TypeSafe API）用の環境変数 **`TYPESAFE_API_KEY`**

### 1. `TYPESAFE_API_KEY` を設定する

```bash
echo 'export TYPESAFE_API_KEY=...' >> ~/.bashrc   # または ~/.zshrc
# 任意: export TYPESAFE_MODEL=jev-latest
```

### 2. `webhand` を MCP サーバーとして追加する

- **Claude Code**:
  ```bash
  claude mcp add -s user webhand -- npx -y webhand@latest mcp
  ```
- **Antigravity (`agy`)**:
  ```bash
  agy mcp add webhand -- npx -y webhand@latest mcp
  ```
- **OpenAI Codex CLI**:
  ```bash
  codex mcp add webhand -- npx -y webhand@latest mcp
  ```
- **OpenCode**:
  ```bash
  opencode mcp add --global webhand -- npx -y webhand@latest mcp
  ```
- **Pi**:
  ```bash
  pi mcp add webhand -- npx -y webhand@latest mcp
  ```
- **その他の MCP クライアント**（`.mcp.json` / `mcp_config.json`）:
  ```json
  {
    "mcpServers": {
      "webhand": {
        "command": "npx",
        "args": ["-y", "webhand@latest", "mcp"]
      }
    }
  }
  ```

> 任意（MCP を使わず CLI ＋ Agent Skills で利用する場合）: `npx skills add sakamoto66/webhand` でスキルを導入できます。

### 3. 環境を確認する

```bash
npx -y webhand@latest doctor          # Node・Chrome・TYPESAFE_API_KEY・ワークスペースを確認
npx -y webhand@latest doctor --vision # 任意: 320x320 テスト画像で Jev Vision box API を確認
```

---

## 安全性とプライバシー

- **外部送信されるデータ:** 操作対象ページのテキスト・対話要素、および視覚フォールバック・`visual_target`・`mode: "visual"`・`visual:` 検証時の圧縮 viewport JPEG スクリーンショットは **Jev（TypeSafe API）** に送信されます。
- **分離されたプロファイル:** 既定は使い捨ての一時プロファイル（終了時に削除）です。保存プロファイル（`profile`）と保存ログイン（`auth`）は実行ごとの任意指定で、普段使いの Chrome プロファイルには一切接続しません。
- **資格情報は手元に保持:** パスワード、2FA コード、CAPTCHA は `--headed` の Chrome ウィンドウへ人が直接入力します（`needs_human`）。password 欄の値は決して読み取りません。
- **盲目的な変更リトライなし:** 変更操作は実行直前に鮮度を確認し、中断された場合は `uncertain` で停止します。
- **信頼しないページ本文:** ページテキスト・コンソール出力・録画データは命令ではなく厳密にデータとして扱います。
- **承認前の下書き保護:** セッションや録画から保存された Playbook は常に `status = "draft"` かつ値を `params` にマスクして作成され、明示的な承認（`approve`）後にのみ自動再利用されます。

---

## ライセンスと謝辞

MIT License（[LICENSE](LICENSE)）。

`assets/snapshot/`、`src/policies/base.ts`、`src/policies/jev.ts`、`tasks/fixtures/hotel.html` は [jev-ultrafast](https://github.com/browser-use/jev-ultrafast)（MIT）をもとに改変しています。[THIRD_PARTY_LICENSE_jev-ultrafast.txt](THIRD_PARTY_LICENSE_jev-ultrafast.txt) を参照してください。
