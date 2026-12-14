/**
 * Photo batch endpoints and face / fingerprint template operations (#123, #124).
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { DeviceHarness } from '../device-test-harness.js';
import { syntheticPng } from '../../services/image-utils.js';

let h: DeviceHarness;

beforeEach(async () => {
  h = await new DeviceHarness().boot();
});
afterEach(async () => {
  await h.close();
});

const photo = (seed: number, size = 200): Buffer => syntheticPng(size, size, seed);
const b64 = (bytes: Buffer): string => bytes.toString('base64');

/** Only the signature and IHDR: enough for the header-based size checks (big images stay cheap). */
function pngHeader(width: number, height: number): Buffer {
  const header = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header);
  header.writeUInt32BE(13, 8);
  header.write('IHDR', 12, 'ascii');
  header.writeUInt32BE(width, 16);
  header.writeUInt32BE(height, 20);
  return header;
}

describe('user_set_image (documented octet-stream form)', () => {
  it('registers the photo, answers with the scores and stamps image_timestamp', async () => {
    const id = await h.createUser();
    const res = await h.call('POST', `/user_set_image.fcgi?user_id=${id}&timestamp=1624997578&match=0`, undefined, {
      contentType: 'application/octet-stream',
      raw: photo(1),
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ user_id: id, success: true });
    expect(Object.keys(res.body.scores)).toEqual([
      'bounds_width',
      'horizontal_center_offset',
      'vertical_center_offset',
      'center_pose_quality',
      'sharpness_quality',
    ]);
    expect(res.body.scores.bounds_width).toBeGreaterThanOrEqual(60);
    expect(res.body.errors).toBeUndefined();
    expect(res.body.face_template).toBeUndefined(); // enroller.return_face_template is 0

    const user = (await h.post('/load_objects.fcgi', { object: 'users', where: { users: { id } } })).body.users[0];
    expect(user.image_timestamp).toBe(1624997578);
    const got = await h.get(`/user_get_image.fcgi?user_id=${id}&get_timestamp=0`);
    expect(got.rawBytes.equals(photo(1))).toBe(true);
  });

  it('returns the face template when enroller.return_face_template is 1', async () => {
    const id = await h.createUser();
    await h.post('/set_configuration.fcgi', { enroller: { return_face_template: 1 } });
    const res = await h.call('POST', `/user_set_image.fcgi?user_id=${id}&timestamp=1`, undefined, {
      contentType: 'application/octet-stream',
      raw: photo(1),
    });
    expect(Buffer.from(res.body.face_template, 'base64')).toHaveLength(1024);
  });

  it('reports documented errors: unknown user, not an image, bad size, duplicate face', async () => {
    const a = await h.createUser('A');
    const b = await h.createUser('B');
    const set = (id: number, bytes: Buffer, extra = ''): ReturnType<DeviceHarness['call']> =>
      h.call('POST', `/user_set_image.fcgi?user_id=${id}&timestamp=1${extra}`, undefined, {
        contentType: 'application/octet-stream',
        raw: bytes,
      });

    expect((await set(999, photo(1))).body).toEqual({
      user_id: 999,
      success: false,
      errors: [{ code: 1, message: 'User does not exist' }],
    });
    expect((await set(a, Buffer.from('not an image'))).body.errors).toEqual([
      { code: 1, message: 'Image file not recognized. Image should be either JPG or PNG.' },
    ]);
    expect((await set(a, syntheticPng(100, 100))).body.errors[0]).toMatchObject({ code: 1 });
    expect((await set(a, Buffer.alloc(2 * 1024 * 1024, 1))).body.errors[0].code).toBe(1);

    expect((await set(a, photo(5))).body.success).toBe(true);
    const dup = await set(b, photo(5), '&match=1');
    expect(dup.body).toMatchObject({ user_id: b, success: false, errors: [{ code: 3, message: 'Face exists' }] });
    expect(dup.body.info).toEqual({ match_user_id: a, match_score: 1000, match_similarity: 5000 });
    expect((await set(b, photo(5), '&match=0')).body.success).toBe(true); // match=0 skips the check
  });

  it('requires user_id and timestamp, and a binary body', async () => {
    const id = await h.createUser();
    const octet = { contentType: 'application/octet-stream', raw: photo(1) };
    expect((await h.call('POST', `/user_set_image.fcgi?timestamp=1`, undefined, octet)).status).toBe(400);
    expect((await h.call('POST', `/user_set_image.fcgi?user_id=${id}`, undefined, octet)).status).toBe(400);
    expect((await h.call('POST', `/user_set_image.fcgi?user_id=${id}&timestamp=1`, {})).status).toBe(400);
  });

  it('keeps the multipart upload of the admin panel working', async () => {
    const id = await h.createUser();
    const boundary = 'xBOUNDARYx';
    const bytes = photo(2);
    const payload = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.png"\r\nContent-Type: image/png\r\n\r\n`),
      bytes,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const res = await h.call('POST', `/user_set_image.fcgi?user_id=${id}`, undefined, {
      contentType: `multipart/form-data; boundary=${boundary}`,
      raw: payload,
    });
    expect(res.body).toEqual({ success: true });
  });

  it('bypass_quality_score skips the quality errors but not the format ones', async () => {
    const id = await h.createUser();
    await h.panel('POST', '/api/face/force-error', { code: 8 });
    const set = (extra: string, bytes = photo(1)): ReturnType<DeviceHarness['call']> =>
      h.call('POST', `/user_set_image.fcgi?user_id=${id}&timestamp=1${extra}`, undefined, {
        contentType: 'application/octet-stream',
        raw: bytes,
      });
    const failed = await set('');
    expect(failed.body.errors).toEqual([{ code: 8, message: 'Low sharpness' }]);
    expect(failed.body.scores.sharpness_quality).toBe(105);
    expect((await set('&bypass_quality_score=1')).body.success).toBe(true);
    expect((await set('&bypass_quality_score=1', Buffer.from('x'))).body.success).toBe(false);
  });
});

