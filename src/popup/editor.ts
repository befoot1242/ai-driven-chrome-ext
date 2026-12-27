// @trace DD-task-002-タスク登録一覧編集画面 DD-task-001-タスクと画像の端末内保存 DD-communication-001-拡張機能内通信 DD-capture-001-ページ撮影
import { defineComponent, h, nextTick, onMounted, onUnmounted, ref, type PropType } from "vue";
import { addDraftImage, getActiveDraft, replaceDraftImage } from "../background/task-repository";
import { getActiveCaptureTab, openCaptureTab } from "../shared/chrome/capture";
import { getDomainKeyFromHostname } from "../shared/domain";
import { waitForVideoFrame } from "../shared/capture-frame";
import { createPageCapturePlan, pixelRegionsMatch } from "../shared/capture-stitch";
import type { CapturePageGeometry, CapturePageResponse } from "../shared/capture-page-types";
import type { DraftFields } from "../shared/task-types";
import { validateTaskForm, type TaskFormErrors } from "../shared/task-validation";
import {
  operationErrorMessage,
  PopupOperationError,
  request,
  controlCapturePage,
  requestCaptureStream,
  verifyCaptureTarget,
  type ActiveDraftView,
} from "./popup-api";

interface ImageView {
  id: string;
  url: string;
}

type CaptureScope = "visible" | "loaded-page";

interface CapturedPageFrame {
  point: { x: number; y: number };
  pixels: ImageData;
}

