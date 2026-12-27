// @trace DD-communication-001-拡張機能内通信 DD-task-002-タスク登録一覧編集画面 DD-capture-001-ページ撮影
import { sendRuntimeMessage } from "../shared/chrome/runtime-message";
import type { CapturePageCommand, CapturePageResponse } from "../shared/capture-page-types";
import type { DomainSuppressionRecord, DraftFields, OperationRef, TaskRecord } from "../shared/task-types";

export interface ActiveDraftView {
  operation: OperationRef;
  draft: {
    id: string;
    kind: "registration" | "edit";
    taskId: string;
    fields: DraftFields;
    imageIds: string[];
  };
}

export class PopupOperationError extends Error {
  constructor(public readonly code: string) {
    super(code);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function request(kind: string, payload: unknown): Promise<unknown> {
  const requestId = crypto.randomUUID();
  let response: unknown;
  try {
    response = await sendRuntimeMessage({ version: 1, requestId, kind, payload });
  } catch {
    throw new PopupOperationError("COMMUNICATION_FAILED");
  }
  if (!isRecord(response) || response.requestId !== requestId || typeof response.ok !== "boolean") {
    throw new PopupOperationError("COMMUNICATION_FAILED");
  }
  if (!response.ok) {
    if (typeof response.code !== "string") throw new PopupOperationError("COMMUNICATION_FAILED");
    throw new PopupOperationError(response.code);
  }
  if (!("payload" in response)) throw new PopupOperationError("COMMUNICATION_FAILED");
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

export async function queryTasks(): Promise<TaskRecord[]> {
  const payload = await request("TASK_QUERY", null);
  if (!isRecord(payload) || !Array.isArray(payload.tasks) || !payload.tasks.every(isTaskRecord)) {
    throw new PopupOperationError("COMMUNICATION_FAILED");
  }
  return payload.tasks;
}

export async function queryDomainSuppressions(): Promise<DomainSuppressionRecord[]> {
  const payload = await request("TASK_QUERY", { kind: "domain-suppressions" });
  if (!isRecord(payload) || !Array.isArray(payload.suppressions) ||
    !payload.suppressions.every((item: unknown) =>
      isRecord(item) && typeof item.hostname === "string" && typeof item.suppressedUntil === "string")) {
    throw new PopupOperationError("COMMUNICATION_FAILED");
  }
  return payload.suppressions;
}

export async function requestCaptureStream(operation: OperationRef, captureTabId?: number): Promise<string> {
  const payload = await request("CAPTURE_REQUEST", { operation, captureTabId });
  if (!isRecord(payload) || typeof payload.streamId !== "string" || payload.streamId.length === 0) {
    throw new PopupOperationError("COMMUNICATION_FAILED");
  }
  return payload.streamId;
}

export async function verifyCaptureTarget(operation: OperationRef, captureTabId?: number): Promise<boolean> {
  const payload = await request("CAPTURE_RESULT", { operation, captureTabId });
  if (!isRecord(payload) || typeof payload.valid !== "boolean") {
    throw new PopupOperationError("COMMUNICATION_FAILED");
  }
  return payload.valid;
}

export async function controlCapturePage(
  operation: OperationRef,
  command: CapturePageCommand,
): Promise<CapturePageResponse> {
  const response = await request("CAPTURE_PAGE", { operation, command });
  if (!isRecord(response) || typeof response.ok !== "boolean") {
    throw new PopupOperationError("COMMUNICATION_FAILED");
  }
  if (!response.ok) {
    if (response.code === "UNSUPPORTED_PAGE") {
      throw new PopupOperationError("CAPTURE_PAGE_UNSUPPORTED");
    }
    if (response.code === "PAGE_CHANGED") {
      throw new PopupOperationError("CAPTURE_PAGE_CHANGED");
    }
    throw new PopupOperationError("COMMUNICATION_FAILED");
  }
  if (
    command.action === "begin" && response.action === "begin" &&
    response.captureId === command.captureId && isRecord(response.geometry) &&
    typeof response.geometry.documentWidth === "number" &&
    typeof response.geometry.documentHeight === "number" &&
    typeof response.geometry.viewportWidth === "number" &&
    typeof response.geometry.viewportHeight === "number" &&
    typeof response.geometry.layoutWidth === "number" &&
    typeof response.geometry.layoutHeight === "number" &&
    typeof response.geometry.devicePixelRatio === "number" &&
    typeof response.geometry.x === "number" && typeof response.geometry.y === "number"
  ) return response as CapturePageResponse;
  if (
    command.action === "scroll" && response.action === "scroll" &&
    response.captureId === command.captureId &&
    typeof response.x === "number" && typeof response.y === "number"
  ) return response as CapturePageResponse;
  if (
    command.action === "end" && response.action === "end" &&
    response.captureId === command.captureId && typeof response.restored === "boolean" &&
    typeof response.stable === "boolean"
  ) return response as CapturePageResponse;
  throw new PopupOperationError("COMMUNICATION_FAILED");
}

export async function queryActiveDraft(): Promise<ActiveDraftView | null> {
  const payload = await request("GET_ACTIVE_DRAFT", null);
  if (!isRecord(payload) || !("active" in payload)) throw new PopupOperationError("COMMUNICATION_FAILED");
  if (payload.active === null) return null;
  const active = payload.active;
  if (
    !isRecord(active) || !isRecord(active.operation) ||
    typeof active.operation.id !== "string" || typeof active.operation.generation !== "number" ||
    !isRecord(active.draft) || typeof active.draft.id !== "string" ||
    (active.draft.kind !== "registration" && active.draft.kind !== "edit") ||
    typeof active.draft.taskId !== "string" || !isRecord(active.draft.fields) ||
    typeof active.draft.fields.name !== "string" || typeof active.draft.fields.url !== "string" ||
    typeof active.draft.fields.dueDate !== "string" || typeof active.draft.fields.detail !== "string" ||
    !Array.isArray(active.draft.imageIds) ||
    !active.draft.imageIds.every((id: unknown) => typeof id === "string")
  ) {
    throw new PopupOperationError("COMMUNICATION_FAILED");
  }
  return {
    operation: { id: active.operation.id, generation: active.operation.generation },
    draft: {
      id: active.draft.id,
      kind: active.draft.kind,
      taskId: active.draft.taskId,
      fields: {
        name: active.draft.fields.name,
        url: active.draft.fields.url,
        dueDate: active.draft.fields.dueDate,
        detail: active.draft.fields.detail,
      },
      imageIds: active.draft.imageIds,
    },
  };
}

export function readOperationResult(value: unknown): OperationRef {
  if (
    !isRecord(value) || !isRecord(value.operation) ||
    typeof value.operation.id !== "string" ||
    typeof value.operation.generation !== "number" ||
    !Number.isSafeInteger(value.operation.generation) || value.operation.generation < 1
  ) {
    throw new PopupOperationError("COMMUNICATION_FAILED");
  }
  return { id: value.operation.id, generation: value.operation.generation };
}

export function operationErrorMessage(error: unknown): string {
  if (!(error instanceof PopupOperationError)) return "操作に失敗しました。";
  switch (error.code) {
    case "OPERATION_ACTIVE":
      return "登録または編集が進行中です。完了するか破棄してください。";
    case "STALE_OPERATION":
      return "操作が別の画面で再開または終了されました。一覧を開き直してください。";
    case "CONFLICT":
      return "保存済みデータが変更されています。入力は保持されています。";
    case "NOT_FOUND":
      return "対象のタスクが見つかりません。入力は保持されています。";
    case "IMAGE_NOT_FOUND":
      return "差し替え対象の画像が見つかりません。入力は保持されています。";
    case "LEGACY_TEMP_DATA":
      return "以前の途中入力または撮影結果を移行できないため、タスクを読み込めません。データは削除されていません。";
    case "DATABASE_BLOCKED":
      return "保存データの更新を待っています。別の拡張機能画面を閉じて再試行してください。";
    case "STORAGE_FULL":
      return "保存領域の空き容量が不足しています。入力は保持されています。";
    case "INVALID_SUPPRESSION":
      return "停止終了日時には、現在より後の日時を入力してください。";
    case "INVALID_DOMAIN":
      return "対象ドメインが変更されています。一覧を開き直してください。";
    case "CAPTURE_NOT_AVAILABLE":
      return "撮影対象を確認できません。対象ページを開き直してから登録してください。";
    case "CAPTURE_TARGET_CHANGED":
      return "撮影対象のタブまたはページが変わりました。対象ページからやり直してください。";
    case "CAPTURE_FAILED":
      return "対象ページの画面を取得できませんでした。対象ページで拡張機能を操作してから再試行してください。";
    case "CAPTURE_PAGE_UNSUPPORTED":
      return "ページ全体の撮影はこのページの状態を安全に確認できないため中止しました。表示範囲の撮影をお試しください。";
    case "CAPTURE_PAGE_CHANGED":
      return "撮影中にページの内容または位置が変化したため中止しました。元の位置を確認してください。";
    case "CAPTURE_PAGE_TOO_LARGE":
      return "ページ全体が大きすぎるため画像化できません。表示範囲の撮影をお試しください。";
    case "CAPTURE_RESTORE_FAILED":
      return "撮影後に元のスクロール位置へ戻せませんでした。取得画像は追加していません。";
    case "CAPTURE_AND_RESTORE_FAILED":
      return "撮影に失敗し、元のスクロール位置にも戻せませんでした。ページの状態を確認してください。";
    case "CAPTURE_TARGET_MISSING":
      return "タスクのページを開いてから拡張機能を操作してください。";
    case "DRAFT_SAVE_FAILED":
      return "途中入力を保存できませんでした。入力を保持しています。";
    case "INVALID_URL":
    case "CAPTURE_TARGET_INVALID":
      return "撮影前に有効なURLを入力してください。";
    case "IMAGE_COUNT_EXCEEDED":
      return "画像は10枚までです。";
    case "IMAGE_SIZE_EXCEEDED":
      return "撮影画像が5,000,000バイトを超えています。";
    case "COMMUNICATION_FAILED":
      return "結果を確認できませんでした。再読み込みして状態を確認してください。";
    default:
      return "操作に失敗しました。";
  }
}
