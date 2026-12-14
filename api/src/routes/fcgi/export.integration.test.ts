/**
 * Export and report endpoints integration tests (issue #115).
 */
import { describe, it, expect, afterEach } from 'vitest';
import { buildTestApp, login, type TestApp } from '../test-helpers.js';

let harness: TestApp | undefined;

afterEach(async () => {
  if (harness !== undefined) {
    await harness.close();
    harness = undefined;
  }
});

const json = { 'content-type': 'application/json' };

interface Raw {
  status: number;
  type: string;
  disposition: string;
  text: string;
}

async function boot(): Promise<{ h: TestApp; token: string }> {
  const h = await buildTestApp();
  harness = h;
  return { h, token: await login(h.app) };
}

async function call(
  h: TestApp,
  token: string,
  method: 'GET' | 'POST',
  path: string,
  payload?: unknown,
): Promise<Raw> {
  const res = await h.app.inject({
    method,
    url: `${path}${path.includes('?') ? '&' : '?'}session=${token}`,
    ...(payload === undefined ? {} : { payload: payload as object, headers: json }),
  });
  return {
    status: res.statusCode,
    type: String(res.headers['content-type']),
    disposition: String(res.headers['content-disposition']),
    text: res.body,
  };
}

async function seedUsers(h: TestApp): Promise<void> {
  await h.container.objectStore.create('users', [
    { registration: '100', name: 'Alice, "A"' },
    { registration: '200', name: 'Bob' },
  ]);
}

describe('export_object.fcgi', () => {
  it('returns <object>.csv with a header line and one line per row, quoting special characters', async () => {
    const { h, token } = await boot();
    await seedUsers(h);
    const res = await call(h, token, 'POST', '/export_object.fcgi', {
      object: 'users',
      columns: ['id', 'name', 'registration'],
    });
    expect(res.status).toBe(200);
    expect(res.type).toContain('text/csv');
    expect(res.disposition).toContain('users.csv');
    expect(res.text).toBe('id,name,registration\n1,"Alice, ""A""",100\n2,Bob,200\n');
  });

  it('defaults to every column and works for an empty table', async () => {
    const { h, token } = await boot();
    const res = await call(h, token, 'POST', '/export_object.fcgi', { object: 'groups' });
    expect(res.status).toBe(200);
    const lines = res.text.split('\n');
    expect(lines[0]).toContain('id');
    expect(lines[0]).toContain('name');
    expect(lines).toHaveLength(2); // header + trailing empty
  });

  it('400 for a missing object, an unknown object and bad columns', async () => {
    const { h, token } = await boot();
    expect((await call(h, token, 'POST', '/export_object.fcgi', {})).status).toBe(400);
    expect((await call(h, token, 'POST', '/export_object.fcgi', { object: 'nope' })).status).toBe(400);
    expect(
      (await call(h, token, 'POST', '/export_object.fcgi', { object: 'users', columns: ['zzz'] })).status,
    ).toBe(400);
    expect(
      (await call(h, token, 'POST', '/export_object.fcgi', { object: 'users', columns: 'id' })).status,
    ).toBe(400);
  });

  it('requires a session', async () => {
    const { h } = await boot();
    const res = await h.app.inject({
      method: 'POST',
      url: '/export_object.fcgi',
      payload: { object: 'users' },
      headers: json,
    });
    expect(res.statusCode).toBe(401);
  });
});

