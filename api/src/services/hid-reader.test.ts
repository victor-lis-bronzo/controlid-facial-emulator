import { describe, it, expect } from 'vitest';
import { HidError, HidReader, MAX_HID_ENTRIES } from './hid-reader.js';

const KEK = '11'.repeat(32);

describe('HidReader key hierarchy', () => {
  it('reports "Key not found" before any injection', () => {
    expect(() => new HidReader().keyInfo('03F000')).toThrow('Key not found');
  });

  it('injects the default KEK with a key_id and reports it', () => {
    const r = new HidReader();
    r.injectDefaultKek({ key: KEK, kek: '65'.repeat(32), key_id: '4445464B45593031' });
    expect(r.keyInfo('03F000')).toEqual({ key_type: 'KEK', key_id: '4445464B45593031' });
  });

  it('rejects a key_id that is not 8 bytes', () => {
    expect(() => new HidReader().injectDefaultKek({ key: KEK, key_id: 'AABB' })).toThrow(HidError);
  });

  it('needs the default KEK before a custom KEK or media key', () => {
    const r = new HidReader();
    expect(() =>
      r.injectKey('KEK', { target_ref: '03F001', kek_ref: '03F000', key: KEK }),
    ).toThrow('Key injection failed');
  });

  it('chains KEK -> custom KEK -> media key; only the default KEK keeps a key_id', () => {
    const r = new HidReader();
    r.injectDefaultKek({ key: KEK, key_id: '4445464B45593031' });
    r.injectKey('KEK', { target_ref: '03F001', kek_ref: '03F000', key: '33'.repeat(32) });
    r.injectKey('MEDIA', { target_ref: '030101', kek_ref: '03F001', key: 'FFFFFFFFFFFF' });
    expect(r.keyInfo('03F001')).toEqual({ key_type: 'KEK', key_id: '' });
    expect(r.keyInfo('030101')).toEqual({ key_type: 'MEDIA', key_id: '' });
  });

  it('checks a plain-mode kek against the one it saw injected in plain mode', () => {
    const r = new HidReader();
    r.injectDefaultKek({ key: KEK, kek: 'AA'.repeat(32) });
    expect(() =>
      r.injectKey('MEDIA', { target_ref: '030101', kek_ref: '03F000', key: 'FFFFFFFFFFFF', kek: 'BB'.repeat(32) }),
    ).toThrow('Key injection failed');
    r.injectKey('MEDIA', { target_ref: '030101', kek_ref: '03F000', key: 'FFFFFFFFFFFF', kek: KEK });
  });

  it('rejects non-hex keys', () => {
    expect(() => new HidReader().injectDefaultKek({ key: 'zz' })).toThrow(HidError);
  });
});

describe('HidReader OIDs', () => {
  it('infers the read type from the byte count', () => {
    const r = new HidReader();
    r.setOid('1.1.1.2.3.5', true);
    r.setOid('1.1.1.2.3.6', 300);
    r.setOid('1.1.1.2.3.1', 'A261300161318244');
    expect(r.getOid('1.1.1.2.3.5')).toBe(true);
    expect(r.getOid('1.1.1.2.3.6')).toBe(300);
    expect(r.getOid('1.1.1.2.3.1')).toBe('A261300161318244');
  });

  it('rejects values of any other JSON type and malformed OIDs', () => {
    const r = new HidReader();
    expect(() => r.setOid('1.1.1.2.3.5', null)).toThrow(
      'Invalid value: must be a bool, an int or a hex string',
    );
    expect(() => r.setOid('1.2.3', true)).toThrow(HidError);
    expect(() => r.getOid('1.1.1.2.3.9')).toThrow(HidError);
  });
});

describe('HidReader reset', () => {
  it('runs once then reports done, wiping keys and OIDs', () => {
    const r = new HidReader();
    r.injectDefaultKek({ key: KEK });
    r.setOid('1.1.1.2.3.5', true);
    expect(r.resetConfig(true)).toEqual({ resetting: true, status: 'running' });
    expect(() => r.resetConfig(true)).toThrow('HID reader config reset already in progress');
    expect(r.resetConfig(false)).toEqual({ resetting: false, status: 'done' });
    expect(() => r.keyInfo('03F000')).toThrow('Key not found');
    expect(() => r.getOid('1.1.1.2.3.5')).toThrow(HidError);
  });
});

describe('HidReader last card', () => {
  it('is empty until a card is presented', () => {
    const r = new HidReader();
    expect(r.lastHidCard()).toEqual({ csn: '', pac: '', type: '', bits: 0, custom: '' });
    r.presentHidCard({ csn: 'A1B2C3D4', bits: 26 });
    expect(r.lastHidCard().csn).toBe('A1B2C3D4');
  });
});

describe('HidReader capacity', () => {
  it('stops accepting new key slots and OIDs past the cap, but still rewrites existing ones', () => {
    const r = new HidReader();
    r.injectDefaultKek({ key: KEK });
    for (let i = 0; i < MAX_HID_ENTRIES - 1; i += 1) {
      r.injectKey('MEDIA', { target_ref: (0x100000 + i).toString(16), kek_ref: '03F000', key: 'FFFFFFFFFFFF' });
    }
    expect(() => r.injectKey('MEDIA', { target_ref: 'ABCDEF', kek_ref: '03F000', key: 'FF' })).toThrow('Key injection failed');
    r.injectKey('MEDIA', { target_ref: '100000', kek_ref: '03F000', key: 'AA' });

    for (let i = 0; i < MAX_HID_ENTRIES; i += 1) {
      r.setOid(`1.1.1.2.3.${String(i)}`, true);
    }
    expect(() => r.setOid('1.1.1.2.9.9', true)).toThrow('Parameter storage is full');
    r.setOid('1.1.1.2.3.0', false);
  });
});
