// @trace TS-001-タスク登録と撮影
import { describe, expect, it } from "vitest";
import { createPageCapturePlan, pixelRegionsMatch } from "../../src/shared/capture-stitch";

describe("TS-001-タスク登録と撮影 読み込み済みページ撮影の分割", () => {
  it("縦横のページ端まで、重なりを保った撮影位置を作成する", () => {
    const plan = createPageCapturePlan(250, 190, 100, 80, 20);
    expect(plan).toEqual([
      { x: 0, y: 0 }, { x: 80, y: 0 }, { x: 150, y: 0 },
      { x: 0, y: 60 }, { x: 80, y: 60 }, { x: 150, y: 60 },
      { x: 0, y: 110 }, { x: 80, y: 110 }, { x: 150, y: 110 },
    ]);
  });

  it("表示範囲に収まるページは原点だけを撮影する", () => {
    expect(createPageCapturePlan(100, 80, 100, 80)).toEqual([{ x: 0, y: 0 }]);
  });

  it("重なりがない撮影範囲や不正な寸法を拒否する", () => {
    expect(() => createPageCapturePlan(100, 80, 48, 80)).toThrow("CAPTURE_PAGE_GEOMETRY_INVALID");
    expect(() => createPageCapturePlan(100, 0, 100, 80)).toThrow("CAPTURE_PAGE_GEOMETRY_INVALID");
  });
});

describe("TS-001-タスク登録と撮影 隣接フレームの撮影範囲検証", () => {
  it("わずかな圧縮差は許容し、大きな画素変化を検出する", () => {
    const first = { width: 2, height: 1, data: new Uint8ClampedArray([10, 20, 30, 255, 40, 50, 60, 255]) };
    const close = { width: 2, height: 1, data: new Uint8ClampedArray([15, 24, 34, 255, 40, 50, 60, 255]) };
    const changed = { width: 2, height: 1, data: new Uint8ClampedArray([15, 24, 34, 255, 90, 100, 110, 255]) };
    const region = { x: 0, y: 0, width: 2, height: 1 };

    expect(pixelRegionsMatch(first, region, close, region)).toBe(true);
    expect(pixelRegionsMatch(first, region, changed, region)).toBe(false);
  });
});
