import { describe, expect, it } from 'vitest';
import { qrContent, resolveTotpCard, totpCode, type TotpSettings } from './totp.js';
import { identify, type CredentialData } from './credentials.js';

const SETTINGS: TotpSettings = { enabled: true, windowSize: 30, windowNum: 1, tzOffsetHours: 0 };
const NOW = 1_700_000_000_000;
const card = { id: 1, value: '123456789', user_id: 5, secret: 'topsecret', credential_type: 0 };

describe('dynamic QR (TOTP)', () => {
  it('matches the RFC 4226 test vector shape: deterministic, 24 bits', () => {
    const code = totpCode('12345678901234567890', 1);
    expect(code).toBe(totpCode('12345678901234567890', 1));
    expect(code).toBeGreaterThanOrEqual(0);
    expect(code).toBeLessThan(1 << 24);
    expect(totpCode('12345678901234567890', 2)).not.toBe(code);
  });

  it('packs 24 OTP bits above the 40-bit card value', () => {
    const content = BigInt(qrContent(card.secret, 123456789n, NOW, SETTINGS));
    expect(content & ((1n << 40n) - 1n)).toBe(123456789n);
    expect(content >> 64n).toBe(0n);
  });

  it('resolves the card inside the window and refuses outside it', () => {
    const content = qrContent(card.secret, 123456789n, NOW, SETTINGS);
    expect(resolveTotpCard(content, [card], NOW, SETTINGS)).toBe(card);
    expect(resolveTotpCard(content, [card], NOW + 30_000, SETTINGS)).toBe(card); // +1 window
    expect(resolveTotpCard(content, [card], NOW + 120_000, SETTINGS)).toBeNull();
    expect(resolveTotpCard(content, [card], NOW, { ...SETTINGS, enabled: false })).toBeNull();
    expect(resolveTotpCard(content, [{ ...card, secret: '' }], NOW, SETTINGS)).toBeNull();
  });

  it('ignores a card whose stored value is not a number instead of throwing', () => {
    const content = qrContent(card.secret, 123456789n, NOW, SETTINGS);
    for (const value of ['abc', '', '12.5', '-3', '0x10']) {
      expect(resolveTotpCard(content, [{ ...card, value }], NOW, SETTINGS)).toBeNull();
    }
    // A good card after a malformed one is still found.
    expect(resolveTotpCard(content, [{ ...card, value: 'abc' }, card], NOW, SETTINGS)).toBe(card);
  });

  it('identifies the user behind a dynamic QR', () => {
    const data: CredentialData = {
      users: [{ id: 5 }],
      cards: [card],
      qrcodes: [],
      pins: [],
      totp: { settings: SETTINGS, now: NOW },
    };
    const enabled = { card: true, qrcode: true, face: true, pinMode: true };
    const value = qrContent(card.secret, 123456789n, NOW, SETTINGS);
    expect(identify(data, { type: 'qrcode', value }, enabled)?.userId).toBe(5);
    expect(identify(data, { type: 'qrcode', value: '1' }, enabled)).toBeNull();
  });
});