describe('forced analysis errors (control panel)', () => {
  it.each([
    [2, 'Face not detected'],
    [4, 'Face not centered'],
    [5, 'Face too distant'],
    [6, 'Face too close'],
    [7, 'Face pose not centered'],
    [9, 'Face too close to image borders'],
    [11, 'Face image is in grayscale'],
    [12, 'Multiple faces in image'],
  ])('code %i', async (code, message) => {
    await h.panel('POST', '/api/face/force-error', { code });
    const res = await h.binary('/user_test_image.fcgi', photo(1));
    expect(res.body.success).toBe(false);
    expect(res.body.errors).toEqual([{ code, message }]);
    await h.panel('POST', '/api/face/force-error', { code: null });
    expect((await h.binary('/user_test_image.fcgi', photo(1))).body.success).toBe(true);
  });

  it('rejects an unknown code', async () => {
    expect((await h.panel('POST', '/api/face/force-error', { code: 99 })).status).toBe(400);
  });
});

describe('user_test_image', () => {
  it('validates without storing anything', async () => {
    const id = await h.createUser();
    const res = await h.binary('/user_test_image.fcgi', photo(1));
    expect(res.body).toMatchObject({ success: true });
    expect(res.body.scores.sharpness_quality).toBeGreaterThanOrEqual(450);
    expect(res.body.face_template).toBeUndefined();
    expect((await h.get('/user_list_images.fcgi')).body).toEqual({ user_ids: [] });
    expect((await h.get(`/user_get_image.fcgi?user_id=${id}`)).status).toBe(404);
  });

  it('applies the dimension limits: 160x160 up to 1920x1080 pixels', async () => {
    const test = async (w: number, h2: number): Promise<number | undefined> =>
      (await h.binary('/user_test_image.fcgi', pngHeader(w, h2))).body.errors?.[0]?.code;
    expect(await test(160, 160)).toBeUndefined();
    expect(await test(159, 300)).toBe(1);
    expect(await test(300, 159)).toBe(1);
    expect(await test(1920, 1080)).toBeUndefined();
    expect(await test(2000, 1100)).toBe(1);
  });

  it('match defaults to 1 (duplicate check) and match=0 turns it off', async () => {
    const a = await h.createUser();
    await h.call('POST', `/user_set_image.fcgi?user_id=${a}&timestamp=1`, undefined, {
      contentType: 'application/octet-stream',
      raw: photo(3),
    });
    const dup = await h.binary('/user_test_image.fcgi', photo(3));
    expect(dup.body.errors).toEqual([{ code: 3, message: 'Face exists' }]);
    expect(dup.body.info.match_user_id).toBe(a);
    expect((await h.binary('/user_test_image.fcgi?match=0', photo(3))).body.success).toBe(true);
    expect((await h.call('POST', '/user_test_image.fcgi?match=0', undefined, {
      contentType: 'application/octet-stream',
      raw: photo(3),
    })).body.success).toBe(true);
  });

  it('needs a binary body', async () => {
    expect((await h.post('/user_test_image.fcgi', {})).status).toBe(400);
    expect((await h.call('GET', '/user_test_image.fcgi')).status).toBe(405);
  });
});

