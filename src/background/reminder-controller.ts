// @trace DD-reminder-001-対象ドメインのリマインド DD-task-001-タスクと画像の端末内保存 DD-task-002-タスク登録一覧編集画面 DD-communication-001-拡張機能内通信
import { getDomainKeyFromHostname } from "../shared/domain";
import { sameDomainKey, type DomainKey } from "../shared/domain-types";
import {
  closeWindow,
  createReminderWindow,
  focusWindow,
  getMainFrameDocument,
  getTab,
  listWindows,
  listReminderContexts,
  readAllSessionValues,
  readSessionValue,
  ReminderWindowCreationError,
  registerNavigationListeners,
  registerStartupListener,
  registerTabRemovedListener,
  registerWindowCreatedListener,
  registerWindowRemovedListener,
  removeSessionValue,
  sendReminderRefresh,
  setReminderErrorBadge,
  writeSessionValue,
} from "../shared/chrome/reminder-windows";
import { getNavigationDecision, type NavigationKind } from "../shared/navigation";
import { selectReminderTasks } from "../shared/reminder-selection";
import type { DomainSuppressionRecord, TaskRecord } from "../shared/task-types";
import {
  domainSuppressionRepository,
  listTasks,
  setTaskSuppression,
  TaskRepositoryError,
} from "./task-repository";

interface ReminderSession {
  tabId: number;
  documentId: string;
  lastUrl: string;
  generation: number;
  windowId: number | null;
  reminderTabId: number | null;
  token: string | null;
  windowGeneration: number | null;
  pendingToken: string | null;
  pendingGeneration: number | null;
  dismissedGeneration: number | null;
}

interface ReminderIdentity {
  sourceTabId: number;
  generation: number;
  token: string;
}

interface ReminderView {
  generation: number;
  domain: DomainKey;
  tasks: TaskRecord[];
  domainSuppressions: DomainSuppressionRecord[];
}

export class ReminderRequestError extends Error {
  constructor(public readonly code: "INVALID_REQUEST" | "UNAUTHORIZED" | "REMINDER_STALE") {
    super(code);
  }
}

const SESSION_PREFIX = "reminder-session:";
const tabQueues = new Map<number, Promise<void>>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch (error) {
    if (error instanceof TypeError) return false;
    throw error;
  }
}

function sessionKey(tabId: number): string {
  return `${SESSION_PREFIX}${tabId}`;
}

function parseReminderSession(value: unknown, tabId: number): ReminderSession | null {
  if (value === undefined) return null;
  if (
    !isRecord(value) || value.tabId !== tabId ||
    typeof value.documentId !== "string" || !value.documentId ||
    typeof value.lastUrl !== "string" || !isHttpUrl(value.lastUrl) ||
    typeof value.generation !== "number" || !Number.isSafeInteger(value.generation) ||
    value.generation < 1 ||
    (value.windowId !== null && (typeof value.windowId !== "number" || !Number.isSafeInteger(value.windowId))) ||
    (value.reminderTabId !== null &&
      (typeof value.reminderTabId !== "number" || !Number.isSafeInteger(value.reminderTabId))) ||
    (value.token !== null && typeof value.token !== "string") ||
    (value.windowGeneration !== null &&
      (typeof value.windowGeneration !== "number" || !Number.isSafeInteger(value.windowGeneration))) ||
    (value.pendingToken !== null && typeof value.pendingToken !== "string") ||
    (value.pendingGeneration !== null &&
      (typeof value.pendingGeneration !== "number" || !Number.isSafeInteger(value.pendingGeneration))) ||
    (value.dismissedGeneration !== null &&
      (typeof value.dismissedGeneration !== "number" || !Number.isSafeInteger(value.dismissedGeneration)))
  ) {
    throw new Error("REMINDER_SESSION_CORRUPT");
  }
  return value as unknown as ReminderSession;
}

async function readSession(tabId: number): Promise<ReminderSession | null> {
  return parseReminderSession(await readSessionValue(sessionKey(tabId)), tabId);
}

async function writeSession(session: ReminderSession): Promise<void> {
  await writeSessionValue(sessionKey(session.tabId), session);
}

