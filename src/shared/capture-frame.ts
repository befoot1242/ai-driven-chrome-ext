// @trace DD-capture-001-ページ撮影

const FRAME_WAIT_TIMEOUT_MS = 10_000;

export async function waitForVideoFrame(
  video: Pick<HTMLVideoElement, "requestVideoFrameCallback" | "cancelVideoFrameCallback">,
): Promise<void> {
  if (
    typeof video.requestVideoFrameCallback !== "function" ||
    typeof video.cancelVideoFrameCallback !== "function"
  ) throw new Error("CAPTURE_FRAME_UNAVAILABLE");

  await new Promise<void>((resolve, reject) => {
    const callbackId = video.requestVideoFrameCallback(() => {
      clearTimeout(timeoutId);
      resolve();
    });
    const timeoutId = setTimeout(() => {
      video.cancelVideoFrameCallback(callbackId);
      reject(new Error("CAPTURE_FRAME_UNAVAILABLE"));
    }, FRAME_WAIT_TIMEOUT_MS);
  });
}
