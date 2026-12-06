# ai-driven-chrome-ext

要件定義からテストまでを AI エージェント（主に GitHub Copilot）と一気通貫で進めるための、Chrome 拡張機能（Manifest V3）プロジェクトのひな形です。

## 構成の考え方

| 何を | どこに | 誰が読む |
|---|---|---|
| AI 向けの地図・工程ルール | `AGENTS.md` | AI（Copilot / Claude Code / Kiro 共通） |
| 全工程共通の前提 | `docs/00_steering/` | 人・AI |
| 要件（機能 / 非機能） | `docs/10_requirements/` | 人・AI |
| 基本設計 / 詳細設計 / テスト設計 | `docs/20_〜40_` | 人・AI |
| 設計判断 | `docs/80_decisions/`（ADR） | 人・AI |
| 外部参照ドキュメント | `docs/90_references/` | 人・AI |
| 実装ルール / テストルール / IaC ルール | `.github/instructions/` | AI（該当ファイル編集時に自動適用）・人 |
| 工程ごとのプロンプト | `.github/prompts/` | AI |
| 実装 / テスト / IaC | `src/` `tests/` `infra/` | - |

詳しくは `docs/00_steering/structure.md` と `docs/80_decisions/ADR-0001_adopt-ai-driven-structure.md` を参照。

## はじめかた

```bash
npm install
npx playwright install chromium   # E2E を使う場合
npm run lint && npm run test && npm run build
npm run test:e2e
npm run trace
```

E2E はビルド済みの拡張機能を Playwright の Chromium に読み込んで実行します。
現時点の E2E では一覧・編集・完了・削除、途中入力の再開、通信、保存容量と版移行を確認します。
版更新の待機・再試行と、同じ試験用プロファイルを使った Chromium の終了・再起動後のデータ復旧も確認します。
登録画面に表示範囲の撮影 UI を追加しています。撮影対象のタブ・文書の記録と保存後の整理は E2E で確認済みですが、実際のショートカット操作と映像取得による画像の一致は未検証です。編集時は入力を保存してタスク URL を開き、再開できる導線を実装・E2E 確認済みです。編集時の画像差し替えは10枚の上限を維持する保存処理と UI を実装し、リポジトリ統合テストで確認しています。実操作による権限付与・映像取得・差し替え画像の一致は未検証で、ページ全体撮影は未実装です。
容量・移行と登録起動の確認では処理をテスト用にビルドし、開発者ツール経由で読み込んでいます。
一覧画面からタスク単位・ドメイン単位の停止設定を変更・解除できます。日時の設定には `Temporal` 対応の Chrome が必要で、利用できない場合は更新しません。
HTTP・HTTPS ページの読み込み、再読み込み、URL が変わる History API・フラグメント遷移で、対象ドメインの未完了・停止されていないタスクを独立画面に表示します。リマインド画面からタスク単位・ドメイン単位の停止設定を変更でき、対象タブの終了・画面を閉じた後の次の遷移にも対応します。画面と送信元の照合には `storage.session` と `runtime.getContexts()` を使用します。必要な `host_permissions` は承認済み BD-001 の範囲に限定しています。

リマインドの表示、停止設定、編集中の停止拒否、閉じる操作は E2E で確認済みです。既存画面がある状態での Service Worker 再起動後の再接続、画面作成前の停止後に次の遷移で保留を解消するケース、画面作成 API の明示的失敗後に次の遷移で再試行するケースも確認しています。画面作成要求が受理された直後など、結果が不明な状態での停止競合、初回 URL が不明な場合の復旧、80回の性能測定は未検証です。Chrome の画面作成と session 保存は原子的でないため、あらゆる停止タイミングで重複も欠落も起こさないことは保証していません。全体の受け入れ試験は未完了です。

## 開発の流れ（1 機能あたり）

Copilot Chat（エージェントモード）で `/` から各プロンプトを実行します。

| 工程 | プロンプト | 成果物 | 人の作業 |
|---|---|---|---|
| 1. 機能要件 | `/01-req-functional` | `FR-NNN` | レビューして `status: approved` |
| 2. 非機能要件 | `/02-req-non-functional` | `NFR-*` | 同上 |
| 3. 基本設計 | `/03-basic-design` | `BD-NNN`（+ ADR） | 同上 |
| 4. 詳細設計 | `/04-detail-design` | `DD-<機能>-NNN` | 同上 |
| 5. テスト設計 | `/05-test-design` | `TS-NNN` | 同上 |
| 6. 実装・テスト | `/06-implement` | `src/` `tests/` | コードレビュー |

- 各工程の後、`design-reviewer` エージェントでレビューさせると効率的です。
- **`status: approved` にするのは人だけ**です。AI は上流が approved でないと下流を作りません（`AGENTS.md` の承認ゲート）。
- `npm run trace` で `docs/traceability.md` が更新され、承認ゲート違反や設計漏れが一覧で出ます。CI では `trace:check` で失敗させます。

## 次にやること

実際のショートカット操作と撮影画像の一致を検証し、ページ全体撮影、Worker 停止時のリマインド復旧および性能を実装・検証する。編集時撮影は対象 URL を開く導線まで実装済みだが、実機での権限付与・映像取得と画像の一致を検証する。