async function listSessions(): Promise<ReminderSession[]> {
  const values = await readAllSessionValues();
  const sessions: ReminderSession[] = [];
  for (const [key, value] of Object.entries(values)) {
    if (!key.startsWith(SESSION_PREFIX)) continue;
    const tabId = Number(key.slice(SESSION_PREFIX.length));
    if (!Number.isSafeInteger(tabId) || tabId < 0) throw new Error("REMINDER_SESSION_CORRUPT");
    const session = parseReminderSession(value, tabId);
    if (!session) throw new Error("REMINDER_SESSION_CORRUPT");
    sessions.push(session);
  }
  return sessions;
}

function serializeForTab<T>(tabId: number, action: () => Promise<T>): Promise<T> {
  const previous = tabQueues.get(tabId) ?? Promise.resolve();
  const current = previous.then(action, action);
  tabQueues.set(tabId, current.then(() => undefined, () => undefined));
  return current;
}

function makeSession(
  tabId: number,
  documentId: string,
  url: string,
  generation: number,
): ReminderSession {
  return {
    tabId,
    documentId,
    lastUrl: url,
    generation,
    windowId: null,
    reminderTabId: null,
    token: null,
    windowGeneration: null,
    pendingToken: null,
    pendingGeneration: null,
    dismissedGeneration: null,
  };
}

function isMissingTabError(error: unknown): boolean {
  return error instanceof Error && /^No tab with id: \d+$/.test(error.message);
}

function readReminderIdentity(sender: chrome.runtime.MessageSender): ReminderIdentity {
  if (!sender.url || !sender.tab || typeof sender.tab.id !== "number") {
    throw new ReminderRequestError("UNAUTHORIZED");
  }
  let url: URL;
  try {
    url = new URL(sender.url);
  } catch (error) {
    if (error instanceof TypeError) throw new ReminderRequestError("UNAUTHORIZED");
    throw error;
  }
  const sourceTabId = Number(url.searchParams.get("sourceTabId"));
  const generation = Number(url.searchParams.get("generation"));
  const token = url.searchParams.get("token");
  if (
    !Number.isSafeInteger(sourceTabId) || sourceTabId < 0 ||
    !Number.isSafeInteger(generation) || generation < 1 ||
    !token || !token.trim()
  ) throw new ReminderRequestError("UNAUTHORIZED");
  return { sourceTabId, generation, token };
}

function readToken(payload: unknown): string {
  if (!isRecord(payload) || typeof payload.token !== "string" || !payload.token.trim()) {
    throw new ReminderRequestError("INVALID_REQUEST");
  }
  return payload.token;
}

function getWindowIdentity(context: chrome.runtime.ExtensionContext): {
  sourceTabId: number;
  generation: number;
  token: string;
  reminderTabId: number;
  windowId: number;
} | null {
  if (
    !context.documentUrl || context.tabId < 0 || context.windowId < 0 ||
    context.frameId !== 0
  ) return null;
  const url = new URL(context.documentUrl);
  const sourceTabId = Number(url.searchParams.get("sourceTabId"));
  const generation = Number(url.searchParams.get("generation"));
  const token = url.searchParams.get("token");
  if (
    !Number.isSafeInteger(sourceTabId) || sourceTabId < 0 ||
    !Number.isSafeInteger(generation) || generation < 1 ||
    !token
  ) return null;
  return {
    sourceTabId,
    generation,
    token,
    reminderTabId: context.tabId,
    windowId: context.windowId,
  };
}

async function isSourceDocumentCurrent(session: ReminderSession): Promise<boolean> {
  try {
    const [tab, frame] = await Promise.all([
      getTab(session.tabId),
      getMainFrameDocument(session.tabId),
    ]);
    return tab.url === session.lastUrl &&
      frame?.url === session.lastUrl &&
      frame.documentId === session.documentId;
  } catch (error) {
    if (isMissingTabError(error)) return false;
    throw error;
  }
}

