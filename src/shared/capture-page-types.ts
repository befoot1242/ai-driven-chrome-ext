// @trace DD-capture-001-ページ撮影

export interface CapturePageGeometry {
  documentWidth: number;
  documentHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  layoutWidth: number;
  layoutHeight: number;
  devicePixelRatio: number;
  x: number;
  y: number;
}

export type CapturePageCommand =
  | { action: "begin"; captureId: string }
  | { action: "scroll"; captureId: string; x: number; y: number }
  | { action: "end"; captureId: string };

export type CapturePageResponse =
  | { ok: true; action: "begin"; captureId: string; geometry: CapturePageGeometry }
  | { ok: true; action: "scroll"; captureId: string; x: number; y: number }
  | { ok: true; action: "end"; captureId: string; restored: boolean; stable: boolean }
  | { ok: false; code: "UNSUPPORTED_PAGE" | "PAGE_CHANGED" };
