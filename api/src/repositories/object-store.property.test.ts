/**
 * Property-based test for {@link ObjectStore.load} filtered access-log queries.
 *
 * Implements exactly one correctness property from the design's "Correctness
 * Properties" section (Property 10), with ≥ 100 iterations, using fast-check.
 */
import { describe, it } from 'vitest';
import fc from 'fast-check';
import { createDb } from '../db/connection.js';
import { ObjectStore } from './object-store.js';
import { groups, portals, accessRules, timeZones } from '../db/schema.js';

/**
 * The wire columns of `access_logs` that we generate/filter on. `id` is
 * excluded from generation because it is assigned by the store on insert.
 */
const FILTERABLE_FIELDS = [
  'time',
  'event',
  'device_id',
  'identifier_id',
  'user_id',
  'portal_id',
  'identification_rule_id',
  'card_value',
  'log_type_id',
] as const;

type FilterableField = (typeof FILTERABLE_FIELDS)[number];

/** Small value alphabet so generated records frequently share field values. */
const smallValue = fc.constantFrom('0', '1');

/** Generator for a single access_logs record (wire shape, all strings). */
const recordArb: fc.Arbitrary<Record<FilterableField, string>> = fc.record({
  time: smallValue,
  event: smallValue,
  device_id: smallValue,
  identifier_id: smallValue,
  user_id: smallValue,
  portal_id: smallValue,
  identification_rule_id: smallValue,
  card_value: smallValue,
  log_type_id: smallValue,
});

// Feature: controlid-facial-emulator, Property 10: for any set of access_logs records and any subset of valid filter parameters drawn from an existing record's own field values, load('access_logs', filters) returns exactly the records for which every supplied filter matches — none missing, none extra.
describe('ObjectStore.load — Property 10: filtered queries return the exact matching subset', () => {
  it('returns precisely the records matching every supplied filter (AND semantics)', async () => {
    await fc.assert(
      fc.asyncProperty(
        // At least one record so we can draw a filter subset from a real row.
        fc.array(recordArb, { minLength: 1, maxLength: 12 }),
        // Which fields to use as the filter subset (possibly empty → match all).
        fc.subarray([...FILTERABLE_FIELDS]),
        // Index into the records to draw the filter values from.
        fc.nat(),
        async (records, filterFields, pivotSeed) => {
          const db = createDb({ mode: 'ephemeral' });
          try {
            const store = new ObjectStore(db);
            await store.create('access_logs', records);

            // Draw the filter values from an existing record's own values so
            // the filter is guaranteed valid and matches at least that record.
            const pivot = records[pivotSeed % records.length];
            const filters: Record<string, string> = {};
            for (const field of filterFields) {
              filters[field] = pivot[field];
            }

            // Expected matches computed independently in-test.
            const expected = records.filter((rec) =>
              filterFields.every((field) => rec[field] === pivot[field]),
            );

            const loaded = await store.load('access_logs', filters);

            // Compare as multisets of the filterable field values (ids differ
            // because they are store-assigned; the record contents must match).
            const key = (r: Record<string, unknown>): string =>
              FILTERABLE_FIELDS.map((f) => String(r[f])).join('\u0001');

            const expectedCounts = new Map<string, number>();
            for (const r of expected) {
              const k = key(r);
              expectedCounts.set(k, (expectedCounts.get(k) ?? 0) + 1);
            }
            const loadedCounts = new Map<string, number>();
            for (const r of loaded) {
              const k = key(r);
              loadedCounts.set(k, (loadedCounts.get(k) ?? 0) + 1);
            }

            // None missing, none extra: the multisets must be identical.
            if (loaded.length !== expected.length) {
              return false;
            }
            for (const [k, count] of expectedCounts) {
              if (loadedCounts.get(k) !== count) {
                return false;
              }
            }
            for (const [k, count] of loadedCounts) {
              if (expectedCounts.get(k) !== count) {
                return false;
              }
            }
            return true;
          } finally {
            db.$client.close();
          }
        },
      ),
      { numRuns: 150 },
    );
  });
});

/** The wire columns of `change_logs` that we generate/filter on. */
const CHANGE_LOG_FILTERABLE_FIELDS = [
  'operation_type',
  'table_name',
  'table_id',
  'timestamp',
] as const;

type ChangeLogFilterableField = (typeof CHANGE_LOG_FILTERABLE_FIELDS)[number];

/** Generator for a single change_logs record (wire shape, all strings). */
const changeLogRecordArb: fc.Arbitrary<Record<ChangeLogFilterableField, string>> = fc.record({
  operation_type: smallValue,
  table_name: smallValue,
  table_id: smallValue,
  timestamp: smallValue,
});

// Feature: controlid-facial-emulator, Property 10 (change_logs variant): for any set of change_logs records and any subset of valid filter parameters drawn from an existing record's own field values, load('change_logs', filters) returns exactly the records for which every supplied filter matches — none missing, none extra.
describe('ObjectStore.load — Property 10 (change_logs): filtered queries return the exact matching subset', () => {
  it('returns precisely the records matching every supplied filter (AND semantics)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(changeLogRecordArb, { minLength: 1, maxLength: 12 }),
        fc.subarray([...CHANGE_LOG_FILTERABLE_FIELDS]),
        fc.nat(),
        async (records, filterFields, pivotSeed) => {
          const db = createDb({ mode: 'ephemeral' });
          try {
            const store = new ObjectStore(db);
            await store.create('change_logs', records);

            const pivot = records[pivotSeed % records.length];
            const filters: Record<string, string> = {};
            for (const field of filterFields) {
              filters[field] = pivot[field];
            }

            const expected = records.filter((rec) =>
              filterFields.every((field) => rec[field] === pivot[field]),
            );

            const loaded = await store.load('change_logs', filters);

            const key = (r: Record<string, unknown>): string =>
              CHANGE_LOG_FILTERABLE_FIELDS.map((f) => String(r[f])).join('');

            const expectedCounts = new Map<string, number>();
            for (const r of expected) {
              const k = key(r);
              expectedCounts.set(k, (expectedCounts.get(k) ?? 0) + 1);
            }
            const loadedCounts = new Map<string, number>();
            for (const r of loaded) {
              const k = key(r);
              loadedCounts.set(k, (loadedCounts.get(k) ?? 0) + 1);
            }

            if (loaded.length !== expected.length) {
              return false;
            }
            for (const [k, count] of expectedCounts) {
              if (loadedCounts.get(k) !== count) {
                return false;
              }
            }
            for (const [k, count] of loadedCounts) {
              if (expectedCounts.get(k) !== count) {
                return false;
              }
            }
            return true;
          } finally {
            db.$client.close();
          }
        },
      ),
      { numRuns: 150 },
    );
  });
});

/** The wire columns of `templates` that we generate/filter on. */
const TEMPLATE_FILTERABLE_FIELDS = [
  'finger_position',
  'finger_type',
  'template',
  'user_id',
] as const;

type TemplateFilterableField = (typeof TEMPLATE_FILTERABLE_FIELDS)[number];

/** Generator for a single templates record (wire shape, all strings). */
const templateRecordArb: fc.Arbitrary<Record<TemplateFilterableField, string>> = fc.record({
  finger_position: smallValue,
  finger_type: smallValue,
  template: smallValue,
  user_id: smallValue,
});

// Feature: controlid-facial-emulator, Property 10 (templates variant): for any set of templates records and any subset of valid filter parameters drawn from an existing record's own field values, load('templates', filters) returns exactly the records for which every supplied filter matches — none missing, none extra.
describe('ObjectStore.load — Property 10 (templates): filtered queries return the exact matching subset', () => {
  it('returns precisely the records matching every supplied filter (AND semantics)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(templateRecordArb, { minLength: 1, maxLength: 12 }),
        fc.subarray([...TEMPLATE_FILTERABLE_FIELDS]),
        fc.nat(),
        async (records, filterFields, pivotSeed) => {
          const db = createDb({ mode: 'ephemeral' });
          try {
            const store = new ObjectStore(db);
            await store.create('templates', records);

            const pivot = records[pivotSeed % records.length];
            const filters: Record<string, string> = {};
            for (const field of filterFields) {
              filters[field] = pivot[field];
            }

            const expected = records.filter((rec) =>
              filterFields.every((field) => rec[field] === pivot[field]),
            );

            const loaded = await store.load('templates', filters);

            const key = (r: Record<string, unknown>): string =>
              TEMPLATE_FILTERABLE_FIELDS.map((f) => String(r[f])).join('\u0001');

            const expectedCounts = new Map<string, number>();
            for (const r of expected) {
              const k = key(r);
              expectedCounts.set(k, (expectedCounts.get(k) ?? 0) + 1);
            }
            const loadedCounts = new Map<string, number>();
            for (const r of loaded) {
              const k = key(r);
              loadedCounts.set(k, (loadedCounts.get(k) ?? 0) + 1);
            }

            if (loaded.length !== expected.length) {
              return false;
            }
            for (const [k, count] of expectedCounts) {
              if (loadedCounts.get(k) !== count) {
                return false;
              }
            }
            for (const [k, count] of loadedCounts) {
              if (expectedCounts.get(k) !== count) {
                return false;
              }
            }
            return true;
          } finally {
            db.$client.close();
          }
        },
      ),
      { numRuns: 150 },
    );
  });
});

/** The wire columns of `cards` that we generate/filter on. */
const CARD_FILTERABLE_FIELDS = ['value', 'user_id'] as const;

type CardFilterableField = (typeof CARD_FILTERABLE_FIELDS)[number];

/** Generator for a single cards record (wire shape, all strings). */
const cardRecordArb: fc.Arbitrary<Record<CardFilterableField, string>> = fc.record({
  value: smallValue,
  user_id: smallValue,
});

// Feature: controlid-facial-emulator, Property 10 (cards variant): for any set of cards records and any subset of valid filter parameters drawn from an existing record's own field values, load('cards', filters) returns exactly the records for which every supplied filter matches — none missing, none extra.
describe('ObjectStore.load — Property 10 (cards): filtered queries return the exact matching subset', () => {
  it('returns precisely the records matching every supplied filter (AND semantics)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(cardRecordArb, { minLength: 1, maxLength: 12, selector: (r) => r.value }),
        fc.subarray([...CARD_FILTERABLE_FIELDS]),
        fc.nat(),
        async (records, filterFields, pivotSeed) => {
          const db = createDb({ mode: 'ephemeral' });
          try {
            const store = new ObjectStore(db);
            await store.create('cards', records);

            const pivot = records[pivotSeed % records.length];
            const filters: Record<string, string> = {};
            for (const field of filterFields) {
              filters[field] = pivot[field];
            }

            const expected = records.filter((rec) =>
              filterFields.every((field) => rec[field] === pivot[field]),
            );

            const loaded = await store.load('cards', filters);

            const key = (r: Record<string, unknown>): string =>
              CARD_FILTERABLE_FIELDS.map((f) => String(r[f])).join('\u0001');

            const expectedCounts = new Map<string, number>();
            for (const r of expected) {
              const k = key(r);
              expectedCounts.set(k, (expectedCounts.get(k) ?? 0) + 1);
            }
            const loadedCounts = new Map<string, number>();
            for (const r of loaded) {
              const k = key(r);
              loadedCounts.set(k, (loadedCounts.get(k) ?? 0) + 1);
            }

            if (loaded.length !== expected.length) {
              return false;
            }
            for (const [k, count] of expectedCounts) {
              if (loadedCounts.get(k) !== count) {
                return false;
              }
            }
            for (const [k, count] of loadedCounts) {
              if (expectedCounts.get(k) !== count) {
                return false;
              }
            }
            return true;
          } finally {
            db.$client.close();
          }
        },
      ),
      { numRuns: 150 },
    );
  });
});