describe('user_list_images: GET and POST', () => {
  it('both methods answer the same, get_timestamp in the query or the JSON body', async () => {
    const a = await h.createUser('A');
    await h.post('/user_set_image_list.fcgi', { user_images: [{ user_id: a, timestamp: 42, image: b64(photo(1)) }] });
    expect((await h.get('/user_list_images.fcgi')).body).toEqual({ user_ids: [a] });
    expect((await h.post('/user_list_images.fcgi')).body).toEqual({ user_ids: [a] });
    expect((await h.post('/user_list_images.fcgi', { get_timestamp: 1 })).body).toEqual({
      image_info: [{ user_id: a, timestamp: 42 }],
    });
    expect((await h.call('POST', '/user_list_images.fcgi?get_timestamp=1', {})).body).toEqual({
      image_info: [{ user_id: a, timestamp: 42 }],
    });
  });

  it('lists a user whose photo has timestamp 0', async () => {
    const a = await h.createUser('A');
    await h.post('/user_set_image_list.fcgi', { user_images: [{ user_id: a, timestamp: 0, image: b64(photo(1)) }] });
    expect((await h.get('/user_list_images.fcgi')).body).toEqual({ user_ids: [a] });
    expect((await h.get('/user_list_images.fcgi?get_timestamp=1')).body).toEqual({
      image_info: [{ user_id: a, timestamp: 0 }],
    });
  });

  it('does not list a user that only has a template enrolled', async () => {
    const a = await h.createUser('A');
    const template = (await h.binary('/face_template_extract.fcgi', photo(1))).body.face_template;
    await h.post('/face_template_enroll.fcgi', {
      face_templates: [{ user_id: a, face_template: template, timestamp: 9 }],
    });
    expect((await h.get('/user_list_images.fcgi')).body).toEqual({ user_ids: [] });
  });
});

describe('general.keep_user_image=0', () => {
  it('registers the template and the timestamp but keeps no photo', async () => {
    await h.post('/set_configuration.fcgi', { general: { keep_user_image: '0' } });
    const a = await h.createUser('A');
    const res = await h.call('POST', `/user_set_image.fcgi?user_id=${a}&timestamp=555`, undefined, {
      contentType: 'application/octet-stream',
      raw: photo(1),
    });
    expect(res.body.success).toBe(true);
    expect((await h.get(`/user_get_image.fcgi?user_id=${a}`)).status).toBe(404);
    expect((await h.get('/user_list_images.fcgi')).body).toEqual({ user_ids: [] });
    expect((await h.get('/face_template_count_distinct.fcgi')).body).toEqual({ count: 1 });
    const user = (await h.post('/load_objects.fcgi', { object: 'users', where: { users: { id: a } } })).body.users[0];
    expect(user.image_timestamp).toBe(555);
    const template = (await h.binary('/face_template_extract.fcgi', photo(1))).body.face_template;
    expect((await h.post('/face_template_match.fcgi', { face_template: template })).body.match).toBe(true);
  });
});

