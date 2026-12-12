/**
 * Table-driven validation of one configuration value against its catalog row
 * ({@link ParamSpec}). Pure: no DB, no service imports.
 */
import type { ParamSpec } from '../shared/config-catalog.js';

export type ParamResult = { ok: true; value: string | number } | { ok: false; reason: string };

const INT = /^-?\d+$/;
const DECIMAL = /^-?\d+(\.\d+)?$/;

function fail(reason: string): ParamResult {
  return { ok: false, reason };
}

/** Coerce `value` to the row's storage type, or explain why it cannot be. */
function coerce(spec: ParamSpec, value: unknown): ParamResult {
  const strict = spec.strict === true;
  switch (spec.type) {
    case 'string':
      if (typeof value === 'string') {
        return { ok: true, value };
      }
      if (!strict && typeof value === 'number' && Number.isFinite(value)) {
        return { ok: true, value: String(value) };
      }
      return fail('must be a string');
    case 'int':
      if (typeof value === 'number' && Number.isInteger(value)) {
        return { ok: true, value };
      }
      if (!strict && typeof value === 'string' && INT.test(value.trim())) {
        return { ok: true, value: Number(value.trim()) };
      }
      return fail('must be an integer');
    case 'number':
      if (typeof value === 'number' && Number.isFinite(value)) {
        return { ok: true, value };
      }
      if (!strict && typeof value === 'string' && DECIMAL.test(value.trim())) {
        return { ok: true, value: Number(value.trim()) };
      }
      return fail('must be a number');
  }
}

/**
 * Validate and normalize `value` for `spec`: type coercion, then enum, range,
 * length, pattern and the row's custom rule, in that order.
 */
export function normalizeParam(spec: ParamSpec, value: unknown): ParamResult {
  const typed = coerce(spec, value);
  if (!typed.ok) {
    return typed;
  }
  const v = typed.value;

  if (spec.oneOf !== undefined && !spec.oneOf.map(String).includes(String(v))) {
    return fail(`must be one of: ${spec.oneOf.map((o) => (o === '' ? '""' : String(o))).join(', ')}`);
  }
  if (typeof v === 'number') {
    if (spec.min !== undefined && v < spec.min) {
      return fail(`must be at least ${String(spec.min)}`);
    }
    if (spec.max !== undefined && v > spec.max) {
      return fail(`must be at most ${String(spec.max)}`);
    }
  } else {
    if (spec.maxLength !== undefined && v.length > spec.maxLength) {
      return fail(`must be at most ${String(spec.maxLength)} characters`);
    }
    if (spec.pattern !== undefined && !spec.pattern.test(v)) {
      return fail(`must match ${String(spec.pattern)}`);
    }
  }
  if (spec.check !== undefined) {
    const message = spec.check(v);
    if (message !== null) {
      return fail(message);
    }
  }
  return typed;
}