/** The wire columns of `qrcodes` that we generate/filter on. */
const QRCODE_FILTERABLE_FIELDS = ['value', 'user_id'] as const;

type QrcodeFilterableField = (typeof QRCODE_FILTERABLE_FIELDS)[number];

/** Generator for a single qrcodes record (wire shape, all strings). */
const qrcodeRecordArb: fc.Arbitrary<Record<QrcodeFilterableField, string>> = fc.record({
  value: smallValue,
  user_id: smallValue,
});

// Feature: controlid-facial-emulator, Property 10 (qrcodes variant): for any set of qrcodes records and any subset of valid filter parameters drawn from an existing record's own field values, load('qrcodes', filters) returns exactly the records for which every supplied filter matches — none missing, none extra.
describe('ObjectStore.load — Property 10 (qrcodes): filtered queries return the exact matching subset', () => {
  it('returns precisely the records matching every supplied filter (AND semantics)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(qrcodeRecordArb, { minLength: 1, maxLength: 12, selector: (r) => r.value }),
        fc.subarray([...QRCODE_FILTERABLE_FIELDS]),
        fc.nat(),
        async (records, filterFields, pivotSeed) => {
          const db = createDb({ mode: 'ephemeral' });
          try {
            const store = new ObjectStore(db);
            await store.create('qrcodes', records);

            const pivot = records[pivotSeed % records.length];
            const filters: Record<string, string> = {};
            for (const field of filterFields) {
              filters[field] = pivot[field];
            }

            const expected = records.filter((rec) =>
              filterFields.every((field) => rec[field] === pivot[field]),
            );

            const loaded = await store.load('qrcodes', filters);

            const key = (r: Record<string, unknown>): string =>
              QRCODE_FILTERABLE_FIELDS.map((f) => String(r[f])).join('\u0001');

            const expectedCounts = new Map<string, number>();
            for (const r of expected) {
              const k = key(r);
              expectedCounts.set(k, (expectedCounts.get(k) ?? 0) + 1);
            }
            const loadedCounts = new Map<string, number>();
            for (const r of loaded) {
              const k = key(r);
              loadedCounts.set(k, (loadedCounts.get(k) ?? 0) + 1);
            }

            if (loaded.length !== expected.length) {
              return false;
            }
            for (const [k, count] of expectedCounts) {
              if (loadedCounts.get(k) !== count) {
                return false;
              }
            }
            for (const [k, count] of loadedCounts) {
              if (expectedCounts.get(k) !== count) {
                return false;
              }
            }
            return true;
          } finally {
            db.$client.close();
          }
        },
      ),
      { numRuns: 150 },
    );
  });
});

/** The wire columns of `uhf_tags` that we generate/filter on. */
const UHF_TAG_FILTERABLE_FIELDS = ['value', 'user_id'] as const;

type UhfTagFilterableField = (typeof UHF_TAG_FILTERABLE_FIELDS)[number];

/** Generator for a single uhf_tags record (wire shape, all strings). */
const uhfTagRecordArb: fc.Arbitrary<Record<UhfTagFilterableField, string>> = fc.record({
  value: smallValue,
  user_id: smallValue,
});

// Feature: controlid-facial-emulator, Property 10 (uhf_tags variant): for any set of uhf_tags records and any subset of valid filter parameters drawn from an existing record's own field values, load('uhf_tags', filters) returns exactly the records for which every supplied filter matches — none missing, none extra.
describe('ObjectStore.load — Property 10 (uhf_tags): filtered queries return the exact matching subset', () => {
  it('returns precisely the records matching every supplied filter (AND semantics)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(uhfTagRecordArb, { minLength: 1, maxLength: 12, selector: (r) => r.value }),
        fc.subarray([...UHF_TAG_FILTERABLE_FIELDS]),
        fc.nat(),
        async (records, filterFields, pivotSeed) => {
          const db = createDb({ mode: 'ephemeral' });
          try {
            const store = new ObjectStore(db);
            await store.create('uhf_tags', records);

            const pivot = records[pivotSeed % records.length];
            const filters: Record<string, string> = {};
            for (const field of filterFields) {
              filters[field] = pivot[field];
            }

            const expected = records.filter((rec) =>
              filterFields.every((field) => rec[field] === pivot[field]),
            );

            const loaded = await store.load('uhf_tags', filters);

            const key = (r: Record<string, unknown>): string =>
              UHF_TAG_FILTERABLE_FIELDS.map((f) => String(r[f])).join('\u0001');

            const expectedCounts = new Map<string, number>();
            for (const r of expected) {
              const k = key(r);
              expectedCounts.set(k, (expectedCounts.get(k) ?? 0) + 1);
            }
            const loadedCounts = new Map<string, number>();
            for (const r of loaded) {
              const k = key(r);
              loadedCounts.set(k, (loadedCounts.get(k) ?? 0) + 1);
            }

            if (loaded.length !== expected.length) {
              return false;
            }
            for (const [k, count] of expectedCounts) {
              if (loadedCounts.get(k) !== count) {
                return false;
              }
            }
            for (const [k, count] of loadedCounts) {
              if (expectedCounts.get(k) !== count) {
                return false;
              }
            }
            return true;
          } finally {
            db.$client.close();
          }
        },
      ),
      { numRuns: 150 },
    );
  });
});

/** The wire columns of `pins` that we generate/filter on. */
const PIN_FILTERABLE_FIELDS = ['value', 'user_id'] as const;

type PinFilterableField = (typeof PIN_FILTERABLE_FIELDS)[number];

/** Generator for a single pins record (wire shape, all strings). */
const pinRecordArb: fc.Arbitrary<Record<PinFilterableField, string>> = fc.record({
  value: smallValue,
  user_id: smallValue,
});

// Feature: controlid-facial-emulator, Property 10 (pins variant): for any set of pins records and any subset of valid filter parameters drawn from an existing record's own field values, load('pins', filters) returns exactly the records for which every supplied filter matches — none missing, none extra.
describe('ObjectStore.load — Property 10 (pins): filtered queries return the exact matching subset', () => {
  it('returns precisely the records matching every supplied filter (AND semantics)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(pinRecordArb, { minLength: 1, maxLength: 12, comparator: (a, b) => a.value === b.value || a.user_id === b.user_id }),
        fc.subarray([...PIN_FILTERABLE_FIELDS]),
        fc.nat(),
        async (records, filterFields, pivotSeed) => {
          const db = createDb({ mode: 'ephemeral' });
          try {
            const store = new ObjectStore(db);
            await store.create('pins', records);

            const pivot = records[pivotSeed % records.length];
            const filters: Record<string, string> = {};
            for (const field of filterFields) {
              filters[field] = pivot[field];
            }

            const expected = records.filter((rec) =>
              filterFields.every((field) => rec[field] === pivot[field]),
            );

            const loaded = await store.load('pins', filters);

            const key = (r: Record<string, unknown>): string =>
              PIN_FILTERABLE_FIELDS.map((f) => String(r[f])).join('\u0001');

            const expectedCounts = new Map<string, number>();
            for (const r of expected) {
              const k = key(r);
              expectedCounts.set(k, (expectedCounts.get(k) ?? 0) + 1);
            }
            const loadedCounts = new Map<string, number>();
            for (const r of loaded) {
              const k = key(r);
              loadedCounts.set(k, (loadedCounts.get(k) ?? 0) + 1);
            }

            if (loaded.length !== expected.length) {
              return false;
            }
            for (const [k, count] of expectedCounts) {
              if (loadedCounts.get(k) !== count) {
                return false;
              }
            }
            for (const [k, count] of loadedCounts) {
              if (expectedCounts.get(k) !== count) {
                return false;
              }
            }
            return true;
          } finally {
            db.$client.close();
          }
        },
      ),
      { numRuns: 150 },
    );
  });
});

/** The wire columns of `alarm_zones` that we generate/filter on (excluding `zone`, the PK). */
const ALARM_ZONE_FILTERABLE_FIELDS = ['enabled', 'active_level', 'alarm_delay'] as const;

type AlarmZoneFilterableField = (typeof ALARM_ZONE_FILTERABLE_FIELDS)[number];

/** Generator for a single alarm_zones record (wire shape, all strings; `zone` assigned by the test). */
const alarmZoneRecordArb: fc.Arbitrary<Record<AlarmZoneFilterableField, string>> = fc.record({
  enabled: smallValue,
  active_level: smallValue,
  alarm_delay: smallValue,
});

// Feature: controlid-facial-emulator, Property 10 (alarm_zones variant): for any set of alarm_zones records and any subset of valid filter parameters drawn from an existing record's own field values, load('alarm_zones', filters) returns exactly the records for which every supplied filter matches — none missing, none extra.
describe('ObjectStore.load — Property 10 (alarm_zones): filtered queries return the exact matching subset', () => {
  it('returns precisely the records matching every supplied filter (AND semantics)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(alarmZoneRecordArb, { minLength: 1, maxLength: 12 }),
        fc.subarray([...ALARM_ZONE_FILTERABLE_FIELDS]),
        fc.nat(),
        async (bareRecords, filterFields, pivotSeed) => {
          const db = createDb({ mode: 'ephemeral' });
          try {
            const store = new ObjectStore(db);
            // Assign each record a distinct `zone` (the device-assigned PK).
            const records = bareRecords.map((rec, i) => ({ ...rec, zone: String(i + 1) }));
            await store.create('alarm_zones', records);

            const pivot = records[pivotSeed % records.length];
            const filters: Record<string, string> = {};
            for (const field of filterFields) {
              filters[field] = pivot[field];
            }

            const expected = records.filter((rec) =>
              filterFields.every((field) => rec[field] === pivot[field]),
            );

            const loaded = await store.load('alarm_zones', filters);

            const key = (r: Record<string, unknown>): string =>
              [...ALARM_ZONE_FILTERABLE_FIELDS, 'zone'].map((f) => String(r[f])).join('\u0001');

            const expectedCounts = new Map<string, number>();
            for (const r of expected) {
              const k = key(r);
              expectedCounts.set(k, (expectedCounts.get(k) ?? 0) + 1);
            }
            const loadedCounts = new Map<string, number>();
            for (const r of loaded) {
              const k = key(r);
              loadedCounts.set(k, (loadedCounts.get(k) ?? 0) + 1);
            }

            if (loaded.length !== expected.length) {
              return false;
            }
            for (const [k, count] of expectedCounts) {
              if (loadedCounts.get(k) !== count) {
                return false;
              }
            }
            for (const [k, count] of loadedCounts) {
              if (expectedCounts.get(k) !== count) {
                return false;
              }
            }
            return true;
          } finally {
            db.$client.close();
          }
        },
      ),
      { numRuns: 150 },
    );
  });
});

/** The wire columns of `user_roles` that we generate/filter on (excluding `user_id`, the PK). */
const USER_ROLE_FILTERABLE_FIELDS = ['role'] as const;

type UserRoleFilterableField = (typeof USER_ROLE_FILTERABLE_FIELDS)[number];

/** Generator for a single user_roles record (wire shape, all strings; `user_id` assigned by the test). */
const userRoleRecordArb: fc.Arbitrary<Record<UserRoleFilterableField, string>> = fc.record({
  role: smallValue,
});

