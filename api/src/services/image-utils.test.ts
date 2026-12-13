import { describe, it, expect } from 'vitest';
import { BLANK_JPEG, encodePng, readImageInfo, syntheticPng } from './image-utils.js';

describe('readImageInfo', () => {
  it('reads the size of a PNG', () => {
    expect(readImageInfo(syntheticPng(200, 120))).toEqual({ mime: 'image/png', width: 200, height: 120 });
    expect(readImageInfo(encodePng(3, 5, () => [0, 0, 0, 255]))).toEqual({ mime: 'image/png', width: 3, height: 5 });
  });

  it('reads the size of a JPEG', () => {
    expect(readImageInfo(BLANK_JPEG)).toEqual({ mime: 'image/jpeg', width: 1, height: 1 });
  });

  it('skips JPEG segments before the frame header', () => {
    // SOI, APP0 (length 6), then a baseline SOF0 of 640x480.
    const jpeg = Buffer.from([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x06, 1, 2, 3, 4, 0xff, 0xc0, 0x00, 0x0b, 8, 0x01, 0xe0, 0x02, 0x80, 1, 1, 0x11, 0,
    ]);
    expect(readImageInfo(jpeg)).toEqual({ mime: 'image/jpeg', width: 640, height: 480 });
  });

  it('returns null for anything else, and for truncated images', () => {
    expect(readImageInfo(Buffer.from('hello world, not an image at all'))).toBeNull();
    expect(readImageInfo(Buffer.alloc(0))).toBeNull();
    expect(readImageInfo(syntheticPng(50, 50).subarray(0, 20))).toBeNull();
    expect(readImageInfo(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x02]))).toBeNull();
  });
});

describe('syntheticPng', () => {
  it('is deterministic and differs per seed', () => {
    expect(syntheticPng(20, 20, 1).equals(syntheticPng(20, 20, 1))).toBe(true);
    expect(syntheticPng(20, 20, 1).equals(syntheticPng(20, 20, 2))).toBe(false);
  });
});
