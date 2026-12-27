// @trace TS-001-タスク登録と撮影 TS-002-タスク管理と端末内保存
import { createServer } from "node:http";
import { resolve } from "node:path";
import { build } from "vite";
import { expect, test } from "./extension-fixture";

test.describe("TS-001-タスク登録と撮影 登録画面起動の補助確認", () => {
  test("対象ページの登録と、進行中の別登録の拒否を確認する", async ({ extensionContext, extensionId }) => {
    const server = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end([
        "<!doctype html><title>登録試験</title>",
        "<style>html,body{margin:0}main{height:2400px;background:linear-gradient(#123456,#abcdef)}</style>",
        "<main>試験ページ</main>",
      ].join(""));
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("試験サーバーのポートを取得できません。");
      const origin = `http://127.0.0.1:${address.port}`;
      const page = await extensionContext.newPage();
      await page.goto(`${origin}/first?test=1`);
      await page.bringToFront();
      const worker = extensionContext.serviceWorkers()[0];
      if (!worker) throw new Error("Service Worker が見つかりません。");
      const serviceWorker = worker;
      const commands = await worker.evaluate(() => chrome.commands.getAll());
      expect(commands).toContainEqual(expect.objectContaining({ name: "open-registration", shortcut: "Ctrl+Shift+Y" }));
      const tab = await worker.evaluate(async () => {
        const activeTab = (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
        return activeTab?.id === undefined ? null : { id: activeTab.id, windowId: activeTab.windowId };
      });
      if (!tab) throw new Error("試験タブを取得できません。");
      const output = await build({
        configFile: false,
        logLevel: "silent",
        build: {
          write: false,
          rollupOptions: {
            input: resolve("src/background/registration-controller.ts"),
            preserveEntrySignatures: "strict",
            output: { format: "iife", name: "__testRegistrationController" },
          },
        },
      });
      if (Array.isArray(output) || !("output" in output)) throw new Error("試験用ビルドを取得できません。");
      const bundle = output.output.find((item) => item.type === "chunk");
      if (!bundle || bundle.type !== "chunk") throw new Error("試験用コードを取得できません。");
      const helper = await extensionContext.newPage();
      await helper.goto(`chrome-extension://${extensionId}/options/index.html`);
      const debuggerSession = await extensionContext.newCDPSession(helper);
      try {
        const result = await debuggerSession.send("Runtime.evaluate", {
          expression: bundle.code,
          allowUnsafeEvalBlockedByCSP: true,
        });
        if (result.exceptionDetails) throw new Error("試験用コードを実行できません。");
      } finally {
        await debuggerSession.detach();
      }
      const registrationPromise = extensionContext.waitForEvent("page");
      await helper.evaluate(async (tab) => {
        const controller = (
          globalThis as typeof globalThis & {
            __testRegistrationController: typeof import("../../src/background/registration-controller");
          }
        ).__testRegistrationController;
        await controller.beginRegistration(tab);
      }, { id: tab.id, windowId: tab.windowId, url: page.url() });
      const registration = await registrationPromise;
      await expect(registration).toHaveURL(/registration\/index\.html/);
      await expect(registration.getByTestId("edit-url")).toHaveValue(`${origin}/first?test=1`);
      await expect(registration.getByTestId("edit-url")).toBeDisabled();
      await expect(registration.getByTestId("capture-scope")).toHaveValue("visible");
      await registration.getByTestId("capture-scope").selectOption("loaded-page");
      await expect(registration.getByTestId("capture-scope")).toHaveValue("loaded-page");
      await registration.getByTestId("capture-scope").selectOption("visible");
      const operationId = new URL(registration.url()).searchParams.get("operation");
      if (!operationId) throw new Error("登録操作のIDを取得できません。");
      const activeOperation = await registration.evaluate(async () => {
        const response: unknown = await chrome.runtime.sendMessage({
          version: 1, requestId: crypto.randomUUID(), kind: "GET_ACTIVE_DRAFT", payload: null,
        });
        if (typeof response !== "object" || response === null || !("payload" in response) ||
          typeof response.payload !== "object" || response.payload === null ||
          !("active" in response.payload) || typeof response.payload.active !== "object" ||
          response.payload.active === null || !("operation" in response.payload.active) ||
          typeof response.payload.active.operation !== "object" ||
          response.payload.active.operation === null ||
          !("id" in response.payload.active.operation) ||
          !("generation" in response.payload.active.operation)) {
          throw new Error("登録操作を取得できません。");
        }
        return {
          id: response.payload.active.operation.id,
          generation: response.payload.active.operation.generation,
        };
      });
      if (activeOperation.id !== operationId || typeof activeOperation.generation !== "number") {
        throw new Error("登録操作のIDまたは世代が一致しません。");
      }
      async function sendCapturePageCommand(
        command: { action: "begin" | "end"; captureId: string } |
          { action: "scroll"; captureId: string; x: number; y: number },
      ): Promise<unknown> {
        return registration.evaluate(async ({ operation, captureCommand }) =>
          chrome.runtime.sendMessage({
            version: 1,
            requestId: crypto.randomUUID(),
            kind: "CAPTURE_PAGE",
            payload: { operation, command: captureCommand },
          }), {
          operation: activeOperation,
          captureCommand: command,
        });
      }
      const captureId = crypto.randomUUID();
      await page.bringToFront();
      const captureStart = await sendCapturePageCommand({ action: "begin", captureId });
      expect(captureStart).toMatchObject({
        ok: true,
        payload: {
          ok: true,
          action: "begin",
          captureId,
          geometry: { documentHeight: expect.any(Number), viewportHeight: expect.any(Number) },
        },
      });
      const captureMove = await sendCapturePageCommand({ action: "scroll", captureId, x: 0, y: 600 });
      expect(captureMove).toMatchObject({
        ok: true,
        payload: { ok: true, action: "scroll", captureId, x: 0, y: 600 },
      });
      const captureEnd = await sendCapturePageCommand({ action: "end", captureId });
      expect(captureEnd).toMatchObject({
        ok: true,
        payload: { ok: true, action: "end", captureId, restored: true, stable: true },
      });
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
      const mutationCaptureId = crypto.randomUUID();
      const mutationStart = await sendCapturePageCommand({
        action: "begin", captureId: mutationCaptureId,
      });
      expect(mutationStart).toMatchObject({
        ok: true, payload: { ok: true, action: "begin", captureId: mutationCaptureId },
      });
      await page.evaluate(() => {
        const content = document.createElement("p");
        content.textContent = "changed while capturing";
        document.querySelector("main")?.append(content);
      });
      const mutationMove = await sendCapturePageCommand({
        action: "scroll", captureId: mutationCaptureId, x: 0, y: 600,
      });
      expect(mutationMove).toMatchObject({
        ok: true, payload: { ok: false, code: "PAGE_CHANGED" },
      });
      const mutationEnd = await sendCapturePageCommand({
        action: "end", captureId: mutationCaptureId,
      });
      expect(mutationEnd).toMatchObject({
        ok: true,
        payload: { ok: true, action: "end", captureId: mutationCaptureId, restored: true, stable: false },
      });
      await page.evaluate(() => {
        const fixed = document.createElement("div");
        fixed.style.position = "fixed";
        fixed.textContent = "fixed content";
        document.body.append(fixed);
      });
      const unsupportedCapture = await sendCapturePageCommand({
        action: "begin", captureId: crypto.randomUUID(),
      });
      expect(unsupportedCapture).toMatchObject({
        ok: true,
        payload: { ok: false, code: "UNSUPPORTED_PAGE" },
      });
      const captureTarget = await worker.evaluate(async (id) => {
        const key = `capture-target:${id}`;
        return (await chrome.storage.session.get(key))[key];
      }, operationId);
      expect(captureTarget).toMatchObject({
        tabId: tab.id,
        windowId: tab.windowId,
        url: `${origin}/first?test=1`,
      });
      expect(captureTarget).toHaveProperty("documentId", expect.any(String));
      await registration.getByTestId("edit-name").fill("最初のページのタスク");
      await expect(registration.getByTestId("draft-status")).toHaveText("保存済み");
      const duplicate = await extensionContext.newPage();
      await duplicate.goto(registration.url());
      await expect(duplicate.getByTestId("registration-error")).toContainText("別の画面");
      await expect(duplicate.getByTestId("edit-name")).toHaveCount(0);
      await duplicate.close();

      const other = await extensionContext.newPage();
      await other.goto(`${origin}/second`);
      await other.bringToFront();
      const otherTab = await worker.evaluate(async () => {
        const activeTab = (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
        return activeTab?.id === undefined ? null : { id: activeTab.id, windowId: activeTab.windowId };
      });
      if (!otherTab) throw new Error("別の試験タブを取得できません。");
      const blockedPromise = extensionContext.waitForEvent("page");
      await helper.evaluate(async (tab) => {
        const controller = (
          globalThis as typeof globalThis & {
            __testRegistrationController: typeof import("../../src/background/registration-controller");
          }
        ).__testRegistrationController;
        await controller.beginRegistration(tab);
      }, { id: otherTab.id, windowId: otherTab.windowId, url: other.url() });
      const blocked = await blockedPromise;
      await expect(blocked.getByTestId("registration-error")).toContainText("進行中");
      await expect(registration.getByTestId("edit-name")).toHaveValue("最初のページのタスク");
      await blocked.close();

      await registration.getByTestId("edit-save").click();
      await expect.poll(() => registration.isClosed()).toBe(true);
      async function storedCaptureTarget(id: string): Promise<unknown> {
        return serviceWorker.evaluate(async (operationId) => {
          const key = `capture-target:${operationId}`;
          return (await chrome.storage.session.get(key))[key] ?? null;
        }, id);
      }
      await expect.poll(() => storedCaptureTarget(operationId)).toBeNull();
      const popup = await extensionContext.newPage();
      await popup.goto(`chrome-extension://${extensionId}/popup/index.html`);
      await expect(popup.getByTestId("task-item")).toContainText("最初のページのタスク");
      await popup.getByTestId("task-edit").click();
      await expect(popup.getByTestId("edit-url")).toHaveValue(`${origin}/first?test=1`);
      await popup.getByTestId("edit-cancel").click();

      const discardedPromise = extensionContext.waitForEvent("page");
      await helper.evaluate(async (target) => {
        const controller = (
          globalThis as typeof globalThis & {
            __testRegistrationController: typeof import("../../src/background/registration-controller");
          }
        ).__testRegistrationController;
        await controller.beginRegistration(target);
      }, { ...tab, url: page.url() });
      const discardedRegistration = await discardedPromise;
      const discardedOperationId = new URL(discardedRegistration.url()).searchParams.get("operation");
      if (!discardedOperationId) throw new Error("取消する登録操作のIDを取得できません。");
      await discardedRegistration.getByTestId("edit-cancel").click();
      await expect.poll(() => discardedRegistration.isClosed()).toBe(true);
      await expect.poll(() => storedCaptureTarget(discardedOperationId)).toBeNull();
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });
});
