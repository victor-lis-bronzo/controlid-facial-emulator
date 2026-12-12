import { describe, it, expect } from 'vitest';
import { optionalInt, parseActionParameters, requiredInt } from './device-hardware.js';

describe('parseActionParameters', () => {
  it('parses the documented comma-separated key=value forms', () => {
    expect(parseActionParameters('door=1')).toEqual({ door: '1' });
    expect(parseActionParameters('id=65793, reason=3')).toEqual({ id: '65793', reason: '3' });
    expect(parseActionParameters('')).toEqual({});
  });

  it('rejects a piece that is not key=value', () => {
    expect(() => parseActionParameters('door')).toThrow('not key=value');
    expect(() => parseActionParameters('=1')).toThrow('not key=value');
  });
});

describe('integer fields', () => {
  it('accepts numbers and numeric strings within range', () => {
    expect(requiredInt({ a: 3 }, 'a', 1, 4)).toBe(3);
    expect(requiredInt({ a: ' 4 ' }, 'a', 1, 4)).toBe(4);
    expect(optionalInt({}, 'a', 1, 4)).toBeUndefined();
  });

  it('rejects absent, non-integer and out-of-range values', () => {
    expect(() => requiredInt({}, 'a', 1, 4)).toThrow("Missing required field: 'a'");
    expect(() => requiredInt({ a: 1.5 }, 'a', 1, 4)).toThrow('must be an integer');
    expect(() => requiredInt({ a: 'x' }, 'a', 1, 4)).toThrow('must be an integer');
    expect(() => requiredInt({ a: 5 }, 'a', 1, 4)).toThrow('between 1 and 4');
  });
});
