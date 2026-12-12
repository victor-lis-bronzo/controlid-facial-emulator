/**
 * CredentialService — the web-interface login (`login.fcgi`) credentials.
 *
 * Until `change_login.fcgi` is called the credentials are the startup defaults
 * (`EMULATOR_LOGIN` / `EMULATOR_PASSWORD`). A change is persisted in the device
 * state store (salted hash, never the clear text), so it survives restarts in
 * persistent mode, and replaces the defaults: the old login/password stop
 * working. A factory reset (without `keep_all_config`) returns to the
 * documented factory credentials (`admin`/`admin`).
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import type { DeviceStateRepository } from '../repositories/device-state-repository.js';
import { generateSalt, hashWithSalt } from './password-hash.js';

/** Device-state key holding the changed credentials. */
export const CREDENTIALS_KEY = 'web_credentials';

interface StoredCredentials {
  login: string;
  salt: string;
  hash: string;
}

/** Constant-time comparison: both sides are hashed first so lengths never leak. */
function safeEqual(a: string, b: string): boolean {
  const x = createHash('sha256').update(a).digest();
  const y = createHash('sha256').update(b).digest();
  return timingSafeEqual(x, y);
}

export class CredentialService {
  constructor(
    private readonly state: DeviceStateRepository,
    private readonly startup: { login: string; password: string },
  ) {}

  private stored(): StoredCredentials | undefined {
    const raw = this.state.get(CREDENTIALS_KEY);
    return raw === undefined ? undefined : (JSON.parse(raw) as StoredCredentials);
  }

  /** True when `login`/`password` are the current credentials. */
  verify(login: string, password: string): boolean {
    const stored = this.stored();
    // Evaluate both comparisons unconditionally (no short-circuit on the login).
    if (stored === undefined) {
      const loginOk = safeEqual(login, this.startup.login);
      const passwordOk = safeEqual(password, this.startup.password);
      return loginOk && passwordOk;
    }
    const loginOk = safeEqual(login, stored.login);
    const passwordOk = safeEqual(hashWithSalt(password, stored.salt), stored.hash);
    return loginOk && passwordOk;
  }

  /** Replace the credentials (clear-text password in, salted hash stored). */
  change(login: string, password: string): void {
    const salt = generateSalt();
    const entry: StoredCredentials = { login, salt, hash: hashWithSalt(password, salt) };
    this.state.set(CREDENTIALS_KEY, JSON.stringify(entry));
  }

  /** Back to the documented factory credentials. */
  resetToFactory(): void {
    this.change('admin', 'admin');
  }
}