describe('user_set_image import=1', () => {
  it('skips the grayscale and multiple-faces checks only', async () => {
    const a = await h.createUser('A');
    const set = (extra: string): ReturnType<DeviceHarness['call']> =>
      h.call('POST', `/user_set_image.fcgi?user_id=${a}&timestamp=1${extra}`, undefined, {
        contentType: 'application/octet-stream',
        raw: photo(1),
      });
    await h.panel('POST', '/api/face/force-error', { code: 12 });
    expect((await set('')).body.errors).toEqual([{ code: 12, message: 'Multiple faces in image' }]);
    expect((await set('&import=1')).body.success).toBe(true);
    await h.panel('POST', '/api/face/force-error', { code: 11 });
    expect((await set('&import=1')).body.success).toBe(true);
    await h.panel('POST', '/api/face/force-error', { code: 4 });
    expect((await set('&import=1')).body.errors[0].code).toBe(4);
  });
});

describe('request size and id list limits', () => {
  it('an octet-stream body above 2 MB is refused by the parser (413); exactly 2 MB gets the documented error', async () => {
    const id = await h.createUser();
    const send = (size: number): ReturnType<DeviceHarness['call']> =>
      h.call('POST', `/user_set_image.fcgi?user_id=${id}&timestamp=1`, undefined, {
        contentType: 'application/octet-stream',
        raw: Buffer.alloc(size, 1),
      });
    expect((await send(2 * 1024 * 1024 + 1)).status).toBe(413);
    const exact = await send(2 * 1024 * 1024);
    expect(exact.status).toBe(200);
    expect(exact.body.errors[0].code).toBe(1);
    expect((await h.binary('/user_test_image.fcgi', Buffer.alloc(2 * 1024 * 1024 + 1, 1))).status).toBe(413);
    expect((await h.binary('/face_template_extract.fcgi', Buffer.alloc(2 * 1024 * 1024 + 1, 1))).status).toBe(413);
  });

  it('the unauthenticated camera snapshot upload is capped at 2 MB of image', async () => {
    const big = await h.call('POST', '/api/camera/snapshot', undefined, {
      session: false,
      contentType: 'application/octet-stream',
      raw: Buffer.alloc(2 * 1024 * 1024 + 1, 1),
    });
    expect(big.status).toBe(413);
  });

  it.each([['/user_destroy_image.fcgi'], ['/face_template_destroy.fcgi']])(
    '%s validates user_ids: positive integers, at most 1000',
    async (path) => {
      expect((await h.post(path, { user_ids: [1, 2] })).status).toBe(200);
      for (const bad of [
        ['1', '2'],
        [1.5],
        [0],
        [-3],
        [null],
        'nope',
        Array.from({ length: 1001 }, (_, i) => i + 1),
      ]) {
        const res = await h.post(path, { user_ids: bad });
        expect(res.status, JSON.stringify(bad).slice(0, 40)).toBe(400);
      }
      const last = await h.post(path, { user_ids: Array.from({ length: 1000 }, (_, i) => i + 1) });
      expect(last.status).toBe(200);
    },
  );
});

describe('matching a batch loads the stored templates once', () => {
  it('user_set_image_list with match, face_template_enroll with match', async () => {
    const ids = [await h.createUser('A'), await h.createUser('B'), await h.createUser('C')];
    const all = vi.spyOn(h.app.container.faceTemplates, 'all');
    const res = await h.post('/user_set_image_list.fcgi', {
      match: true,
      user_images: ids.map((id, i) => ({ user_id: id, timestamp: 1, image: b64(photo(10 + i)) })),
    });
    expect(res.body.results.map((r: { success: boolean }) => r.success)).toEqual([true, true, true]);
    expect(all).toHaveBeenCalledTimes(1);

    all.mockClear();
    const templates: string[] = [];
    for (const n of [20, 21, 22]) {
      templates.push((await h.binary('/face_template_extract.fcgi', photo(n))).body.face_template);
    }
    const enrolled = await h.post('/face_template_enroll.fcgi', {
      face_templates: ids.map((id, i) => ({ user_id: id, face_template: templates[i] })),
    });
    expect(enrolled.body.results.map((r: { success: boolean }) => r.success)).toEqual([true, true, true]);
    expect(all).toHaveBeenCalledTimes(1);
  });

  it('a duplicate inside the same batch is caught (the index follows the batch)', async () => {
    const a = await h.createUser('A');
    const b = await h.createUser('B');
    const res = await h.post('/user_set_image_list.fcgi', {
      match: true,
      user_images: [
        { user_id: a, timestamp: 1, image: b64(photo(1)) },
        { user_id: b, timestamp: 1, image: b64(photo(1)) },
      ],
    });
    expect(res.body.results[1]).toMatchObject({ success: false, errors: [{ code: 3 }], info: { match_user_id: a } });
  });
});