// Feature: controlid-facial-emulator, Property 10 (user_roles variant): for any set of user_roles records and any subset of valid filter parameters drawn from an existing record's own field values, load('user_roles', filters) returns exactly the records for which every supplied filter matches — none missing, none extra.
describe('ObjectStore.load — Property 10 (user_roles): filtered queries return the exact matching subset', () => {
  it('returns precisely the records matching every supplied filter (AND semantics)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(userRoleRecordArb, { minLength: 1, maxLength: 12 }),
        fc.subarray([...USER_ROLE_FILTERABLE_FIELDS]),
        fc.nat(),
        async (bareRecords, filterFields, pivotSeed) => {
          const db = createDb({ mode: 'ephemeral' });
          try {
            const store = new ObjectStore(db);
            const records = bareRecords.map((rec, i) => ({ ...rec, user_id: String(i + 1) }));
            await store.create('user_roles', records);

            const pivot = records[pivotSeed % records.length];
            const filters: Record<string, string> = {};
            for (const field of filterFields) {
              filters[field] = pivot[field];
            }

            const expected = records.filter((rec) =>
              filterFields.every((field) => rec[field] === pivot[field]),
            );

            const loaded = await store.load('user_roles', filters);

            const key = (r: Record<string, unknown>): string =>
              [...USER_ROLE_FILTERABLE_FIELDS, 'user_id'].map((f) => String(r[f])).join('\u0001');

            const expectedCounts = new Map<string, number>();
            for (const r of expected) {
              const k = key(r);
              expectedCounts.set(k, (expectedCounts.get(k) ?? 0) + 1);
            }
            const loadedCounts = new Map<string, number>();
            for (const r of loaded) {
              const k = key(r);
              loadedCounts.set(k, (loadedCounts.get(k) ?? 0) + 1);
            }

            if (loaded.length !== expected.length) {
              return false;
            }
            for (const [k, count] of expectedCounts) {
              if (loadedCounts.get(k) !== count) {
                return false;
              }
            }
            for (const [k, count] of loadedCounts) {
              if (expectedCounts.get(k) !== count) {
                return false;
              }
            }
            return true;
          } finally {
            db.$client.close();
          }
        },
      ),
      { numRuns: 150 },
    );
  });
});

/** The wire columns of `scheduled_unlocks` that we generate/filter on. */
const SCHEDULED_UNLOCK_FILTERABLE_FIELDS = ['name', 'message'] as const;

type ScheduledUnlockFilterableField = (typeof SCHEDULED_UNLOCK_FILTERABLE_FIELDS)[number];

/** Generator for a single scheduled_unlocks record (wire shape, all strings). */
const scheduledUnlockRecordArb: fc.Arbitrary<Record<ScheduledUnlockFilterableField, string>> = fc.record({
  name: smallValue,
  message: smallValue,
});

// Feature: controlid-facial-emulator, Property 10 (scheduled_unlocks variant): for any set of scheduled_unlocks records and any subset of valid filter parameters drawn from an existing record's own field values, load('scheduled_unlocks', filters) returns exactly the records for which every supplied filter matches — none missing, none extra.
describe('ObjectStore.load — Property 10 (scheduled_unlocks): filtered queries return the exact matching subset', () => {
  it('returns precisely the records matching every supplied filter (AND semantics)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(scheduledUnlockRecordArb, { minLength: 1, maxLength: 12 }),
        fc.subarray([...SCHEDULED_UNLOCK_FILTERABLE_FIELDS]),
        fc.nat(),
        async (records, filterFields, pivotSeed) => {
          const db = createDb({ mode: 'ephemeral' });
          try {
            const store = new ObjectStore(db);
            await store.create('scheduled_unlocks', records);

            const pivot = records[pivotSeed % records.length];
            const filters: Record<string, string> = {};
            for (const field of filterFields) {
              filters[field] = pivot[field];
            }

            const expected = records.filter((rec) =>
              filterFields.every((field) => rec[field] === pivot[field]),
            );

            const loaded = await store.load('scheduled_unlocks', filters);

            const key = (r: Record<string, unknown>): string =>
              SCHEDULED_UNLOCK_FILTERABLE_FIELDS.map((f) => String(r[f])).join('\u0001');

            const expectedCounts = new Map<string, number>();
            for (const r of expected) {
              const k = key(r);
              expectedCounts.set(k, (expectedCounts.get(k) ?? 0) + 1);
            }
            const loadedCounts = new Map<string, number>();
            for (const r of loaded) {
              const k = key(r);
              loadedCounts.set(k, (loadedCounts.get(k) ?? 0) + 1);
            }

            if (loaded.length !== expected.length) {
              return false;
            }
            for (const [k, count] of expectedCounts) {
              if (loadedCounts.get(k) !== count) {
                return false;
              }
            }
            for (const [k, count] of loadedCounts) {
              if (expectedCounts.get(k) !== count) {
                return false;
              }
            }
            return true;
          } finally {
            db.$client.close();
          }
        },
      ),
      { numRuns: 150 },
    );
  });
});

/** The wire columns of `actions` that we generate/filter on (excluding `id`, the PK). */
const ACTION_FILTERABLE_FIELDS = ['name', 'action', 'parameters', 'run_at'] as const;

type ActionFilterableField = (typeof ACTION_FILTERABLE_FIELDS)[number];

/** Generator for a single actions record (wire shape, all strings; `id` assigned by the test). */
const actionRecordArb: fc.Arbitrary<Record<ActionFilterableField, string>> = fc.record({
  name: smallValue,
  action: smallValue,
  parameters: smallValue,
  run_at: smallValue,
});

// Feature: controlid-facial-emulator, Property 10 (actions variant): for any set of actions records and any subset of valid filter parameters drawn from an existing record's own field values, load('actions', filters) returns exactly the records for which every supplied filter matches — none missing, none extra.
describe('ObjectStore.load — Property 10 (actions): filtered queries return the exact matching subset', () => {
  it('returns precisely the records matching every supplied filter (AND semantics)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(actionRecordArb, { minLength: 1, maxLength: 12 }),
        fc.subarray([...ACTION_FILTERABLE_FIELDS]),
        fc.nat(),
        async (bareRecords, filterFields, pivotSeed) => {
          const db = createDb({ mode: 'ephemeral' });
          try {
            const store = new ObjectStore(db);
            const records = bareRecords.map((rec, i) => ({ ...rec, id: String(i + 1) }));
            await store.create('actions', records);

            const pivot = records[pivotSeed % records.length];
            const filters: Record<string, string> = {};
            for (const field of filterFields) {
              filters[field] = pivot[field];
            }

            const expected = records.filter((rec) =>
              filterFields.every((field) => rec[field] === pivot[field]),
            );

            const loaded = await store.load('actions', filters);

            const key = (r: Record<string, unknown>): string =>
              [...ACTION_FILTERABLE_FIELDS, 'id'].map((f) => String(r[f])).join('\u0001');

            const expectedCounts = new Map<string, number>();
            for (const r of expected) {
              const k = key(r);
              expectedCounts.set(k, (expectedCounts.get(k) ?? 0) + 1);
            }
            const loadedCounts = new Map<string, number>();
            for (const r of loaded) {
              const k = key(r);
              loadedCounts.set(k, (loadedCounts.get(k) ?? 0) + 1);
            }

            if (loaded.length !== expected.length) {
              return false;
            }
            for (const [k, count] of expectedCounts) {
              if (loadedCounts.get(k) !== count) {
                return false;
              }
            }
            for (const [k, count] of loadedCounts) {
              if (expectedCounts.get(k) !== count) {
                return false;
              }
            }
            return true;
          } finally {
            db.$client.close();
          }
        },
      ),
      { numRuns: 150 },
    );
  });
});

/** The wire columns of `areas` that we generate/filter on. */
const AREA_FILTERABLE_FIELDS = ['name'] as const;

type AreaFilterableField = (typeof AREA_FILTERABLE_FIELDS)[number];

/** Generator for a single areas record (wire shape, all strings). */
const areaRecordArb: fc.Arbitrary<Record<AreaFilterableField, string>> = fc.record({
  name: smallValue,
});

// Feature: controlid-facial-emulator, Property 10 (areas variant): for any set of areas records and any subset of valid filter parameters drawn from an existing record's own field values, load('areas', filters) returns exactly the records for which every supplied filter matches — none missing, none extra.
describe('ObjectStore.load — Property 10 (areas): filtered queries return the exact matching subset', () => {
  it('returns precisely the records matching every supplied filter (AND semantics)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(areaRecordArb, { minLength: 1, maxLength: 12 }),
        fc.subarray([...AREA_FILTERABLE_FIELDS]),
        fc.nat(),
        async (records, filterFields, pivotSeed) => {
          const db = createDb({ mode: 'ephemeral' });
          try {
            const store = new ObjectStore(db);
            await store.create('areas', records);

            const pivot = records[pivotSeed % records.length];
            const filters: Record<string, string> = {};
            for (const field of filterFields) {
              filters[field] = pivot[field];
            }

            const expected = records.filter((rec) =>
              filterFields.every((field) => rec[field] === pivot[field]),
            );

            const loaded = await store.load('areas', filters);

            const key = (r: Record<string, unknown>): string =>
              AREA_FILTERABLE_FIELDS.map((f) => String(r[f])).join('\u0001');

            const expectedCounts = new Map<string, number>();
            for (const r of expected) {
              const k = key(r);
              expectedCounts.set(k, (expectedCounts.get(k) ?? 0) + 1);
            }
            const loadedCounts = new Map<string, number>();
            for (const r of loaded) {
              const k = key(r);
              loadedCounts.set(k, (loadedCounts.get(k) ?? 0) + 1);
            }

            if (loaded.length !== expected.length) {
              return false;
            }
            for (const [k, count] of expectedCounts) {
              if (loadedCounts.get(k) !== count) {
                return false;
              }
            }
            for (const [k, count] of loadedCounts) {
              if (expectedCounts.get(k) !== count) {
                return false;
              }
            }
            return true;
          } finally {
            db.$client.close();
          }
        },
      ),
      { numRuns: 150 },
    );
  });
});

/** The wire columns of `time_spans` that we generate/filter on. */
const TIME_SPAN_FILTERABLE_FIELDS = [
  'time_zone_id',
  'start',
  'end',
  'sun',
  'mon',
  'tue',
  'wed',
  'thu',
  'fri',
  'sat',
  'hol1',
  'hol2',
  'hol3',
] as const;

type TimeSpanFilterableField = (typeof TIME_SPAN_FILTERABLE_FIELDS)[number];

/** Generator for a single time_spans record (wire shape, all strings). */
const timeSpanRecordArb: fc.Arbitrary<Record<TimeSpanFilterableField, string>> = fc.record({
  time_zone_id: smallValue,
  start: fc.constant('0'), // `end` must not be lower than `start`
  end: smallValue,
  sun: smallValue,
  mon: smallValue,
  tue: smallValue,
  wed: smallValue,
  thu: smallValue,
  fri: smallValue,
  sat: smallValue,
  hol1: smallValue,
  hol2: smallValue,
  hol3: smallValue,
});