async function getReminderView(session: ReminderSession): Promise<ReminderView> {
  if (!await isSourceDocumentCurrent(session)) throw new ReminderRequestError("REMINDER_STALE");
  const url = new URL(session.lastUrl);
  const domain = getDomainKeyFromHostname(url.hostname);
  const [tasks, domainSuppressions] = await Promise.all([
    listTasks(),
    domainSuppressionRepository.listDomainSuppressions(),
  ]);
  const candidates = selectReminderTasks(
    domain,
    tasks.map((task) => ({
      id: task.id,
      hostname: task.hostname,
      completed: task.completed,
      suppressedUntil: task.reminderSuppressedUntil,
    })),
    domainSuppressions,
    new Date(),
  );
  const latest = await readSession(session.tabId);
  if (
    !latest || latest.generation !== session.generation ||
    latest.documentId !== session.documentId || latest.lastUrl !== session.lastUrl ||
    !await isSourceDocumentCurrent(latest)
  ) throw new ReminderRequestError("REMINDER_STALE");
  const visibleIds = new Set(candidates.map((candidate) => candidate.id));
  return {
    generation: session.generation,
    domain,
    tasks: tasks.filter((task) => visibleIds.has(task.id)),
    domainSuppressions,
  };
}

async function reportReminderError(code: string): Promise<void> {
  console.error(code);
  try {
    await setReminderErrorBadge(true);
  } catch {
    console.error("REMINDER_BADGE_FAILED");
  }
}

async function closeSessionWindow(
  session: ReminderSession,
  dismissed: boolean,
): Promise<void> {
  const windowId = session.windowId;
  const next: ReminderSession = {
    ...session,
    windowId: null,
    reminderTabId: null,
    token: null,
    windowGeneration: null,
    pendingToken: null,
    pendingGeneration: null,
    dismissedGeneration: dismissed ? session.generation : session.dismissedGeneration,
  };
  const windows = await listWindows();
  const existingWindowIds = new Set(windows
    .map((window) => window.id)
    .filter((id): id is number => typeof id === "number"));
  const windowIds = new Set<number>();
  if (windowId !== null && existingWindowIds.has(windowId)) windowIds.add(windowId);
  for (const token of [session.token, session.pendingToken]) {
    if (!token) continue;
    for (const window of await listWindowsForToken(token)) {
      if (typeof window.id === "number" && existingWindowIds.has(window.id)) windowIds.add(window.id);
    }
  }
  for (const id of windowIds) await closeWindow(id);
  await writeSession(next);
}

async function attachPendingWindow(
  session: ReminderSession,
  token: string,
  windowId: number,
  reminderTabId: number,
  generation: number,
): Promise<ReminderSession | null> {
  const current = await readSession(session.tabId);
  if (
    !current || current.pendingToken !== token ||
    current.pendingGeneration !== generation || current.generation !== generation
  ) return null;
  if (current.windowId !== null && current.windowId !== windowId) return null;
  const attached: ReminderSession = {
    ...current,
    windowId,
    reminderTabId,
    token,
    windowGeneration: generation,
    pendingToken: null,
    pendingGeneration: null,
  };
  await writeSession(attached);
  return attached;
}

async function listWindowsForToken(token: string): Promise<chrome.windows.Window[]> {
  const [windows, contexts] = await Promise.all([listWindows(), listReminderContexts()]);
  const matchingIds = new Set(contexts
    .map(getWindowIdentity)
    .filter((identity) => identity?.token === token)
    .map((identity) => identity?.windowId));
  return windows.filter((window) => typeof window.id === "number" && matchingIds.has(window.id));
}

