// @trace DD-capture-001-ページ撮影

export interface CapturePoint {
  x: number;
  y: number;
}

export interface PixelBuffer {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export interface PixelRegion {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function createPageCapturePlan(
  documentWidth: number,
  documentHeight: number,
  viewportWidth: number,
  viewportHeight: number,
  overlap = 48,
): CapturePoint[] {
  if (
    !Number.isSafeInteger(documentWidth) || !Number.isSafeInteger(documentHeight) ||
    !Number.isSafeInteger(viewportWidth) || !Number.isSafeInteger(viewportHeight) ||
    documentWidth < 1 || documentHeight < 1 || viewportWidth < 1 || viewportHeight < 1 ||
    !Number.isSafeInteger(overlap) || overlap < 1 ||
    overlap >= viewportWidth || overlap >= viewportHeight
  ) throw new Error("CAPTURE_PAGE_GEOMETRY_INVALID");

  const horizontal = positions(documentWidth, viewportWidth, overlap);
  const vertical = positions(documentHeight, viewportHeight, overlap);
  return vertical.flatMap((y) => horizontal.map((x) => ({ x, y })));
}

function positions(documentSize: number, viewportSize: number, overlap: number): number[] {
  const end = Math.max(0, documentSize - viewportSize);
  const step = viewportSize - overlap;
  const result = [0];
  while (result[result.length - 1]! < end) {
    result.push(Math.min(end, result[result.length - 1]! + step));
  }
  return result;
}

export function pixelRegionsMatch(
  first: PixelBuffer,
  firstRegion: PixelRegion,
  second: PixelBuffer,
  secondRegion: PixelRegion,
  channelTolerance = 20,
  mismatchRatioLimit = 0,
): boolean {
  if (
    firstRegion.width < 1 || firstRegion.height < 1 ||
    firstRegion.width !== secondRegion.width || firstRegion.height !== secondRegion.height ||
    !isRegionWithin(first, firstRegion) || !isRegionWithin(second, secondRegion) ||
    !Number.isSafeInteger(channelTolerance) || channelTolerance < 0 ||
    mismatchRatioLimit < 0 || mismatchRatioLimit > 1
  ) return false;

  const pixelCount = firstRegion.width * firstRegion.height;
  const mismatchLimit = Math.floor(pixelCount * mismatchRatioLimit);
  let mismatches = 0;
  for (let y = 0; y < firstRegion.height; y += 1) {
    for (let x = 0; x < firstRegion.width; x += 1) {
      const firstIndex = ((firstRegion.y + y) * first.width + firstRegion.x + x) * 4;
      const secondIndex = ((secondRegion.y + y) * second.width + secondRegion.x + x) * 4;
      if (
        Math.abs(first.data[firstIndex]! - second.data[secondIndex]!) > channelTolerance ||
        Math.abs(first.data[firstIndex + 1]! - second.data[secondIndex + 1]!) > channelTolerance ||
        Math.abs(first.data[firstIndex + 2]! - second.data[secondIndex + 2]!) > channelTolerance
      ) {
        mismatches += 1;
        if (mismatches > mismatchLimit) return false;
      }
    }
  }
  return true;
}

function isRegionWithin(buffer: PixelBuffer, region: PixelRegion): boolean {
  return Number.isSafeInteger(region.x) && Number.isSafeInteger(region.y) &&
    Number.isSafeInteger(region.width) && Number.isSafeInteger(region.height) &&
    region.x >= 0 && region.y >= 0 &&
    region.x + region.width <= buffer.width &&
    region.y + region.height <= buffer.height &&
    buffer.data.length === buffer.width * buffer.height * 4;
}
