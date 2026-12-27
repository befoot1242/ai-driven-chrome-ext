// @trace DD-capture-001-ページ撮影
import type { CapturePageCommand, CapturePageGeometry } from "../shared/capture-page-types";

type RuntimeCapturePageCommand = CapturePageCommand & { kind: "CAPTURE_PAGE" };

interface ActiveCapture {
  captureId: string;
  originalX: number;
  originalY: number;
  geometry: CapturePageGeometry;
  mutations: number;
  observer: MutationObserver | null;
}

let activeCapture: ActiveCapture | null = null;

function readGeometry(): CapturePageGeometry {
  const root = document.documentElement;
  const body = document.body;
  return {
    documentWidth: Math.max(root.scrollWidth, body?.scrollWidth ?? 0),
    documentHeight: Math.max(root.scrollHeight, body?.scrollHeight ?? 0),
    viewportWidth: root.clientWidth,
    viewportHeight: root.clientHeight,
    layoutWidth: window.innerWidth,
    layoutHeight: window.innerHeight,
    devicePixelRatio: window.devicePixelRatio,
    x: window.scrollX,
    y: window.scrollY,
  };
}

function isStaticPageSupported(): boolean {
  const activeMedia = document.querySelector("canvas, video, audio, iframe, object, embed");
  if (activeMedia) return false;
  if (document.fonts.status !== "loaded") return false;
  if (Array.from(document.images).some((image) => !image.complete || image.naturalWidth === 0)) return false;
  if (document.getAnimations().some((animation) =>
    animation.playState === "running" || animation.pending,
  )) return false;
  const elements = Array.from(document.querySelectorAll("*"));
  if (elements.some((element) => element.shadowRoot || element.localName.includes("-"))) return false;
  if (elements.some((element) => {
    const position = getComputedStyle(element).position;
    return position === "fixed" || position === "sticky";
  })) return false;
  return true;
}

function geometryMatches(expected: CapturePageGeometry, actual: CapturePageGeometry): boolean {
  return expected.documentWidth === actual.documentWidth &&
    expected.documentHeight === actual.documentHeight &&
    expected.viewportWidth === actual.viewportWidth &&
    expected.viewportHeight === actual.viewportHeight &&
    expected.layoutWidth === actual.layoutWidth &&
    expected.layoutHeight === actual.layoutHeight &&
    expected.devicePixelRatio === actual.devicePixelRatio;
}

function waitForPaint(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  });
}

async function begin(captureId: string): Promise<unknown> {
  if (activeCapture || !isStaticPageSupported()) {
    return { ok: false, code: "UNSUPPORTED_PAGE" };
  }
  const geometry = readGeometry();
  if (
    geometry.documentWidth < 1 || geometry.documentHeight < 1 ||
    geometry.viewportWidth < 1 || geometry.viewportHeight < 1 ||
    geometry.layoutWidth < geometry.viewportWidth ||
    geometry.layoutHeight < geometry.viewportHeight
  ) return { ok: false, code: "UNSUPPORTED_PAGE" };

  const capture: ActiveCapture = {
    captureId,
    originalX: geometry.x,
    originalY: geometry.y,
    geometry,
    mutations: 0,
    observer: null,
  };
  const observer = new MutationObserver((records) => {
    capture.mutations += records.length;
  });
  capture.observer = observer;
  observer.observe(document.documentElement, {
    subtree: true,
    childList: true,
    attributes: true,
    characterData: true,
  });
  activeCapture = capture;
  return { ok: true, action: "begin", captureId, geometry };
}

async function scroll(captureId: string, x: number, y: number): Promise<unknown> {
  const current = activeCapture;
  if (!current || current.captureId !== captureId) return { ok: false, code: "PAGE_CHANGED" };
  if (
    !Number.isSafeInteger(x) || !Number.isSafeInteger(y) ||
    x < 0 || y < 0 || x > current.geometry.documentWidth ||
    y > current.geometry.documentHeight || current.mutations !== 0
  ) return { ok: false, code: "PAGE_CHANGED" };
  window.scrollTo({ left: x, top: y, behavior: "instant" });
  await waitForPaint();
  const geometry = readGeometry();
  if (
    current.mutations !== 0 || !geometryMatches(current.geometry, geometry) ||
    Math.abs(geometry.x - x) > 1 || Math.abs(geometry.y - y) > 1
  ) return { ok: false, code: "PAGE_CHANGED" };
  return { ok: true, action: "scroll", captureId, x: geometry.x, y: geometry.y };
}

async function end(captureId: string): Promise<unknown> {
  const current = activeCapture;
  if (!current || current.captureId !== captureId) return { ok: false, code: "PAGE_CHANGED" };
  const stable = current.mutations === 0;
  current.observer?.disconnect();
  window.scrollTo({ left: current.originalX, top: current.originalY, behavior: "instant" });
  await waitForPaint();
  const geometry = readGeometry();
  activeCapture = null;
  return {
    ok: true,
    action: "end",
    captureId,
    stable,
    restored: geometryMatches(current.geometry, geometry) &&
      Math.abs(geometry.x - current.originalX) <= 1 &&
      Math.abs(geometry.y - current.originalY) <= 1,
  };
}

function isCapturePageCommand(value: unknown): value is RuntimeCapturePageCommand {
  if (typeof value !== "object" || value === null || !("kind" in value) ||
    value.kind !== "CAPTURE_PAGE" || !("action" in value) ||
    !("captureId" in value) || typeof value.captureId !== "string" || !value.captureId) {
    return false;
  }
  if (value.action === "begin" || value.action === "end") return true;
  return value.action === "scroll" && "x" in value && typeof value.x === "number" &&
    Number.isFinite(value.x) && "y" in value && typeof value.y === "number" &&
    Number.isFinite(value.y);
}

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || !isCapturePageCommand(message)) return;
  const result = message.action === "begin"
    ? begin(message.captureId)
    : message.action === "scroll"
      ? scroll(message.captureId, message.x, message.y)
      : end(message.captureId);
  void result.then(sendResponse, () => sendResponse({ ok: false, code: "PAGE_CHANGED" }));
  return true;
});