async function openOrFocusReminder(session: ReminderSession): Promise<void> {
  if (session.dismissedGeneration === session.generation) return;
  const [windows, contexts] = await Promise.all([listWindows(), listReminderContexts()]);
  if (session.windowId !== null) {
    const currentWindow = windows.find((window) => window.id === session.windowId);
    const identity = contexts
      .map(getWindowIdentity)
      .find((item) => item?.windowId === session.windowId);
    if (currentWindow && (!identity ||
      (identity.token === session.token && identity.sourceTabId === session.tabId))) {
      await focusWindow(session.windowId);
      if (session.reminderTabId !== null && session.token !== null) {
        try {
          await sendReminderRefresh(session.token);
        } catch {
          await reportReminderError("REMINDER_REFRESH_FAILED");
        }
      }
      return;
    }
    if (currentWindow && identity) await closeWindow(session.windowId);
    session = {
      ...session,
      windowId: null,
      reminderTabId: null,
      token: null,
      windowGeneration: null,
    };
    await writeSession(session);
  }

  if (session.pendingToken !== null) {
    const pendingContexts = contexts.map(getWindowIdentity).filter((identity) =>
      identity?.token === session.pendingToken && identity.sourceTabId === session.tabId,
    );
    const pendingWindows = pendingContexts.map((identity) =>
      windows.find((window) => window.id === identity?.windowId),
    ).filter((window): window is chrome.windows.Window => window !== undefined);
    if (pendingWindows.length > 0) {
      const identity = pendingContexts.find((item) => item?.windowId === pendingWindows[0]!.id);
      if (identity) {
        const attached = await attachPendingWindow(
          session,
          session.pendingToken,
          pendingWindows[0]!.id!,
          identity.reminderTabId,
          identity.generation,
        );
        if (attached) {
          await focusWindow(attached.windowId!);
          return;
        }
      }
      for (const duplicate of pendingWindows.slice(1)) {
        if (typeof duplicate.id === "number") await closeWindow(duplicate.id);
      }
      return;
    }
    if (session.pendingGeneration === session.generation) {
      await reportReminderError("REMINDER_WINDOW_PENDING");
      return;
    }
    session = {
      ...session,
      pendingToken: null,
      pendingGeneration: null,
    };
    await writeSession(session);
  }

  const token = crypto.randomUUID();
  const pending: ReminderSession = {
    ...session,
    pendingToken: token,
    pendingGeneration: session.generation,
  };
  await writeSession(pending);
  let created: { windowId: number; reminderTabId: number };
  try {
    created = await createReminderWindow(pending.tabId, pending.generation, token);
  } catch (error) {
    if (error instanceof ReminderWindowCreationError && !error.windowMayExist) {
      const current = await readSession(pending.tabId);
      if (
        current?.pendingToken === token &&
        current.pendingGeneration === pending.generation &&
        current.generation === pending.generation
      ) {
        await writeSession({
          ...current,
          pendingToken: null,
          pendingGeneration: null,
        });
      }
    }
    throw error;
  }
  const attached = await attachPendingWindow(
    pending,
    token,
    created.windowId,
    created.reminderTabId,
    pending.generation,
  );
  if (!attached) {
    const current = await readSession(pending.tabId);
    if (current?.token !== token || current.windowId !== created.windowId) {
      await closeWindow(created.windowId);
      return;
    }
  }
  try {
    await setReminderErrorBadge(false);
  } catch {
    console.error("REMINDER_BADGE_CLEAR_FAILED");
  }
}

async function evaluateReminder(session: ReminderSession): Promise<void> {
  const current = await readSession(session.tabId);
  if (
    !current || current.generation !== session.generation ||
    current.documentId !== session.documentId || current.lastUrl !== session.lastUrl
  ) return;
  if (!await isSourceDocumentCurrent(current)) return;
  const view = await getReminderView(current);
  if (view.tasks.length === 0) {
    if (current.windowId !== null || current.pendingToken !== null) {
      await closeSessionWindow(current, false);
    }
    return;
  }
  await openOrFocusReminder(current);
}