const MAX_STITCHED_PIXELS = 20_000_000;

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
    const captureScope = ref<CaptureScope>("visible");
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

    function readCaptureResponse(response: CapturePageResponse, action: "begin"): CapturePageGeometry;
    function readCaptureResponse(response: CapturePageResponse, action: "scroll"): { x: number; y: number };
    function readCaptureResponse(
      response: CapturePageResponse,
      action: "end",
    ): { restored: boolean; stable: boolean };
    function readCaptureResponse(
      response: CapturePageResponse,
      action: "begin" | "scroll" | "end",
    ): CapturePageGeometry | { x: number; y: number } | { restored: boolean; stable: boolean } {
      if (!response.ok) {
        throw new PopupOperationError(
          response.code === "UNSUPPORTED_PAGE" ? "CAPTURE_PAGE_UNSUPPORTED" : "CAPTURE_PAGE_CHANGED",
        );
      }
      if (response.action !== action) throw new PopupOperationError("COMMUNICATION_FAILED");
      if (action === "begin" && response.action === "begin") return response.geometry;
      if (action === "scroll" && response.action === "scroll") return { x: response.x, y: response.y };
      if (action === "end" && response.action === "end") {
        return { restored: response.restored, stable: response.stable };
      }
      throw new PopupOperationError("COMMUNICATION_FAILED");
    }

    async function readFramePixels(
      video: HTMLVideoElement,
      geometry: CapturePageGeometry,
      scaleX: number,
      scaleY: number,
    ): Promise<ImageData> {
      const frame = document.createElement("canvas");
      frame.width = video.videoWidth;
      frame.height = video.videoHeight;
      const context = frame.getContext("2d", { willReadFrequently: true });
      if (!context) throw new Error("CAPTURE_FRAME_UNAVAILABLE");
      context.drawImage(video, 0, 0);
      const width = Math.round(geometry.viewportWidth * scaleX);
      const height = Math.round(geometry.viewportHeight * scaleY);
      if (width < 1 || height < 1 || width > frame.width || height > frame.height) {
        throw new Error("CAPTURE_FRAME_UNAVAILABLE");
      }
      return context.getImageData(0, 0, width, height);
    }

    function overlapsMatch(
      previous: CapturedPageFrame,
      current: CapturedPageFrame,
      geometry: CapturePageGeometry,
      scaleX: number,
      scaleY: number,
    ): boolean {
      const left = Math.max(previous.point.x, current.point.x);
      const top = Math.max(previous.point.y, current.point.y);
      const right = Math.min(
        previous.point.x + geometry.viewportWidth,
        current.point.x + geometry.viewportWidth,
      );
      const bottom = Math.min(
        previous.point.y + geometry.viewportHeight,
        current.point.y + geometry.viewportHeight,
      );
      const width = Math.round(right * scaleX) - Math.round(left * scaleX);
      const height = Math.round(bottom * scaleY) - Math.round(top * scaleY);
      if (width < 1 || height < 1) return true;
      return pixelRegionsMatch(
        previous.pixels,
        {
          x: Math.round(left * scaleX) - Math.round(previous.point.x * scaleX),
          y: Math.round(top * scaleY) - Math.round(previous.point.y * scaleY),
          width,
          height,
        },
        current.pixels,
        {
          x: Math.round(left * scaleX) - Math.round(current.point.x * scaleX),
          y: Math.round(top * scaleY) - Math.round(current.point.y * scaleY),
          width,
          height,
        },
      );
    }

    async function captureLoadedPage(
      video: HTMLVideoElement,
      operation: ActiveDraftView["operation"],
      captureTabId: number | undefined,
    ): Promise<Blob> {
      const captureId = crypto.randomUUID();
      const beginResponse = await controlCapturePage(operation, { action: "begin", captureId });
      const geometry = readCaptureResponse(beginResponse, "begin");
      let captureFailure: unknown;
      let output: HTMLCanvasElement | null = null;
      try {
        const scaleX = video.videoWidth / geometry.layoutWidth;
        const scaleY = video.videoHeight / geometry.layoutHeight;
        const width = Math.round(geometry.documentWidth * scaleX);
        const height = Math.round(geometry.documentHeight * scaleY);
        if (
          !Number.isFinite(scaleX) || !Number.isFinite(scaleY) ||
          scaleX <= 0 || scaleY <= 0 || width < 1 || height < 1 ||
          width > 32767 || height > 32767 || width * height > MAX_STITCHED_PIXELS
        ) throw new PopupOperationError("CAPTURE_PAGE_TOO_LARGE");

        const points = createPageCapturePlan(
          geometry.documentWidth,
          geometry.documentHeight,
          geometry.viewportWidth,
          geometry.viewportHeight,
        );
        const horizontalPositions = [...new Set(points.map((point) => point.x))];
        const rowWidth = horizontalPositions.length;
        output = document.createElement("canvas");
        output.width = width;
        output.height = height;
        const outputContext = output.getContext("2d");
        if (!outputContext) throw new Error("CAPTURE_FRAME_UNAVAILABLE");
        let previousRow = new Map<number, CapturedPageFrame>();
        let currentRow = new Map<number, CapturedPageFrame>();
        let previousFrameWidth = video.videoWidth;
        let previousFrameHeight = video.videoHeight;
        for (const [index, point] of points.entries()) {
          const columnIndex = index % rowWidth;
          if (columnIndex === 0 && index > 0) {
            previousRow = currentRow;
            currentRow = new Map<number, CapturedPageFrame>();
          }
          const positionResponse = await controlCapturePage(operation, {
            action: "scroll",
            captureId,
            x: point.x,
            y: point.y,
          });
          const actual = readCaptureResponse(positionResponse, "scroll");
          if (Math.abs(actual.x - point.x) > 1 || Math.abs(actual.y - point.y) > 1) {
            throw new PopupOperationError("CAPTURE_PAGE_CHANGED");
          }
          if (!await verifyCaptureTarget(operation, captureTabId)) {
            throw new PopupOperationError("CAPTURE_TARGET_CHANGED");
          }
          await waitForVideoFrame(video);
          if (video.videoWidth !== previousFrameWidth || video.videoHeight !== previousFrameHeight) {
            throw new PopupOperationError("CAPTURE_PAGE_CHANGED");
          }
          const pixels = await readFramePixels(video, geometry, scaleX, scaleY);
          await waitForVideoFrame(video);
          const stablePixels = await readFramePixels(video, geometry, scaleX, scaleY);
          if (!pixelRegionsMatch(
            pixels,
            { x: 0, y: 0, width: pixels.width, height: pixels.height },
            stablePixels,
            { x: 0, y: 0, width: stablePixels.width, height: stablePixels.height },
          )) throw new PopupOperationError("CAPTURE_PAGE_CHANGED");
          if (!await verifyCaptureTarget(operation, captureTabId)) {
            throw new PopupOperationError("CAPTURE_TARGET_CHANGED");
          }
          const frame = { point: { x: actual.x, y: actual.y }, pixels: stablePixels };
          const previousHorizontal = currentRow.get(columnIndex - 1);
          const previousVertical = previousRow.get(columnIndex);
          if (
            (previousHorizontal && !overlapsMatch(previousHorizontal, frame, geometry, scaleX, scaleY)) ||
            (previousVertical && !overlapsMatch(previousVertical, frame, geometry, scaleX, scaleY))
          ) throw new PopupOperationError("CAPTURE_PAGE_CHANGED");
          currentRow.set(columnIndex, frame);
          outputContext.putImageData(
            stablePixels,
            Math.round(actual.x * scaleX),
            Math.round(actual.y * scaleY),
          );
          previousFrameWidth = video.videoWidth;
          previousFrameHeight = video.videoHeight;
        }
        return await new Promise<Blob>((resolve, reject) => {
          output?.toBlob((blob) => {
            if (blob) resolve(blob);
            else reject(new Error("CAPTURE_FRAME_UNAVAILABLE"));
          }, "image/png");
        });
      } catch (cause) {
        captureFailure = cause;
        throw cause;
      } finally {
        try {
          const endResponse = await controlCapturePage(operation, { action: "end", captureId });
          const result = readCaptureResponse(endResponse, "end");
          if (!result.restored) throw new PopupOperationError("CAPTURE_RESTORE_FAILED");
          if (!result.stable && !captureFailure) {
            throw new PopupOperationError("CAPTURE_PAGE_CHANGED");
          }
        } catch (cause) {
          if (captureFailure) throw new PopupOperationError("CAPTURE_AND_RESTORE_FAILED");
          throw cause instanceof PopupOperationError
            ? cause
            : new PopupOperationError("CAPTURE_RESTORE_FAILED");
        } finally {
          if (output) {
            output.width = 0;
            output.height = 0;
          }
        }
      }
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
        const image = captureScope.value === "loaded-page"
          ? await captureLoadedPage(video, props.active.operation, captureTabId)
          : await new Promise<Blob>((resolve, reject) => {
            const canvas = document.createElement("canvas");
            canvas.width = video.videoWidth;
            canvas.height = video.videoHeight;
            const context = canvas.getContext("2d");
            if (!context) {
              reject(new Error("CAPTURE_FRAME_UNAVAILABLE"));
              return;
            }
            context.drawImage(video, 0, 0, canvas.width, canvas.height);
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
            "期限",
            h("input", {
              type: "date",
              ref: dateElement, value: fields.value.dueDate, disabled: working.value || capturing.value,
              "data-testid": "edit-due-date", onInput: (event: Event) => changeField("dueDate", event),
            }),
            errors.value.dueDate ? h("span", { class: "error" }, errors.value.dueDate) : null,
          ]),
          h("button", {
            type: "button",
            disabled: working.value || capturing.value,
            "data-testid": "due-date-none",
            onClick: () => {
              fields.value = { ...fields.value, dueDate: "" };
              errors.value = {};
              scheduleSave();
            },
          }, "期限なし"),
          h("label", [
            "詳細",
            h("textarea", {
              value: fields.value.detail, disabled: working.value || capturing.value,
              "data-testid": "edit-detail", onInput: (event: Event) => changeField("detail", event),
            }),
          ]),
          h("p", `画像 ${images.value.length} / 10`),
          h("label", [
            "撮影範囲",
            h("select", {
              value: captureScope.value,
              disabled: working.value || capturing.value,
              "data-testid": "capture-scope",
              onChange: (event: Event) => {
                if (event.target instanceof HTMLSelectElement) {
                  captureScope.value = event.target.value === "loaded-page" ? "loaded-page" : "visible";
                }
              },
            }, [
              h("option", { value: "visible" }, "表示範囲"),
              h("option", { value: "loaded-page" }, "読み込み済みページ全体"),
            ]),
          ]),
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
