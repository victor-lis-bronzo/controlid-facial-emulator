/**
 * `EMULATOR_DEVICE_MODEL` / `EMULATOR_DEVICE_SERIAL` / `EMULATOR_FIRMWARE_VERSION`
 * resolution (issue #114) and the model-scoped configuration seeding.
 */
import { describe, it, expect } from 'vitest';
import { bootstrap, resolveConfig } from './bootstrap.js';
import { ConfigService } from '../services/config-service.js';

describe('EMULATOR_DEVICE_MODEL / serial / firmware', () => {
  it('defaults to idface with a model-derived serial and firmware', () => {
    const resolved = resolveConfig({ EMULATOR_DEVICE_ID: '478435' });
    expect(resolved.deviceModel).toBe('idface');
    expect(resolved.deviceSerial).toBe('IDFC0000478435');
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