async function handleNavigation(
  kind: NavigationKind,
  details: chrome.webNavigation.WebNavigationFramedCallbackDetails,
): Promise<void> {
  if (details.frameId !== 0 || !Number.isSafeInteger(details.tabId) || details.tabId < 0) return;
  if (
    typeof details.url !== "string" || !isHttpUrl(details.url) ||
    typeof details.documentId !== "string" || !details.documentId
  ) return;
  const url = details.url;
  const documentId = details.documentId;
  await serializeForTab(details.tabId, async () => {
    const current = await readSession(details.tabId);
    let next: ReminderSession;
    if (kind === "completed") {
      if (current && current.documentId === documentId) {
        next = { ...current, lastUrl: url };
      } else {
        next = makeSession(details.tabId, documentId, url, (current?.generation ?? 0) + 1);
        if (current) {
          next.windowId = current.windowId;
          next.reminderTabId = current.reminderTabId;
          next.token = current.token;
          next.windowGeneration = current.windowGeneration;
          next.pendingToken = current.pendingToken;
          next.pendingGeneration = current.pendingGeneration;
        }
      }
      await writeSession(next);
      await evaluateReminder(next);
      return;
    }

    if (!current || current.documentId !== documentId) {
      const unknown = makeSession(
        details.tabId,
        documentId,
        url,
        (current?.generation ?? 0) + 1,
      );
      if (current) {
        unknown.windowId = current.windowId;
        unknown.reminderTabId = current.reminderTabId;
        unknown.token = current.token;
        unknown.windowGeneration = current.windowGeneration;
      }
      await writeSession(unknown);
      await reportReminderError("REMINDER_NAVIGATION_STATE_UNKNOWN");
      return;
    }

    const decision = getNavigationDecision(kind, current.lastUrl, url);
    if (decision === "unknown") {
      await reportReminderError("REMINDER_NAVIGATION_STATE_UNKNOWN");
      return;
    }
    if (decision === "ignore") return;
    next = {
      ...current,
      lastUrl: url,
      generation: current.generation + 1,
      dismissedGeneration: null,
    };
    if (!Number.isSafeInteger(next.generation)) throw new Error("REMINDER_GENERATION_INVALID");
    await writeSession(next);
    await evaluateReminder(next);
  });
}

async function onTabRemoved(tabId: number): Promise<void> {
  await serializeForTab(tabId, async () => {
    const session = await readSession(tabId);
    if (!session) return;
    await closeSessionWindow(session, false);
    await removeSessionValue(sessionKey(tabId));
  });
}

async function onWindowRemoved(windowId: number): Promise<void> {
  const sessions = await listSessions();
  for (const session of sessions.filter((item) => item.windowId === windowId)) {
    await serializeForTab(session.tabId, async () => {
      const current = await readSession(session.tabId);
      if (!current || current.windowId !== windowId) return;
      await writeSession({
        ...current,
        windowId: null,
        reminderTabId: null,
        token: null,
        windowGeneration: null,
        dismissedGeneration: current.generation,
      });
    });
  }
}

async function reconcileWindows(): Promise<void> {
  const [sessions, windows, contexts] = await Promise.all([
    listSessions(), listWindows(), listReminderContexts(),
  ]);
  const reminderContexts = contexts.map(getWindowIdentity)
    .filter((identity) => identity !== null);
  for (const session of sessions) {
    await serializeForTab(session.tabId, async () => {
      const current = await readSession(session.tabId);
      if (!current) return;
      try {
        await getTab(current.tabId);
      } catch (error) {
        if (!isMissingTabError(error)) throw error;
        await closeSessionWindow(current, false);
        await removeSessionValue(sessionKey(current.tabId));
        return;
      }
      const matching = reminderContexts.filter((identity) =>
        identity.sourceTabId === current.tabId &&
        (identity.token === current.token || identity.token === current.pendingToken),
      );
      if (matching.length > 0 && current.pendingToken !== null) {
        await attachPendingWindow(
          current,
          current.pendingToken,
          matching[0]!.windowId,
          matching[0]!.reminderTabId,
          matching[0]!.generation,
        );
      } else if (current.windowId !== null && !windows.some((window) => window.id === current.windowId)) {
        await writeSession({
          ...current,
          windowId: null,
          reminderTabId: null,
          token: null,
          windowGeneration: null,
          dismissedGeneration: current.generation,
        });
      }
      for (const duplicate of matching.slice(1)) {
        await closeWindow(duplicate.windowId);
      }
    });
  }
  const latest = await listSessions();
  for (const identity of reminderContexts) {
    const session = latest.find((item) =>
      item.tabId === identity.sourceTabId &&
      (item.token === identity.token || item.pendingToken === identity.token),
    );
    if (!session) await closeWindow(identity.windowId);
  }
}