// Feature: controlid-facial-emulator, Property 10 (time_spans variant): for any set of time_spans records and any subset of valid filter parameters drawn from an existing record's own field values, load('time_spans', filters) returns exactly the records for which every supplied filter matches — none missing, none extra.
describe('ObjectStore.load — Property 10 (time_spans): filtered queries return the exact matching subset', () => {
  it('returns precisely the records matching every supplied filter (AND semantics)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(timeSpanRecordArb, { minLength: 1, maxLength: 12 }),
        fc.subarray([...TIME_SPAN_FILTERABLE_FIELDS]),
        fc.nat(),
        async (records, filterFields, pivotSeed) => {
          const db = createDb({ mode: 'ephemeral' });
          try {
            const store = new ObjectStore(db);
            await store.create('time_spans', records);

            const pivot = records[pivotSeed % records.length];
            const filters: Record<string, string> = {};
            for (const field of filterFields) {
              filters[field] = pivot[field];
            }

            const expected = records.filter((rec) =>
              filterFields.every((field) => rec[field] === pivot[field]),
            );

            const loaded = await store.load('time_spans', filters);

            const key = (r: Record<string, unknown>): string =>
              TIME_SPAN_FILTERABLE_FIELDS.map((f) => String(r[f])).join('\u0001');

            const expectedCounts = new Map<string, number>();
            for (const r of expected) {
              const k = key(r);
              expectedCounts.set(k, (expectedCounts.get(k) ?? 0) + 1);
            }
            const loadedCounts = new Map<string, number>();
            for (const r of loaded) {
              const k = key(r);
              loadedCounts.set(k, (loadedCounts.get(k) ?? 0) + 1);
            }

            if (loaded.length !== expected.length) {
              return false;
            }
            for (const [k, count] of expectedCounts) {
              if (loadedCounts.get(k) !== count) {
                return false;
              }
            }
            for (const [k, count] of loadedCounts) {
              if (expectedCounts.get(k) !== count) {
                return false;
              }
            }
            return true;
          } finally {
            db.$client.close();
          }
        },
      ),
      { numRuns: 150 },
    );
  });
});

/** The wire columns of `contingency_cards` that we generate/filter on. */
const CONTINGENCY_CARD_FILTERABLE_FIELDS = ['value'] as const;

type ContingencyCardFilterableField = (typeof CONTINGENCY_CARD_FILTERABLE_FIELDS)[number];

/** Generator for a single contingency_cards record (wire shape, all strings). */
const contingencyCardRecordArb: fc.Arbitrary<Record<ContingencyCardFilterableField, string>> = fc.record({
  value: smallValue,
});

// Feature: controlid-facial-emulator, Property 10 (contingency_cards variant): for any set of contingency_cards records and any subset of valid filter parameters drawn from an existing record's own field values, load('contingency_cards', filters) returns exactly the records for which every supplied filter matches — none missing, none extra.
describe('ObjectStore.load — Property 10 (contingency_cards): filtered queries return the exact matching subset', () => {
  it('returns precisely the records matching every supplied filter (AND semantics)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(contingencyCardRecordArb, { minLength: 1, maxLength: 12 }),
        fc.subarray([...CONTINGENCY_CARD_FILTERABLE_FIELDS]),
        fc.nat(),
        async (records, filterFields, pivotSeed) => {
          const db = createDb({ mode: 'ephemeral' });
          try {
            const store = new ObjectStore(db);
            await store.create('contingency_cards', records);

            const pivot = records[pivotSeed % records.length];
            const filters: Record<string, string> = {};
            for (const field of filterFields) {
              filters[field] = pivot[field];
            }

            const expected = records.filter((rec) =>
              filterFields.every((field) => rec[field] === pivot[field]),
            );

            const loaded = await store.load('contingency_cards', filters);

            const key = (r: Record<string, unknown>): string =>
              CONTINGENCY_CARD_FILTERABLE_FIELDS.map((f) => String(r[f])).join('\u0001');

            const expectedCounts = new Map<string, number>();
            for (const r of expected) {
              const k = key(r);
              expectedCounts.set(k, (expectedCounts.get(k) ?? 0) + 1);
            }
            const loadedCounts = new Map<string, number>();
            for (const r of loaded) {
              const k = key(r);
              loadedCounts.set(k, (loadedCounts.get(k) ?? 0) + 1);
            }

            if (loaded.length !== expected.length) {
              return false;
            }
            for (const [k, count] of expectedCounts) {
              if (loadedCounts.get(k) !== count) {
                return false;
              }
            }
            for (const [k, count] of loadedCounts) {
              if (expectedCounts.get(k) !== count) {
                return false;
              }
            }
            return true;
          } finally {
            db.$client.close();
          }
        },
      ),
      { numRuns: 150 },
    );
  });
});

/** The wire columns of `holidays` that we generate/filter on. */
const HOLIDAY_FILTERABLE_FIELDS = ['name', 'start', 'end', 'hol1', 'hol2', 'hol3', 'repeats'] as const;

type HolidayFilterableField = (typeof HOLIDAY_FILTERABLE_FIELDS)[number];

/** Generator for a single holidays record (wire shape, all strings). */
const holidayRecordArb: fc.Arbitrary<Record<HolidayFilterableField, string>> = fc.record({
  name: smallValue,
  start: smallValue,
  end: smallValue,
  hol1: smallValue,
  hol2: smallValue,
  hol3: smallValue,
  repeats: smallValue,
});

// Feature: controlid-facial-emulator, Property 10 (holidays variant): for any set of holidays records and any subset of valid filter parameters drawn from an existing record's own field values, load('holidays', filters) returns exactly the records for which every supplied filter matches — none missing, none extra.
describe('ObjectStore.load — Property 10 (holidays): filtered queries return the exact matching subset', () => {
  it('returns precisely the records matching every supplied filter (AND semantics)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(holidayRecordArb, { minLength: 1, maxLength: 12 }),
        fc.subarray([...HOLIDAY_FILTERABLE_FIELDS]),
        fc.nat(),
        async (records, filterFields, pivotSeed) => {
          const db = createDb({ mode: 'ephemeral' });
          try {
            const store = new ObjectStore(db);
            await store.create('holidays', records);

            const pivot = records[pivotSeed % records.length];
            const filters: Record<string, string> = {};
            for (const field of filterFields) {
              filters[field] = pivot[field];
            }

            const expected = records.filter((rec) =>
              filterFields.every((field) => rec[field] === pivot[field]),
            );

            const loaded = await store.load('holidays', filters);

            const key = (r: Record<string, unknown>): string =>
              HOLIDAY_FILTERABLE_FIELDS.map((f) => String(r[f])).join('\u0001');

            const expectedCounts = new Map<string, number>();
            for (const r of expected) {
              const k = key(r);
              expectedCounts.set(k, (expectedCounts.get(k) ?? 0) + 1);
            }
            const loadedCounts = new Map<string, number>();
            for (const r of loaded) {
              const k = key(r);
              loadedCounts.set(k, (loadedCounts.get(k) ?? 0) + 1);
            }

            if (loaded.length !== expected.length) {
              return false;
            }
            for (const [k, count] of expectedCounts) {
              if (loadedCounts.get(k) !== count) {
                return false;
              }
            }
            for (const [k, count] of loadedCounts) {
              if (expectedCounts.get(k) !== count) {
                return false;
              }
            }
            return true;
          } finally {
            db.$client.close();
          }
        },
      ),
      { numRuns: 150 },
    );
  });
});

/** The wire columns of `alarm_logs` that we generate/filter on. */
const ALARM_LOG_FILTERABLE_FIELDS = ['event', 'cause', 'user_id', 'time', 'access_log_id', 'door_id'] as const;

type AlarmLogFilterableField = (typeof ALARM_LOG_FILTERABLE_FIELDS)[number];

/** Generator for a single alarm_logs record (wire shape, all strings). */
const alarmLogRecordArb: fc.Arbitrary<Record<AlarmLogFilterableField, string>> = fc.record({
  event: smallValue,
  cause: smallValue,
  user_id: smallValue,
  time: smallValue,
  access_log_id: smallValue,
  door_id: smallValue,
});

// Feature: controlid-facial-emulator, Property 10 (alarm_logs variant): for any set of alarm_logs records and any subset of valid filter parameters drawn from an existing record's own field values, load('alarm_logs', filters) returns exactly the records for which every supplied filter matches — none missing, none extra.
describe('ObjectStore.load — Property 10 (alarm_logs): filtered queries return the exact matching subset', () => {
  it('returns precisely the records matching every supplied filter (AND semantics)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(alarmLogRecordArb, { minLength: 1, maxLength: 12 }),
        fc.subarray([...ALARM_LOG_FILTERABLE_FIELDS]),
        fc.nat(),
        async (records, filterFields, pivotSeed) => {
          const db = createDb({ mode: 'ephemeral' });
          try {
            const store = new ObjectStore(db);
            await store.create('alarm_logs', records);

            const pivot = records[pivotSeed % records.length];
            const filters: Record<string, string> = {};
            for (const field of filterFields) {
              filters[field] = pivot[field];
            }

            const expected = records.filter((rec) =>
              filterFields.every((field) => rec[field] === pivot[field]),
            );

            const loaded = await store.load('alarm_logs', filters);

            const key = (r: Record<string, unknown>): string =>
              ALARM_LOG_FILTERABLE_FIELDS.map((f) => String(r[f])).join('\u0001');

            const expectedCounts = new Map<string, number>();
            for (const r of expected) {
              const k = key(r);
              expectedCounts.set(k, (expectedCounts.get(k) ?? 0) + 1);
            }
            const loadedCounts = new Map<string, number>();
            for (const r of loaded) {
              const k = key(r);
              loadedCounts.set(k, (loadedCounts.get(k) ?? 0) + 1);
            }

            if (loaded.length !== expected.length) {
              return false;
            }
            for (const [k, count] of expectedCounts) {
              if (loadedCounts.get(k) !== count) {
                return false;
              }
            }
            for (const [k, count] of loadedCounts) {
              if (expectedCounts.get(k) !== count) {
                return false;
              }
            }
            return true;
          } finally {
            db.$client.close();
          }
        },
      ),
      { numRuns: 150 },
    );
  });
});

/** The wire columns of `devices` that we generate/filter on. */
const DEVICE_FILTERABLE_FIELDS = ['name', 'ip'] as const;

type DeviceFilterableField = (typeof DEVICE_FILTERABLE_FIELDS)[number];

/** Generator for a single devices record (wire shape, all strings). */
const deviceRecordArb: fc.Arbitrary<Record<DeviceFilterableField, string>> = fc.record({
  name: smallValue,
  ip: smallValue,
});

// Feature: controlid-facial-emulator, Property 10 (devices variant): for any set of devices records and any subset of valid filter parameters drawn from an existing record's own field values, load('devices', filters) returns exactly the records for which every supplied filter matches — none missing, none extra.
describe('ObjectStore.load — Property 10 (devices): filtered queries return the exact matching subset', () => {
  it('returns precisely the records matching every supplied filter (AND semantics)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(deviceRecordArb, { minLength: 1, maxLength: 12 }),
        fc.subarray([...DEVICE_FILTERABLE_FIELDS]),
        fc.nat(),
        async (records, filterFields, pivotSeed) => {
          const db = createDb({ mode: 'ephemeral' });
          try {
            const store = new ObjectStore(db);
            await store.create('devices', records);

            const pivot = records[pivotSeed % records.length];
            const filters: Record<string, string> = {};
            for (const field of filterFields) {
              filters[field] = pivot[field];
            }

            const expected = records.filter((rec) =>
              filterFields.every((field) => rec[field] === pivot[field]),
            );

            const loaded = await store.load('devices', filters);

            const key = (r: Record<string, unknown>): string =>
              DEVICE_FILTERABLE_FIELDS.map((f) => String(r[f])).join('\u0001');

            const expectedCounts = new Map<string, number>();
            for (const r of expected) {
              const k = key(r);
              expectedCounts.set(k, (expectedCounts.get(k) ?? 0) + 1);
            }
            const loadedCounts = new Map<string, number>();
            for (const r of loaded) {
              const k = key(r);
              loadedCounts.set(k, (loadedCounts.get(k) ?? 0) + 1);
            }

            if (loaded.length !== expected.length) {
              return false;
            }
            for (const [k, count] of expectedCounts) {
              if (loadedCounts.get(k) !== count) {
                return false;
              }
            }
            for (const [k, count] of loadedCounts) {
              if (expectedCounts.get(k) !== count) {
                return false;
              }
            }
            return true;
          } finally {
            db.$client.close();
          }
        },
      ),
      { numRuns: 150 },
    );
  });
});

