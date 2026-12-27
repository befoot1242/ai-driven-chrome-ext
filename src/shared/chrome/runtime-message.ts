// @trace DD-communication-001-拡張機能内通信

export async function sendRuntimeMessage(message: unknown): Promise<unknown> {
  return chrome.runtime.sendMessage(message);
}
