/**
 * Minimal image helpers (no dependencies): read the format and pixel size of a
 * JPEG / PNG from its header, and encode small synthetic PNGs. The emulator
 * never decodes pixels; this is all the "image processing" the mocked face
 * features need (format / dimension validation, a generated camera frame).
 */
import { deflateSync } from 'node:zlib';

export type ImageMime = 'image/jpeg' | 'image/png';

export interface ImageInfo {
  mime: ImageMime;
  width: number;
  height: number;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Start-of-frame markers carrying the JPEG size (everything but DHT/JPG/DAC). */
function isSof(marker: number): boolean {
  return marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
}

/** Format and size of a JPEG / PNG, or `null` when the bytes are neither (or truncated). */
/**
 * Whether the image has a single colour channel (PNG colour type 0/4, JPEG with one component).
 * Anything unreadable is not grayscale.
 */
export function isGrayscale(bytes: Buffer): boolean {
  if (bytes.length >= 26 && bytes.subarray(0, 8).equals(PNG_SIGNATURE)) {
    const colourType = bytes[25];
    return colourType === 0 || colourType === 4;
  }
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 4 <= bytes.length && bytes[offset] === 0xff) {
      const marker = bytes[offset + 1] as number;
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        offset += 2;
        continue;
      }
      if (isSof(marker)) {
        return offset + 9 < bytes.length && bytes[offset + 9] === 1;
      }
      offset += 2 + bytes.readUInt16BE(offset + 2);
    }
  }
  return false;
}

export function readImageInfo(bytes: Buffer): ImageInfo | null {
  if (bytes.length >= 24 && bytes.subarray(0, 8).equals(PNG_SIGNATURE)) {
    if (bytes.toString('ascii', 12, 16) !== 'IHDR') {
      return null;
    }
    return { mime: 'image/png', width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  }
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    let offset = 2;
    while (offset + 4 <= bytes.length) {
      if (bytes[offset] !== 0xff) {
        return null;
      }
      const marker = bytes[offset + 1] as number;
      if (marker === 0xff) {
        offset += 1;
        continue;
      }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        offset += 2;
        continue;
      }
      const length = bytes.readUInt16BE(offset + 2);
      if (isSof(marker)) {
        if (offset + 9 > bytes.length) {
          return null;
        }
        return {
          mime: 'image/jpeg',
          height: bytes.readUInt16BE(offset + 5),
          width: bytes.readUInt16BE(offset + 7),
        };
      }
      offset += 2 + length;
    }
  }
  return null;
}

const CRC_TABLE = ((): Uint32Array => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer: Buffer): number {
  let c = 0xffffffff;
  for (const byte of buffer) {
    c = (CRC_TABLE[(c ^ byte) & 0xff] as number) ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

/** Encode an 8-bit RGBA PNG; `pixel(x, y)` returns `[r, g, b, a]`. */
export function encodePng(
  width: number,
  height: number,
  pixel: (x: number, y: number) => readonly [number, number, number, number],
): Buffer {
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * stride] = 0; // filter: none
    for (let x = 0; x < width; x += 1) {
      const [r, g, b, a] = pixel(x, y);
      const at = y * stride + 1 + x * 4;
      raw[at] = r;
      raw[at + 1] = g;
      raw[at + 2] = b;
      raw[at + 3] = a;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 6; // RGBA: 32 bits per pixel
  return Buffer.concat([
    PNG_SIGNATURE,
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** A deterministic gradient PNG, distinct per `seed` (generated camera frames, test photos). */
export function syntheticPng(width: number, height: number, seed = 0): Buffer {
  return encodePng(width, height, (x, y) => [
    ((x * 255) / Math.max(1, width - 1) + seed * 37) & 0xff,
    ((y * 255) / Math.max(1, height - 1) + seed * 91) & 0xff,
    (seed * 53 + ((x ^ y) & 0x3f) * 4) & 0xff,
    255,
  ]);
}

/** Smallest valid JPEG (1x1), the camera's factory snapshot (`get_last_snapshot`, `access_photo`). */
export const BLANK_JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
  'base64',
);