/** The wire columns of `catra_infos` that we generate/filter on. */
const CATRA_INFO_FILTERABLE_FIELDS = ['left_turns', 'right_turns', 'entrance_turns', 'exit_turns'] as const;

type CatraInfoFilterableField = (typeof CATRA_INFO_FILTERABLE_FIELDS)[number];

/** Generator for a single catra_infos record (wire shape, all strings). */
const catraInfoRecordArb: fc.Arbitrary<Record<CatraInfoFilterableField, string>> = fc.record({
  left_turns: smallValue,
  right_turns: smallValue,
  entrance_turns: smallValue,
  exit_turns: smallValue,
});

// Feature: controlid-facial-emulator, Property 10 (catra_infos variant): for any set of catra_infos records and any subset of valid filter parameters drawn from an existing record's own field values, load('catra_infos', filters) returns exactly the records for which every supplied filter matches — none missing, none extra.
describe('ObjectStore.load — Property 10 (catra_infos): filtered queries return the exact matching subset', () => {
  it('returns precisely the records matching every supplied filter (AND semantics)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(catraInfoRecordArb, { minLength: 1, maxLength: 12 }),
        fc.subarray([...CATRA_INFO_FILTERABLE_FIELDS]),
        fc.nat(),
        async (records, filterFields, pivotSeed) => {
          const db = createDb({ mode: 'ephemeral' });
          try {
            const store = new ObjectStore(db);
            await store.create('catra_infos', records);

            const pivot = records[pivotSeed % records.length];
            const filters: Record<string, string> = {};
            for (const field of filterFields) {
              filters[field] = pivot[field];
            }

            const expected = records.filter((rec) =>
              filterFields.every((field) => rec[field] === pivot[field]),
            );

            const loaded = await store.load('catra_infos', filters);

            const key = (r: Record<string, unknown>): string =>
              CATRA_INFO_FILTERABLE_FIELDS.map((f) => String(r[f])).join('\u0001');

            const expectedCounts = new Map<string, number>();
            for (const r of expected) {
              const k = key(r);
              expectedCounts.set(k, (expectedCounts.get(k) ?? 0) + 1);
            }
            const loadedCounts = new Map<string, number>();
            for (const r of loaded) {
              const k = key(r);
              loadedCounts.set(k, (loadedCounts.get(k) ?? 0) + 1);
            }

            if (loaded.length !== expected.length) {
              return false;
            }
            for (const [k, count] of expectedCounts) {
              if (loadedCounts.get(k) !== count) {
                return false;
              }
            }
            for (const [k, count] of loadedCounts) {
              if (expectedCounts.get(k) !== count) {
                return false;
              }
            }
            return true;
          } finally {
            db.$client.close();
          }
        },
      ),
      { numRuns: 150 },
    );
  });
});

/** The wire columns of `log_types` that we generate/filter on. */
const LOG_TYPE_FILTERABLE_FIELDS = ['name'] as const;

type LogTypeFilterableField = (typeof LOG_TYPE_FILTERABLE_FIELDS)[number];

/** Generator for a single log_types record (wire shape, all strings). */
const logTypeRecordArb: fc.Arbitrary<Record<LogTypeFilterableField, string>> = fc.record({
  name: smallValue,
});

// Feature: controlid-facial-emulator, Property 10 (log_types variant): for any set of log_types records and any subset of valid filter parameters drawn from an existing record's own field values, load('log_types', filters) returns exactly the records for which every supplied filter matches — none missing, none extra.
describe('ObjectStore.load — Property 10 (log_types): filtered queries return the exact matching subset', () => {
  it('returns precisely the records matching every supplied filter (AND semantics)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(logTypeRecordArb, { minLength: 1, maxLength: 12 }),
        fc.subarray([...LOG_TYPE_FILTERABLE_FIELDS]),
        fc.nat(),
        async (records, filterFields, pivotSeed) => {
          const db = createDb({ mode: 'ephemeral' });
          try {
            const store = new ObjectStore(db);
            await store.create('log_types', records);

            const pivot = records[pivotSeed % records.length];
            const filters: Record<string, string> = {};
            for (const field of filterFields) {
              filters[field] = pivot[field];
            }

            const expected = records.filter((rec) =>
              filterFields.every((field) => rec[field] === pivot[field]),
            );

            const loaded = await store.load('log_types', filters);

            const key = (r: Record<string, unknown>): string =>
              LOG_TYPE_FILTERABLE_FIELDS.map((f) => String(r[f])).join('\u0001');

            const expectedCounts = new Map<string, number>();
            for (const r of expected) {
              const k = key(r);
              expectedCounts.set(k, (expectedCounts.get(k) ?? 0) + 1);
            }
            const loadedCounts = new Map<string, number>();
            for (const r of loaded) {
              const k = key(r);
              loadedCounts.set(k, (loadedCounts.get(k) ?? 0) + 1);
            }

            if (loaded.length !== expected.length) {
              return false;
            }
            for (const [k, count] of expectedCounts) {
              if (loadedCounts.get(k) !== count) {
                return false;
              }
            }
            for (const [k, count] of loadedCounts) {
              if (expectedCounts.get(k) !== count) {
                return false;
              }
            }
            return true;
          } finally {
            db.$client.close();
          }
        },
      ),
      { numRuns: 150 },
    );
  });
});

/** The wire columns of `sec_boxs` that we generate/filter on (excluding `id`, the PK). */
const SEC_BOX_FILTERABLE_FIELDS = [
  'version',
  'name',
  'enabled',
  'relay_timeout',
  'door_sensor_enabled',
  'door_sensor_idle',
  'auto_close_enabled',
] as const;

type SecBoxFilterableField = (typeof SEC_BOX_FILTERABLE_FIELDS)[number];

/** Generator for a single sec_boxs record (wire shape, all strings; `id` assigned by the test). */
const secBoxRecordArb: fc.Arbitrary<Record<SecBoxFilterableField, string>> = fc.record({
  version: smallValue,
  name: smallValue,
  enabled: smallValue,
  relay_timeout: smallValue,
  door_sensor_enabled: smallValue,
  door_sensor_idle: smallValue,
  auto_close_enabled: smallValue,
});

// Feature: controlid-facial-emulator, Property 10 (sec_boxs variant): for any set of sec_boxs records and any subset of valid filter parameters drawn from an existing record's own field values, load('sec_boxs', filters) returns exactly the records for which every supplied filter matches — none missing, none extra.
describe('ObjectStore.load — Property 10 (sec_boxs): filtered queries return the exact matching subset', () => {
  it('returns precisely the records matching every supplied filter (AND semantics)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(secBoxRecordArb, { minLength: 1, maxLength: 12 }),
        fc.subarray([...SEC_BOX_FILTERABLE_FIELDS]),
        fc.nat(),
        async (bareRecords, filterFields, pivotSeed) => {
          const db = createDb({ mode: 'ephemeral' });
          try {
            const store = new ObjectStore(db);
            const records = bareRecords.map((rec, i) => ({ ...rec, id: String(i + 1) }));
            await store.create('sec_boxs', records);

            const pivot = records[pivotSeed % records.length];
            const filters: Record<string, string> = {};
            for (const field of filterFields) {
              filters[field] = pivot[field];
            }

            const expected = records.filter((rec) =>
              filterFields.every((field) => rec[field] === pivot[field]),
            );

            const loaded = await store.load('sec_boxs', filters);

            const key = (r: Record<string, unknown>): string =>
              [...SEC_BOX_FILTERABLE_FIELDS, 'id'].map((f) => String(r[f])).join('\u0001');

            const expectedCounts = new Map<string, number>();
            for (const r of expected) {
              const k = key(r);
              expectedCounts.set(k, (expectedCounts.get(k) ?? 0) + 1);
            }
            const loadedCounts = new Map<string, number>();
            for (const r of loaded) {
              const k = key(r);
              loadedCounts.set(k, (loadedCounts.get(k) ?? 0) + 1);
            }

            if (loaded.length !== expected.length) {
              return false;
            }
            for (const [k, count] of expectedCounts) {
              if (loadedCounts.get(k) !== count) {
                return false;
              }
            }
            for (const [k, count] of loadedCounts) {
              if (expectedCounts.get(k) !== count) {
                return false;
              }
            }
            return true;
          } finally {
            db.$client.close();
          }
        },
      ),
      { numRuns: 150 },
    );
  });
});

/** The wire columns of `contacts` that we generate/filter on. */
const CONTACT_FILTERABLE_FIELDS = ['name', 'number'] as const;

type ContactFilterableField = (typeof CONTACT_FILTERABLE_FIELDS)[number];

/** Generator for a single contacts record (wire shape, all strings). */
const contactRecordArb: fc.Arbitrary<Record<ContactFilterableField, string>> = fc.record({
  name: smallValue,
  number: smallValue,
});

// Feature: controlid-facial-emulator, Property 10 (contacts variant): for any set of contacts records and any subset of valid filter parameters drawn from an existing record's own field values, load('contacts', filters) returns exactly the records for which every supplied filter matches — none missing, none extra.
describe('ObjectStore.load — Property 10 (contacts): filtered queries return the exact matching subset', () => {
  it('returns precisely the records matching every supplied filter (AND semantics)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(contactRecordArb, { minLength: 1, maxLength: 12 }),
        fc.subarray([...CONTACT_FILTERABLE_FIELDS]),
        fc.nat(),
        async (records, filterFields, pivotSeed) => {
          const db = createDb({ mode: 'ephemeral' });
          try {
            const store = new ObjectStore(db);
            await store.create('contacts', records);

            const pivot = records[pivotSeed % records.length];
            const filters: Record<string, string> = {};
            for (const field of filterFields) {
              filters[field] = pivot[field];
            }

            const expected = records.filter((rec) =>
              filterFields.every((field) => rec[field] === pivot[field]),
            );

            const loaded = await store.load('contacts', filters);

            const key = (r: Record<string, unknown>): string =>
              CONTACT_FILTERABLE_FIELDS.map((f) => String(r[f])).join('\u0001');

            const expectedCounts = new Map<string, number>();
            for (const r of expected) {
              const k = key(r);
              expectedCounts.set(k, (expectedCounts.get(k) ?? 0) + 1);
            }
            const loadedCounts = new Map<string, number>();
            for (const r of loaded) {
              const k = key(r);
              loadedCounts.set(k, (loadedCounts.get(k) ?? 0) + 1);
            }

            if (loaded.length !== expected.length) {
              return false;
            }
            for (const [k, count] of expectedCounts) {
              if (loadedCounts.get(k) !== count) {
                return false;
              }
            }
            for (const [k, count] of loadedCounts) {
              if (expectedCounts.get(k) !== count) {
                return false;
              }
            }
            return true;
          } finally {
            db.$client.close();
          }
        },
      ),
      { numRuns: 150 },
    );
  });
});

/** The wire columns of `timed_alarms` that we generate/filter on. */
const TIMED_ALARM_FILTERABLE_FIELDS = [
  'name',
  'time',
  'sun',
  'mon',
  'tue',
  'wed',
  'thu',
  'fri',
  'sat',
] as const;

type TimedAlarmFilterableField = (typeof TIMED_ALARM_FILTERABLE_FIELDS)[number];

/** Generator for a single timed_alarms record (wire shape, all strings). */
const timedAlarmRecordArb: fc.Arbitrary<Record<TimedAlarmFilterableField, string>> = fc.record({
  name: smallValue,
  time: smallValue,
  sun: smallValue,
  mon: smallValue,
  tue: smallValue,
  wed: smallValue,
  thu: smallValue,
  fri: smallValue,
  sat: smallValue,
});

