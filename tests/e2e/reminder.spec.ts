// @trace TS-003-リマインドと停止設定
import { createServer, type Server } from "node:http";
import type { BrowserContext, Page } from "@playwright/test";
import { expect, test } from "./extension-fixture";

async function seed(page: Page, extensionId: string): Promise<void> {
  await page.goto(`chrome-extension://${extensionId}/options/index.html`);
  await page.evaluate(async () => new Promise<void>((resolve, reject) => {
    const request = indexedDB.open("task-management", 2);
    request.onupgradeneeded = () => {
      const database = request.result;
      const tasks = database.createObjectStore("tasks", { keyPath: "id" });
      database.createObjectStore("images", { keyPath: "id" }).createIndex("taskId", "taskId");
      database.createObjectStore("domain_suppressions", { keyPath: "hostname" });
      database.createObjectStore("edit_drafts", { keyPath: "id" });
      database.createObjectStore("capture_temp", { keyPath: "requestId" })
        .createIndex("owner", ["owner.kind", "owner.id"]);
      database.createObjectStore("active_operation");
      tasks.put({
        id: "reminder-task", url: "http://127.0.0.1/", hostname: "127.0.0.1",
        name: "リマインド対象", dueDate: "2099-12-31", detail: "対象ページの確認",
        completed: false, createdAt: "2026-01-01T00:00:00.000Z",
        reminderSuppressedUntil: null, revision: 1,
      });
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      request.result.close();
      resolve();
    };
  }));
}

async function startTestServer(): Promise<{ server: Server; origin: string }> {
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end("<!doctype html><title>Reminder test page</title><main>Source page</main>");
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("テスト用サーバーを起動できません。");
  return { server, origin: `http://127.0.0.1:${address.port}` };
}

async function stopTestServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
}

async function readTask(page: Page, extensionId: string): Promise<unknown> {
  await page.goto(`chrome-extension://${extensionId}/options/index.html`);
  return page.evaluate(async () => new Promise((resolve, reject) => {
    const request = indexedDB.open("task-management");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const database = request.result;
      const transaction = database.transaction("tasks", "readonly");
      const task = transaction.objectStore("tasks").get("reminder-task");
      transaction.oncomplete = () => {
        database.close();
        resolve(task.result);
      };
      transaction.onabort = () => {
        database.close();
        reject(transaction.error);
      };
    };
  }));
}

async function readDomainSuppressions(page: Page, extensionId: string): Promise<unknown> {
  await page.goto(`chrome-extension://${extensionId}/options/index.html`);
  return page.evaluate(async () => new Promise((resolve, reject) => {
    const request = indexedDB.open("task-management");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const database = request.result;
      const transaction = database.transaction("domain_suppressions", "readonly");
      const suppressions = transaction.objectStore("domain_suppressions").getAll();
      transaction.oncomplete = () => {
        database.close();
        resolve(suppressions.result);
      };
      transaction.onabort = () => {
        database.close();
        reject(transaction.error);
      };
    };
  }));
}

async function waitForReminderPage(context: BrowserContext): Promise<Page> {
  await expect.poll(() =>
    context.pages().some((page) => page.url().includes("/reminder/index.html")),
  ).toBe(true);
  const reminder = context.pages().find((page) => page.url().includes("/reminder/index.html"));
  if (!reminder) throw new Error("リマインド画面が見つかりません。");
  return reminder;
}

