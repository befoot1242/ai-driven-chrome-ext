// @trace TS-003-リマインドと停止設定
import { Temporal as TemporalPolyfill } from "@js-temporal/polyfill";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getCurrentLocalDate, getLocalTimeCandidates } from "../../src/shared/local-time";

describe("TS-002-タスク管理と端末内保存 現地日の初期値", () => {
  it("UTC日付ではなく端末の現地年月日を YYYY-MM-DD で返す", () => {
    const now = new Date(2026, 11, 7, 23, 45);
    expect(getCurrentLocalDate(now)).toBe("2026-12-07");
  });
});

describe("TS-003-リマインドと停止設定 停止終了日時の変換", () => {
  beforeEach(() => {
    vi.stubGlobal("Temporal", TemporalPolyfill);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("存在しない現地日時には候補がない", () => {
    expect(getLocalTimeCandidates("2024-03-10", "02:05", "America/New_York")).toEqual([]);
  });

  it("重複する現地日時にはオフセットの異なる2候補がある", () => {
    expect(getLocalTimeCandidates("2024-11-03", "01:05", "America/New_York")).toEqual([
      { instant: "2024-11-03T05:05:00.000Z", offset: "-04:00" },
      { instant: "2024-11-03T06:05:00.000Z", offset: "-05:00" },
    ]);
  });

  it("日時変換機能がない場合は推測せずエラーにする", () => {
    vi.stubGlobal("Temporal", undefined);
    expect(() => getLocalTimeCandidates("2024-01-02", "01:05", "America/New_York")).toThrow(
      "日時の変換機能を利用できません。",
    );
  });
});
