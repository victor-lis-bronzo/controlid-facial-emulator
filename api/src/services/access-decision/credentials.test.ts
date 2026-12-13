import { describe, expect, it } from 'vitest';
import { hashWithSalt } from '../password-hash.js';
import { identify, type CredentialData, type EnabledMethods } from './credentials.js';

const data: CredentialData = {
  users: [
    { id: '1', password: hashWithSalt('open', 's'), salt: 's', panic_password: hashWithSalt('help', 'p'), panic_salt: 'p' },
    { id: '2', password: '2468', salt: '' },
  ],
  cards: [
    { value: '100', user_id: '1' },
    { value: '200', user_id: '2', credential_type: '2' },
    { value: '300', user_id: '99' },
  ],
  qrcodes: [{ value: 'QR-1', user_id: '1' }],
  pins: [
    { value: '1111', user_id: '1', pin_type: '0' },
    { value: '9999', user_id: '2', pin_type: '1' },
  ],
};
const all: EnabledMethods = { card: true, qrcode: true, face: true, pinMode: false };
const pins: EnabledMethods = { ...all, pinMode: true };

describe('identify', () => {
  it('resolves a card, and flags a panic presentation', () => {
    expect(identify(data, { type: 'card', value: '100', panic: false }, all)).toMatchObject({ userId: 1, duress: false });
    expect(identify(data, { type: 'card', value: '100', panic: true }, all)).toMatchObject({ duress: true, panic: 'card' });
    expect(identify(data, { type: 'card', value: '101', panic: false }, all)).toBeNull();
  });

  it('does not identify a card whose user is gone', () => {
    expect(identify(data, { type: 'card', value: '300', panic: false }, all)).toBeNull();
  });

  it('resolves a QR code from qrcodes or from a card of credential_type 2', () => {
    expect(identify(data, { type: 'qrcode', value: 'QR-1' }, all)?.userId).toBe(1);
    expect(identify(data, { type: 'qrcode', value: '200' }, all)?.userId).toBe(2);
    expect(identify(data, { type: 'qrcode', value: '100' }, all)).toBeNull();
  });

  it('resolves a PIN only in PIN mode, with duress for a panic PIN', () => {
    expect(identify(data, { type: 'pin', value: '1111' }, all)).toBeNull();
    expect(identify(data, { type: 'pin', value: '1111' }, pins)).toMatchObject({ userId: 1, duress: false });
    expect(identify(data, { type: 'pin', value: '9999' }, pins)).toMatchObject({ userId: 2, duress: true, panic: 'pin' });
  });

  it('checks user id + password, hashed or plain, including the panic password', () => {
    const attempt = (userId: number, password: string): ReturnType<typeof identify> =>
      identify(data, { type: 'user_password', userId, password }, all);
    expect(attempt(1, 'open')).toMatchObject({ userId: 1, duress: false });
    expect(attempt(1, 'help')).toMatchObject({ duress: true, panic: 'password' });
    expect(attempt(2, '2468')?.userId).toBe(2);
    expect(attempt(1, 'nope')).toBeNull();
    expect(identify(data, { type: 'user_password', userId: 1, password: 'open' }, pins)).toBeNull();
  });

  it('carries the confidence of a recognized face', () => {
    expect(identify(data, { type: 'face', userId: 1, confidence: 1800 }, all)?.confidence).toBe(1800);
    expect(identify(data, { type: 'face', userId: null, confidence: 0 }, all)).toBeNull();
  });
});