test.describe("TS-003-リマインドと停止設定 リマインド画面", () => {
  test("作成イベント後に起動した対応不明の画面を閉じ、正規画面を保持する", async ({
    extensionContext, extensionId,
  }) => {
    const { server, origin } = await startTestServer();
    let setup: Page | undefined;
    let source: Page | undefined;
    let observer: Page | undefined;
    try {
      setup = await extensionContext.newPage();
      await seed(setup, extensionId);
      await setup.close();
      setup = undefined;

      source = await extensionContext.newPage();
      await source.goto(`${origin}/current`);
      const currentReminder = await waitForReminderPage(extensionContext);
      await expect(currentReminder.getByTestId("reminder-task-item")).toContainText("リマインド対象");
      const rejected = await currentReminder.evaluate(async () =>
        chrome.runtime.sendMessage({
          version: 1, requestId: crypto.randomUUID(), kind: "REMINDER_LOAD",
          payload: { token: crypto.randomUUID() },
        }),
      );
      expect(rejected).toMatchObject({ ok: false, code: "UNAUTHORIZED" });
      await expect(currentReminder.getByTestId("reminder-task-item")).toContainText("リマインド対象");
      observer = await extensionContext.newPage();
      await observer.goto(`chrome-extension://${extensionId}/options/index.html`);
      const sourceTabId = await observer.evaluate(async (pageOrigin) => {
        const tabs = await chrome.tabs.query({});
        return tabs.find((tab) => tab.url?.startsWith(pageOrigin))?.id ?? null;
      }, origin);
      if (typeof sourceTabId !== "number") throw new Error("元タブを取得できません。");

      const worker = extensionContext.serviceWorkers()[0];
      if (!worker) throw new Error("Service Worker が見つかりません。");
      await worker.evaluate(() => {
        const original = chrome.runtime.getContexts.bind(chrome.runtime);
        let first = true;
        chrome.runtime.getContexts = async (filter) => {
          if (first) {
            first = false;
            return [];
          }
          return original(filter);
        };
      });
      const stalePagePromise = extensionContext.waitForEvent("page");
      await observer.evaluate(async ({ id, sourceId }) => {
        const query = new URLSearchParams({
          sourceTabId: String(sourceId), generation: "1", token: crypto.randomUUID(),
        });
        await chrome.windows.create({
          url: `chrome-extension://${id}/reminder/index.html?${query}`,
          type: "popup",
        });
      }, { id: extensionId, sourceId: sourceTabId });
      const stalePage = await stalePagePromise;
      await expect.poll(() => stalePage.isClosed()).toBe(true);
      await expect(currentReminder.getByTestId("reminder-task-item")).toContainText("リマインド対象");
    } finally {
      if (source && !source.isClosed()) await source.close();
      if (setup && !setup.isClosed()) await setup.close();
      if (observer && !observer.isClosed()) await observer.close();
      await stopTestServer(server);
    }
  });

  test("画面作成後の対応保存前に Worker が停止しても次の遷移で既存画面に復旧する", async ({
    extensionContext, extensionId,
  }) => {
    const { server, origin } = await startTestServer();
    let setup: Page | undefined;
    let source: Page | undefined;
    let observer: Page | undefined;
    try {
      setup = await extensionContext.newPage();
      await seed(setup, extensionId);
      await setup.close();
      setup = undefined;

      observer = await extensionContext.newPage();
      await observer.goto(`chrome-extension://${extensionId}/options/index.html`);
      const worker = extensionContext.serviceWorkers()[0];
      if (!worker) throw new Error("Service Worker が見つかりません。");
      await worker.evaluate(() => {
        const originalCreate = chrome.windows.create.bind(chrome.windows);
        Object.defineProperty(chrome.windows, "create", {
          configurable: true,
          value: async (options: chrome.windows.CreateData) => {
            const created = await originalCreate(options);
            await chrome.storage.session.set({ "test-created-window-id": created.id });
            return new Promise<chrome.windows.Window>(() => undefined);
          },
        });
      });

      source = await extensionContext.newPage();
      await source.goto(`${origin}/before-worker-stop`);
      const reminder = await waitForReminderPage(extensionContext);
      const sourceTabId = await observer.evaluate(async (pageOrigin) => {
        const tabs = await chrome.tabs.query({});
        return tabs.find((tab) => tab.url?.startsWith(pageOrigin))?.id ?? null;
      }, origin);
      if (typeof sourceTabId !== "number") throw new Error("元タブを取得できません。");
      await expect.poll(() => observer!.evaluate(async () =>
        (await chrome.storage.session.get("test-created-window-id"))["test-created-window-id"],
      )).toEqual(expect.any(Number));
      await expect.poll(() => observer!.evaluate(async (tabId) => {
        const key = `reminder-session:${tabId}`;
        return (await chrome.storage.session.get(key))[key];
      }, sourceTabId)).toMatchObject({
        windowId: null,
        pendingGeneration: 1,
        pendingToken: expect.any(String),
      });

      const browser = extensionContext.browser();
      if (!browser) throw new Error("試験用ブラウザーが見つかりません。");
      const debuggerSession = await browser.newBrowserCDPSession();
      try {
        const targets = await debuggerSession.send("Target.getTargets");
        const workerTarget = targets.targetInfos.find((target) =>
          target.type === "service_worker" && target.url.startsWith(`chrome-extension://${extensionId}/`),
        );
        if (!workerTarget) throw new Error("Service Worker のターゲットが見つかりません。");
        await debuggerSession.send("Target.closeTarget", { targetId: workerTarget.targetId });
      } finally {
        await debuggerSession.detach();
      }

      await source.goto(`${origin}/after-worker-stop`);
      await expect.poll(() => observer!.evaluate(async (tabId) => {
        const key = `reminder-session:${tabId}`;
        return (await chrome.storage.session.get(key))[key];
      }, sourceTabId)).toMatchObject({
        lastUrl: `${origin}/after-worker-stop`,
        generation: 2,
        windowId: expect.any(Number),
        pendingToken: null,
        pendingGeneration: null,
      });
      await expect.poll(() =>
        extensionContext.pages().filter((page) => page.url().includes("/reminder/index.html")).length,
      ).toBe(1);
      await expect(reminder.getByTestId("reminder-task-item")).toContainText("リマインド対象");
    } finally {
      if (source && !source.isClosed()) await source.close();
      if (setup && !setup.isClosed()) await setup.close();
      if (observer && !observer.isClosed()) await observer.close();
      await stopTestServer(server);
    }
  });

  test("画面作成前の Worker 停止後、次の遷移で古い保留を解消して作成する", async ({
    extensionContext, extensionId,
  }) => {
    const { server, origin } = await startTestServer();
    let setup: Page | undefined;
    let source: Page | undefined;
    let observer: Page | undefined;
    try {
      setup = await extensionContext.newPage();
      await seed(setup, extensionId);
      await setup.close();
      setup = undefined;

      const worker = extensionContext.serviceWorkers()[0];
      if (!worker) throw new Error("Service Worker が見つかりません。");
      await worker.evaluate(() => {
        Object.defineProperty(chrome.windows, "create", {
          configurable: true,
          value: async () => new Promise<chrome.windows.Window>(() => undefined),
        });
      });

      source = await extensionContext.newPage();
      await source.goto(`${origin}/before-create`);
      observer = await extensionContext.newPage();
      await observer.goto(`chrome-extension://${extensionId}/options/index.html`);
      const sourceTabId = await observer.evaluate(async (pageOrigin) => {
        const tabs = await chrome.tabs.query({});
        return tabs.find((tab) => tab.url?.startsWith(pageOrigin))?.id ?? null;
      }, origin);
      if (typeof sourceTabId !== "number") throw new Error("元タブを取得できません。");
      await expect.poll(() => observer!.evaluate(async (tabId) => {
        const key = `reminder-session:${tabId}`;
        return (await chrome.storage.session.get(key))[key];
      }, sourceTabId)).toMatchObject({ pendingGeneration: 1 });

      const browser = extensionContext.browser();
      if (!browser) throw new Error("試験用ブラウザーが見つかりません。");
      const debuggerSession = await browser.newBrowserCDPSession();
      try {
        const targets = await debuggerSession.send("Target.getTargets");
        const workerTarget = targets.targetInfos.find((target) =>
          target.type === "service_worker" && target.url.startsWith(`chrome-extension://${extensionId}/`),
        );
        if (!workerTarget) throw new Error("Service Worker のターゲットが見つかりません。");
        await debuggerSession.send("Target.closeTarget", { targetId: workerTarget.targetId });
      } finally {
        await debuggerSession.detach();
      }

      await source.goto(`${origin}/after-create-recovery`);
      const reminder = await waitForReminderPage(extensionContext);
      await expect(reminder.getByTestId("reminder-task-item")).toContainText("リマインド対象");
      await expect.poll(() =>
        extensionContext.pages().filter((page) => page.url().includes("/reminder/index.html")).length,
      ).toBe(1);
    } finally {
      if (source && !source.isClosed()) await source.close();
      if (setup && !setup.isClosed()) await setup.close();
      if (observer && !observer.isClosed()) await observer.close();
      await stopTestServer(server);
    }
  });

  test("画面作成 API の失敗後、次の遷移で再試行する", async ({
    extensionContext, extensionId,
  }) => {
    const { server, origin } = await startTestServer();
    let setup: Page | undefined;
    let source: Page | undefined;
    let observer: Page | undefined;
    try {
      setup = await extensionContext.newPage();
      await seed(setup, extensionId);
      await setup.close();
      setup = undefined;

      const worker = extensionContext.serviceWorkers()[0];
      if (!worker) throw new Error("Service Worker が見つかりません。");
      await worker.evaluate(() => {
        const originalCreate = chrome.windows.create.bind(chrome.windows);
        let shouldFail = true;
        Object.defineProperty(chrome.windows, "create", {
          configurable: true,
          value: async (options: chrome.windows.CreateData) => {
            if (shouldFail) {
              shouldFail = false;
              throw new Error("TEST_WINDOW_CREATE_FAILED");
            }
            return originalCreate(options);
          },
        });
      });

      source = await extensionContext.newPage();
      await source.goto(`${origin}/failed-create`);
      const sourceTabId = await worker.evaluate(async (pageOrigin) => {
        const tabs = await chrome.tabs.query({});
        return tabs.find((tab) => tab.url?.startsWith(pageOrigin))?.id ?? null;
      }, origin);
      if (typeof sourceTabId !== "number") throw new Error("元タブを取得できません。");

      observer = await extensionContext.newPage();
      await observer.goto(`chrome-extension://${extensionId}/options/index.html`);
      await expect.poll(() => observer!.evaluate(async (tabId) => {
        const key = `reminder-session:${tabId}`;
        return (await chrome.storage.session.get(key))[key];
      }, sourceTabId)).toMatchObject({
        pendingToken: null,
        pendingGeneration: null,
      });

      await source.goto(`${origin}/retry-after-failure`);
      const reminder = await waitForReminderPage(extensionContext);
      await expect(reminder.getByTestId("reminder-task-item")).toContainText("リマインド対象");
    } finally {
      if (source && !source.isClosed()) await source.close();
      if (setup && !setup.isClosed()) await setup.close();
      if (observer && !observer.isClosed()) await observer.close();
      await stopTestServer(server);
    }
  });

  test("Service Worker 停止後の遷移で既存画面に再接続し、重複作成しない", async ({
    extensionContext, extensionId,
  }) => {
    const { server, origin } = await startTestServer();
    let setup: Page | undefined;
    let source: Page | undefined;
    let observer: Page | undefined;
    try {
      setup = await extensionContext.newPage();
      await seed(setup, extensionId);
      await setup.close();
      source = await extensionContext.newPage();
      await source.goto(`${origin}/before-worker-stop`);
      const reminder = await waitForReminderPage(extensionContext);
      await expect(reminder.getByTestId("reminder-task-item")).toContainText("リマインド対象");
      const browser = extensionContext.browser();
      if (!browser) throw new Error("試験用ブラウザーが見つかりません。");
      const worker = extensionContext.serviceWorkers()[0];
      if (!worker) throw new Error("Service Worker が見つかりません。");
      const sourceTabId = await worker.evaluate(async (pageOrigin) => {
        const tabs = await chrome.tabs.query({});
        return tabs.find((tab) => tab.url?.startsWith(pageOrigin))?.id ?? null;
      }, origin);
      if (typeof sourceTabId !== "number") throw new Error("元タブを取得できません。");
      const debuggerSession = await browser.newBrowserCDPSession();
      try {
        const targets = await debuggerSession.send("Target.getTargets");
        const workerTarget = targets.targetInfos.find((target) =>
          target.type === "service_worker" && target.url.startsWith(`chrome-extension://${extensionId}/`),
        );
        if (!workerTarget) throw new Error("Service Worker のターゲットが見つかりません。");
        await debuggerSession.send("Target.closeTarget", { targetId: workerTarget.targetId });
      } finally {
        await debuggerSession.detach();
      }
      await source.goto(`${origin}/after-worker-stop`);
      const sessionPage = await extensionContext.newPage();
      observer = sessionPage;
      await sessionPage.goto(`chrome-extension://${extensionId}/options/index.html`);
      await expect.poll(() => sessionPage.evaluate(async (tabId) => {
        const key = `reminder-session:${tabId}`;
        return (await chrome.storage.session.get(key))[key];
      }, sourceTabId)).toMatchObject({
        generation: 2,
        lastUrl: `${origin}/after-worker-stop`,
      });

      await expect.poll(() =>
        extensionContext.pages().filter((page) => page.url().includes("/reminder/index.html")).length,
      ).toBe(1);
      const resumedReminder = await waitForReminderPage(extensionContext);
      await expect(resumedReminder.getByTestId("reminder-task-item")).toContainText("リマインド対象");
    } finally {
      if (source && !source.isClosed()) await source.close();
      if (setup && !setup.isClosed()) await setup.close();
      if (observer && !observer.isClosed()) await observer.close();
      await stopTestServer(server);
    }
  });

  test("対象ページで表示し、閉じた後は次の遷移で再表示する", async ({
    extensionContext, extensionId,
  }) => {
    const { server, origin } = await startTestServer();
    let setup: Page | undefined;
    let source: Page | undefined;
    let secondReminder: Page | undefined;
    try {
      setup = await extensionContext.newPage();
      await seed(setup, extensionId);
      await setup.close();
      source = await extensionContext.newPage();
      await source.goto(`${origin}/first`);
      const firstReminder = await waitForReminderPage(extensionContext);
      await expect(firstReminder).toHaveURL(/reminder\/index\.html/);
      await expect(firstReminder.getByTestId("reminder-task-item")).toContainText("リマインド対象");
      await expect(firstReminder.getByTestId("reminder-task-item")).toContainText("対象ページの確認");
      await expect(source.locator("[data-testid='reminder-task-item']")).toHaveCount(0);

      await firstReminder.getByTestId("reminder-close").click();
      await expect.poll(() => firstReminder.isClosed()).toBe(true);

      await source.goto(`${origin}/next`);
      secondReminder = await waitForReminderPage(extensionContext);
      await expect(secondReminder).toHaveURL(/reminder\/index\.html/);
      await expect(secondReminder.getByTestId("reminder-task-item")).toContainText("リマインド対象");
      await source.close();
      source = undefined;
      await expect.poll(() => secondReminder?.isClosed() ?? true).toBe(true);
    } finally {
      if (source && !source.isClosed()) await source.close();
      if (setup && !setup.isClosed()) await setup.close();
      if (secondReminder && !secondReminder.isClosed()) await secondReminder.close();
      await stopTestServer(server);
    }
  });

  test("初回の History API 状態が不明な場合は基準 URL を保存し、次の遷移で再判定する", async ({
    extensionContext, extensionId,
  }) => {
    const { server, origin } = await startTestServer();
    let setup: Page | undefined;
    let source: Page | undefined;
    let observer: Page | undefined;
    let reminder: Page | undefined;
    try {
      setup = await extensionContext.newPage();
      await seed(setup, extensionId);
      await setup.close();
      source = await extensionContext.newPage();
      await source.goto(`${origin}/first`);
      const initialReminder = await waitForReminderPage(extensionContext);
      await initialReminder.getByTestId("reminder-close").click();
      await expect.poll(() => initialReminder.isClosed()).toBe(true);

      observer = await extensionContext.newPage();
      await observer.goto(`chrome-extension://${extensionId}/options/index.html`);
      const sourceTabId = await observer.evaluate(async (pageOrigin) => {
        const tabs = await chrome.tabs.query({});
        return tabs.find((tab) => tab.url?.startsWith(pageOrigin))?.id ?? null;
      }, origin);
      if (typeof sourceTabId !== "number") throw new Error("元タブを取得できません。");
      await observer.evaluate(async (tabId) => {
        await chrome.storage.session.remove(`reminder-session:${tabId}`);
      }, sourceTabId);

      await source.evaluate(() => history.pushState({}, "", window.location.href));
      await expect.poll(() => observer!.evaluate(async (tabId) => {
        const key = `reminder-session:${tabId}`;
        return (await chrome.storage.session.get(key))[key];
      }, sourceTabId)).toMatchObject({ lastUrl: `${origin}/first` });
      await expect.poll(() => observer!.evaluate(() => chrome.action.getBadgeText({}))).toBe("!");
      await expect.poll(() => extensionContext.pages()
        .filter((page) => page.url().includes("/reminder/index.html")).length).toBe(0);

      await source.evaluate((url) => history.pushState({}, "", url), `${origin}/next`);
      reminder = await waitForReminderPage(extensionContext);
      await expect(reminder.getByTestId("reminder-task-item")).toContainText("リマインド対象");
      await expect.poll(() => observer!.evaluate(() => chrome.action.getBadgeText({}))).toBe("");
    } finally {
      if (source && !source.isClosed()) await source.close();
      if (setup && !setup.isClosed()) await setup.close();
      if (observer && !observer.isClosed()) await observer.close();
      if (reminder && !reminder.isClosed()) await reminder.close();
      await stopTestServer(server);
    }
  });

  test("リマインド画面から停止設定を保存して対象タスクを非表示にする", async ({
    extensionContext, extensionId,
  }) => {
    const { server, origin } = await startTestServer();
    let source: Page | undefined;
    let reminder: Page | undefined;
    try {
      const setup = await extensionContext.newPage();
      await seed(setup, extensionId);
      await setup.close();
      source = await extensionContext.newPage();
      const cdp = await extensionContext.newCDPSession(source);
      await cdp.send("Emulation.setTimezoneOverride", { timezoneId: "Etc/UTC" });
      await source.goto(`${origin}/task-suppression`);
      reminder = await waitForReminderPage(extensionContext);
      const reminderCdp = await extensionContext.newCDPSession(reminder);
      await reminderCdp.send("Emulation.setTimezoneOverride", { timezoneId: "Etc/UTC" });
      await reminder.getByTestId("reminder-task-suppression").click();
      await reminder.getByTestId("suppression-date").fill("2099-12-31");
      await reminder.getByTestId("suppression-time").fill("23:59");
      await reminder.getByTestId("suppression-save").click();
      await expect.poll(() => reminder?.isClosed() ?? true).toBe(true);

      const stored = await extensionContext.newPage();
      expect(await readTask(stored, extensionId)).toMatchObject({
        reminderSuppressedUntil: "2099-12-31T23:59:00.000Z",
        revision: 2,
      });
      await stored.close();
    } finally {
      if (source && !source.isClosed()) await source.close();
      if (reminder && !reminder.isClosed()) await reminder.close();
      await stopTestServer(server);
    }
  });

  test("リマインド画面から対象ドメインの停止設定を保存する", async ({
    extensionContext, extensionId,
  }) => {
    const { server, origin } = await startTestServer();
    let source: Page | undefined;
    let reminder: Page | undefined;
    try {
      const setup = await extensionContext.newPage();
      await seed(setup, extensionId);
      await setup.close();
      source = await extensionContext.newPage();
      await source.goto(`${origin}/domain-suppression`);
      reminder = await waitForReminderPage(extensionContext);
      const cdp = await extensionContext.newCDPSession(reminder);
      await cdp.send("Emulation.setTimezoneOverride", { timezoneId: "Etc/UTC" });
      await reminder.getByTestId("reminder-domain-suppression").click();
      await reminder.getByTestId("suppression-date").fill("2099-12-31");
      await reminder.getByTestId("suppression-time").fill("23:59");
      await reminder.getByTestId("suppression-save").click();
      await expect.poll(() => reminder?.isClosed() ?? true).toBe(true);

      const stored = await extensionContext.newPage();
      expect(await readDomainSuppressions(stored, extensionId)).toEqual([
        { hostname: "127.0.0.1", suppressedUntil: "2099-12-31T23:59:00.000Z" },
      ]);
      await stored.close();
    } finally {
      if (source && !source.isClosed()) await source.close();
      if (reminder && !reminder.isClosed()) await reminder.close();
      await stopTestServer(server);
    }
  });

  test("編集中も停止設定を拒否するが閉じる操作は許可する", async ({
    extensionContext, extensionId,
  }) => {
    const { server, origin } = await startTestServer();
    let source: Page | undefined;
    let reminder: Page | undefined;
    let popup: Page | undefined;
    try {
      const setup = await extensionContext.newPage();
      await seed(setup, extensionId);
      await setup.close();
      source = await extensionContext.newPage();
      const cdp = await extensionContext.newCDPSession(source);
      await cdp.send("Emulation.setTimezoneOverride", { timezoneId: "Etc/UTC" });
      await source.goto(`${origin}/active-edit`);
      reminder = await waitForReminderPage(extensionContext);
      const reminderCdp = await extensionContext.newCDPSession(reminder);
      await reminderCdp.send("Emulation.setTimezoneOverride", { timezoneId: "Etc/UTC" });
      popup = await extensionContext.newPage();
      await popup.goto(`chrome-extension://${extensionId}/popup/index.html`);
      await popup.getByTestId("task-edit").click();

      await reminder.getByTestId("reminder-task-suppression").click();
      await reminder.getByTestId("suppression-date").fill("2099-12-31");
      await reminder.getByTestId("suppression-time").fill("23:59");
      await reminder.getByTestId("suppression-save").click();
      await expect(reminder.getByTestId("suppression-error"))
        .toContainText("登録または編集が進行中");
      await expect.poll(() => reminder?.isClosed() ?? false).toBe(false);
      await reminder.getByTestId("suppression-cancel").click();
      await reminder.getByTestId("reminder-close").click();
      await expect.poll(() => reminder?.isClosed() ?? true).toBe(true);

      await popup.getByTestId("edit-cancel").click();
      await popup.close();
      popup = undefined;
    } finally {
      if (popup && !popup.isClosed()) await popup.close();
      if (source && !source.isClosed()) await source.close();
      if (reminder && !reminder.isClosed()) await reminder.close();
      await stopTestServer(server);
    }
  });
});