describe('custom tables metadata and export_objects.fcgi', () => {
  it('export_custom_tables_metadata is just the cid_metadata header when there are no custom tables', async () => {
    const { h, token } = await boot();
    const res = await call(h, token, 'GET', '/export_custom_tables_metadata.fcgi');
    expect(res.status).toBe(200);
    expect(res.type).toContain('text/csv');
    expect(res.disposition).toContain('exported.csv');
    expect(res.text).toBe('cid_metadata\n');
  });

  it('lists each custom table and its columns; export_objects starts with the metadata then each table', async () => {
    const { h, token } = await boot();
    const created = await h.app.inject({
      method: 'POST',
      url: `/object_add.fcgi?session=${token}`,
      payload: {
        object: 'visits',
        name: 'Visits',
        fields: [
          {
            column_name: 'who',
            name: 'Who',
            type: 'TEXT',
            constraint: 'NOT_NULL',
            default_value: 'nobody',
          },
        ],
      },
      headers: json,
    });
    expect(created.statusCode).toBe(200);

    const meta = await call(h, token, 'GET', '/export_custom_tables_metadata.fcgi');
    const lines = meta.text.split('\n');
    expect(lines[0]).toBe('cid_metadata');
    expect(lines[1]).toMatch(/^visits,Visits,\d+$/);
    expect(lines[2]).toBe(
      'column_name,default_value,type,constraint,unique,name,foreign_key_object,foreign_key_field',
    );
    expect(meta.text).toContain('NOT_NULL');

    await seedUsers(h);
    const res = await call(h, token, 'POST', '/export_objects.fcgi', {
      objects: [{ object: 'users', columns: ['id', 'name'] }, { object: 'groups', columns: ['id'] }],
    });
    expect(res.status).toBe(200);
    expect(res.disposition).toContain('exported.csv');
    expect(res.text.startsWith(meta.text)).toBe(true);
    const rest = res.text.slice(meta.text.length);
    expect(rest).toBe('users\nid,name\n1,"Alice, ""A"""\n2,Bob\n\ngroups\nid\n\n');
  });

  it('export_objects validates the objects array', async () => {
    const { h, token } = await boot();
    expect((await call(h, token, 'POST', '/export_objects.fcgi', {})).status).toBe(400);
    expect((await call(h, token, 'POST', '/export_objects.fcgi', { objects: [] })).status).toBe(400);
    expect((await call(h, token, 'POST', '/export_objects.fcgi', { objects: [{}] })).status).toBe(400);
  });
});

describe('export_afd.fcgi employer data (#206)', () => {
  async function header(employer: { document: string; cei: string; name: string } | undefined, mode = ''): Promise<string> {
    const h = await buildTestApp({ resolved: { afdEmployer: employer } as never });
    harness = h;
    const token = await login(h.app);
    const res = await call(h, token, 'POST', `/export_afd.fcgi${mode}`, {});
    return res.text.split('\r\n')[0];
  }

  it('writes the configured CNPJ, CEI and company name in the 595 header', async () => {
    const line = await header({ document: '12345678000195', cei: '123', name: 'ACME LTDA' });
    expect(line.slice(0, 11)).toBe('00000000011');
    expect(line.slice(11, 25)).toBe('12345678000195');
    expect(line.slice(25, 37)).toBe('000000000123');
    expect(line.slice(37, 187)).toBe('ACME LTDA'.padEnd(150, ' '));
  });

  it('marks a CPF with employer type 2', async () => {
    const line = await header({ document: '12345678901', cei: '', name: '' });
    expect(line.slice(10, 11)).toBe('2');
    expect(line.slice(11, 25)).toBe('00012345678901');
    expect(line.slice(37, 56)).toBe('CONTROL ID EMULATOR');
  });

  it('writes it in the 671 header too, and keeps the zeroed header without configuration', async () => {
    const withData = await header({ document: '12345678000195', cei: '', name: 'ACME LTDA' }, '?mode=671');
    expect(withData.slice(11, 25)).toBe('12345678000195');
    const plain = await header(undefined);
    expect(plain.slice(11, 25)).toBe('0'.repeat(14));
    expect(plain.slice(37, 56)).toBe('CONTROL ID EMULATOR');
  });
});

