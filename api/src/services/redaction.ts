/**
 * Redaction of secrets from request bodies before they reach the interception
 * log (the log is readable through the control panel and must not become a
 * credential store).
 *
 * Only the listed paths are touched, and only their secret-like fields; every
 * other byte of every other body is stored as received. A body that is not
 * valid JSON on a sensitive path is replaced entirely, since it cannot be
 * scrubbed reliably.
 */

export const REDACTED = '[REDACTED]';

/** Field names that carry secrets on the sensitive `.fcgi` paths. */
const SECRET_FIELD = /pass(word)?|secret|license|oem_code|private_key|token/i;

/** Paths whose bodies are scrubbed with {@link SECRET_FIELD}. */
const SENSITIVE_PATHS = new Set([
  '/login.fcgi',
  '/change_login.fcgi',
  '/master_password.fcgi',
  '/recovery_password.fcgi',
  '/set_oem_code.fcgi',
  '/set_oem_approved_fw.fcgi',
  '/request_redirect.fcgi',
  '/user_hash_password.fcgi',
]);

/** Configuration modules whose secret-like keys are scrubbed in `set_configuration`. */
const SECRET_MODULES = new Set(['onvif', 'pjsip', 'push_server', 'monitor', 'online_client']);

function scrub(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(scrub);
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [
        k,
        SECRET_FIELD.test(k) ? REDACTED : scrub(v),
      ]),
    );
  }
  return value;
}

/** Return `body` with secrets removed when `path` is one that can carry them. */
export function redactBody(path: string, body: string): string {
  const sensitive = SENSITIVE_PATHS.has(path);
  const config = path === '/set_configuration.fcgi';
  if (body === '' || (!sensitive && !config)) {
    return body;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return sensitive ? REDACTED : body;
  }
  if (sensitive) {
    return JSON.stringify(scrub(parsed));
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return body;
  }
  let changed = false;
  const out: Record<string, unknown> = {};
  for (const [module, values] of Object.entries(parsed as Record<string, unknown>)) {
    if (SECRET_MODULES.has(module) && values !== null && typeof values === 'object') {
      const scrubbed = Object.fromEntries(
        Object.entries(values as Record<string, unknown>).map(([k, v]) => {
          if (SECRET_FIELD.test(k)) {
            changed = true;
            return [k, REDACTED];
          }
          return [k, v];
        }),
      );
      out[module] = scrubbed;
    } else {
      out[module] = values;
    }
  }
  return changed ? JSON.stringify(out) : body;
}
