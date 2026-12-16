/**
 * `EMULATOR_DEVICE_MODEL` / `EMULATOR_DEVICE_SERIAL` / `EMULATOR_FIRMWARE_VERSION`
 * resolution (issue #114) and the model-scoped configuration seeding.
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootstrap, resolveConfig } from './bootstrap.js';
import { ConfigService } from '../services/config-service.js';
import { DeviceStateRepository } from '../repositories/device-state-repository.js';

describe('EMULATOR_DEVICE_MODEL / serial / firmware', () => {
  it('defaults to idface with a model-derived serial and firmware', () => {
    const resolved = resolveConfig({ EMULATOR_DEVICE_ID: '478435' });
    expect(resolved.deviceModel).toBe('idface');
    expect(resolved.deviceSerial).toBe('0M010000478435');
    expect(resolved.firmwareVersion).toBe('6.24.0');
  });

  it('accepts idface-max (case/underscore tolerant) and explicit serial/firmware', () => {
    const resolved = resolveConfig({
      EMULATOR_DEVICE_MODEL: 'iDFace_Max',
      EMULATOR_DEVICE_SERIAL: 'ABC123',
      EMULATOR_FIRMWARE_VERSION: '7.1.2',
    });
    expect(resolved.deviceModel).toBe('idface-max');
    expect(resolved.deviceSerial).toBe('ABC123');
    expect(resolved.firmwareVersion).toBe('7.1.2');
  });

  it('rejects an unknown model or a malformed firmware version', () => {
    expect(() => resolveConfig({ EMULATOR_DEVICE_MODEL: 'idflex' })).toThrow(
      /EMULATOR_DEVICE_MODEL/,
    );
    expect(() => resolveConfig({ EMULATOR_FIRMWARE_VERSION: 'v7' })).toThrow(
      /EMULATOR_FIRMWARE_VERSION/,
    );
  });

  it('scopes the seeded configuration to the selected model', async () => {
    const { db } = await bootstrap(
      { EMULATOR_DEVICE_MODEL: 'idface-max' },
      { onWarning: () => {} },
    );
    try {
      const config = new ConfigService(db, { deviceModel: 'idface-max' });
      expect(await config.get('general', ['energy_mode'])).toEqual({ energy_mode: 0 });
    } finally {
      db.$client.close();
    }
  });
});

describe('persisted device id (issue #145)', () => {
  const start = async (env: Record<string, string>) => {
    const { resolved, db } = await bootstrap(env, { onWarning: () => {} });
    db.$client.close();
    return resolved;
  };

  it('keeps the generated id across restarts in persistent mode', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'emu-id-'));
    try {
      const env = { EMULATOR_STATE_MODE: 'persistent', EMULATOR_DB_PATH: join(dir, 'e.sqlite') };
      const first = await start(env);
      const second = await start(env);
      expect(second.deviceId).toBe(first.deviceId);
      expect(second.deviceSerial).toBe(first.deviceSerial);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('lets EMULATOR_DEVICE_ID win and does not store it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'emu-id-'));
    try {
      const base = { EMULATOR_STATE_MODE: 'persistent', EMULATOR_DB_PATH: join(dir, 'e.sqlite') };
      const stored = await start(base);
      const fixed = await start({ ...base, EMULATOR_DEVICE_ID: '4242' });
      expect(fixed.deviceId).toBe(4242);
      expect((await start(base)).deviceId).toBe(stored.deviceId);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('draws a new id per start in ephemeral mode', async () => {
    const ids = new Set<number>();
    for (let i = 0; i < 5; i += 1) {
      ids.add((await start({ EMULATOR_STATE_MODE: 'ephemeral' })).deviceId);
    }
    expect(ids.size).toBeGreaterThan(1);
  });

  it('reads EMULATOR_PUSH_STRICT_PERIOD (issue #146)', () => {
    expect(resolveConfig({ EMULATOR_PUSH_STRICT_PERIOD: '1' }).pushStrictPeriod).toBe(true);
    expect(resolveConfig({}).pushStrictPeriod).toBe(false);
  });
});

describe('EMULATOR_SESSIONS_FOLLOW_DEVICE_CLOCK (#208)', () => {
  it('is off by default and on with 1', () => {
    expect(resolveConfig({}).sessionsFollowDeviceClock).toBe(false);
    expect(resolveConfig({ EMULATOR_SESSIONS_FOLLOW_DEVICE_CLOCK: '1' }).sessionsFollowDeviceClock).toBe(true);
  });
});

describe('EMULATOR_AFD_EMPLOYER_* (#206)', () => {
  it('is absent by default', () => {
    expect(resolveConfig({}).afdEmployer).toBeUndefined();
  });

  it('reads and normalizes the employer data', () => {
    expect(
      resolveConfig({
        EMULATOR_AFD_EMPLOYER_ID: '12.345.678/0001-95',
        EMULATOR_AFD_EMPLOYER_CEI: '123',
        EMULATOR_AFD_EMPLOYER_NAME: ' ACME LTDA ',
      }).afdEmployer,
    ).toEqual({ document: '12345678000195', cei: '123', name: 'ACME LTDA' });
  });

  it('refuses an invalid id, CEI or name', () => {
    expect(() => resolveConfig({ EMULATOR_AFD_EMPLOYER_ID: '123' })).toThrow(/EMULATOR_AFD_EMPLOYER_ID/);
    expect(() => resolveConfig({ EMULATOR_AFD_EMPLOYER_CEI: 'abc' })).toThrow(/EMULATOR_AFD_EMPLOYER_CEI/);
    expect(() => resolveConfig({ EMULATOR_AFD_EMPLOYER_NAME: 'x'.repeat(151) })).toThrow(/EMULATOR_AFD_EMPLOYER_NAME/);
  });

  it('folds accents in the employer name and refuses control characters', () => {
    expect(resolveConfig({ EMULATOR_AFD_EMPLOYER_NAME: 'INDÚSTRIA AÇAÍ LTDA' }).afdEmployer?.name).toBe(
      'INDUSTRIA ACAI LTDA',
    );
    expect(() => resolveConfig({ EMULATOR_AFD_EMPLOYER_NAME: 'A\r\nB' })).toThrow(/printable ASCII/);
    expect(() => resolveConfig({ EMULATOR_AFD_EMPLOYER_NAME: '日本' })).toThrow(/printable ASCII/);
  });
});

describe('device identity locks and stored values (#222)', () => {
  it('marks the fields fixed by EMULATOR_DEVICE_ID / EMULATOR_DEVICE_SERIAL', () => {
    expect(resolveConfig({})).toMatchObject({ deviceIdLocked: false, deviceSerialLocked: false });
    expect(resolveConfig({ EMULATOR_DEVICE_ID: '5', EMULATOR_DEVICE_SERIAL: 'X1' })).toMatchObject({
      deviceIdLocked: true,
      deviceSerialLocked: true,
    });
  });

  it('adopts a stored hand-typed serial in persistent mode, not when the env fixes it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'emu-id-'));
    try {
      const env = { EMULATOR_STATE_MODE: 'persistent', EMULATOR_DB_PATH: join(dir, 'e.sqlite') };
      const first = await bootstrap(env, { onWarning: () => {} });
      const state = new DeviceStateRepository(first.db);
      state.set('device_serial', 'HAND77');
      state.set('device_serial_custom', '1');
      first.db.$client.close();

      const second = await bootstrap(env, { onWarning: () => {} });
      expect(second.resolved).toMatchObject({ deviceSerial: 'HAND77', deviceSerialCustom: true });
      second.db.$client.close();

      const fixed = await bootstrap({ ...env, EMULATOR_DEVICE_SERIAL: 'ENV1' }, { onWarning: () => {} });
      expect(fixed.resolved.deviceSerial).toBe('ENV1');
      fixed.db.$client.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
