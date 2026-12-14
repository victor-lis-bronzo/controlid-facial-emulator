/**
 * Dynamic QR Code (TOTP, RFC 6238), docs page "QR Code": the QR content is 64 bits, the high
 * 24 bits an one-time password and the low 40 bits the `cards.value`; `cards.secret` is the key.
 *
 * Divergences (README): the docs do not say how the secret is encoded or how the 24 bits are
 * taken from the HMAC. The emulator uses the secret's UTF-8 bytes, HMAC-SHA1, the RFC 4226
 * dynamic truncation and the low 24 bits of the result.
 */
import { createHmac } from 'node:crypto';

const CARD_BITS = 40n;
const CARD_MASK = (1n << CARD_BITS) - 1n;
const OTP_MASK = (1n << 24n) - 1n;

export interface TotpSettings {
  enabled: boolean;
  /** Seconds each code is valid (`totp_window_size`). */
  windowSize: number;
  /** Windows accepted either side of the current one (`totp_window_num`). */
  windowNum: number;
  /** Timezone offset in hours (`totp_tz_offset`). */
  tzOffsetHours: number;
}

/** The 24-bit code of `secret` for the time step `counter`. */
export function totpCode(secret: string, counter: number): number {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const hmac = createHmac('sha1', Buffer.from(secret, 'utf8')).update(message).digest();
  const offset = (hmac[hmac.length - 1] as number) & 0x0f;
  const truncated = hmac.readUInt32BE(offset) & 0x7fffffff;
  return truncated & Number(OTP_MASK);
}

function step(nowMs: number, settings: TotpSettings): number {
  const seconds = Math.floor(nowMs / 1000) + Math.round(settings.tzOffsetHours * 3600);
  return Math.floor(seconds / Math.max(1, settings.windowSize));
}

/** The 64-bit QR content a phone app would show for a card at `nowMs`. */
export function qrContent(secret: string, cardValue: bigint, nowMs: number, settings: TotpSettings): string {
  const code = BigInt(totpCode(secret, step(nowMs, settings)));
  return String((code << CARD_BITS) | (cardValue & CARD_MASK));
}

/**
 * The card a dynamic QR belongs to, or `null` when the code is wrong/expired. `cards` are rows
 * with a non-empty `secret`.
 */
export function resolveTotpCard(
  value: string,
  cards: readonly Record<string, unknown>[],
  nowMs: number,
  settings: TotpSettings,
): Record<string, unknown> | null {
  if (!settings.enabled || !/^\d{1,20}$/.test(value)) {
    return null;
  }
  const content = BigInt(value);
  if (content >> 64n !== 0n) {
    return null;
  }
  const cardValue = content & CARD_MASK;
  const code = Number((content >> CARD_BITS) & OTP_MASK);
  const card = cards.find(
    (c) =>
      typeof c.secret === 'string' &&
      c.secret !== '' &&
      // A malformed stored card value must not make BigInt() throw (and the request 500).
      /^\d+$/.test(String(c.value)) &&
      BigInt(String(c.value)) === cardValue,
  );
  if (card === undefined) {
    return null;
  }
  const now = step(nowMs, settings);
  for (let delta = -settings.windowNum; delta <= settings.windowNum; delta += 1) {
    if (totpCode(card.secret as string, now + delta) === code) {
      return card;
    }
  }
  return null;
}
