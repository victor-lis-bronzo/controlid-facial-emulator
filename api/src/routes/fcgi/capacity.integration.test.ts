/**
 * Face capacity tiers: upgrade_*_face_templates / set_pro_operation_mode_and_reboot (#172).
 */
import { describe, it, expect, afterEach } from 'vitest';
import { DeviceHarness } from '../device-test-harness.js';
import { syntheticPng } from '../../services/image-utils.js';

const IDFACE = { deviceModel: 'idface', firmwareVersion: '6.24.0', firmwareLine: 'V6' } as const;
const MAX_V7 = { deviceModel: 'idface-max', firmwareVersion: '7.14.0', firmwareLine: 'V7' } as const;
const MAX_V8 = { deviceModel: 'idface-max', firmwareVersion: '8.7.0', firmwareLine: 'V8' } as const;

const open: DeviceHarness[] = [];
async function boot(resolved: ConstructorParameters<typeof DeviceHarness>[0]): Promise<DeviceHarness> {
  const h = await new DeviceHarness(resolved).boot();
  open.push(h);
  return h;
}
afterEach(async () => {
  await Promise.all(open.splice(0).map((h) => h.close()));
});

/** A reboot ends every session: log in again. */
async function relogin(h: DeviceHarness): Promise<void> {
  const res = await h.app.app.inject({
    method: 'POST',
    url: '/login.fcgi',
    payload: { login: 'admin', password: 'admin' },
  });
  h.token = (res.json() as { session: string }).session;
}

const bio = async (h: DeviceHarness): Promise<Record<string, number>> =>
  ((await h.post('/system_information.fcgi')).body as { biometrics: Record<string, number> }).biometrics;

describe('face capacity tiers', () => {
  it('starts on the Lite tier of each model', async () => {
    expect(await bio(await boot(IDFACE))).toEqual({ max_num_records: 3000, max_possible_num_records: 30000 });
    expect(await bio(await boot(MAX_V7))).toEqual({ max_num_records: 10000, max_possible_num_records: 100000 });
  });

  it('iDFace: 15k needs the 10k licence first; upgrades reboot (sessions end)', async () => {
    const h = await boot(IDFACE);
    const r = await h.post('/upgrade_fifteen_thousand_face_templates.fcgi', { password: 'x' });
    expect(r.status).toBe(400);
    expect((await h.post('/upgrade_ten_thousand_face_templates.fcgi', { password: 'x' })).status).toBe(200);
    // the reboot ended the session
    expect((await h.post('/system_information.fcgi')).status).toBe(401);
    await relogin(h);
    expect((await bio(h)).max_num_records).toBe(10000);
    expect((await h.post('/upgrade_fifteen_thousand_face_templates.fcgi', { password: 'x' })).status).toBe(200);
    await relogin(h);
    expect((await bio(h)).max_num_records).toBe(15000);
    expect(
      (await h.post('/set_pro_operation_mode_and_reboot.fcgi', { pro_operation_mode: '10k' })).status,
    ).toBe(200);
  });

  it('requires the licence password and a tier the model offers', async () => {
    const h = await boot(MAX_V7);
    expect((await h.post('/upgrade_twenty_thousand_face_templates.fcgi', {})).status).toBe(400);
    expect((await h.post('/upgrade_thirty_thousand_face_templates.fcgi', { password: 'x' })).status).toBe(400);
    const v8 = await boot(MAX_V8);
    // 20k exists on V7 only
    expect((await v8.post('/upgrade_twenty_thousand_face_templates.fcgi', { password: 'x' })).status).toBe(400);
    expect((await v8.post('/upgrade_fifty_thousand_face_templates.fcgi', { password: 'x' })).status).toBe(200);
  });

  it('switching to a tier that is not licensed is rejected', async () => {
    const h = await boot(MAX_V7);
    expect(
      (await h.post('/set_pro_operation_mode_and_reboot.fcgi', { pro_operation_mode: '50k' })).status,
    ).toBe(400);
    expect(
      (await h.post('/set_pro_operation_mode_and_reboot.fcgi', { pro_operation_mode: 'bogus' })).status,
    ).toBe(400);
  });

  it('a factory reset returns to the Lite mode unless keep_all_config; the licences survive', async () => {
    const h = await boot(MAX_V7);
    expect((await h.post('/upgrade_fifty_thousand_face_templates.fcgi', { password: 'x' })).status).toBe(200);
    await relogin(h);
    expect((await bio(h)).max_num_records).toBe(50000);

    // keep_all_config keeps the mode.
    await h.post('/reset_to_factory_default.fcgi', { keep_all_config: true });
    await relogin(h);
    expect((await bio(h)).max_num_records).toBe(50000);

    // A full reset returns to Lite...
    await h.post('/reset_to_factory_default.fcgi', {});
    await relogin(h);
    expect((await bio(h)).max_num_records).toBe(10000);
    // ...but the licence is kept: the tier can be switched back without a new password.
    expect(
      (await h.post('/set_pro_operation_mode_and_reboot.fcgi', { pro_operation_mode: '50k' })).status,
    ).toBe(200);
    await relogin(h);
    expect((await bio(h)).max_num_records).toBe(50000);
  });

  it('refuses a new face past the limit but still replaces an existing one', async () => {
    const h = await boot(IDFACE);
    h.app.container.capacity.maxFaces = (): number => 1;
    const a = await h.createUser();
    const b = await h.createUser();
    const png = (seed: number): Buffer => syntheticPng(200, 200, seed);
    const set = async (id: number, seed: number): Promise<{ success: boolean }> =>
      (await h.binary(`/user_set_image.fcgi?user_id=${String(id)}&timestamp=1&match=0`, png(seed))).body as { success: boolean };
    expect((await set(a, 1)).success).toBe(true);
    expect((await set(b, 2)).success).toBe(false);
    expect((await set(a, 3)).success).toBe(true);
  });
});
