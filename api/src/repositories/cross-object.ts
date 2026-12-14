/**
 * Pure helpers for `load_objects.fcgi` constraints on a field of another object
 * (`where`, `order` and `group` entries that name an object other than the one loaded).
 * The store loads the rows, attaches the linked object and runs these over plain
 * wire records, so the semantics mirror SQL: a missing value never matches, except
 * for the explicit `= null` / `!= null` forms.
 */

/** A constraint on one field of one object. */
export interface CrossCondition {
  object: string;
  field: string;
  op: string;
  value: unknown;
}

const isNull = (v: unknown): boolean => v === null || v === undefined;

/** SQLite `LIKE`: `%` and `_` wildcards, case-insensitive for ASCII. */
export function likeToRegExp(pattern: string): RegExp {
  const body = [...pattern]
    .map((ch) => {
      if (ch === '%') return '.*';
      if (ch === '_') return '.';
      return ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    })
    .join('');
  return new RegExp(`^${body}$`, 'is');
}

function comparable(value: unknown, numeric: boolean): number | string {
  if (numeric) {
    return Number(value);
  }
  return String(value);
}

/** Does `actual` satisfy `op value`? `numeric` compares as numbers (documented int fields). */
export function matches(actual: unknown, op: string, value: unknown, numeric: boolean): boolean {
  if (op === '=' || op === '==') {
    return value === null ? isNull(actual) : !isNull(actual) && comparable(actual, numeric) === comparable(value, numeric);
  }
  if (op === '!=' || op === '<>') {
    return value === null ? !isNull(actual) : !isNull(actual) && comparable(actual, numeric) !== comparable(value, numeric);
  }
  if (isNull(actual)) {
    return false;
  }
  switch (op) {
    case 'LIKE':
      return likeToRegExp(String(value)).test(String(actual));
    case 'NOT LIKE':
      return !likeToRegExp(String(value)).test(String(actual));
    case '>':
      return comparable(actual, numeric) > comparable(value, numeric);
    case '<':
      return comparable(actual, numeric) < comparable(value, numeric);
    case '>=':
      return comparable(actual, numeric) >= comparable(value, numeric);
    case '<=':
      return comparable(actual, numeric) <= comparable(value, numeric);
    case 'IN':
      return Array.isArray(value) && value.some((v) => comparable(actual, numeric) === comparable(v, numeric));
    case 'NOT IN':
      return Array.isArray(value) && !value.some((v) => comparable(actual, numeric) === comparable(v, numeric));
    default:
      return false;
  }
}

/** Ordering like SQLite: nulls first, numbers by value, text by code unit. */
export function compareForOrder(a: unknown, b: unknown, numeric: boolean): number {
  if (isNull(a) || isNull(b)) {
    return isNull(a) ? (isNull(b) ? 0 : -1) : 1;
  }
  const x = comparable(a, numeric);
  const y = comparable(b, numeric);
  return x < y ? -1 : x > y ? 1 : 0;
}