describe('export_afd.fcgi', () => {
  async function seedAccess(h: TestApp): Promise<void> {
    await seedUsers(h);
    const t = Date.UTC(2026, 4, 20, 13, 45, 0) / 1000;
    await h.container.objectStore.create('access_logs', [
      { time: String(t), event: '7', device_id: '1', user_id: '1' },
      { time: String(t + 60), event: '6', device_id: '1', user_id: '2' },
      { time: String(t + 120), event: '7', device_id: '1', user_id: '2' },
      { time: String(t + 86400), event: '7', device_id: '1', user_id: '1' },
    ]);
  }

  it('Portaria 595 layout by default: CRLF text file named AFD<serial>.txt with granted accesses only', async () => {
    const { h, token } = await boot();
    await seedAccess(h);
    const res = await call(h, token, 'POST', '/export_afd.fcgi', {});
    expect(res.status).toBe(200);
    expect(res.type).toContain('text/plain');
    expect(res.disposition).toContain('AFD0X010000478435.txt');
    const lines = res.text.split('\r\n');
    expect(lines.at(-1)).toBe('');
    const body = lines.slice(0, -1);
    expect(body[0]?.startsWith('0000000001')).toBe(true);
    const punches = body.filter((l) => l[9] === '3');
    expect(punches).toEqual([
      '0000000013' + '20052026' + '1345' + '000000000100',
      '0000000033' + '20052026' + '1347' + '000000000200',
      '0000000043' + '21052026' + '1345' + '000000000100',
    ]);
    expect(body.at(-1)?.startsWith('999999999')).toBe(true);
  });

  it('mode 671 (query or body) uses the 671 layout with ISO timestamps and a CRC', async () => {
    const { h, token } = await boot();
    await seedAccess(h);
    for (const res of [
      await call(h, token, 'POST', '/export_afd.fcgi?mode=671', {}),
      await call(h, token, 'POST', '/export_afd.fcgi', { mode: 671 }),
    ]) {
      expect(res.status).toBe(200);
      const punches = res.text.split('\r\n').filter((l) => l[9] === '7');
      expect(punches).toHaveLength(3);
      expect(punches[0]).toMatch(/^0000000017/);
      expect(punches[0]).toContain('2026-05-20T13:45:00+0000000000000100');
      expect(punches[0]).toMatch(/[0-9A-F]{4}$/);
    }
  });

  it('filters by initial_date and initial_nsr and paginates with limit/offset', async () => {
    const { h, token } = await boot();
    await seedAccess(h);
    const punches = (r: Raw): string[] => r.text.split('\r\n').filter((l) => l[9] === '3');

    const byDate = await call(h, token, 'POST', '/export_afd.fcgi', {
      initial_date: { day: 21, month: 5, year: 2026 },
    });
    expect(punches(byDate)).toHaveLength(1);

    const byNsr = await call(h, token, 'POST', '/export_afd.fcgi', { initial_nsr: 3 });
    expect(punches(byNsr).map((l) => l.slice(0, 9))).toEqual(['000000003', '000000004']);

    const page = await call(h, token, 'POST', '/export_afd.fcgi', { limit: 1, offset: 1 });
    expect(punches(page).map((l) => l.slice(0, 9))).toEqual(['000000003']);
  });

  it('400 for malformed filters', async () => {
    const { h, token } = await boot();
    for (const payload of [
      { initial_date: { day: 31, month: 2, year: 2026 } },
      { initial_date: { day: 1 } },
      { initial_date: 'x' },
      { limit: -1 },
      { initial_nsr: 'a' },
    ]) {
      expect((await call(h, token, 'POST', '/export_afd.fcgi', payload)).status).toBe(400);
    }
  });
});

describe('export_audit_logs.fcgi', () => {
  it('returns text/plain with entries of the selected categories; all when no flag is sent', async () => {
    const { h, token } = await boot();
    h.container.audit.record('menu', 'Opened settings menu');
    h.container.audit.record('usb', 'USB drive inserted');

    const all = await call(h, token, 'POST', '/export_audit_logs.fcgi', {});
    expect(all.status).toBe(200);
    expect(all.type).toContain('text/plain');
    expect(all.text).toContain('Opened settings menu');
    expect(all.text).toContain('USB drive inserted');
    expect(all.text).toContain('System boot');

    const onlyMenu = await call(h, token, 'POST', '/export_audit_logs.fcgi', { menu: 1, usb: 0 });
    expect(onlyMenu.text).toContain('Opened settings menu');
    expect(onlyMenu.text).not.toContain('USB drive inserted');
    expect(onlyMenu.text).not.toContain('System boot');
  });

  it('400 for non 0/1 flags', async () => {
    const { h, token } = await boot();
    const res = await call(h, token, 'POST', '/export_audit_logs.fcgi', { menu: 2 });
    expect(res.status).toBe(400);
  });
});

