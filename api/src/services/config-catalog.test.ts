/**
 * Catalog-level tests (issue #113): the parameter table is internally
 * consistent, every in-scope key resolves to its documented default through
 * ConfigService, and device-model scoping works.
 */
import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { createDb } from '../db/connection.js';
import { ConfigService, ValidationError } from './config-service.js';
import { normalizeParam } from './param-validation.js';
import {
  CONFIG_CATALOG,
  DEFAULT_LINE,
  appliesTo,
  DEVICE_MODELS,
  catalogFor,
  defaultsFor,
  DEFAULT_MONITOR_CONFIG,
  type ParamSpec,
} from '../shared/index.js';

const fresh = (deviceModel: 'idface' | 'idface-max' = 'idface-max'): ConfigService =>
  new ConfigService(createDb({ mode: 'ephemeral' }), { deviceModel });

describe('config catalog table', () => {
  it('has unique module.key rows', () => {
    const ids = CONFIG_CATALOG.map((s) => `${s.module}.${s.key}`);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('every row default is itself valid for its own row', () => {
    for (const spec of CONFIG_CATALOG) {
      const result = normalizeParam(spec, spec.default);
      expect(result.ok, `${spec.module}.${spec.key} default ${String(spec.default)}`).toBe(true);
    }
  });

  it('includes the osdp and sec_box modules the docs attribute to iDFace, without catra_* keys', () => {
    const modules = new Set(CONFIG_CATALOG.map((s) => s.module));
    expect(modules.has('osdp')).toBe(true);
    expect(modules.has('sec_box')).toBe(true);
    const keys = CONFIG_CATALOG.map((s) => `${s.module}.${s.key}`);
    expect(keys.filter((k) => k.startsWith('sec_box.catra_'))).toEqual([]);
  });

  it('accepts the documented example light_threshold_led_activation "40" and show_logo 0-8', async () => {
    const svc = fresh();
    await svc.set({ face_module: { light_threshold_led_activation: '40' } });
    expect(await svc.get('face_module', ['light_threshold_led_activation'])).toEqual({
      light_threshold_led_activation: 40,
    });
    await svc.set({ general: { show_logo: '5' } });
    await expect(svc.set({ general: { show_logo: 9 } })).rejects.toThrow(/general\.show_logo/);
  });

  it('excludes out-of-scope modules (catra, UHF, catra relays, fingerprint)', () => {
    const modules = new Set(CONFIG_CATALOG.map((s) => s.module));
    for (const out of ['catra', 'uhf', 'gpio', 'bio_id', 'opening_times']) {
      expect(modules.has(out), out).toBe(false);
    }
    const keys = CONFIG_CATALOG.map((s) => `${s.module}.${s.key}`);
    expect(keys).not.toContain('general.catra_timeout');
    expect(keys.some((k) => k.startsWith('card_reader'))).toBe(false);
  });

  it('covers the modules named in the issue', () => {
    const modules = new Set(CONFIG_CATALOG.map((s) => s.module));
    for (const m of [
      'general',
      'alarm',
      'face_id',
      'push_server',
      'online_client',
      'buzzer',
      'led_white',
      'monitor',
      'identifier',
      'ntp',
      'onvif',
      'video_stream',
    ]) {
      expect(modules.has(m), m).toBe(true);
    }
  });

  it('monitor rows match the legacy DEFAULT_MONITOR_CONFIG', () => {
    expect(defaultsFor('idface').monitor).toEqual(DEFAULT_MONITOR_CONFIG);
  });

  it('documents the provenance of every default', () => {
    const docDefaults = CONFIG_CATALOG.filter((s) => s.defaultSource === 'doc');
    // A sample of defaults the docs state explicitly.
    const byId = new Map(CONFIG_CATALOG.map((s) => [`${s.module}.${s.key}`, s]));
    for (const [id, value] of [
      ['general.auto_reboot_days', '1111111'],
      ['general.keep_user_image', 1],
      ['general.bell_relay', 2],
      ['general.hide_password_only', 1],
      ['face_id.max_identified_duration', 30000],
      ['face_id.mask_detection_enabled', 0],
      ['onvif.rtsp_port', 554],
      ['onvif.onvif_port', 8000],
      ['onvif.rtsp_codec', 'mjpeg'],
      ['buzzer.audio_message_volume_gain', 1],
      ['video_stream.onvif_discoverable', 1],
      ['rs485.receive_timeout', 2000],
      ['mifare.authentication_key', '////////'],
      ['identifier.antipassback_mode', 'timed'],
      ['identifier.kiosk_max_attempts', 3],
      ['identifier.kiosk_block_interval', 60],
      ['alarm.door_sensor_delay', 5],
      ['rfid.ask_user_code_size', 16],
      ['camera_overlay.zoom', 1.5],
    ] as const) {
      const spec = byId.get(id);
      expect(spec, id).toBeDefined();
      expect(spec?.default, id).toBe(value);
      expect(spec?.defaultSource, id).toBe('doc');
    }
    expect(docDefaults.length).toBeGreaterThan(20);
  });
});

describe('ConfigService over the catalog', () => {
  it('every in-scope module/key resolves to its documented default', async () => {
    for (const model of DEVICE_MODELS) {
      const svc = fresh(model);
      for (const [module, keys] of catalogFor(model, DEFAULT_LINE[model])) {
        const read = await svc.get(module);
        for (const [key, spec] of keys) {
          expect(read[key], `${model} ${module}.${key}`).toStrictEqual(spec.default);
        }
        expect(Object.keys(read).sort()).toEqual([...keys.keys()].sort());
      }
    }
  });

  it('scopes parameters by device model', async () => {
    const plain = fresh('idface');
    const max = fresh('idface-max');

    await max.set({ general: { energy_mode: 1, gpio_ext1_mode: '7' } });
    expect(await max.get('general', ['energy_mode', 'gpio_ext1_mode'])).toEqual({
      energy_mode: 1,
      gpio_ext1_mode: 7,
    });

    await expect(plain.set({ general: { energy_mode: 1 } })).rejects.toThrow(/general\.energy_mode/);
    // Not available on the plain iDFace: omitted from reads, rejected on writes.
    expect(await plain.get('general', ['energy_mode', 'beep_enabled'])).toEqual({
      beep_enabled: 1,
    });
  });

  it('rejects an unknown module and an unknown key, naming them, leaving the store unchanged', async () => {
    const svc = fresh();
    const before = await svc.get('general');
    await expect(svc.set({ nope: { a: 1 } })).rejects.toThrow(/nope/);
    await expect(svc.set({ general: { beep_enabled: 0, not_a_key: 1 } })).rejects.toThrow(
      /general\.not_a_key/,
    );
    expect(await svc.get('general')).toEqual(before);
    await expect(svc.get('nope')).rejects.toBeInstanceOf(ValidationError);
  });

  it('rejects invalid values naming the key (enum, range, pattern, date, timezone)', async () => {
    const svc = fresh();
    const bad: [string, string, unknown][] = [
      ['general', 'beep_enabled', 2],
      ['general', 'beep_enabled', 'yes'],
      ['general', 'auto_reboot_hour', 24],
      ['general', 'auto_reboot_days', '11111'],
      ['general', 'language', 'fr_FR'],
      ['general', 'relay1_timeout', -5],
      ['general', 'daylight_savings_time_start', '31022026'],
      ['general', 'daylight_savings_time_start_time', '2460'],
      ['face_id', 'mask_detection_enabled', 3],
      ['camera_overlay', 'zoom', 4],
      ['led_white', 'brightness', 101],
      ['buzzer', 'audio_message_authorized', 'loud'],
      ['ntp', 'timezone', 'UTC+13'],
      ['ntp', 'timezone', 'GMT-3'],
      ['video_stream', 'max_bitrate', 100],
      ['push_server', 'push_remote_address', 'no-port'],
      ['online_client', 'request_timeout', 6000],
      ['onvif', 'rtsp_codec', 'vp9'],
      ['guiFaceID', 'kiosk_text_color', 'red'],
    ];
    for (const [module, key, value] of bad) {
      await expect(
        svc.set({ [module]: { [key]: value } }),
        `${module}.${key}=${String(value)}`,
      ).rejects.toThrow(new RegExp(`${module}\\.${key}`));
    }
  });

  it('accepts documented example values, normalizing numeric strings', async () => {
    const svc = fresh();
    await svc.set({
      general: {
        beep_enabled: '1',
        auto_reboot_days: '0111110',
        daylight_savings_time_start: '18102026',
        daylight_savings_time_end: '21022027',
        daylight_savings_time_start_time: '0000',
        relay1_timeout: '3000',
      },
      face_id: { mask_detection_enabled: '2', min_detect_bounds_width: '0.29' },
      camera_overlay: { zoom: '1.5', vertical_crop: '-0.06' },
      ntp: { enabled: '1', timezone: 'UTC+3' },
      push_server: { push_remote_address: '192.168.120.94:80' },
    });
    expect(await svc.get('general', ['beep_enabled', 'relay1_timeout', 'auto_reboot_days'])).toEqual({
      beep_enabled: 1,
      relay1_timeout: 3000,
      auto_reboot_days: '0111110',
    });
    expect(await svc.get('camera_overlay')).toEqual({ zoom: 1.5, vertical_crop: -0.06 });
    expect(await svc.get('ntp')).toEqual({ enabled: 1, timezone: 'UTC+3' });
  });

  it('read-only keys (oem_approved_fw) are readable but refused by set', async () => {
    const svc = fresh();
    expect(await svc.get('general', ['oem_approved_fw'])).toEqual({ oem_approved_fw: '' });
    await expect(svc.set({ general: { oem_approved_fw: '7.14.0' } })).rejects.toThrow(
      /set_oem_approved_fw/,
    );
    await svc.writeInternal({ general: { oem_approved_fw: '7.14.0' } });
    expect(await svc.get('general', ['oem_approved_fw'])).toEqual({ oem_approved_fw: '7.14.0' });
  });

  it('resetToDefaults restores every module', async () => {
    const svc = fresh();
    await svc.set({ general: { beep_enabled: 0 }, monitor: { hostname: 'x', port: '1' } });
    await svc.resetToDefaults();
    expect(await svc.get('general', ['beep_enabled'])).toEqual({ beep_enabled: 1 });
    expect((await svc.get('monitor')).hostname).toBe('');
  });
});

// --- property tests over the whole table -------------------------------------

/** A valid value for a row, or `undefined` when only its default is known-valid. */
function arbValid(spec: ParamSpec): fc.Arbitrary<string | number> {
  if (spec.oneOf !== undefined) {
    return fc.constantFrom(...spec.oneOf);
  }
  if (spec.pattern !== undefined || spec.check !== undefined) {
    return fc.constant(spec.default);
  }
  if (spec.type === 'string') {
    return fc.string({ maxLength: Math.min(spec.maxLength ?? 64, 64) });
  }
  if (spec.type === 'int') {
    return fc.integer({ min: spec.min ?? -1000, max: spec.max ?? 100000 });
  }
  return fc
    .integer({ min: Math.ceil((spec.min ?? -100) * 1000), max: Math.floor((spec.max ?? 100) * 1000) })
    .map((n) => n / 1000);
}

const inScope = CONFIG_CATALOG.filter(
  (s) => s.readOnly === undefined && appliesTo(s, 'idface-max', 'V7'),
);

describe('catalog property tests', () => {
  it('any valid value for any row round-trips through set/get', async () => {
    const arbRow = fc.constantFrom(...inScope).chain((spec) =>
      arbValid(spec).map((value) => ({ spec, value })),
    );
    await fc.assert(
      fc.asyncProperty(arbRow, async ({ spec, value }) => {
        const svc = fresh();
        await svc.set({ [spec.module]: { [spec.key]: value } });
        const read = await svc.get(spec.module, [spec.key]);
        const expected = spec.type === 'string' ? String(value) : Number(value);
        expect(read).toStrictEqual({ [spec.key]: expected });
      }),
      { numRuns: 200 },
    );
  });

  it('an invalid entry anywhere in a patch rejects it all, naming the key, store unchanged', async () => {
    const arbBad = fc.constantFrom(...inScope).chain((spec) =>
      fc.constantFrom<unknown>({}, [], null, true, { a: 1 }).map((value) => ({ spec, value })),
    );
    await fc.assert(
      fc.asyncProperty(arbBad, async ({ spec, value }) => {
        const svc = fresh();
        await svc.set({ general: { beep_enabled: 0 } });
        const before = await svc.get(spec.module);
        // A valid entry rides along with the invalid one.
        const patch = {
          general: { beep_enabled: 1 },
          [spec.module]: { [spec.key]: value },
        };
        let thrown: unknown;
        try {
          await svc.set(patch);
        } catch (error) {
          thrown = error;
        }
        expect(thrown).toBeInstanceOf(ValidationError);
        expect((thrown as ValidationError).message).toContain(`${spec.module}.${spec.key}`);
        expect(await svc.get(spec.module)).toStrictEqual(before);
        expect(await svc.get('general', ['beep_enabled'])).toEqual({ beep_enabled: 0 });
      }),
      { numRuns: 150 },
    );
  });
});