async function authenticateReminderSender(
  token: string,
  sender: chrome.runtime.MessageSender,
): Promise<{ session: ReminderSession; identity: ReminderIdentity; windowId: number; reminderTabId: number }> {
  const identity = readReminderIdentity(sender);
  const senderWindowId = sender.tab?.windowId;
  const reminderTabId = sender.tab?.id;
  if (
    identity.token !== token ||
    typeof senderWindowId !== "number" || typeof reminderTabId !== "number"
  ) throw new ReminderRequestError("UNAUTHORIZED");
  return serializeForTab(identity.sourceTabId, async () => {
    const session = await readSession(identity.sourceTabId);
    if (!session) throw new ReminderRequestError("REMINDER_STALE");
    if (
      session.pendingToken === token && session.pendingGeneration === session.generation &&
      identity.generation === session.generation
    ) {
      const attached = await attachPendingWindow(
        session,
        token,
        senderWindowId,
        reminderTabId,
        identity.generation,
      );
      if (!attached) throw new ReminderRequestError("UNAUTHORIZED");
      return { session: attached, identity, windowId: senderWindowId, reminderTabId };
    }
    if (
      session.token !== token || session.windowId !== senderWindowId ||
      session.reminderTabId !== reminderTabId || session.windowGeneration !== identity.generation
    ) throw new ReminderRequestError("UNAUTHORIZED");
    return { session, identity, windowId: senderWindowId, reminderTabId };
  });
}

async function closeUnmatchedReminder(
  token: string,
  sender: chrome.runtime.MessageSender,
): Promise<void> {
  const identity = readReminderIdentity(sender);
  const windowId = sender.tab?.windowId;
  const reminderTabId = sender.tab?.id;
  if (
    identity.token !== token || sender.frameId !== 0 ||
    typeof windowId !== "number" || typeof reminderTabId !== "number"
  ) return;
  await serializeForTab(identity.sourceTabId, async () => {
    const session = await readSession(identity.sourceTabId);
    if (
      session && (session.token === token || session.pendingToken === token ||
        session.windowId === windowId)
    ) return;
    const [windows, contexts] = await Promise.all([listWindows(), listReminderContexts()]);
    const window = windows.find((item) => item.id === windowId);
    const context = contexts.map(getWindowIdentity).find((item) =>
      item?.windowId === windowId && item.reminderTabId === reminderTabId &&
      item.sourceTabId === identity.sourceTabId && item.generation === identity.generation &&
      item.token === token,
    );
    if (
      context && window?.type === "popup" && window.tabs?.length === 1 &&
      window.tabs[0]?.id === reminderTabId
    ) await closeWindow(windowId);
  });
}

async function getReminderViewForSender(
  token: string,
  sender: chrome.runtime.MessageSender,
): Promise<ReminderView> {
  let authenticated: Awaited<ReturnType<typeof authenticateReminderSender>>;
  try {
    authenticated = await authenticateReminderSender(token, sender);
  } catch (error) {
    if (
      error instanceof ReminderRequestError &&
      (error.code === "UNAUTHORIZED" || error.code === "REMINDER_STALE")
    ) await closeUnmatchedReminder(token, sender);
    throw error;
  }
  const view = await getReminderView(authenticated.session);
  if (view.tasks.length === 0) {
    await serializeForTab(authenticated.session.tabId, async () => {
      const current = await readSession(authenticated.session.tabId);
      if (
        current && current.token === token &&
        current.generation === authenticated.session.generation
      ) await closeSessionWindow(current, false);
    });
  }
  return view;
}

async function closeReminderForSender(
  token: string,
  sender: chrome.runtime.MessageSender,
): Promise<null> {
  const authenticated = await authenticateReminderSender(token, sender);
  await serializeForTab(authenticated.session.tabId, async () => {
    const current = await readSession(authenticated.session.tabId);
    if (!current || current.token !== token || current.windowId !== authenticated.windowId) {
      throw new ReminderRequestError("REMINDER_STALE");
    }
    await closeSessionWindow(current, true);
  });
  return null;
}

