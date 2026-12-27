// @trace DD-reminder-001-対象ドメインのリマインド DD-task-002-タスク登録一覧編集画面

export type DomainKey =
  | { kind: "domain"; value: string }
  | { kind: "host"; value: string };

export function sameDomainKey(left: DomainKey, right: DomainKey): boolean {
  return left.kind === right.kind && left.value === right.value;
}