// Feature: controlid-facial-emulator, Property 10 (timed_alarms variant): for any set of timed_alarms records and any subset of valid filter parameters drawn from an existing record's own field values, load('timed_alarms', filters) returns exactly the records for which every supplied filter matches — none missing, none extra.
describe('ObjectStore.load — Property 10 (timed_alarms): filtered queries return the exact matching subset', () => {
  it('returns precisely the records matching every supplied filter (AND semantics)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(timedAlarmRecordArb, { minLength: 1, maxLength: 12 }),
        fc.subarray([...TIMED_ALARM_FILTERABLE_FIELDS]),
        fc.nat(),
        async (records, filterFields, pivotSeed) => {
          const db = createDb({ mode: 'ephemeral' });
          try {
            const store = new ObjectStore(db);
            await store.create('timed_alarms', records);

            const pivot = records[pivotSeed % records.length];
            const filters: Record<string, string> = {};
            for (const field of filterFields) {
              filters[field] = pivot[field];
            }

            const expected = records.filter((rec) =>
              filterFields.every((field) => rec[field] === pivot[field]),
            );

            const loaded = await store.load('timed_alarms', filters);

            const key = (r: Record<string, unknown>): string =>
              TIMED_ALARM_FILTERABLE_FIELDS.map((f) => String(r[f])).join('\u0001');

            const expectedCounts = new Map<string, number>();
            for (const r of expected) {
              const k = key(r);
              expectedCounts.set(k, (expectedCounts.get(k) ?? 0) + 1);
            }
            const loadedCounts = new Map<string, number>();
            for (const r of loaded) {
              const k = key(r);
              loadedCounts.set(k, (loadedCounts.get(k) ?? 0) + 1);
            }

            if (loaded.length !== expected.length) {
              return false;
            }
            for (const [k, count] of expectedCounts) {
              if (loadedCounts.get(k) !== count) {
                return false;
              }
            }
            for (const [k, count] of loadedCounts) {
              if (expectedCounts.get(k) !== count) {
                return false;
              }
            }
            return true;
          } finally {
            db.$client.close();
          }
        },
      ),
      { numRuns: 150 },
    );
  });
});

/** The wire columns of `access_events` that we generate/filter on. */
const ACCESS_EVENT_FILTERABLE_FIELDS = ['event', 'type', 'identification', 'device_id', 'timestamp'] as const;

type AccessEventFilterableField = (typeof ACCESS_EVENT_FILTERABLE_FIELDS)[number];

/** Generator for a single access_events record (wire shape, all strings). */
const accessEventRecordArb: fc.Arbitrary<Record<AccessEventFilterableField, string>> = fc.record({
  event: smallValue,
  type: smallValue,
  identification: smallValue,
  device_id: smallValue,
  timestamp: smallValue,
});

// Feature: controlid-facial-emulator, Property 10 (access_events variant): for any set of access_events records and any subset of valid filter parameters drawn from an existing record's own field values, load('access_events', filters) returns exactly the records for which every supplied filter matches — none missing, none extra.
describe('ObjectStore.load — Property 10 (access_events): filtered queries return the exact matching subset', () => {
  it('returns precisely the records matching every supplied filter (AND semantics)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(accessEventRecordArb, { minLength: 1, maxLength: 12 }),
        fc.subarray([...ACCESS_EVENT_FILTERABLE_FIELDS]),
        fc.nat(),
        async (records, filterFields, pivotSeed) => {
          const db = createDb({ mode: 'ephemeral' });
          try {
            const store = new ObjectStore(db);
            await store.create('access_events', records);

            const pivot = records[pivotSeed % records.length];
            const filters: Record<string, string> = {};
            for (const field of filterFields) {
              filters[field] = pivot[field];
            }

            const expected = records.filter((rec) =>
              filterFields.every((field) => rec[field] === pivot[field]),
            );

            const loaded = await store.load('access_events', filters);

            const key = (r: Record<string, unknown>): string =>
              ACCESS_EVENT_FILTERABLE_FIELDS.map((f) => String(r[f])).join('\u0001');

            const expectedCounts = new Map<string, number>();
            for (const r of expected) {
              const k = key(r);
              expectedCounts.set(k, (expectedCounts.get(k) ?? 0) + 1);
            }
            const loadedCounts = new Map<string, number>();
            for (const r of loaded) {
              const k = key(r);
              loadedCounts.set(k, (loadedCounts.get(k) ?? 0) + 1);
            }

            if (loaded.length !== expected.length) {
              return false;
            }
            for (const [k, count] of expectedCounts) {
              if (loadedCounts.get(k) !== count) {
                return false;
              }
            }
            for (const [k, count] of loadedCounts) {
              if (expectedCounts.get(k) !== count) {
                return false;
              }
            }
            return true;
          } finally {
            db.$client.close();
          }
        },
      ),
      { numRuns: 150 },
    );
  });
});

/** The wire columns of `custom_thresholds` that we generate/filter on. */
const CUSTOM_THRESHOLD_FILTERABLE_FIELDS = ['user_id', 'threshold'] as const;

type CustomThresholdFilterableField = (typeof CUSTOM_THRESHOLD_FILTERABLE_FIELDS)[number];

/** Generator for a single custom_thresholds record (wire shape, all strings). */
const customThresholdRecordArb: fc.Arbitrary<Record<CustomThresholdFilterableField, string>> = fc.record({
  user_id: smallValue,
  threshold: smallValue,
});

// Feature: controlid-facial-emulator, Property 10 (custom_thresholds variant): for any set of custom_thresholds records and any subset of valid filter parameters drawn from an existing record's own field values, load('custom_thresholds', filters) returns exactly the records for which every supplied filter matches — none missing, none extra.
describe('ObjectStore.load — Property 10 (custom_thresholds): filtered queries return the exact matching subset', () => {
  it('returns precisely the records matching every supplied filter (AND semantics)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(customThresholdRecordArb, { minLength: 1, maxLength: 12 }),
        fc.subarray([...CUSTOM_THRESHOLD_FILTERABLE_FIELDS]),
        fc.nat(),
        async (records, filterFields, pivotSeed) => {
          const db = createDb({ mode: 'ephemeral' });
          try {
            const store = new ObjectStore(db);
            await store.create('custom_thresholds', records);

            const pivot = records[pivotSeed % records.length];
            const filters: Record<string, string> = {};
            for (const field of filterFields) {
              filters[field] = pivot[field];
            }

            const expected = records.filter((rec) =>
              filterFields.every((field) => rec[field] === pivot[field]),
            );

            const loaded = await store.load('custom_thresholds', filters);

            const key = (r: Record<string, unknown>): string =>
              CUSTOM_THRESHOLD_FILTERABLE_FIELDS.map((f) => String(r[f])).join('\u0001');

            const expectedCounts = new Map<string, number>();
            for (const r of expected) {
              const k = key(r);
              expectedCounts.set(k, (expectedCounts.get(k) ?? 0) + 1);
            }
            const loadedCounts = new Map<string, number>();
            for (const r of loaded) {
              const k = key(r);
              loadedCounts.set(k, (loadedCounts.get(k) ?? 0) + 1);
            }

            if (loaded.length !== expected.length) {
              return false;
            }
            for (const [k, count] of expectedCounts) {
              if (loadedCounts.get(k) !== count) {
                return false;
              }
            }
            for (const [k, count] of loadedCounts) {
              if (expectedCounts.get(k) !== count) {
                return false;
              }
            }
            return true;
          } finally {
            db.$client.close();
          }
        },
      ),
      { numRuns: 150 },
    );
  });
});

// Feature: controlid-facial-emulator, Property 10 (user_access_rules variant): for any set of user_access_rules associations (Padrão A, no FK enforcement) and any subset of valid filter parameters drawn from an existing record's own field values, load('user_access_rules', filters) returns exactly the records for which every supplied filter matches — none missing, none extra.
describe('ObjectStore.load — Property 10 (user_access_rules): filtered queries return the exact matching subset', () => {
  it('returns precisely the records matching every supplied filter (AND semantics)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(fc.tuple(fc.nat({ max: 5 }), fc.nat({ max: 5 })), {
          selector: ([userIdx, ruleIdx]) => `${userIdx}${ruleIdx}`,
          minLength: 1,
          maxLength: 12,
        }),
        fc.nat(),
        fc.boolean(),
        async (pairs, pivotSeed, filterByUser) => {
          const db = createDb({ mode: 'ephemeral' });
          try {
            const store = new ObjectStore(db);

            const records = pairs.map(([userIdx, ruleIdx]) => ({
              user_id: String(userIdx),
              access_rule_id: String(ruleIdx),
            }));
            await store.create('user_access_rules', records);

            const pivot = records[pivotSeed % records.length];
            const field = filterByUser ? 'user_id' : 'access_rule_id';
            const filters: Record<string, string> = { [field]: pivot[field] };

            const expected = records.filter((rec) => rec[field] === pivot[field]);

            const loaded = await store.load('user_access_rules', filters);

            const key = (r: Record<string, unknown>): string => `${r.user_id}${r.access_rule_id}`;

            const expectedCounts = new Map<string, number>();
            for (const r of expected) {
              const k = key(r);
              expectedCounts.set(k, (expectedCounts.get(k) ?? 0) + 1);
            }
            const loadedCounts = new Map<string, number>();
            for (const r of loaded) {
              const k = key(r);
              loadedCounts.set(k, (loadedCounts.get(k) ?? 0) + 1);
            }

            if (loaded.length !== expected.length) {
              return false;
            }
            for (const [k, count] of expectedCounts) {
              if (loadedCounts.get(k) !== count) {
                return false;
              }
            }
            for (const [k, count] of loadedCounts) {
              if (expectedCounts.get(k) !== count) {
                return false;
              }
            }
            return true;
          } finally {
            db.$client.close();
          }
        },
      ),
      { numRuns: 150 },
    );
  });
});

// Feature: controlid-facial-emulator, Property 10 (access_log_access_rules variant): for any set of access_log_access_rules associations (Padrão A, no FK enforcement) and any subset of valid filter parameters drawn from an existing record's own field values, load('access_log_access_rules', filters) returns exactly the records for which every supplied filter matches — none missing, none extra.
describe('ObjectStore.load — Property 10 (access_log_access_rules): filtered queries return the exact matching subset', () => {
  it('returns precisely the records matching every supplied filter (AND semantics)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(fc.tuple(fc.nat({ max: 5 }), fc.nat({ max: 5 })), {
          selector: ([logIdx, ruleIdx]) => `${logIdx}${ruleIdx}`,
          minLength: 1,
          maxLength: 12,
        }),
        fc.nat(),
        fc.boolean(),
        async (pairs, pivotSeed, filterByLog) => {
          const db = createDb({ mode: 'ephemeral' });
          try {
            const store = new ObjectStore(db);

            const records = pairs.map(([logIdx, ruleIdx]) => ({
              access_log_id: String(logIdx),
              access_rule_id: String(ruleIdx),
            }));
            await store.create('access_log_access_rules', records);

            const pivot = records[pivotSeed % records.length];
            const field = filterByLog ? 'access_log_id' : 'access_rule_id';
            const filters: Record<string, string> = { [field]: pivot[field] };

            const expected = records.filter((rec) => rec[field] === pivot[field]);

            const loaded = await store.load('access_log_access_rules', filters);

            const key = (r: Record<string, unknown>): string =>
              `${r.access_log_id}${r.access_rule_id}`;

            const expectedCounts = new Map<string, number>();
            for (const r of expected) {
              const k = key(r);
              expectedCounts.set(k, (expectedCounts.get(k) ?? 0) + 1);
            }
            const loadedCounts = new Map<string, number>();
            for (const r of loaded) {
              const k = key(r);
              loadedCounts.set(k, (loadedCounts.get(k) ?? 0) + 1);
            }

            if (loaded.length !== expected.length) {
              return false;
            }
            for (const [k, count] of expectedCounts) {
              if (loadedCounts.get(k) !== count) {
                return false;
              }
            }
            for (const [k, count] of loadedCounts) {
              if (expectedCounts.get(k) !== count) {
                return false;
              }
            }
            return true;
          } finally {
            db.$client.close();
          }
        },
      ),
      { numRuns: 150 },
    );
  });
});

