// @trace DD-reminder-001-対象ドメインのリマインド DD-communication-001-拡張機能内通信
import { sendRuntimeMessage } from "../shared/chrome/runtime-message";
import type { DomainSuppressionRecord, TaskRecord } from "../shared/task-types";
import type { DomainKey } from "../shared/domain-types";

export class ReminderApiError extends Error {
  constructor(public readonly code: string) {
    super(code);
  }
}

export interface ReminderView {
  generation: number;
  domain: DomainKey;
  tasks: TaskRecord[];
  domainSuppressions: DomainSuppressionRecord[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function request(kind: string, payload: unknown): Promise<unknown> {
  const requestId = crypto.randomUUID();
  let response: unknown;
  try {
    response = await sendRuntimeMessage({ version: 1, requestId, kind, payload });
  } catch {
    throw new ReminderApiError("COMMUNICATION_FAILED");
  }
  if (!isRecord(response) || response.requestId !== requestId || typeof response.ok !== "boolean") {
    throw new ReminderApiError("COMMUNICATION_FAILED");
  }
  if (!response.ok) {
    if (typeof response.code !== "string") throw new ReminderApiError("COMMUNICATION_FAILED");
    throw new ReminderApiError(response.code);
  }
  if (!("payload" in response)) throw new ReminderApiError("COMMUNICATION_FAILED");
  return response.payload;
}

function isTaskRecord(value: unknown): value is TaskRecord {
  return isRecord(value) &&
    typeof value.id === "string" && typeof value.url === "string" &&
    typeof value.hostname === "string" && typeof value.name === "string" &&
    (typeof value.dueDate === "string" || value.dueDate === null) &&
    typeof value.detail === "string" && typeof value.completed === "boolean" &&
    typeof value.createdAt === "string" &&
    (typeof value.reminderSuppressedUntil === "string" || value.reminderSuppressedUntil === null) &&
    typeof value.revision === "number";
}

function isDomainKey(value: unknown): value is DomainKey {
  return isRecord(value) &&
    (value.kind === "domain" || value.kind === "host") &&
    typeof value.value === "string";
}

export async function loadReminder(token: string): Promise<ReminderView> {
  const payload = await request("REMINDER_LOAD", { token });
  if (
    !isRecord(payload) || typeof payload.generation !== "number" ||
    !isDomainKey(payload.domain) || !Array.isArray(payload.tasks) ||
    !payload.tasks.every(isTaskRecord) || !Array.isArray(payload.domainSuppressions) ||
    !payload.domainSuppressions.every((item: unknown) =>
      isRecord(item) && typeof item.hostname === "string" && typeof item.suppressedUntil === "string",
    )
  ) throw new ReminderApiError("COMMUNICATION_FAILED");
  return {
    generation: payload.generation,
    domain: payload.domain,
    tasks: payload.tasks,
    domainSuppressions: payload.domainSuppressions,
  };
}

export async function closeReminder(token: string): Promise<void> {
  await request("REMINDER_CLOSE", { token });
}

export async function updateReminderSuppression(
  token: string,
  payload: unknown,
): Promise<void> {
  await request("REMINDER_SUPPRESSION_UPDATE", { reminderToken: token, update: payload });
}

export function reminderErrorMessage(error: unknown): string {
  if (!(error instanceof ReminderApiError)) return "リマインド画面の処理に失敗しました。";
  switch (error.code) {
    case "OPERATION_ACTIVE":
      return "登録または編集が進行中です。完了するか破棄するまで停止設定を変更できません。";
    case "INVALID_SUPPRESSION":
      return "停止終了日時には、現在より後の日時を入力してください。";
    case "INVALID_DOMAIN":
      return "対象ドメインが変わりました。一覧を開き直してください。";
    case "REMINDER_STALE":
      return "対象ページが変わりました。リマインド画面を開き直してください。";
    case "COMMUNICATION_FAILED":
      return "処理結果を確認できませんでした。画面を再読み込みしてください。";
    default:
      return "リマインド画面の処理に失敗しました。";
  }
}
