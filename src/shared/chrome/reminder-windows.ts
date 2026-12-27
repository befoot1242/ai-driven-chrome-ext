// @trace DD-reminder-001-対象ドメインのリマインド DD-communication-001-拡張機能内通信

export class ReminderWindowCreationError extends Error {
  constructor(
    public readonly windowMayExist: boolean,
    public readonly originalError: unknown,
  ) {
    super("REMINDER_WINDOW_CREATE_FAILED");
    this.name = "ReminderWindowCreationError";
  }
}

export function registerNavigationListeners(handlers: {
  completed(details: chrome.webNavigation.WebNavigationFramedCallbackDetails): void;
  history(details: chrome.webNavigation.WebNavigationTransitionCallbackDetails): void;
  fragment(details: chrome.webNavigation.WebNavigationTransitionCallbackDetails): void;
}): void {
  chrome.webNavigation.onCompleted.addListener(handlers.completed);
  chrome.webNavigation.onHistoryStateUpdated.addListener(handlers.history);
  chrome.webNavigation.onReferenceFragmentUpdated.addListener(handlers.fragment);
}

export function registerTabRemovedListener(
  listener: Parameters<typeof chrome.tabs.onRemoved.addListener>[0],
): void {
  chrome.tabs.onRemoved.addListener(listener);
}

export function registerWindowRemovedListener(
  listener: Parameters<typeof chrome.windows.onRemoved.addListener>[0],
): void {
  chrome.windows.onRemoved.addListener(listener);
}

export function registerWindowCreatedListener(
  listener: Parameters<typeof chrome.windows.onCreated.addListener>[0],
): void {
  chrome.windows.onCreated.addListener(listener);
}

export function registerStartupListener(listener: () => void): void {
  chrome.runtime.onStartup.addListener(listener);
}

export function registerReminderRefreshListener(listener: (token: string) => void): () => void {
  const handler: Parameters<typeof chrome.runtime.onMessage.addListener>[0] = (message, sender) => {
    if (
      sender.id !== chrome.runtime.id || typeof message !== "object" || message === null ||
      !("kind" in message) || message.kind !== "REMINDER_REFRESH" ||
      !("token" in message) || typeof message.token !== "string"
    ) return;
    listener(message.token);
  };
  chrome.runtime.onMessage.addListener(handler);
  return () => chrome.runtime.onMessage.removeListener(handler);
}

export async function readSessionValue(key: string): Promise<unknown> {
  const values = await chrome.storage.session.get(key);
  return values[key];
}

export async function readAllSessionValues(): Promise<Record<string, unknown>> {
  return chrome.storage.session.get(null);
}

export async function writeSessionValue(key: string, value: unknown): Promise<void> {
  await chrome.storage.session.set({ [key]: value });
}

export async function removeSessionValue(key: string): Promise<void> {
  await chrome.storage.session.remove(key);
}

export async function createReminderWindow(
  sourceTabId: number,
  generation: number,
  token: string,
): Promise<{ windowId: number; reminderTabId: number }> {
  const query = new URLSearchParams({
    sourceTabId: String(sourceTabId),
    generation: String(generation),
    token,
  });
  let window: chrome.windows.Window | undefined;
  try {
    window = await chrome.windows.create({
      url: `reminder/index.html?${query.toString()}`,
      type: "popup",
      width: 560,
      height: 720,
      focused: true,
    });
  } catch (error) {
    throw new ReminderWindowCreationError(false, error);
  }
  if (!window || typeof window.id !== "number") {
    throw new ReminderWindowCreationError(true, new Error("REMINDER_WINDOW_ID_MISSING"));
  }
  try {
    const tabs = await chrome.tabs.query({ windowId: window.id });
    const reminderTabId = tabs.find((tab) => typeof tab.id === "number")?.id;
    if (typeof reminderTabId !== "number") throw new Error("REMINDER_TAB_CREATE_FAILED");
    return { windowId: window.id, reminderTabId };
  } catch (error) {
    try {
      await closeWindow(window.id);
    } catch (closeError) {
      throw new ReminderWindowCreationError(true, closeError);
    }
    throw new ReminderWindowCreationError(false, error);
  }
}

export async function listWindows(): Promise<chrome.windows.Window[]> {
  return chrome.windows.getAll({ populate: true });
}

export async function listReminderContexts(): Promise<chrome.runtime.ExtensionContext[]> {
  const extensionOrigin = new URL(chrome.runtime.getURL("")).origin;
  const contexts = await chrome.runtime.getContexts({
    contextTypes: [chrome.runtime.ContextType.TAB],
  });
  return contexts.filter((context) => {
    if (context.frameId !== 0 || !context.documentUrl) return false;
    const url = new URL(context.documentUrl);
    return url.origin === extensionOrigin && url.pathname === "/reminder/index.html";
  });
}

export async function focusWindow(windowId: number): Promise<void> {
  await chrome.windows.update(windowId, { focused: true });
}

export async function closeWindow(windowId: number): Promise<void> {
  await chrome.windows.remove(windowId);
}

export async function sendReminderRefresh(token: string): Promise<void> {
  await chrome.runtime.sendMessage({ kind: "REMINDER_REFRESH", token });
}

export async function getMainFrameDocument(tabId: number): Promise<{
  documentId: string;
  url: string;
} | null> {
  const frames = await chrome.webNavigation.getAllFrames({ tabId });
  const mainFrame = frames?.find((frame) => frame.frameId === 0);
  if (!mainFrame || typeof mainFrame.documentId !== "string") return null;
  return { documentId: mainFrame.documentId, url: mainFrame.url };
}

export async function getTab(
  tabId: number,
): Promise<chrome.tabs.Tab> {
  return chrome.tabs.get(tabId);
}

export async function setReminderErrorBadge(active: boolean): Promise<void> {
  await chrome.action.setBadgeText({ text: active ? "!" : "" });
  if (active) {
    await chrome.action.setTitle({ title: "リマインド画面を確認できませんでした。次のページ遷移で再試行します。" });
  } else {
    await chrome.action.setTitle({ title: "タスク管理" });
  }
}