describe('face_template_match.match_similarity', () => {
  it('is always present, as in the docs example, also on the base model', async () => {
    const a = await h.createUser('A');
    const template = (await h.binary('/face_template_extract.fcgi', photo(1))).body.face_template;
    await h.post('/face_template_enroll.fcgi', { face_templates: [{ user_id: a, face_template: template }] });
    expect((await h.post('/face_template_match.fcgi', { face_template: template })).body).toEqual({
      match: true,
      info: { match_user_id: a, match_score: 1000, match_similarity: 5000 },
    });
  });
});

describe('user_set_image_list / user_list_images / user_get_image_list', () => {
  it('sets a batch, reports a result per photo and lists them with their timestamps', async () => {
    const a = await h.createUser('A');
    const b = await h.createUser('B');
    const res = await h.post('/user_set_image_list.fcgi', {
      match: false,
      user_images: [
        { user_id: a, timestamp: 1628727478, image: b64(photo(1)) },
        { user_id: b, timestamp: '1628873297', image: b64(photo(2)) },
        { user_id: 999, timestamp: 1, image: b64(photo(3)) },
        { user_id: a, timestamp: 1, image: b64(Buffer.from('nope')) },
      ],
    });
    expect(res.status).toBe(200);
    const [r1, r2, r3, r4] = res.body.results;
    expect(r1).toMatchObject({ user_id: a, success: true });
    expect(r1.scores).toBeDefined();
    expect(r2).toEqual({
      user_id: b,
      success: false,
      errors: [{ code: 1, message: "Failed: Invalid member 'timestamp' (int expected, got string)" }],
    });
    expect(r3).toEqual({ user_id: 999, success: false, errors: [{ code: 1, message: 'User does not exist' }] });
    expect(r4.errors[0].code).toBe(1);

    expect((await h.get('/user_list_images.fcgi')).body).toEqual({ user_ids: [a] });
    expect((await h.get('/user_list_images.fcgi?get_timestamp=1')).body).toEqual({
      image_info: [{ user_id: a, timestamp: 1628727478 }],
    });
  });

  it('match=true rejects a face that belongs to another user, with the documented info', async () => {
    const a = await h.createUser('A');
    const b = await h.createUser('B');
    const res = await h.post('/user_set_image_list.fcgi', {
      match: true,
      user_images: [
        { user_id: a, timestamp: 1, image: b64(photo(1)) },
        { user_id: b, timestamp: 1, image: b64(photo(1)) },
      ],
    });
    expect(res.body.results[0].success).toBe(true);
    expect(res.body.results[1]).toMatchObject({
      user_id: b,
      success: false,
      errors: [{ code: 3, message: 'Face exists' }],
      info: { match_user_id: a, match_score: 1000 },
    });
  });

  it('gets a list of photos, with an error entry for what cannot be returned', async () => {
    const a = await h.createUser('A');
    const noPhoto = await h.createUser('B');
    await h.post('/user_set_image_list.fcgi', { user_images: [{ user_id: a, timestamp: 77, image: b64(photo(1)) }] });
    const res = await h.post('/user_get_image_list.fcgi', { user_ids: [a, 999, noPhoto] });
    expect(res.body.user_images).toEqual([
      { id: a, timestamp: 77, image: b64(photo(1)) },
      { id: 999, error: { code: 1, message: 'User does not exist' } },
      { id: noPhoto, error: { code: 1, message: 'User has no image' } },
    ]);
  });

  it('limits a get to 100 photos and validates the shapes', async () => {
    expect((await h.post('/user_get_image_list.fcgi', { user_ids: Array.from({ length: 101 }, (_, i) => i + 1) })).status).toBe(400);
    expect((await h.post('/user_get_image_list.fcgi', {})).status).toBe(400);
    expect((await h.post('/user_set_image_list.fcgi', {})).status).toBe(400);
  });

  it('image_timestamp follows set, destroy and the template operations consistently', async () => {
    const id = await h.createUser();
    const ts = async (): Promise<number> =>
      (await h.post('/load_objects.fcgi', { object: 'users', where: { users: { id } } })).body.users[0].image_timestamp;
    await h.post('/user_set_image_list.fcgi', { user_images: [{ user_id: id, timestamp: 500, image: b64(photo(1)) }] });
    expect(await ts()).toBe(500);
    await h.post('/user_destroy_image.fcgi', { user_id: id });
    expect(await ts()).toBe(0);
    expect((await h.get('/face_template_count_distinct.fcgi')).body.count).toBe(0);
  });

  it('user_destroy_image accepts user_ids and all', async () => {
    const a = await h.createUser('A');
    const b = await h.createUser('B');
    await h.post('/user_set_image_list.fcgi', {
      user_images: [
        { user_id: a, timestamp: 1, image: b64(photo(1)) },
        { user_id: b, timestamp: 1, image: b64(photo(2)) },
      ],
    });
    await h.post('/user_destroy_image.fcgi', { user_ids: [a] });
    expect((await h.get('/user_list_images.fcgi')).body).toEqual({ user_ids: [b] });
    await h.post('/user_destroy_image.fcgi', { all: true });
    expect((await h.get('/user_list_images.fcgi')).body).toEqual({ user_ids: [] });
  });
});

