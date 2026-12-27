# レビュー中の文書一覧

最終確認日: 2026-12-27

以下は各設計文書の front matter にある `status: review` を確認した一覧です。今回のID形式移行により、既存の承認済み文書も再レビュー対象になっています。承認状態は人が判断し、レビュー完了後に対象文書の `status` を更新してください。

| ID | 文書 | 状態 | 次の対応 |
|---|---|---|---|
| FR-002-ページ関連タスクの登録 | [ページに関連するタスクの登録](./10_requirements/functional/FR-002-ページ関連タスクの登録_task-registration.md) | review | 操作イメージと本文を確認し、人が再承認する |
| FR-003-登録済みタスクの管理 | [登録済みタスクの管理](./10_requirements/functional/FR-003-登録済みタスクの管理_task-management.md) | review | IDと本文を確認し、人が再承認する |
| FR-004-対象ドメインでのタスクリマインド | [対象ドメインでのタスクリマインド](./10_requirements/functional/FR-004-対象ドメインでのタスクリマインド_task-reminder.md) | review | IDと本文を確認し、人が再承認する |
| NFR-AVL-001-端末内の保存容量 | [端末内の保存容量](./10_requirements/non-functional/NFR-AVL-001-端末内の保存容量_local-capacity.md) | review | IDと本文を確認し、人が再承認する |
| NFR-AVL-002-端末内データの保持 | [端末内データの保持](./10_requirements/non-functional/NFR-AVL-002-端末内データの保持_local-retention.md) | review | IDと本文を確認し、人が再承認する |
| NFR-CMP-001-対応ブラウザ | [対応ブラウザ](./10_requirements/non-functional/NFR-CMP-001-対応ブラウザ_chrome-support.md) | review | IDと本文を確認し、人が再承認する |
| NFR-PERF-001-リマインドの表示時間 | [リマインドの表示時間](./10_requirements/non-functional/NFR-PERF-001-リマインドの表示時間_reminder-latency.md) | review | IDと本文を確認し、人が再承認する |
| NFR-SEC-001-タスクデータの外部送信禁止 | [タスクデータの外部送信禁止](./10_requirements/non-functional/NFR-SEC-001-タスクデータの外部送信禁止_no-data-transmission.md) | review | IDと本文を確認し、人が再承認する |
| BD-001-ページ関連タスク管理 | [ページに関連するタスク管理](./20_basic-design/BD-001-ページ関連タスク管理_task-management.md) | review | 画面一覧・画面イメージ・画面遷移図を確認し、デモを再受け入れしたうえで人が再承認する |
| DD-capture-001-ページ撮影 | [ページのスクリーンショット取得](./30_detail-design/capture/DD-capture-001-ページ撮影_screenshot.md) | review | ID・本文・上流参照を確認し、人が再承認する |
| DD-communication-001-拡張機能内通信 | [拡張機能内のメッセージと送信元確認](./30_detail-design/communication/DD-communication-001-拡張機能内通信_messages.md) | review | ID・本文・上流参照を確認し、人が再承認する |
| DD-reminder-001-対象ドメインのリマインド | [対象ドメインのリマインド](./30_detail-design/reminder/DD-reminder-001-対象ドメインのリマインド_reminder.md) | review | ID・本文・上流参照を確認し、人が再承認する |
| DD-task-001-タスクと画像の端末内保存 | [タスクと画像の端末内保存](./30_detail-design/task/DD-task-001-タスクと画像の端末内保存_storage.md) | review | ID・本文・上流参照を確認し、人が再承認する |
| DD-task-002-タスク登録一覧編集画面 | [タスク登録・一覧・編集画面](./30_detail-design/task/DD-task-002-タスク登録一覧編集画面_screens.md) | review | 新しい画面案を人が再受け入れし、ID・本文を再承認する |
| TS-001-タスク登録と撮影 | [タスク登録と撮影](./40_test-design/TS-001-タスク登録と撮影_registration-capture.md) | review | ID・本文・上流参照を確認し、人が再承認する |
| TS-002-タスク管理と端末内保存 | [タスク管理と端末内保存](./40_test-design/TS-002-タスク管理と端末内保存_management-storage.md) | review | ID・本文・上流参照を確認し、人が再承認する |
| TS-003-リマインドと停止設定 | [リマインドと停止設定](./40_test-design/TS-003-リマインドと停止設定_reminder.md) | review | ID・本文・上流参照を確認し、人が再承認する |
| TS-004-非機能通信と対応環境 | [性能・情報保護・通信と対応環境](./40_test-design/TS-004-非機能通信と対応環境_nonfunctional-communication.md) | review | ID・本文・上流参照を確認し、人が再承認する |
| ADR-0002-Vue3の採用 | [UI に Vue 3 を採用する案](./80_decisions/ADR-0002-Vue3の採用_use-vue.md) | review | IDと決定内容を確認し、人が再承認する |
| ADR-0003-端末内保存にIndexedDBを採用 | [タスクと画像の端末内保存に IndexedDB を用いる案](./80_decisions/ADR-0003-端末内保存にIndexedDBを採用_use-indexeddb.md) | review | IDと決定内容を確認し、人が再承認する |
| ADR-0004-対象ドメイン判定にPSLを採用 | [対象ドメイン判定に PSL を使用する案](./80_decisions/ADR-0004-対象ドメイン判定にPSLを採用_domain-grouping.md) | review | IDと決定内容を確認し、人が再承認する |

画面イメージ: [三画面の基本設計イメージ](./20_basic-design/assets/BD-001-ページ関連タスク管理-画面イメージ.svg)

画面遷移図: [基本設計の画面遷移](./20_basic-design/assets/BD-001-ページ関連タスク管理-画面遷移.svg)

工程上の検出結果: [トレーサビリティ表](./traceability.md)

この一覧は固定の記録です。文書の追加・承認・差し戻し後は、この一覧と最終確認日を更新してください。
