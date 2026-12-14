import { describe, expect, it } from 'vitest';
import { stringifyJson } from './json.js';

describe('stringifyJson', () => {
  it('writes a bigint as an exact JSON number', () => {
    expect(stringifyJson({ id: 122641794705017745n, open: false })).toBe('{"id":122641794705017745,"open":false}');
  });

  it('behaves like JSON.stringify for everything else', () => {
    const value = { a: [1, 'x', null, { b: true }], c: undefined };
    expect(stringifyJson(value)).toBe(JSON.stringify(value));
    expect(stringifyJson(undefined)).toBe(JSON.stringify(undefined));
  });
});
