// @trace DD-task-002 DD-task-001 DD-communication-001 DD-capture-001
import { defineComponent, h, nextTick, onMounted, onUnmounted, ref, type PropType } from "vue";
import { addDraftImage, getActiveDraft, replaceDraftImage } from "../background/task-repository";
import { getActiveCaptureTab, openCaptureTab } from "../shared/chrome/capture";
import { getDomainKeyFromHostname } from "../shared/domain";
import type { DraftFields } from "../shared/task-types";
import { validateTaskForm, type TaskFormErrors } from "../shared/task-validation";
import {
  operationErrorMessage,
  PopupOperationError,
  request,
  requestCaptureStream,
  verifyCaptureTarget,
  type ActiveDraftView,
} from "./popup-api";

interface ImageView {
  id: string;
  url: string;
}

export const TaskEditor = defineComponent({
  props: {
    active: { type: Object as PropType<ActiveDraftView>, required: true },
  },
  emits: ["finished"],
  setup(props, { emit }) {
    const fields = ref<DraftFields>({ ...props.active.draft.fields });
    const images = ref<ImageView[]>([]);
    const loading = ref(true);
    const ready = ref(false);
    const working = ref(false);
    const capturing = ref(false);
    const captureTabMatches = ref(false);
    const replacementImageId = ref<string | null>(null);
    const saveStatus = ref<"saved" | "saving" | "failed">("saved");
    const error = ref("");
    const errors = ref<TaskFormErrors>({});
    const nameElement = ref<HTMLInputElement | null>(null);
    const urlElement = ref<HTMLInputElement | null>(null);
    const dateElement = ref<HTMLInputElement | null>(null);
    const errorElement = ref<HTMLElement | null>(null);
    const objectUrls: string[] = [];
    let sequence = 0;
    let lastSaved = 0;
    let saveChain = Promise.resolve();
    let disposed = false;
    let captureStream: MediaStream | null = null;

    async function refreshCaptureTabMatch(): Promise<void> {
      if (props.active.draft.kind !== "edit") return;
      const currentUrl = fields.value.url;
      let targetUrl: string;
      try {
        targetUrl = new URL(currentUrl).href;
      } catch {
        captureTabMatches.value = false;
        return;
      }
      try {
        const tab = await getActiveCaptureTab();
        if (fields.value.url === currentUrl) {
          captureTabMatches.value = tab !== null && tab.url === targetUrl;
        }
      } catch {
        console.error("CAPTURE_ACTIVE_TAB_QUERY_FAILED");
        captureTabMatches.value = false;
        error.value = "撮影対象タブを確認できません。タスクのページを開いてください。";
      }
    }

    onMounted(async () => {
      try {
        const stored = await getActiveDraft();
        if (disposed) return;
        if (
          !stored || stored.operation.id !== props.active.operation.id ||
          stored.operation.generation !== props.active.operation.generation ||
          stored.draft.id !== props.active.draft.id ||
          stored.draft.images.length !== props.active.draft.imageIds.length ||
          stored.draft.images.some((image, index) => image.id !== props.active.draft.imageIds[index])
        ) {
          throw new PopupOperationError("STALE_OPERATION");
        }
        images.value = stored.draft.images.map((image) => {
          const url = URL.createObjectURL(image.data);
          objectUrls.push(url);
          return { id: image.id, url };
        });
        if (stored.draft.kind === "edit") {
          await refreshCaptureTabMatch();
        }
        ready.value = true;
        loading.value = false;
        await nextTick();
        nameElement.value?.focus();
      } catch (cause) {
        if (disposed) return;
        console.error("DRAFT_LOAD_FAILED");
        error.value = operationErrorMessage(cause);
        loading.value = false;
      }
    });

    onUnmounted(() => {
      disposed = true;
      captureStream?.getTracks().forEach((track) => track.stop());
      for (const url of objectUrls) URL.revokeObjectURL(url);
    });

    function scheduleSave(): void {
      const current = ++sequence;
      const snapshot = { ...fields.value };
      const imageIds = images.value.map((image) => image.id);
      saveStatus.value = "saving";
      saveChain = saveChain.then(async () => {
        try {
          await request("SAVE_DRAFT", { operation: props.active.operation, fields: snapshot, imageIds });
          if (current === sequence) {
            lastSaved = current;
            saveStatus.value = "saved";
            error.value = "";
          }
        } catch (cause) {
          console.error("DRAFT_SAVE_FAILED");
          if (current === sequence) {
            saveStatus.value = "failed";
            error.value = operationErrorMessage(cause);
          }
        }
      });
    }

    function changeField(key: keyof DraftFields, event: Event): void {
      if (!(event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement)) return;
      fields.value = { ...fields.value, [key]: event.target.value };
      errors.value = {};
      if (key === "url") {
        captureTabMatches.value = false;
        void refreshCaptureTabMatch();
      }
      scheduleSave();
    }

    function removeImage(id: string): void {
      images.value = images.value.filter((image) => image.id !== id);
      if (replacementImageId.value === id) replacementImageId.value = null;
      scheduleSave();
    }

    async function captureVisible(): Promise<void> {
      if (
        working.value || capturing.value || !ready.value
      ) return;
      capturing.value = true;
      error.value = "";
      let stream: MediaStream | null = null;
      try {
        await saveChain;
        if (sequence !== lastSaved || saveStatus.value === "failed") {
          throw new PopupOperationError("DRAFT_SAVE_FAILED");
        }
        let captureTabId: number | undefined;
        if (props.active.draft.kind === "edit") {
          const validation = validateTaskForm({
            ...fields.value,
            dueDate: fields.value.dueDate === "" ? null : fields.value.dueDate,
          });
          if (validation.errors.url) {
            errors.value = { url: validation.errors.url };
            throw new PopupOperationError("INVALID_URL");
          }
          const targetUrl = new URL(fields.value.url).href;
          const activeTab = await getActiveCaptureTab();
          if (!activeTab || activeTab.url !== targetUrl) {
            captureTabMatches.value = false;
            await openCaptureTab(targetUrl);
            return;
          }
          captureTabId = activeTab.id;
          captureTabMatches.value = true;
        }
        const streamId = await requestCaptureStream(props.active.operation, captureTabId);
        const videoConstraints = {
          mandatory: {
            chromeMediaSource: "tab",
            chromeMediaSourceId: streamId,
          },
        } as MediaTrackConstraints & {
          mandatory: { chromeMediaSource: "tab"; chromeMediaSourceId: string };
        };
        stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: videoConstraints });
        captureStream = stream;
        if (disposed) return;
        const video = document.createElement("video");
        video.muted = true;
        video.playsInline = true;
        video.srcObject = stream;
        await video.play();
        await new Promise<void>((resolve, reject) => {
          if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
            resolve();
            return;
          }
          video.addEventListener("loadeddata", () => resolve(), { once: true });
          video.addEventListener("error", () => reject(new Error("CAPTURE_FRAME_UNAVAILABLE")), { once: true });
        });
        if (disposed) return;
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        if (video.videoWidth < 1 || video.videoHeight < 1) {
          throw new Error("CAPTURE_FRAME_UNAVAILABLE");
        }
        const canvas = document.createElement("canvas");
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        const context = canvas.getContext("2d");
        if (!context) throw new Error("CAPTURE_FRAME_UNAVAILABLE");
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
        const image = await new Promise<Blob>((resolve, reject) => {
          canvas.toBlob((blob) => {
            if (blob) resolve(blob);
            else reject(new Error("CAPTURE_FRAME_UNAVAILABLE"));
          }, "image/png");
        });
        if (disposed) return;
        if (!await verifyCaptureTarget(props.active.operation, captureTabId)) {
          throw new PopupOperationError("CAPTURE_TARGET_CHANGED");
        }
        const replacingImageId = props.active.draft.kind === "edit" ? replacementImageId.value : null;
        const saved = replacingImageId
          ? await replaceDraftImage(props.active.operation, replacingImageId, image)
          : await addDraftImage(props.active.operation, image);
        if (disposed) return;
        const url = URL.createObjectURL(saved.data);
        objectUrls.push(url);
        images.value = replacingImageId
          ? images.value.map((item) => item.id === replacingImageId ? { id: saved.id, url } : item)
          : [...images.value, { id: saved.id, url }];
        replacementImageId.value = null;
        scheduleSave();
      } catch (cause) {
        if (disposed) return;
        console.error("CAPTURE_FAILED");
        error.value = cause instanceof Error && cause.message === "CAPTURE_FRAME_UNAVAILABLE"
          ? "画面を画像化できませんでした。撮影対象を確認して再試行してください。"
          : operationErrorMessage(cause);
        await nextTick();
        errorElement.value?.focus();
      } finally {
        stream?.getTracks().forEach((track) => track.stop());
        if (captureStream === stream) captureStream = null;
        capturing.value = false;
      }
    }

    async function save(): Promise<void> {
      if (working.value || !ready.value) return;
      working.value = true;
      await saveChain;
      if (sequence !== lastSaved || saveStatus.value === "failed") {
        if (!error.value) error.value = "途中入力を保存できませんでした。入力を保持しています。";
        working.value = false;
        return;
      }
      const validation = validateTaskForm({
        ...fields.value,
        dueDate: fields.value.dueDate === "" ? null : fields.value.dueDate,
      });
      errors.value = validation.errors;
      if (Object.keys(validation.errors).length > 0) {
        working.value = false;
        await nextTick();
        if (validation.errors.name) nameElement.value?.focus();
        else if (validation.errors.url) urlElement.value?.focus();
        else dateElement.value?.focus();
        return;
      }
      try {
        await request("COMMIT_DRAFT", props.active.operation);
        emit("finished");
      } catch (cause) {
        console.error("DRAFT_COMMIT_FAILED");
        error.value = operationErrorMessage(cause);
        await nextTick();
        errorElement.value?.focus();
      } finally {
        working.value = false;
      }
    }

    async function cancel(): Promise<void> {
      if (working.value) return;
      working.value = true;
      await saveChain;
      try {
        await request("DISCARD_DRAFT", props.active.operation);
        emit("finished");
      } catch (cause) {
        console.error("DRAFT_DISCARD_FAILED");
        error.value = operationErrorMessage(cause);
        await nextTick();
        errorElement.value?.focus();
      } finally {
        working.value = false;
      }
    }

    return () => {
      const validation = validateTaskForm({
        ...fields.value,
        dueDate: fields.value.dueDate === "" ? null : fields.value.dueDate,
      });
      const hostname = validation.hostname;
      return h("section", { class: "popup" }, [
        h("h1", props.active.draft.kind === "edit" ? "タスク編集" : "タスク登録"),
        error.value ? h("p", {
          ref: errorElement, class: "error", role: "alert", tabindex: -1, "data-testid": "editor-error",
        }, error.value) : null,
        loading.value ? h("p", { role: "status" }, "読み込み中")
          : !ready.value ? h("button", { type: "button", onClick: () => emit("finished") }, "一覧へ戻る")
            : h("div", [
          h("p", { role: "status", "data-testid": "draft-status" },
            saveStatus.value === "saving" ? "保存中" : saveStatus.value === "saved" ? "保存済み" : "保存失敗"),
          h("label", [
            "タスク名（必須）",
            h("input", {
              ref: nameElement, value: fields.value.name, disabled: working.value || capturing.value,
              "data-testid": "edit-name", onInput: (event: Event) => changeField("name", event),
            }),
            errors.value.name ? h("span", { class: "error" }, errors.value.name) : null,
          ]),
          h("label", [
            "URL",
            h("input", {
              ref: urlElement, value: fields.value.url,
              disabled: working.value || capturing.value || props.active.draft.kind === "registration",
              "data-testid": "edit-url", onInput: (event: Event) => changeField("url", event),
            }),
            errors.value.url ? h("span", { class: "error" }, errors.value.url) : null,
          ]),
          h("p", { "data-testid": "edit-domain" },
            hostname ? `対象ドメイン: ${getDomainKeyFromHostname(hostname).value}` : "対象ドメイン: URLを確認してください。"),
          h("label", [
            "期限（YYYY-MM-DD）",
            h("input", {
              ref: dateElement, value: fields.value.dueDate, disabled: working.value || capturing.value,
              "data-testid": "edit-due-date", onInput: (event: Event) => changeField("dueDate", event),
            }),
            errors.value.dueDate ? h("span", { class: "error" }, errors.value.dueDate) : null,
          ]),
          h("label", [
            "詳細",
            h("textarea", {
              value: fields.value.detail, disabled: working.value || capturing.value,
              "data-testid": "edit-detail", onInput: (event: Event) => changeField("detail", event),
            }),
          ]),
          h("p", `画像 ${images.value.length} / 10`),
          h("ul", images.value.map((image, index) => h("li", { key: image.id }, [
            h("a", { href: image.url, target: "_blank", rel: "noopener" }, [
              h("img", { src: image.url, alt: `画像${index + 1}`, class: "thumbnail" }),
            ]),
            props.active.draft.kind === "edit" ? h("button", {
              type: "button",
              disabled: working.value || capturing.value || !captureTabMatches.value,
              "aria-pressed": replacementImageId.value === image.id,
              "data-testid": `replace-image-${index}`,
              onClick: () => {
                replacementImageId.value = replacementImageId.value === image.id ? null : image.id;
              },
            }, replacementImageId.value === image.id ? "差し替え対象を解除" : "この画像を差し替える") : null,
            h("button", {
              type: "button", disabled: working.value || capturing.value, "data-testid": `remove-image-${index}`,
              onClick: () => removeImage(image.id),
            }, "画像を削除"),
          ]))),
          props.active.draft.kind === "registration"
            ? h("button", {
              type: "button", disabled: working.value || capturing.value,
              "data-testid": "capture-visible", onClick: captureVisible,
            }, capturing.value ? "撮影中" : "表示範囲を撮影")
            : h("button", {
              type: "button", disabled: working.value || capturing.value,
              "data-testid": "capture-visible", onClick: captureVisible,
            }, capturing.value ? "撮影中"
              : captureTabMatches.value
                ? replacementImageId.value ? "表示範囲で画像を差し替え" : "表示範囲を撮影"
                : "撮影対象ページを開く"),
          h("button", { type: "button", disabled: working.value || capturing.value, "data-testid": "edit-save", onClick: save }, "保存"),
          h("button", { type: "button", disabled: working.value || capturing.value, "data-testid": "edit-cancel", onClick: cancel }, "取消"),
        ]),
      ]);
    };
  },
});
