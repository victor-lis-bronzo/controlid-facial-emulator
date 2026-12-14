import { describe, expect, it } from 'vitest';
import { compareForOrder, likeToRegExp, matches } from './cross-object.js';

describe('matches', () => {
  it('compares text as text and numeric fields as numbers', () => {
    expect(matches('10', '=', 10, true)).toBe(true);
    expect(matches('10', '>', '9', true)).toBe(true);
    expect(matches('10', '>', '9', false)).toBe(false);
    expect(matches('a', '!=', 'b', false)).toBe(true);
  });

  it('never matches a missing value, except the explicit null forms', () => {
    for (const op of ['=', '!=', '>', '<', '>=', '<=', 'LIKE', 'NOT LIKE', 'IN', 'NOT IN']) {
      expect(matches(null, op, op.includes('IN') ? [1] : 1, true), op).toBe(false);
    }
    expect(matches(null, '=', null, false)).toBe(true);
    expect(matches('x', '!=', null, false)).toBe(true);
    expect(matches(undefined, '!=', null, false)).toBe(false);
  });

  it('supports IN, NOT IN and the inclusive bounds', () => {
    expect(matches('2', 'IN', [1, 2], true)).toBe(true);
    expect(matches('3', 'NOT IN', [1, 2], true)).toBe(true);
    expect(matches('3', '>=', 3, true)).toBe(true);
    expect(matches('3', '<=', 2, true)).toBe(false);
  });

  it('matches LIKE with % and _ wildcards, ignoring ASCII case', () => {
    expect(matches('Office', 'LIKE', 'off%', false)).toBe(true);
    expect(matches('Office', 'LIKE', 'O_fice', false)).toBe(true);
    expect(matches('Office', 'NOT LIKE', '%night%', false)).toBe(true);
    expect(likeToRegExp('a.b').test('axb')).toBe(false);
  });
});

describe('compareForOrder', () => {
  it('puts nulls first and orders numbers by value', () => {
    expect(compareForOrder(null, '1', true)).toBeLessThan(0);
    expect(compareForOrder('1', null, true)).toBeGreaterThan(0);
    expect(compareForOrder('9', '10', true)).toBeLessThan(0);
    expect(compareForOrder('9', '10', false)).toBeGreaterThan(0);
    expect(compareForOrder(null, undefined, false)).toBe(0);
  });
});