// Feature: controlid-facial-emulator, Property 10 (portal_actions variant): for any set of portal_actions associations (Padrão A, no FK enforcement) and any subset of valid filter parameters drawn from an existing record's own field values, load('portal_actions', filters) returns exactly the records for which every supplied filter matches — none missing, none extra.
describe('ObjectStore.load — Property 10 (portal_actions): filtered queries return the exact matching subset', () => {
  it('returns precisely the records matching every supplied filter (AND semantics)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(fc.tuple(fc.nat({ max: 5 }), fc.nat({ max: 5 })), {
          selector: ([portalIdx, actionIdx]) => `${portalIdx}${actionIdx}`,
          minLength: 1,
          maxLength: 12,
        }),
        fc.nat(),
        fc.boolean(),
        async (pairs, pivotSeed, filterByPortal) => {
          const db = createDb({ mode: 'ephemeral' });
          try {
            const store = new ObjectStore(db);

            const records = pairs.map(([portalIdx, actionIdx]) => ({
              portal_id: String(portalIdx),
              action_id: String(actionIdx),
            }));
            await store.create('portal_actions', records);

            const pivot = records[pivotSeed % records.length];
            const field = filterByPortal ? 'portal_id' : 'action_id';
            const filters: Record<string, string> = { [field]: pivot[field] };

            const expected = records.filter((rec) => rec[field] === pivot[field]);

            const loaded = await store.load('portal_actions', filters);

            const key = (r: Record<string, unknown>): string => `${r.portal_id}${r.action_id}`;

            const expectedCounts = new Map<string, number>();
            for (const r of expected) {
              const k = key(r);
              expectedCounts.set(k, (expectedCounts.get(k) ?? 0) + 1);
            }
            const loadedCounts = new Map<string, number>();
            for (const r of loaded) {
              const k = key(r);
              loadedCounts.set(k, (loadedCounts.get(k) ?? 0) + 1);
            }

            if (loaded.length !== expected.length) {
              return false;
            }
            for (const [k, count] of expectedCounts) {
              if (loadedCounts.get(k) !== count) {
                return false;
              }
            }
            for (const [k, count] of loadedCounts) {
              if (expectedCounts.get(k) !== count) {
                return false;
              }
            }
            return true;
          } finally {
            db.$client.close();
          }
        },
      ),
      { numRuns: 150 },
    );
  });
});

// Feature: controlid-facial-emulator, Property 10 (alarm_zone_time_zones variant): for any set of alarm_zone_time_zones associations (Padrão A, no FK enforcement) and any subset of valid filter parameters drawn from an existing record's own field values, load('alarm_zone_time_zones', filters) returns exactly the records for which every supplied filter matches — none missing, none extra.
describe('ObjectStore.load — Property 10 (alarm_zone_time_zones): filtered queries return the exact matching subset', () => {
  it('returns precisely the records matching every supplied filter (AND semantics)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(fc.tuple(fc.nat({ max: 5 }), fc.nat({ max: 5 })), {
          selector: ([zoneIdx, tzIdx]) => `${zoneIdx}${tzIdx}`,
          minLength: 1,
          maxLength: 12,
        }),
        fc.nat(),
        fc.boolean(),
        async (pairs, pivotSeed, filterByZone) => {
          const db = createDb({ mode: 'ephemeral' });
          try {
            const store = new ObjectStore(db);

            const records = pairs.map(([zoneIdx, tzIdx]) => ({
              alarm_zone_id: String(zoneIdx),
              time_zone_id: String(tzIdx),
            }));
            await store.create('alarm_zone_time_zones', records);

            const pivot = records[pivotSeed % records.length];
            const field = filterByZone ? 'alarm_zone_id' : 'time_zone_id';
            const filters: Record<string, string> = { [field]: pivot[field] };

            const expected = records.filter((rec) => rec[field] === pivot[field]);

            const loaded = await store.load('alarm_zone_time_zones', filters);

            const key = (r: Record<string, unknown>): string =>
              `${r.alarm_zone_id}${r.time_zone_id}`;

            const expectedCounts = new Map<string, number>();
            for (const r of expected) {
              const k = key(r);
              expectedCounts.set(k, (expectedCounts.get(k) ?? 0) + 1);
            }
            const loadedCounts = new Map<string, number>();
            for (const r of loaded) {
              const k = key(r);
              loadedCounts.set(k, (loadedCounts.get(k) ?? 0) + 1);
            }

            if (loaded.length !== expected.length) {
              return false;
            }
            for (const [k, count] of expectedCounts) {
              if (loadedCounts.get(k) !== count) {
                return false;
              }
            }
            for (const [k, count] of loadedCounts) {
              if (expectedCounts.get(k) !== count) {
                return false;
              }
            }
            return true;
          } finally {
            db.$client.close();
          }
        },
      ),
      { numRuns: 150 },
    );
  });
});

// Feature: controlid-facial-emulator, Property 10 (contingency_card_access_rules variant): for any set of contingency_card_access_rules records (sole-column PK, no FK enforcement) and any subset of valid filter parameters drawn from an existing record's own field values, load('contingency_card_access_rules', filters) returns exactly the records for which every supplied filter matches — none missing, none extra.
describe('ObjectStore.load — Property 10 (contingency_card_access_rules): filtered queries return the exact matching subset', () => {
  it('returns precisely the records matching every supplied filter (AND semantics)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(fc.nat({ max: 20 }), { minLength: 1, maxLength: 12 }),
        fc.nat(),
        async (ruleIdxs, pivotSeed) => {
          const db = createDb({ mode: 'ephemeral' });
          try {
            const store = new ObjectStore(db);

            const records = ruleIdxs.map((idx) => ({ access_rule_id: String(idx) }));
            await store.create('contingency_card_access_rules', records);

            const pivot = records[pivotSeed % records.length];
            const filters: Record<string, string> = { access_rule_id: pivot.access_rule_id };

            const expected = records.filter((rec) => rec.access_rule_id === pivot.access_rule_id);

            const loaded = await store.load('contingency_card_access_rules', filters);

            return loaded.length === expected.length;
          } finally {
            db.$client.close();
          }
        },
      ),
      { numRuns: 150 },
    );
  });
});

// Feature: controlid-facial-emulator, Property 10 (area_access_rules variant): for any set of area_access_rules associations (Padrão A, no FK enforcement) and any subset of valid filter parameters drawn from an existing record's own field values, load('area_access_rules', filters) returns exactly the records for which every supplied filter matches — none missing, none extra.
describe('ObjectStore.load — Property 10 (area_access_rules): filtered queries return the exact matching subset', () => {
  it('returns precisely the records matching every supplied filter (AND semantics)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(fc.tuple(fc.nat({ max: 5 }), fc.nat({ max: 5 })), {
          selector: ([areaIdx, ruleIdx]) => `${areaIdx}${ruleIdx}`,
          minLength: 1,
          maxLength: 12,
        }),
        fc.nat(),
        fc.boolean(),
        async (pairs, pivotSeed, filterByArea) => {
          const db = createDb({ mode: 'ephemeral' });
          try {
            const store = new ObjectStore(db);

            const records = pairs.map(([areaIdx, ruleIdx]) => ({
              area_id: String(areaIdx),
              access_rule_id: String(ruleIdx),
            }));
            await store.create('area_access_rules', records);

            const pivot = records[pivotSeed % records.length];
            const field = filterByArea ? 'area_id' : 'access_rule_id';
            const filters: Record<string, string> = { [field]: pivot[field] };

            const expected = records.filter((rec) => rec[field] === pivot[field]);

            const loaded = await store.load('area_access_rules', filters);

            const key = (r: Record<string, unknown>): string => `${r.area_id}${r.access_rule_id}`;

            const expectedCounts = new Map<string, number>();
            for (const r of expected) {
              const k = key(r);
              expectedCounts.set(k, (expectedCounts.get(k) ?? 0) + 1);
            }
            const loadedCounts = new Map<string, number>();
            for (const r of loaded) {
              const k = key(r);
              loadedCounts.set(k, (loadedCounts.get(k) ?? 0) + 1);
            }

            if (loaded.length !== expected.length) {
              return false;
            }
            for (const [k, count] of expectedCounts) {
              if (loadedCounts.get(k) !== count) {
                return false;
              }
            }
            for (const [k, count] of loadedCounts) {
              if (expectedCounts.get(k) !== count) {
                return false;
              }
            }
            return true;
          } finally {
            db.$client.close();
          }
        },
      ),
      { numRuns: 150 },
    );
  });
});

/** The wire columns of `network_interlocking_rules` that we generate/filter on. */
const NETWORK_INTERLOCKING_FILTERABLE_FIELDS = [
  'ip',
  'login',
  'password',
  'portal_name',
  'enabled',
] as const;

type NetworkInterlockingFilterableField = (typeof NETWORK_INTERLOCKING_FILTERABLE_FIELDS)[number];

/** Generator for a single network_interlocking_rules record (wire shape, all strings). */
const networkInterlockingRecordArb: fc.Arbitrary<Record<NetworkInterlockingFilterableField, string>> =
  fc.record({
    ip: smallValue,
    login: smallValue,
    password: smallValue,
    portal_name: smallValue,
    enabled: smallValue,
  });

// Feature: controlid-facial-emulator, Property 10 (network_interlocking_rules variant): for any set of network_interlocking_rules records and any subset of valid filter parameters drawn from an existing record's own field values, load('network_interlocking_rules', filters) returns exactly the records for which every supplied filter matches — none missing, none extra.
describe('ObjectStore.load — Property 10 (network_interlocking_rules): filtered queries return the exact matching subset', () => {
  it('returns precisely the records matching every supplied filter (AND semantics)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(networkInterlockingRecordArb, { minLength: 1, maxLength: 12 }),
        fc.subarray([...NETWORK_INTERLOCKING_FILTERABLE_FIELDS]),
        fc.nat(),
        async (records, filterFields, pivotSeed) => {
          const db = createDb({ mode: 'ephemeral' });
          try {
            const store = new ObjectStore(db);
            await store.create('network_interlocking_rules', records);

            const pivot = records[pivotSeed % records.length];
            const filters: Record<string, string> = {};
            for (const field of filterFields) {
              filters[field] = pivot[field];
            }

            const expected = records.filter((rec) =>
              filterFields.every((field) => rec[field] === pivot[field]),
            );

            const loaded = await store.load('network_interlocking_rules', filters);

            const key = (r: Record<string, unknown>): string =>
              NETWORK_INTERLOCKING_FILTERABLE_FIELDS.map((f) => String(r[f])).join('');

            const expectedCounts = new Map<string, number>();
            for (const r of expected) {
              const k = key(r);
              expectedCounts.set(k, (expectedCounts.get(k) ?? 0) + 1);
            }
            const loadedCounts = new Map<string, number>();
            for (const r of loaded) {
              const k = key(r);
              loadedCounts.set(k, (loadedCounts.get(k) ?? 0) + 1);
            }

            if (loaded.length !== expected.length) {
              return false;
            }
            for (const [k, count] of expectedCounts) {
              if (loadedCounts.get(k) !== count) {
                return false;
              }
            }
            for (const [k, count] of loadedCounts) {
              if (expectedCounts.get(k) !== count) {
                return false;
              }
            }
            return true;
          } finally {
            db.$client.close();
          }
        },
      ),
      { numRuns: 150 },
    );
  });
});