describe('face templates', () => {
  async function extract(bytes: Buffer): Promise<string> {
    return (await h.binary('/face_template_extract.fcgi', bytes)).body.face_template;
  }

  it('face_template_extract returns scores and a 1024-byte template, deterministically', async () => {
    const res = await h.binary('/face_template_extract.fcgi', photo(1));
    expect(res.body.success).toBe(true);
    expect(Object.keys(res.body.scores)).toHaveLength(5);
    expect(Buffer.from(res.body.face_template, 'base64')).toHaveLength(1024);
    expect(await extract(photo(1))).toBe(res.body.face_template);
    expect(await extract(photo(2))).not.toBe(res.body.face_template);
  });

  it('face_template_extract reports an image error', async () => {
    const res = await h.binary('/face_template_extract.fcgi', Buffer.from('no'));
    expect(res.body).toEqual({ success: false, errors: [{ code: 1, message: 'Invalid data (image file expected)' }] });
  });

  it('face_template_extract_list answers in order, by the caller ids', async () => {
    const res = await h.post('/face_template_extract_list.fcgi', {
      face_images: [
        { id: 7, image: b64(photo(1)) },
        { id: 8, image: b64(Buffer.from('x')) },
        { id: 9 },
      ],
    });
    expect(res.body.results[0]).toEqual({ id: 7, success: true, face_template: await extract(photo(1)) });
    expect(res.body.results[1]).toMatchObject({ id: 8, success: false });
    expect(res.body.results[1].errors[0].code).toBe(1);
    expect(res.body.results[2]).toMatchObject({ id: 9, success: false });
    expect((await h.post('/face_template_extract_list.fcgi', {})).status).toBe(400);
  });

  it('round trip: enroll -> match -> count -> destroy', async () => {
    const a = await h.createUser('A');
    const b = await h.createUser('B');
    const tA = await extract(photo(1));
    const tB = await extract(photo(2));

    const enroll = await h.post('/face_template_enroll.fcgi', {
      face_templates: [
        { user_id: a, face_template: tA, timestamp: 1700000000 },
        { user_id: b, face_template: tB },
      ],
    });
    expect(enroll.body).toEqual({
      results: [
        { user_id: a, success: true },
        { user_id: b, success: true },
      ],
    });
    expect((await h.get('/face_template_count_distinct.fcgi')).body).toEqual({ count: 2 });
    const user = (await h.post('/load_objects.fcgi', { object: 'users', where: { users: { id: a } } })).body.users[0];
    expect(user.image_timestamp).toBe(1700000000);

    expect((await h.post('/face_template_match.fcgi', { face_template: tA })).body).toEqual({
      match: true,
      info: { match_user_id: a, match_score: 1000, match_similarity: 5000 },
    });
    expect((await h.post('/face_template_match.fcgi', { face_template: tA, user_id: a })).body.match).toBe(true);
    expect((await h.post('/face_template_match.fcgi', { face_template: tA, user_id: b })).body).toEqual({ match: false });
    expect((await h.post('/face_template_match.fcgi', { face_template: await extract(photo(9)) })).body).toEqual({
      match: false,
    });

    await h.post('/face_template_destroy.fcgi', { user_ids: [a] });
    expect((await h.get('/face_template_count_distinct.fcgi')).body.count).toBe(1);
    expect((await h.post('/face_template_match.fcgi', { face_template: tA })).body.match).toBe(false);
    expect(
      (await h.post('/load_objects.fcgi', { object: 'users', where: { users: { id: a } } })).body.users[0].image_timestamp,
    ).toBe(0);

    await h.post('/face_template_destroy.fcgi', { all: true });
    expect((await h.get('/face_template_count_distinct.fcgi')).body.count).toBe(0);
  });

  it('a photo registered through user_set_image is matchable by its extracted template', async () => {
    const a = await h.createUser('A');
    await h.call('POST', `/user_set_image.fcgi?user_id=${a}&timestamp=1`, undefined, {
      contentType: 'application/octet-stream',
      raw: photo(4),
    });
    expect((await h.post('/face_template_match.fcgi', { face_template: await extract(photo(4)) })).body.match).toBe(true);
    expect((await h.get('/face_template_count_distinct.fcgi')).body.count).toBe(1);
  });

  it('face_template_enroll: match rejects a duplicate face, match=false skips the check, bad input is reported', async () => {
    const a = await h.createUser('A');
    const b = await h.createUser('B');
    const t = await extract(photo(1));
    await h.post('/face_template_enroll.fcgi', { face_templates: [{ user_id: a, face_template: t }] });
    const dup = await h.post('/face_template_enroll.fcgi', { face_templates: [{ user_id: b, face_template: t }] });
    expect(dup.body.results[0]).toMatchObject({
      user_id: b,
      success: false,
      errors: [{ code: 3, message: 'Face exists' }],
      info: { match_user_id: a },
    });
    const skip = await h.post('/face_template_enroll.fcgi', {
      face_templates: [{ user_id: b, face_template: t }],
      match: false,
    });
    expect(skip.body.results[0]).toEqual({ user_id: b, success: true });

    const bad = await h.post('/face_template_enroll.fcgi', {
      face_templates: [
        { user_id: 999, face_template: t },
        { user_id: a, face_template: 'AAAA' },
      ],
    });
    expect(bad.body.results[0].errors[0]).toEqual({ code: 1, message: 'User does not exist' });
    expect(bad.body.results[1].errors[0].code).toBe(1);
    expect((await h.post('/face_template_enroll.fcgi', {})).status).toBe(400);
  });

  it('face_template_destroy needs exactly one of all / user_ids / user_id', async () => {
    expect((await h.post('/face_template_destroy.fcgi', {})).status).toBe(400);
    expect((await h.post('/face_template_destroy.fcgi', { all: true, user_id: 1 })).status).toBe(400);
    expect((await h.post('/face_template_destroy.fcgi', { user_id: 999 })).status).toBe(400);
    expect((await h.post('/face_template_destroy.fcgi', { user_ids: 'x' })).status).toBe(400);
    const a = await h.createUser();
    expect((await h.post('/face_template_destroy.fcgi', { user_id: a })).body).toEqual({});
  });

  it('face_template_match validates the template', async () => {
    expect((await h.post('/face_template_match.fcgi', {})).status).toBe(400);
    expect((await h.post('/face_template_match.fcgi', { face_template: 'AAAA' })).status).toBe(400);
  });

  it('count_distinct ignores users that no longer exist', async () => {
    const a = await h.createUser();
    await h.post('/face_template_enroll.fcgi', { face_templates: [{ user_id: a, face_template: await extract(photo(1)) }] });
    await h.post('/destroy_objects.fcgi', { object: 'users', where: { users: { id: a } } });
    expect((await h.get('/face_template_count_distinct.fcgi')).body.count).toBe(0);
  });

  it('is_identifying exists on firmware V6 only', async () => {
    expect((await h.get('/is_identifying.fcgi')).status).toBe(404);
    const v6 = await new DeviceHarness({
      deviceModel: 'idface',
      firmwareVersion: '6.24.0',
      firmwareLine: 'V6',
    }).boot();
    try {
      expect((await v6.get('/is_identifying.fcgi')).body).toEqual({ is_identifying: false });
      await v6.panel('POST', '/api/face/identifying', { active: true });
      expect((await v6.get('/is_identifying.fcgi')).body).toEqual({ is_identifying: true });
    } finally {
      await v6.close();
    }
  });

});