describe('report_generate.fcgi', () => {
  it('builds a delimited report with header, counter, fixed and formatted columns', async () => {
    const { h, token } = await boot();
    await seedUsers(h);
    const res = await call(h, token, 'POST', '/report_generate.fcgi', {
      object: 'users',
      file_name: 'people.csv',
      delimiter: ';',
      header: 'N;Name;Reg;Kind',
      line_break: '\\r\\n',
      columns: [
        { type: 'counter', offset: 10, step: 5 },
        { type: 'object_field', object: 'users', field: 'name', format: { adjustment: 1, fill: '.', width: 6 } },
        { type: 'object_field', object: 'users', field: 'registration', format: { adjustment: 2, fill: '0', width: 5 } },
        { type: 'fixed', value: 'X' },
      ],
      order: ['id'],
    });
    expect(res.status).toBe(200);
    expect(res.type).toContain('text/csv');
    expect(res.disposition).toContain('people.csv');
    expect(res.text).toBe('N;Name;Reg;Kind\r\n10;Alice,;00100;X\r\n15;Bob...;00200;X\r\n');
  });

  it('applies where (arrays as IN, empty entries of other objects ignored), limit and date formatting', async () => {
    const { h, token } = await boot();
    await seedUsers(h);
    const t = Date.UTC(2026, 4, 20, 13, 45, 0) / 1000;
    await h.container.objectStore.create('access_logs', [
      { time: String(t), event: '7', device_id: '1', user_id: '1' },
      { time: String(t + 60), event: '6', device_id: '1', user_id: '2' },
    ]);
    const res = await call(h, token, 'POST', '/report_generate.fcgi', {
      object: 'access_logs',
      file_name: 'a.csv',
      where: { access_logs: { event: [7] }, users: {} },
      columns: [
        { type: 'object_field', object: 'access_logs', field: 'time', format: { format: '%d/%m/%Y %H:%M' } },
        { type: 'object_field', object: 'users', field: 'name' },
      ],
      limit: 10,
    });
    expect(res.status).toBe(200);
    expect(res.text).toBe('20/05/2026 13:45,Alice, "A"\n');
  });

  it('reads columns, constraints and ordering of a linked object (#194)', async () => {
    const { h, token } = await boot();
    await seedUsers(h);
    await h.container.objectStore.create('access_logs', [
      { time: '100', event: '7', device_id: '1', user_id: '2' },
      { time: '200', event: '7', device_id: '1', user_id: '1' },
      { time: '300', event: '6', device_id: '1', user_id: '9' },
    ]);
    const columns = [
      { type: 'object_field', object: 'access_logs', field: 'time' },
      { type: 'object_field', object: 'users', field: 'name' },
    ];
    const all = await call(h, token, 'POST', '/report_generate.fcgi', {
      object: 'access_logs',
      columns,
      order: [{ object: 'users', field: 'registration' }, 'time'],
    });
    expect(all.text).toBe('300,\n200,Alice, "A"\n100,Bob\n');
    const bob = await call(h, token, 'POST', '/report_generate.fcgi', {
      object: 'access_logs',
      columns,
      where: { access_logs: {}, users: { name: 'Bob' } },
      join: 'INNER',
    });
    expect(bob.text).toBe('100,Bob\n');
  });

  it('answers 400 for a column of an object no field links', async () => {
    const { h, token } = await boot();
    const res = await call(h, token, 'POST', '/report_generate.fcgi', {
      object: 'users',
      columns: [{ type: 'object_field', object: 'time_zones', field: 'name' }],
    });
    expect(res.status).toBe(400);
  });

  it('with no columns, reports every column of the object; 400 on a bad request', async () => {
    const { h, token } = await boot();
    await seedUsers(h);
    const res = await call(h, token, 'POST', '/report_generate.fcgi', { object: 'users' });
    expect(res.status).toBe(200);
    expect(res.text.split('\n')).toHaveLength(3);

    expect((await call(h, token, 'POST', '/report_generate.fcgi', {})).status).toBe(400);
    expect(
      (await call(h, token, 'POST', '/report_generate.fcgi', { object: 'users', columns: [{ type: 'bogus' }] }))
        .status,
    ).toBe(400);
    expect(
      (await call(h, token, 'POST', '/report_generate.fcgi', { object: 'users', columns: [{ type: 'object_field' }] }))
        .status,
    ).toBe(400);
  });
});

describe('route methods', () => {
  it('405 for wrong methods', async () => {
    const { h } = await boot();
    for (const [method, path] of [
      ['GET', '/export_object.fcgi'],
      ['POST', '/export_custom_tables_metadata.fcgi'],
      ['GET', '/report_generate.fcgi'],
    ] as const) {
      expect((await h.app.inject({ method, url: path })).statusCode, path).toBe(405);
    }
  });
});
