// @trace DD-communication-001-拡張機能内通信 DD-task-001-タスクと画像の端末内保存 DD-capture-001-ページ撮影 DD-reminder-001-対象ドメインのリマインド
import { getRuntimeIdentity, registerMessageListener } from "../shared/chrome/runtime-listener";
import {
  indicateRegistrationFailure,
  registerCommandListener,
} from "../shared/chrome/registration";
import {
  getCaptureTargetByTabId,
  getTabCaptureStreamId,
  isCaptureTargetCurrent,
  removeCaptureTarget,
  readCaptureTarget,
  saveCaptureTarget,
  type CaptureTarget,
} from "../shared/chrome/capture";
import { getDomainKeyFromHostname } from "../shared/domain";
import { sameDomainKey } from "../shared/domain-types";
import type { CapturePageCommand } from "../shared/capture-page-types";
import type { DraftFields, OperationRef } from "../shared/task-types";
import { isExtensionPageSender, isPopupSender, rejectUnavailableRequest } from "./message-router";
import { beginRegistration } from "./registration-controller";
import {
  handleReminderRequest,
  registerReminderController,
  ReminderRequestError,
} from "./reminder-controller";
import {
  commitDraft,
  deleteTask,
  discardDraft,
  domainSuppressionRepository,
  getActiveDraft,
  getTask,
  listTasks,
  resumeDraft,
  setTaskCompleted,
  setTaskSuppression,
  startDraft,
  TaskRepositoryError,
  updateDraftFields,
} from "./task-repository";

