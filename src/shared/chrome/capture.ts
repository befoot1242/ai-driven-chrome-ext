// @trace DD-capture-001-ページ撮影 DD-communication-001-拡張機能内通信

export interface CaptureTarget {
  tabId: number;
  windowId: number;
  documentId: string;
  url: string;
}

export interface ActiveCaptureTab {
  id: number;
  url: string;
}

const TARGET_PREFIX = "capture-target:";

export async function readCaptureTarget(operationId: string): Promise<unknown> {
  const key = `${TARGET_PREFIX}${operationId}`;
  const values = await chrome.storage.session.get(key);
  return values[key];
}

export async function saveCaptureTarget(operationId: string, target: CaptureTarget): Promise<void> {
  await chrome.storage.session.set({ [`${TARGET_PREFIX}${operationId}`]: target });
}

export async function removeCaptureTarget(operationId: string): Promise<void> {
  await chrome.storage.session.remove(`${TARGET_PREFIX}${operationId}`);
}

export async function getCaptureTarget(
  tab: Pick<chrome.tabs.Tab, "id" | "windowId" | "url"> | undefined,
): Promise<CaptureTarget | null> {
  if (
    !tab || typeof tab.id !== "number" || typeof tab.windowId !== "number" ||
    typeof tab.url !== "string"
  ) return null;

  const url = new URL(tab.url);
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const frames = await chrome.webNavigation.getAllFrames({ tabId: tab.id });
  const mainFrame = frames?.find((frame) => frame.frameId === 0);
  if (!mainFrame || typeof mainFrame.documentId !== "string" || mainFrame.url !== url.href) return null;
  return { tabId: tab.id, windowId: tab.windowId, documentId: mainFrame.documentId, url: url.href };
}

export async function getActiveCaptureTab(): Promise<ActiveCaptureTab | null> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (
    !tab || typeof tab.id !== "number" || typeof tab.url !== "string" ||
    !/^https?:\/\//i.test(tab.url)
  ) return null;
  return { id: tab.id, url: new URL(tab.url).href };
}

export async function getCaptureTargetByTabId(tabId: number): Promise<CaptureTarget | null> {
  return getCaptureTarget(await chrome.tabs.get(tabId));
}

export async function openCaptureTab(url: string): Promise<void> {
  await chrome.tabs.create({ url, active: true });
}

export async function isCaptureTargetCurrent(target: CaptureTarget): Promise<boolean> {
  try {
    const tab = await chrome.tabs.get(target.tabId);
    if (tab.windowId !== target.windowId || tab.url !== target.url) return false;
    const [activeTabs, frames] = await Promise.all([
      chrome.tabs.query({ active: true, windowId: target.windowId }),
      chrome.webNavigation.getAllFrames({ tabId: target.tabId }),
    ]);
    const mainFrame = frames?.find((frame) => frame.frameId === 0);
    return activeTabs.some((active) => active.id === target.tabId) &&
      mainFrame?.documentId === target.documentId &&
      mainFrame.url === target.url;
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    console.error("CAPTURE_TARGET_CHECK_FAILED");
    return false;
  }
}

export async function getTabCaptureStreamId(tabId: number): Promise<string> {
  return new Promise((resolve, reject) => {
    chrome.tabCapture.getMediaStreamId({ targetTabId: tabId }, (streamId) => {
      const error = chrome.runtime.lastError;
      if (error) {
        reject(new Error(error.message ?? "TAB_CAPTURE_FAILED"));
      } else if (typeof streamId !== "string" || streamId.length === 0) {
        reject(new Error("TAB_CAPTURE_FAILED"));
      } else {
        resolve(streamId);
      }
    });
  });
}
