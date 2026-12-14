/**
 * JSON serialization that keeps 64-bit ids exact. A `bigint` (an id beyond 2^53-1, such as a
 * SecBox hardware uid) is written as a plain JSON number, like the device does, which
 * `JSON.stringify` alone cannot do.
 */
const rawJSON = (JSON as unknown as { rawJSON: (text: string) => object }).rawJSON;

export function stringifyJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => (typeof v === 'bigint' ? rawJSON(v.toString()) : v));
}
