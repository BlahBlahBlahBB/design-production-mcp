import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { PNG } from 'pngjs';

export const maxNativeSide = 8192;
export const maxNativePixels = 6_000_000;
const maxNativeBytes = 16 * 1024 * 1024;
export const maxOutputBytes = 4 * 1024 * 1024;
export const maxPreviewSide = 2048;
export const maxPreviewPixels = 1024 * 1024;

const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const iend = Buffer.from([0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130]);

async function boundedRead(path: string): Promise<Buffer> {
  if (!(await lstat(path)).isFile()) throw new Error('PREVIEW_FILE_INVALID');
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size < 45 || info.size > maxNativeBytes) throw new Error('PREVIEW_FILE_LIMIT');
    const buffer = Buffer.allocUnsafe(info.size);
    for (let offset = 0; offset < buffer.length;) {
      const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, offset);
      if (!bytesRead) throw new Error('PREVIEW_FILE_INVALID');
      offset += bytesRead;
    }
    if ((await file.stat()).size !== info.size) throw new Error('PREVIEW_FILE_INVALID');
    return buffer;
  } finally {
    await file.close();
  }
}

function dimensions(buffer: Buffer) {
  if (!buffer.subarray(0, 8).equals(signature) ||
      buffer.readUInt32BE(8) !== 13 || buffer.toString('ascii', 12, 16) !== 'IHDR' ||
      !buffer.subarray(-12).equals(iend) || buffer[24] > 8 || buffer[28] !== 0) throw new Error('PREVIEW_PNG_INVALID');
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  if (!width || !height || width > maxNativeSide || height > maxNativeSide || width * height > maxNativePixels) {
    throw new Error('PREVIEW_NATIVE_PIXEL_LIMIT');
  }
  return { width, height };
}

/** Average source pixel bins in premultiplied alpha to preserve transparent edges. */
function reduce(source: { width: number; height: number; data: Buffer }, width: number, height: number) {
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    const top = Math.floor(y * source.height / height);
    const bottom = Math.floor((y + 1) * source.height / height);
    for (let x = 0; x < width; x++) {
      const left = Math.floor(x * source.width / width);
      const right = Math.floor((x + 1) * source.width / width);
      let red = 0, green = 0, blue = 0, alpha = 0;
      for (let row = top; row < bottom; row++) {
        for (let col = left; col < right; col++) {
          const index = (row * source.width + col) * 4;
          const weight = source.data[index + 3];
          red += source.data[index] * weight;
          green += source.data[index + 1] * weight;
          blue += source.data[index + 2] * weight;
          alpha += weight;
        }
      }
      const index = (y * width + x) * 4;
      if (alpha) {
        data[index] = Math.round(red / alpha);
        data[index + 1] = Math.round(green / alpha);
        data[index + 2] = Math.round(blue / alpha);
      }
      data[index + 3] = Math.round(alpha / ((right - left) * (bottom - top)));
    }
  }
  return { width, height, data };
}

export async function readPreviewPng(path: string, side: number, pixels: number) {
  const native = await boundedRead(path);
  const nativeSize = dimensions(native);
  const longest = Math.max(nativeSize.width, nativeSize.height);
  const scale = Math.min(1, side / longest, Math.sqrt(pixels / (nativeSize.width * nativeSize.height)), pixels / longest);
  const width = Math.max(1, Math.round(nativeSize.width * scale));
  let height = Math.max(1, Math.round(nativeSize.height * scale));
  let outputWidth = width;
  if (width * height > pixels) {
    if (width > height) outputWidth = Math.floor(pixels / height);
    else height = Math.floor(pixels / width);
  }
  // Decode even when no reduction is needed, so damaged native PNGs are never delivered.
  let buffer: Buffer;
  try {
    const decoded = PNG.sync.read(native);
    buffer = scale < 1 ? PNG.sync.write(reduce(decoded, outputWidth, height)) : native;
  } catch {
    throw new Error('PREVIEW_PNG_INVALID');
  }
  const actual = dimensions(buffer);
  if (actual.width > side || actual.height > side || actual.width * actual.height > pixels || buffer.length > maxOutputBytes) {
    throw new Error('PREVIEW_OUTPUT_LIMIT');
  }
  return {
    buffer, ...actual, nativeWidth: nativeSize.width, nativeHeight: nativeSize.height,
    nativeBytes: native.length, downsampled: scale < 1, hasAlpha: buffer[25] === 4 || buffer[25] === 6,
  };
}