function readSuppressionUpdate(payload: unknown): {
  kind: "task";
  id: string;
  expectedRevision: number;
  until: string | null;
} | {
  kind: "domain";
  hostname: string;
  domain: DomainKey;
  until: string | null;
} {
  if (!isRecord(payload) || (payload.until !== null && typeof payload.until !== "string")) {
    throw new ReminderRequestError("INVALID_REQUEST");
  }
  if (
    payload.kind === "task" && typeof payload.id === "string" &&
    typeof payload.expectedRevision === "number" && Number.isSafeInteger(payload.expectedRevision)
  ) {
    return { kind: "task", id: payload.id, expectedRevision: payload.expectedRevision, until: payload.until };
  }
  if (
    payload.kind === "domain" && typeof payload.hostname === "string" &&
    isRecord(payload.domain) &&
    (payload.domain.kind === "domain" || payload.domain.kind === "host") &&
    typeof payload.domain.value === "string"
  ) {
    return {
      kind: "domain",
      hostname: payload.hostname,
      domain: { kind: payload.domain.kind, value: payload.domain.value },
      until: payload.until,
    };
  }
  throw new ReminderRequestError("INVALID_REQUEST");
}

async function updateReminderSuppression(
  payload: unknown,
  sender: chrome.runtime.MessageSender,
): Promise<null> {
  if (!isRecord(payload)) throw new ReminderRequestError("INVALID_REQUEST");
  const token = readToken({ token: payload.reminderToken });
  const authenticated = await authenticateReminderSender(token, sender);
  const view = await getReminderView(authenticated.session);
  const target = readSuppressionUpdate(payload.update);
  if (target.kind === "task") {
    const task = view.tasks.find((candidate) =>
      candidate.id === target.id && candidate.revision === target.expectedRevision,
    );
    if (!task) throw new ReminderRequestError("UNAUTHORIZED");
    await setTaskSuppression(task.id, task.revision, target.until);
  } else {
    const pageDomain = view.domain;
    const requestedDomain = getDomainKeyFromHostname(target.hostname);
    if (
      !sameDomainKey(pageDomain, target.domain) ||
      !sameDomainKey(pageDomain, requestedDomain)
    ) throw new TaskRepositoryError("INVALID_DOMAIN");
    await domainSuppressionRepository.updateDomainSuppression(target.hostname, target.until);
  }
  await serializeForTab(authenticated.session.tabId, async () => {
    const current = await readSession(authenticated.session.tabId);
    if (current?.generation === authenticated.session.generation) await evaluateReminder(current);
  });
  return null;
}

export async function handleReminderRequest(
  kind: string,
  payload: unknown,
  sender: chrome.runtime.MessageSender,
): Promise<unknown> {
  if (kind === "REMINDER_LOAD") return getReminderViewForSender(readToken(payload), sender);
  if (kind === "REMINDER_CLOSE") return closeReminderForSender(readToken(payload), sender);
  if (kind === "REMINDER_SUPPRESSION_UPDATE") return updateReminderSuppression(payload, sender);
  throw new ReminderRequestError("INVALID_REQUEST");
}

export function registerReminderController(): void {
  const handle = (kind: NavigationKind, details: chrome.webNavigation.WebNavigationFramedCallbackDetails) => {
    void handleNavigation(kind, details).catch(() => reportReminderError("REMINDER_NAVIGATION_FAILED"));
  };
  registerNavigationListeners({
    completed: (details) => handle("completed", details),
    history: (details) => handle("history", details),
    fragment: (details) => handle("fragment", details),
  });
  registerTabRemovedListener((tabId) => {
    void onTabRemoved(tabId).catch(() => reportReminderError("REMINDER_TAB_CLEANUP_FAILED"));
  });
  registerWindowRemovedListener((windowId) => {
    void onWindowRemoved(windowId).catch(() => reportReminderError("REMINDER_WINDOW_CLEANUP_FAILED"));
  });
  registerWindowCreatedListener(() => {
    void reconcileWindows().catch(() => reportReminderError("REMINDER_RECOVERY_FAILED"));
  });
  registerStartupListener(() => {
    void reconcileWindows().catch(() => reportReminderError("REMINDER_RECOVERY_FAILED"));
  });
  void reconcileWindows().catch(() => reportReminderError("REMINDER_RECOVERY_FAILED"));
}