class InvalidRequestError extends Error {}
class CaptureRequestError extends Error {
  constructor(public readonly code:
    "CAPTURE_NOT_AVAILABLE" | "CAPTURE_TARGET_CHANGED" | "CAPTURE_TARGET_MISSING" |
    "CAPTURE_TARGET_INVALID" | "CAPTURE_FAILED" | "CAPTURE_PAGE_UNSUPPORTED" |
    "CAPTURE_PAGE_CHANGED") {
    super(code);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readOperation(value: unknown): OperationRef {
  if (
    !isRecord(value) || typeof value.id !== "string" || !value.id ||
    typeof value.generation !== "number" || !Number.isSafeInteger(value.generation) ||
    value.generation < 1
  ) throw new InvalidRequestError();
  return { id: value.id, generation: value.generation };
}

function readFields(value: unknown): DraftFields {
  if (
    !isRecord(value) || typeof value.name !== "string" || typeof value.url !== "string" ||
    typeof value.dueDate !== "string" || typeof value.detail !== "string"
  ) throw new InvalidRequestError();
  return { name: value.name, url: value.url, dueDate: value.dueDate, detail: value.detail };
}

function readTaskTarget(value: unknown): { id: string; expectedRevision: number } {
  if (
    !isRecord(value) || typeof value.id !== "string" || !value.id ||
    typeof value.expectedRevision !== "number" || !Number.isSafeInteger(value.expectedRevision) ||
    value.expectedRevision < 1
  ) throw new InvalidRequestError();
  return { id: value.id, expectedRevision: value.expectedRevision };
}

function readCapturePageCommand(value: unknown): CapturePageCommand {
  if (
    !isRecord(value) || typeof value.captureId !== "string" || !value.captureId ||
    (value.action !== "begin" && value.action !== "scroll" && value.action !== "end")
  ) throw new InvalidRequestError();
  if (value.action === "scroll") {
    if (
      typeof value.x !== "number" || !Number.isSafeInteger(value.x) ||
      typeof value.y !== "number" || !Number.isSafeInteger(value.y)
    ) throw new InvalidRequestError();
    return { action: "scroll", captureId: value.captureId, x: value.x, y: value.y };
  }
  return { action: value.action, captureId: value.captureId };
}

function isCaptureTarget(value: unknown): value is CaptureTarget {
  return isRecord(value) &&
    typeof value.tabId === "number" && Number.isSafeInteger(value.tabId) &&
    typeof value.windowId === "number" && Number.isSafeInteger(value.windowId) &&
    typeof value.documentId === "string" && value.documentId.length > 0 &&
    typeof value.url === "string";
}

async function handlePopupRequest(kind: string, payload: unknown, popupAllowed: boolean): Promise<unknown> {
  if (kind === "TASK_QUERY" && payload === null) return { tasks: await listTasks() };
  if (kind === "TASK_QUERY" && isRecord(payload) && payload.kind === "domain-suppressions") {
    return { suppressions: await domainSuppressionRepository.listDomainSuppressions() };
  }
  if (kind === "GET_ACTIVE_DRAFT" && payload === null) {
    const active = await getActiveDraft();
    return {
      active: active === null ? null : {
        operation: active.operation,
        draft: {
          id: active.draft.id,
          kind: active.draft.kind,
          taskId: active.draft.taskId,
          fields: active.draft.fields,
          imageIds: active.draft.images.map((image) => image.id),
        },
      },
    };
  }
  if (kind === "TASK_SAVE") {
    const target = readTaskTarget(payload);
    if (!isRecord(payload) || typeof payload.completed !== "boolean") throw new InvalidRequestError();
    await setTaskCompleted(target.id, target.expectedRevision, payload.completed);
    return null;
  }
  if (kind === "TASK_DELETE") {
    const target = readTaskTarget(payload);
    await deleteTask(target.id, target.expectedRevision);
    return null;
  }
  if (kind === "SUPPRESSION_UPDATE") {
    if (!isRecord(payload) || (payload.until !== null && typeof payload.until !== "string")) {
      throw new InvalidRequestError();
    }
    if (payload.kind === "task") {
      const target = readTaskTarget(payload);
      await setTaskSuppression(target.id, target.expectedRevision, payload.until);
      return null;
    }
    if (
      payload.kind === "domain" && typeof payload.hostname === "string" && payload.hostname &&
      isRecord(payload.domain) &&
      (payload.domain.kind === "domain" || payload.domain.kind === "host") &&
      typeof payload.domain.value === "string"
    ) {
      const current = getDomainKeyFromHostname(payload.hostname);
      if (!sameDomainKey(current, { kind: payload.domain.kind, value: payload.domain.value })) {
        throw new TaskRepositoryError("INVALID_DOMAIN");
      }
      await domainSuppressionRepository.updateDomainSuppression(payload.hostname, payload.until);
      return null;
    }
    throw new InvalidRequestError();
  }
  if (kind === "CAPTURE_PAGE") {
    if (!isRecord(payload)) throw new InvalidRequestError();
    const operation = readOperation(payload.operation);
    const active = await getActiveDraft();
    if (
      !active || active.operation.id !== operation.id ||
      active.operation.generation !== operation.generation
    ) throw new TaskRepositoryError("STALE_OPERATION");
    const targetValue = await readCaptureTarget(operation.id);
    if (!isCaptureTarget(targetValue)) throw new CaptureRequestError("CAPTURE_NOT_AVAILABLE");
    if (!await isCaptureTargetCurrent(targetValue)) {
      throw new CaptureRequestError("CAPTURE_TARGET_CHANGED");
    }
    const command = readCapturePageCommand(payload.command);
    try {
      return await chrome.tabs.sendMessage(
        targetValue.tabId,
        { kind: "CAPTURE_PAGE", ...command },
        { documentId: targetValue.documentId },
      );
    } catch {
      throw new CaptureRequestError("CAPTURE_TARGET_CHANGED");
    }
  }
  if (kind === "CAPTURE_REQUEST" || kind === "CAPTURE_RESULT") {
    if (!isRecord(payload)) throw new InvalidRequestError();
    const operation = readOperation(payload.operation);
    const active = await getActiveDraft();
    if (
      !active ||
      active.operation.id !== operation.id || active.operation.generation !== operation.generation
    ) throw new TaskRepositoryError("STALE_OPERATION");
    let targetValue = await readCaptureTarget(operation.id);
    if (active.draft.kind === "edit" && kind === "CAPTURE_REQUEST") {
      if (!popupAllowed || typeof payload.captureTabId !== "number" ||
        !Number.isSafeInteger(payload.captureTabId)) {
        throw new CaptureRequestError("CAPTURE_TARGET_MISSING");
      }
      let targetUrl: string;
      try {
        targetUrl = new URL(active.draft.fields.url).href;
      } catch {
        throw new CaptureRequestError("CAPTURE_TARGET_INVALID");
      }
      const target = await getCaptureTargetByTabId(payload.captureTabId);
      if (!target || target.url !== targetUrl || !await isCaptureTargetCurrent(target)) {
        throw new CaptureRequestError("CAPTURE_TARGET_CHANGED");
      }
      await saveCaptureTarget(operation.id, target);
      targetValue = target;
    } else if (active.draft.kind === "edit" && !popupAllowed) {
      throw new CaptureRequestError("CAPTURE_TARGET_MISSING");
    }
    if (!isCaptureTarget(targetValue)) throw new CaptureRequestError("CAPTURE_NOT_AVAILABLE");
    if (kind === "CAPTURE_RESULT") {
      if (active.draft.kind === "edit" &&
        (typeof payload.captureTabId !== "number" || targetValue.tabId !== payload.captureTabId)) {
        throw new CaptureRequestError("CAPTURE_TARGET_CHANGED");
      }
      return { valid: await isCaptureTargetCurrent(targetValue) };
    }
    if (!await isCaptureTargetCurrent(targetValue)) {
      throw new CaptureRequestError("CAPTURE_TARGET_CHANGED");
    }
    try {
      return { streamId: await getTabCaptureStreamId(targetValue.tabId) };
    } catch {
      throw new CaptureRequestError("CAPTURE_FAILED");
    }
  }
  if (kind === "START_DRAFT") {
    if (!isRecord(payload) || typeof payload.id !== "string" || !payload.id) throw new InvalidRequestError();
    const result = await getTask(payload.id);
    if (!result) throw new TaskRepositoryError("NOT_FOUND");
    const operation = await startDraft({
      id: crypto.randomUUID(),
      kind: "edit",
      taskId: result.task.id,
      baseRevision: result.task.revision,
      fields: {
        name: result.task.name,
        url: result.task.url,
        dueDate: result.task.dueDate ?? "",
        detail: result.task.detail,
      },
      images: result.images,
    });
    return { operation };
  }
  if (kind === "SAVE_DRAFT") {
    if (!isRecord(payload) || !Array.isArray(payload.imageIds) || payload.imageIds.length > 10 ||
      !payload.imageIds.every((id: unknown) => typeof id === "string" && id.length > 0)) {
      throw new InvalidRequestError();
    }
    await updateDraftFields(readOperation(payload.operation), readFields(payload.fields), payload.imageIds);
    return null;
  }
  if (kind === "RESUME_DRAFT") return { operation: await resumeDraft(readOperation(payload)) };
  if (kind === "DISCARD_DRAFT") {
    const operation = readOperation(payload);
    await discardDraft(operation);
    await removeCaptureTargetAfterCompletion(operation.id);
    return null;
  }
  if (kind === "COMMIT_DRAFT") {
    const operation = readOperation(payload);
    await commitDraft(operation);
    await removeCaptureTargetAfterCompletion(operation.id);
    return null;
  }
  throw new InvalidRequestError();
}

async function removeCaptureTargetAfterCompletion(operationId: string): Promise<void> {
  try {
    await removeCaptureTarget(operationId);
  } catch {
    console.error("CAPTURE_TARGET_CLEANUP_FAILED");
  }
}

const POPUP_OPERATIONS = new Set([
  "TASK_QUERY", "TASK_SAVE", "TASK_DELETE", "SUPPRESSION_UPDATE", "START_DRAFT", "GET_ACTIVE_DRAFT",
  "SAVE_DRAFT", "RESUME_DRAFT", "DISCARD_DRAFT", "COMMIT_DRAFT", "CAPTURE_REQUEST", "CAPTURE_RESULT",
  "CAPTURE_PAGE",
]);
const REGISTRATION_OPERATIONS = new Set([
  "GET_ACTIVE_DRAFT", "SAVE_DRAFT", "RESUME_DRAFT", "DISCARD_DRAFT", "COMMIT_DRAFT",
  "CAPTURE_REQUEST", "CAPTURE_RESULT", "CAPTURE_PAGE",
]);
const REMINDER_OPERATIONS = new Set([
  "REMINDER_LOAD", "REMINDER_CLOSE", "REMINDER_SUPPRESSION_UPDATE",
]);

registerMessageListener((request: unknown, sender, sendResponse) => {
  const validation = rejectUnavailableRequest(request);
  if (
    validation.code !== "OPERATION_UNAVAILABLE" ||
    !isRecord(request) || typeof request.kind !== "string" ||
    (!POPUP_OPERATIONS.has(request.kind) && !REGISTRATION_OPERATIONS.has(request.kind) &&
      !REMINDER_OPERATIONS.has(request.kind))
  ) {
    sendResponse(validation);
    return;
  }
  const identity = getRuntimeIdentity();
  const popupAllowed = POPUP_OPERATIONS.has(request.kind) &&
    isPopupSender(sender, identity.id, identity.origin);
  const registrationAllowed = REGISTRATION_OPERATIONS.has(request.kind) &&
    isExtensionPageSender(sender, identity.id, identity.origin, "/registration/index.html");
  const reminderAllowed = REMINDER_OPERATIONS.has(request.kind) &&
    isExtensionPageSender(sender, identity.id, identity.origin, "/reminder/index.html");
  if (!popupAllowed && !registrationAllowed && !reminderAllowed) {
    sendResponse({ requestId: validation.requestId, ok: false, code: "UNAUTHORIZED" });
    return;
  }
  const operation = reminderAllowed
    ? handleReminderRequest(request.kind, request.payload, sender)
    : handlePopupRequest(request.kind, request.payload, popupAllowed);
  void operation.then(
    (payload) => sendResponse({ requestId: validation.requestId, ok: true, payload }),
    (error: unknown) => {
      const code = error instanceof TaskRepositoryError ? error.code
        : error instanceof CaptureRequestError ? error.code
        : error instanceof ReminderRequestError ? error.code
        : error instanceof InvalidRequestError ? "INVALID_REQUEST"
          : error instanceof DOMException && error.name === "QuotaExceededError" ? "STORAGE_FULL"
          : "OPERATION_FAILED";
      console.error(code);
      sendResponse({ requestId: validation.requestId, ok: false, code });
    },
  );
  return true;
});

registerReminderController();

registerCommandListener((command, tab) => {
  if (command !== "open-registration") return;
  void beginRegistration(tab).catch(async () => {
    console.error("REGISTRATION_WINDOW_FAILED");
    try {
      await indicateRegistrationFailure();
    } catch {
      console.error("REGISTRATION_BADGE_FAILED");
    }
  });
});
