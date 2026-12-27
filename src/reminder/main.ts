// @trace DD-reminder-001-対象ドメインのリマインド DD-task-002-タスク登録一覧編集画面 DD-communication-001-拡張機能内通信
import { createApp, h, nextTick, onMounted, onUnmounted, ref } from "vue";
import { sameDomainKey } from "../shared/domain-types";
import { getDomainKeyFromHostname } from "../shared/domain";
import { registerReminderRefreshListener } from "../shared/chrome/reminder-windows";
import type { TaskRecord } from "../shared/task-types";
import { SuppressionEditor, type SuppressionTarget } from "../popup/suppression";
import {
  closeReminder,
  loadReminder,
  reminderErrorMessage,
  updateReminderSuppression,
  type ReminderView,
} from "./reminder-api";
import "../popup/popup.css";
import "./reminder.css";

function readReminderToken(): string | null {
  const token = new URL(window.location.href).searchParams.get("token");
  return token && token.trim() ? token : null;
}

function latestDomainSuppression(view: ReminderView): string | null {
  const matching = view.domainSuppressions.filter((entry) =>
    sameDomainKey(view.domain, getDomainKeyFromHostname(entry.hostname)),
  );
  return matching.reduce<string | null>(
    (latest, entry) => latest === null || entry.suppressedUntil > latest ? entry.suppressedUntil : latest,
    null,
  );
}

function taskSuppressionTarget(task: TaskRecord): SuppressionTarget {
  return { kind: "task", task };
}

createApp({
  setup() {
    const token = readReminderToken();
    const view = ref<ReminderView | null>(null);
    const loading = ref(true);
    const busy = ref(false);
    const message = ref("");
    const suppression = ref<SuppressionTarget | null>(null);
    const errorElement = ref<HTMLElement | null>(null);
    let requestGeneration = 0;
    let removeRefreshListener: (() => void) | null = null;

    async function refresh(): Promise<void> {
      if (!token) {
        message.value = "リマインド画面の識別情報を確認できません。";
        loading.value = false;
        return;
      }
      const currentRequest = ++requestGeneration;
      loading.value = true;
      message.value = "";
      try {
        const result = await loadReminder(token);
        if (currentRequest !== requestGeneration) return;
        view.value = result;
        loading.value = false;
      } catch (error) {
        if (currentRequest !== requestGeneration) return;
        console.error("REMINDER_LOAD_FAILED");
        message.value = reminderErrorMessage(error);
        loading.value = false;
        await nextTick();
        errorElement.value?.focus();
      }
    }

    async function close(): Promise<void> {
      if (!token || busy.value) return;
      busy.value = true;
      message.value = "";
      try {
        await closeReminder(token);
      } catch (error) {
        console.error("REMINDER_CLOSE_FAILED");
        message.value = reminderErrorMessage(error);
        await nextTick();
        errorElement.value?.focus();
      } finally {
        busy.value = false;
      }
    }

    async function finishSuppression(): Promise<void> {
      suppression.value = null;
      await refresh();
    }

    onMounted(() => {
      removeRefreshListener = registerReminderRefreshListener((messageToken) => {
        if (messageToken === token) void refresh();
      });
      void refresh();
    });

    onUnmounted(() => {
      removeRefreshListener?.();
    });

    function renderTask(task: TaskRecord): ReturnType<typeof h> {
      return h("li", { key: task.id, "data-testid": "reminder-task-item" }, [
        h("strong", task.name),
        h("p", `期限: ${task.dueDate ?? "なし"}`),
        task.detail ? h("p", task.detail) : null,
        h("p", `対象ドメイン: ${getDomainKeyFromHostname(task.hostname).value}`),
        h("button", {
          type: "button",
          disabled: busy.value,
          "data-testid": "reminder-task-suppression",
          onClick: () => { suppression.value = taskSuppressionTarget(task); },
        }, "このタスクの停止設定"),
      ]);
    }

    return () => {
      if (suppression.value) {
        return h(SuppressionEditor, {
          target: suppression.value,
          sendRequest: (_kind: string, payload: unknown) =>
            token ? updateReminderSuppression(token, payload) : Promise.reject(new Error("INVALID_REMINDER")),
          errorMessage: reminderErrorMessage,
          onFinished: finishSuppression,
        });
      }
      return h("section", { class: "popup reminder", "data-testid": "reminder-screen" }, [
        h("h1", "タスクリマインド"),
        message.value ? h("p", {
          ref: errorElement,
          class: "error",
          role: "alert",
          tabindex: -1,
          "data-testid": "reminder-error",
        }, message.value) : null,
        loading.value
          ? h("p", { role: "status", "data-testid": "reminder-loading" }, "読み込み中")
          : view.value
            ? h("div", [
              h("p", { "data-testid": "reminder-domain" },
                `対象ドメイン: ${view.value.domain.value}`),
              h("button", {
                type: "button",
                disabled: busy.value,
                "data-testid": "reminder-domain-suppression",
                onClick: () => {
                  if (view.value) {
                    suppression.value = {
                      kind: "domain",
                      domain: view.value.domain,
                      until: latestDomainSuppression(view.value),
                    };
                  }
                },
              }, "対象ドメインの停止設定"),
              h("ul", { "data-testid": "reminder-task-list" }, view.value.tasks.map(renderTask)),
            ]) : null,
        h("button", {
          type: "button",
          disabled: busy.value,
          "data-testid": "reminder-close",
          onClick: close,
        }, "閉じる"),
      ]);
    };
  },
}).mount("#app");