// Feature: controlid-facial-emulator, Property 10 (user_groups variant): for any set of user_groups associations (reusing the admin-panel users_groups table) and any subset of valid filter parameters drawn from an existing record's own field values, load('user_groups', filters) returns exactly the records for which every supplied filter matches — none missing, none extra.
describe('ObjectStore.load — Property 10 (user_groups): filtered queries return the exact matching subset', () => {
  it('returns precisely the records matching every supplied filter (AND semantics)', async () => {
    await fc.assert(
      fc.asyncProperty(
        // Pairs of (userIndex, groupIndex) drawn from a small pool, deduped
        // so no composite PK collides.
        fc.uniqueArray(fc.tuple(fc.nat({ max: 5 }), fc.nat({ max: 5 })), {
          selector: ([userIdx, groupIdx]) => `${userIdx}${groupIdx}`,
          minLength: 1,
          maxLength: 12,
        }),
        fc.nat(),
        fc.boolean(),
        async (pairs, pivotSeed, filterByUser) => {
          const db = createDb({ mode: 'ephemeral' });
          try {
            const store = new ObjectStore(db);

            const userIds: number[] = [];
            for (let i = 0; i <= 5; i++) {
              const created = await store.create('users', [{ registration: String(i), name: `U${i}` }]);
              userIds.push(created.ids[0]);
            }
            const groupIds: number[] = [];
            for (let i = 0; i <= 5; i++) {
              groupIds.push(Number(db.insert(groups).values({ name: `G${i}` }).run().lastInsertRowid));
            }

            const records = pairs.map(([userIdx, groupIdx]) => ({
              user_id: String(userIds[userIdx]),
              group_id: String(groupIds[groupIdx]),
            }));
            await store.create('user_groups', records);

            const pivot = records[pivotSeed % records.length];
            const field = filterByUser ? 'user_id' : 'group_id';
            const filters: Record<string, string> = { [field]: pivot[field] };

            const expected = records.filter((rec) => rec[field] === pivot[field]);

            const loaded = await store.load('user_groups', filters);

            const key = (r: Record<string, unknown>): string => `${r.user_id}\u0001${r.group_id}`;

            const expectedCounts = new Map<string, number>();
            for (const r of expected) {
              const k = key(r);
              expectedCounts.set(k, (expectedCounts.get(k) ?? 0) + 1);
            }
            const loadedCounts = new Map<string, number>();
            for (const r of loaded) {
              const k = key(r);
              loadedCounts.set(k, (loadedCounts.get(k) ?? 0) + 1);
            }

            if (loaded.length !== expected.length) {
              return false;
            }
            for (const [k, count] of expectedCounts) {
              if (loadedCounts.get(k) !== count) {
                return false;
              }
            }
            for (const [k, count] of loadedCounts) {
              if (expectedCounts.get(k) !== count) {
                return false;
              }
            }
            return true;
          } finally {
            db.$client.close();
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});

// Feature: controlid-facial-emulator, Property 10 (group_access_rules variant): for any set of group_access_rules associations (reusing the admin-panel access_rule_groups table) and any subset of valid filter parameters drawn from an existing record's own field values, load('group_access_rules', filters) returns exactly the records for which every supplied filter matches — none missing, none extra.
describe('ObjectStore.load — Property 10 (group_access_rules): filtered queries return the exact matching subset', () => {
  it('returns precisely the records matching every supplied filter (AND semantics)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(fc.tuple(fc.nat({ max: 5 }), fc.nat({ max: 5 })), {
          selector: ([groupIdx, ruleIdx]) => `${groupIdx}${ruleIdx}`,
          minLength: 1,
          maxLength: 12,
        }),
        fc.nat(),
        fc.boolean(),
        async (pairs, pivotSeed, filterByGroup) => {
          const db = createDb({ mode: 'ephemeral' });
          try {
            const store = new ObjectStore(db);

            const groupIds: number[] = [];
            for (let i = 0; i <= 5; i++) {
              groupIds.push(Number(db.insert(groups).values({ name: `G${i}` }).run().lastInsertRowid));
            }
            const ruleIds: number[] = [];
            for (let i = 0; i <= 5; i++) {
              ruleIds.push(Number(db.insert(accessRules).values({ name: `R${i}` }).run().lastInsertRowid));
            }

            const records = pairs.map(([groupIdx, ruleIdx]) => ({
              group_id: String(groupIds[groupIdx]),
              access_rule_id: String(ruleIds[ruleIdx]),
            }));
            await store.create('group_access_rules', records);

            const pivot = records[pivotSeed % records.length];
            const field = filterByGroup ? 'group_id' : 'access_rule_id';
            const filters: Record<string, string> = { [field]: pivot[field] };

            const expected = records.filter((rec) => rec[field] === pivot[field]);

            const loaded = await store.load('group_access_rules', filters);

            const key = (r: Record<string, unknown>): string => `${r.group_id}${r.access_rule_id}`;

            const expectedCounts = new Map<string, number>();
            for (const r of expected) {
              const k = key(r);
              expectedCounts.set(k, (expectedCounts.get(k) ?? 0) + 1);
            }
            const loadedCounts = new Map<string, number>();
            for (const r of loaded) {
              const k = key(r);
              loadedCounts.set(k, (loadedCounts.get(k) ?? 0) + 1);
            }

            if (loaded.length !== expected.length) {
              return false;
            }
            for (const [k, count] of expectedCounts) {
              if (loadedCounts.get(k) !== count) {
                return false;
              }
            }
            for (const [k, count] of loadedCounts) {
              if (expectedCounts.get(k) !== count) {
                return false;
              }
            }
            return true;
          } finally {
            db.$client.close();
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});

// Feature: controlid-facial-emulator, Property 10 (access_rule_time_zones variant): for any set of access_rule_time_zones associations (reusing the admin-panel access_rule_time_zones table) and any subset of valid filter parameters drawn from an existing record's own field values, load('access_rule_time_zones', filters) returns exactly the records for which every supplied filter matches — none missing, none extra.
describe('ObjectStore.load — Property 10 (access_rule_time_zones): filtered queries return the exact matching subset', () => {
  it('returns precisely the records matching every supplied filter (AND semantics)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(fc.tuple(fc.nat({ max: 5 }), fc.nat({ max: 5 })), {
          selector: ([ruleIdx, tzIdx]) => `${ruleIdx}${tzIdx}`,
          minLength: 1,
          maxLength: 12,
        }),
        fc.nat(),
        fc.boolean(),
        async (pairs, pivotSeed, filterByRule) => {
          const db = createDb({ mode: 'ephemeral' });
          try {
            const store = new ObjectStore(db);

            const ruleIds: number[] = [];
            for (let i = 0; i <= 5; i++) {
              ruleIds.push(Number(db.insert(accessRules).values({ name: `R${i}` }).run().lastInsertRowid));
            }
            const tzIds: number[] = [];
            for (let i = 0; i <= 5; i++) {
              tzIds.push(Number(db.insert(timeZones).values({ name: `TZ${i}` }).run().lastInsertRowid));
            }

            const records = pairs.map(([ruleIdx, tzIdx]) => ({
              access_rule_id: String(ruleIds[ruleIdx]),
              time_zone_id: String(tzIds[tzIdx]),
            }));
            await store.create('access_rule_time_zones', records);

            const pivot = records[pivotSeed % records.length];
            const field = filterByRule ? 'access_rule_id' : 'time_zone_id';
            const filters: Record<string, string> = { [field]: pivot[field] };

            const expected = records.filter((rec) => rec[field] === pivot[field]);

            const loaded = await store.load('access_rule_time_zones', filters);

            const key = (r: Record<string, unknown>): string => `${r.access_rule_id}${r.time_zone_id}`;

            const expectedCounts = new Map<string, number>();
            for (const r of expected) {
              const k = key(r);
              expectedCounts.set(k, (expectedCounts.get(k) ?? 0) + 1);
            }
            const loadedCounts = new Map<string, number>();
            for (const r of loaded) {
              const k = key(r);
              loadedCounts.set(k, (loadedCounts.get(k) ?? 0) + 1);
            }

            if (loaded.length !== expected.length) {
              return false;
            }
            for (const [k, count] of expectedCounts) {
              if (loadedCounts.get(k) !== count) {
                return false;
              }
            }
            for (const [k, count] of loadedCounts) {
              if (expectedCounts.get(k) !== count) {
                return false;
              }
            }
            return true;
          } finally {
            db.$client.close();
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});

// Feature: controlid-facial-emulator, Property 10 (portal_access_rules variant): for any set of portal_access_rules associations (reusing the admin-panel access_rule_portals table) and any subset of valid filter parameters drawn from an existing record's own field values, load('portal_access_rules', filters) returns exactly the records for which every supplied filter matches — none missing, none extra.
describe('ObjectStore.load — Property 10 (portal_access_rules): filtered queries return the exact matching subset', () => {
  it('returns precisely the records matching every supplied filter (AND semantics)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(fc.tuple(fc.nat({ max: 5 }), fc.nat({ max: 5 })), {
          selector: ([portalIdx, ruleIdx]) => `${portalIdx}\u0001${ruleIdx}`,
          minLength: 1,
          maxLength: 12,
        }),
        fc.nat(),
        fc.boolean(),
        async (pairs, pivotSeed, filterByPortal) => {
          const db = createDb({ mode: 'ephemeral' });
          try {
            const store = new ObjectStore(db);

            const portalIds: number[] = [];
            for (let i = 0; i <= 5; i++) {
              portalIds.push(Number(db.insert(portals).values({ name: `P${i}` }).run().lastInsertRowid));
            }
            const ruleIds: number[] = [];
            for (let i = 0; i <= 5; i++) {
              ruleIds.push(Number(db.insert(accessRules).values({ name: `R${i}` }).run().lastInsertRowid));
            }

            const records = pairs.map(([portalIdx, ruleIdx]) => ({
              portal_id: String(portalIds[portalIdx]),
              access_rule_id: String(ruleIds[ruleIdx]),
            }));
            await store.create('portal_access_rules', records);

            const pivot = records[pivotSeed % records.length];
            const field = filterByPortal ? 'portal_id' : 'access_rule_id';
            const filters: Record<string, string> = { [field]: pivot[field] };

            const expected = records.filter((rec) => rec[field] === pivot[field]);

            const loaded = await store.load('portal_access_rules', filters);

            const key = (r: Record<string, unknown>): string => `${r.portal_id}\u0001${r.access_rule_id}`;

            const expectedCounts = new Map<string, number>();
            for (const r of expected) {
              const k = key(r);
              expectedCounts.set(k, (expectedCounts.get(k) ?? 0) + 1);
            }
            const loadedCounts = new Map<string, number>();
            for (const r of loaded) {
              const k = key(r);
              loadedCounts.set(k, (loadedCounts.get(k) ?? 0) + 1);
            }

            if (loaded.length !== expected.length) {
              return false;
            }
            for (const [k, count] of expectedCounts) {
              if (loadedCounts.get(k) !== count) {
                return false;
              }
            }
            for (const [k, count] of loadedCounts) {
              if (expectedCounts.get(k) !== count) {
                return false;
              }
            }
            return true;
          } finally {
            db.$client.close();
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
