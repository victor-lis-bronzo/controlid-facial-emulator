/**
 * Credential resolution (#131): who presented this? Pure — the caller loads the
 * rows. Face recognition happens before this module (it needs the templates) and
 * arrives here as the recognized `userId`.
 */
import { hashWithSalt } from '../password-hash.js';
import { resolveTotpCard, type TotpSettings } from './totp.js';

export type Row = Record<string, unknown>;

export type Credential =
  | { type: 'card'; value: string; panic: boolean }
  | { type: 'qrcode'; value: string }
  | { type: 'pin'; value: string }
  | { type: 'user_password'; userId: number; password: string }
  | { type: 'face'; userId: number | null; confidence: number }
  | { type: 'user'; userId: number };

export type CredentialType = Credential['type'];

export interface CredentialData {
  users: Row[];
  cards: Row[];
  qrcodes: Row[];
  pins: Row[];
  /** Dynamic QR Code (TOTP) settings and the clock they are checked on. */
  totp?: { settings: TotpSettings; now: number };
}

/** The `identifier.*_identification_enabled` switches. */
export interface EnabledMethods {
  card: boolean;
  qrcode: boolean;
  face: boolean;
  /** `true`: PIN mode. `false`: ID + password mode. The docs make them exclusive. */
  pinMode: boolean;
}

export interface Identification {
  userId: number;
  kind: CredentialType;
  duress: boolean;
  /** Which panic credential raised `duress`. */
  panic?: 'card' | 'pin' | 'password';
  confidence?: number;
}

export function isEnabled(type: CredentialType, enabled: EnabledMethods): boolean {
  switch (type) {
    case 'card':
      return enabled.card;
    case 'qrcode':
      return enabled.qrcode;
    case 'face':
      return enabled.face;
    case 'pin':
      return enabled.pinMode;
    case 'user_password':
      return !enabled.pinMode;
    case 'user':
      return true;
  }
}

function passwordMatches(stored: unknown, salt: unknown, password: string): boolean {
  if (typeof stored !== 'string' || stored === '') {
    return false;
  }
  // Users created by the admin panel keep the PIN as typed, with no salt.
  return typeof salt === 'string' && salt !== '' ?
      hashWithSalt(password, salt) === stored
    : stored === password;
}

/** The single entry point: the user behind a credential, or `null` (not identified). */
export function identify(
  data: CredentialData,
  credential: Credential,
  enabled: EnabledMethods,
): Identification | null {
  if (!isEnabled(credential.type, enabled)) {
    return null;
  }
  const exists = (id: number): Row | undefined => data.users.find((u) => Number(u.id) === id);
  const found = (
    userId: unknown,
    extra: Omit<Partial<Identification>, 'userId' | 'kind'> = {},
  ): Identification | null => {
    const id = Number(userId);
    return exists(id) === undefined ? null : (
        { userId: id, kind: credential.type, duress: extra.panic !== undefined, ...extra }
      );
  };

  switch (credential.type) {
    case 'card': {
      const card = data.cards.find((c) => String(c.value) === credential.value);
      return card ? found(card.user_id, credential.panic ? { panic: 'card' } : {}) : null;
    }
    case 'qrcode': {
      const qr =
        data.qrcodes.find((q) => String(q.value) === credential.value) ??
        // V7 stores a QR Code as a card of `credential_type` 2.
        data.cards.find((c) => Number(c.credential_type) === 2 && String(c.value) === credential.value);
      if (qr) {
        return found(qr.user_id);
      }
      // Dynamic QR (TOTP): the content carries a one-time code and the card value.
      const dynamic =
        data.totp === undefined ? null : (
          resolveTotpCard(credential.value, data.cards, data.totp.now, data.totp.settings)
        );
      return dynamic ? found(dynamic.user_id) : null;
    }
    case 'pin': {
      const pin = data.pins.find((p) => String(p.value) === credential.value);
      return pin ? found(pin.user_id, Number(pin.pin_type) === 1 ? { panic: 'pin' } : {}) : null;
    }
    case 'user_password': {
      const user = exists(credential.userId);
      if (user === undefined) {
        return null;
      }
      if (passwordMatches(user.password, user.salt, credential.password)) {
        return found(user.id);
      }
      return passwordMatches(user.panic_password, user.panic_salt, credential.password) ?
          found(user.id, { panic: 'password' })
        : null;
    }
    case 'face':
      return credential.userId === null ? null : (
          found(credential.userId, { confidence: credential.confidence })
        );
    case 'user':
      return found(credential.userId);
  }
}