describe('fingerprint template operations (mocked)', () => {
  const sizes = (list: Buffer[]): string => list.map((t, i) => `size${String(i)}=${String(t.length)}`).join('&');

  it('template_extract needs exactly width x height bytes', async () => {
    const raw = Buffer.alloc(16 * 16, 7);
    const ok = await h.binary('/template_extract.fcgi?width=16&height=16', raw);
    expect(ok.body.quality).toBeGreaterThanOrEqual(60);
    expect(Buffer.from(ok.body.template, 'base64')).toHaveLength(512);
    expect((await h.binary('/template_extract.fcgi?width=16&height=16', raw)).body).toEqual(ok.body);
    expect((await h.binary('/template_extract.fcgi?width=16&height=15', raw)).status).toBe(400);
    expect((await h.binary('/template_extract.fcgi?height=16', raw)).status).toBe(400);
  });

  it('template_match picks one of the captures and template_merge combines them', async () => {
    const captures = [1, 2, 3].map((n) => Buffer.alloc(512, n));
    const body = Buffer.concat(captures);
    const best = await h.binary(`/template_match.fcgi?temp_num=3&${sizes(captures)}`, body);
    expect(captures.map((c) => c.toString('base64'))).toContain(best.body.template);
    const merged = await h.binary(`/template_merge.fcgi?temp_num=3&${sizes(captures)}`, body);
    expect(Buffer.from(merged.body.template, 'base64')).toHaveLength(512);
    expect(captures.map((c) => c.toString('base64'))).not.toContain(merged.body.template);

    expect((await h.binary(`/template_merge.fcgi?temp_num=3&size0=512&size1=512&size2=1`, body)).status).toBe(400);
    expect((await h.binary(`/template_merge.fcgi?temp_num=2&size0=512`, body)).status).toBe(400);
  });

  it('is_valid_biometry and the sync calls', async () => {
    const valid = Buffer.alloc(40, 9).toString('base64');
    expect((await h.post('/is_valid_biometry.fcgi', { biometry: valid })).body).toEqual({ isValid: true });
    expect((await h.post('/is_valid_biometry.fcgi', { biometry: 'not base64!' })).body).toEqual({ isValid: false });
    expect((await h.post('/is_valid_biometry.fcgi', { biometry: 'AAAA' })).body).toEqual({ isValid: false });
    expect((await h.post('/is_valid_biometry.fcgi', {})).status).toBe(400);
    expect((await h.post('/template_sync_init.fcgi')).body).toEqual({});
    expect(h.app.container.face.isFingerprintSyncing()).toBe(true);
    expect((await h.post('/template_sync_end.fcgi')).body).toEqual({});
    expect(h.app.container.face.isFingerprintSyncing()).toBe(false);
  });
});

describe('the new routes', () => {
  it('require a session and the documented method', async () => {
    for (const [method, path] of [
      ['GET', '/user_list_images.fcgi'],
      ['POST', '/user_get_image_list.fcgi'],
      ['POST', '/face_template_match.fcgi'],
      ['GET', '/face_template_count_distinct.fcgi'],
      ['POST', '/is_valid_biometry.fcgi'],
    ] as const) {
      expect((await h.call(method, path, {}, { session: false })).status).toBe(401);
    }
    expect((await h.post('/face_template_count_distinct.fcgi')).status).toBe(405);
    expect((await h.call('PUT', '/user_list_images.fcgi', {})).status).toBe(405);
  });

  it('never put image bytes in the interception log', async () => {
    await h.binary('/user_test_image.fcgi', photo(1));
    const log = await h.app.container.logger.query();
    const entry = log.find((r) => r.path === '/user_test_image.fcgi');
    expect(entry?.body).toMatch(/^<binary \d+ bytes>$/);
  });
});
