// @trace DD-communication-001-拡張機能内通信 DD-reminder-001-対象ドメインのリマインド

export type MessageKind =
  | "OPEN_REGISTRATION"
  | "TASK_QUERY"
  | "TASK_SAVE"
  | "TASK_DELETE"
  | "SUPPRESSION_UPDATE"
  | "START_DRAFT"
  | "GET_ACTIVE_DRAFT"
  | "SAVE_DRAFT"
  | "RESUME_DRAFT"
  | "DISCARD_DRAFT"
  | "COMMIT_DRAFT"
  | "CAPTURE_REQUEST"
  | "CAPTURE_RESULT"
  | "CAPTURE_PAGE"
  | "CAPTURE_SCROLL"
  | "NAVIGATION_CHANGED"
  | "REMINDER_LOAD"
  | "REMINDER_CLOSE"
  | "REMINDER_SUPPRESSION_UPDATE"
  | "REMINDER_REFRESH";

export interface MessageErrorResponse {
  requestId: string;
  ok: false;
  code: string;
}
