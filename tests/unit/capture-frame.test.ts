// @trace TS-001-タスク登録と撮影
import { afterEach, describe, expect, it, vi } from "vitest";
import { waitForVideoFrame } from "../../src/shared/capture-frame";

describe("TS-001-タスク登録と撮影 撮影フレームの待機", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("新しいフレームを受け取ったら待機を終了する", async () => {
    vi.useFakeTimers();
    let callback: VideoFrameRequestCallback | undefined;
    const video = {
      requestVideoFrameCallback: vi.fn((next: VideoFrameRequestCallback) => {
        callback = next;
        return 1;
      }),
      cancelVideoFrameCallback: vi.fn(),
    };
    const waiting = waitForVideoFrame(video);
    if (!callback) throw new Error("フレーム待機が登録されません。");
    callback(0, {
      expectedDisplayTime: 0, presentationTime: 0, mediaTime: 0,
      width: 1, height: 1, presentedFrames: 1, processingDuration: 0,
    });
    await expect(waiting).resolves.toBeUndefined();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(video.cancelVideoFrameCallback).not.toHaveBeenCalled();
  });

  it("新しいフレームが届かない場合は待機を解除して失敗を返す", async () => {
    vi.useFakeTimers();
    const video = {
      requestVideoFrameCallback: vi.fn((_callback: VideoFrameRequestCallback) => 2),
      cancelVideoFrameCallback: vi.fn(),
    };
    const waiting = waitForVideoFrame(video);
    const failure = expect(waiting).rejects.toThrow("CAPTURE_FRAME_UNAVAILABLE");
    await vi.advanceTimersByTimeAsync(9_999);
    expect(video.cancelVideoFrameCallback).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await failure;
    expect(video.cancelVideoFrameCallback).toHaveBeenCalledWith(2);
  });
});
