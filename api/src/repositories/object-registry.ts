/**
 * Static registry of the Control-iD Access API objects the emulator serves
 * through `create/load/modify/destroy/create_or_modify_objects.fcgi`.
 *
 * Each entry is derived from a Drizzle table: the wire column names are the
 * snake_case form of the table's property keys, integer columns are `numeric`
 * (filter values are coerced to numbers), and the primary key (single or
 * composite) is read from the table definition so `create_or_modify_objects`
 * can upsert on it. The columns exposed are checked against the official
 * documentation by `object-registry.test.ts` (see `documented-objects.ts`).
 */
import { getTableColumns } from 'drizzle-orm';
import { getTableConfig } from 'drizzle-orm/sqlite-core';
import type { SQLiteColumn, SQLiteTable } from 'drizzle-orm/sqlite-core';
import * as s from '../db/schema.js';

/**
 * Describes one wire column: its Drizzle column object, the JS/schema property
 * name Drizzle uses on selected rows and in insert/update objects (camelCase),
 * and whether it is a numeric column.
 */
export interface ColumnDefinition {
  column: SQLiteColumn;
  /** JS/schema property key (e.g. `deviceId`) used by Drizzle rows/inserts. */
  schemaKey: string;
  /** True for INTEGER columns whose filter values must be coerced to number. */
  numeric: boolean;
  /** True for BLOB columns (custom objects): exchanged as base64 strings. */
  blob?: boolean;
}

/**
 * Describes one supported object: its Drizzle table, the map of recognized
 * wire column names → {@link ColumnDefinition} (the ONLY recognized
 * filter/where/value parameters), its primary-key wire columns, and whether
 * the object is read-only.
 */
export interface ObjectDefinition {
  table: SQLiteTable;
  columns: Record<string, ColumnDefinition>;
  /** Wire names of the primary-key column(s); the upsert key. */
  primaryKey: string[];
  /** True when create/modify/destroy must be rejected (lookup tables). */
  readOnly?: boolean;
}

/** camelCase → snake_case (`deviceId` → `device_id`, `hol1` → `hol1`). */
export function toWireName(schemaKey: string): string {
  return schemaKey.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
}

interface DefineOptions {
  /** Schema keys to leave off the wire (internal-only columns). */
  exclude?: string[];
  readOnly?: boolean;
}

/** Build an {@link ObjectDefinition} from a Drizzle table. */
export function defineObject(table: SQLiteTable, options: DefineOptions = {}): ObjectDefinition {
  const excluded = new Set(options.exclude ?? []);
  const columns: Record<string, ColumnDefinition> = Object.create(null) as Record<
    string,
    ColumnDefinition
  >;
  for (const [schemaKey, column] of Object.entries(
    getTableColumns(table) as Record<string, SQLiteColumn>,
  )) {
    if (excluded.has(schemaKey)) {
      continue;
    }
    const wire = toWireName(schemaKey);
    columns[wire] = { column, schemaKey, numeric: column.dataType === 'number' };
  }

  const composite = getTableConfig(table).primaryKeys[0];
  const primaryKey =
    composite !== undefined
      ? composite.columns.map((c) => toWireName(keyOf(table, c)))
      : Object.entries(columns)
          .filter(([, def]) => def.column.primary)
          .map(([wire]) => wire);

  const def: ObjectDefinition = { table, columns, primaryKey };
  if (options.readOnly) {
    def.readOnly = true;
  }
  return def;
}

function keyOf(table: SQLiteTable, column: SQLiteColumn): string {
  for (const [key, col] of Object.entries(getTableColumns(table) as Record<string, SQLiteColumn>)) {
    if (col === column) {
      return key;
    }
  }
  throw new Error(`column ${column.name} not found on table`);
}

/**
 * The registry of supported (built-in) object types, keyed by the documented
 * object name. Adding an object is a matter of adding an entry here.
 */
// Null-prototype map: names like `constructor` / `__proto__` are not objects.
export const OBJECT_REGISTRY: Record<string, ObjectDefinition> = Object.assign(Object.create(null) as Record<string, ObjectDefinition>, {
  users: defineObject(s.users, { exclude: ['imagePath'] }),
  portals: defineObject(s.portals),
  access_rules: defineObject(s.accessRules),
  access_logs: defineObject(s.accessLogs),
  change_logs: defineObject(s.changeLogs),
  templates: defineObject(s.templates),
  cards: defineObject(s.cards),
  wiegand_modes: defineObject(s.wiegandModes, { readOnly: true }),
  qrcodes: defineObject(s.qrcodes),
  uhf_tags: defineObject(s.uhfTags),
  pins: defineObject(s.pins),
  alarm_zones: defineObject(s.alarmZones),
  user_roles: defineObject(s.userRoles),
  scheduled_unlocks: defineObject(s.scheduledUnlocks),
  scheduled_unlock_access_rules: defineObject(s.scheduledUnlockAccessRules),
  actions: defineObject(s.actions),
  areas: defineObject(s.areas),
  groups: defineObject(s.groups),
  group_compatibility: defineObject(s.groupCompatibility),
  time_zones: defineObject(s.timeZones),
  time_spans: defineObject(s.timeSpans),
  contingency_cards: defineObject(s.contingencyCards),
  holidays: defineObject(s.holidays),
  alarm_logs: defineObject(s.alarmLogs),
  devices: defineObject(s.devices),
  catra_infos: defineObject(s.catraInfos),
  log_types: defineObject(s.logTypes),
  sec_boxs: defineObject(s.secBoxs),
  contacts: defineObject(s.contacts),
  contact_groups: defineObject(s.contactGroups),
  contact_contact_groups: defineObject(s.contactContactGroups),
  kiosk_buttons: defineObject(s.kioskButtons),
  timed_alarms: defineObject(s.timedAlarms),
  access_events: defineObject(s.accessEvents),
  custom_thresholds: defineObject(s.customThresholds),
  // The next five reuse admin-panel tables (Padrão B): the same real-world
  // association is reachable through either interface.
  user_groups: defineObject(s.usersGroups),
  portal_access_rules: defineObject(s.accessRulePortals),
  group_access_rules: defineObject(s.accessRuleGroups),
  access_rule_time_zones: defineObject(s.accessRuleTimeZones),
  user_access_rules: defineObject(s.userAccessRules),
  access_log_access_rules: defineObject(s.accessLogAccessRules),
  portal_actions: defineObject(s.portalActions),
  alarm_zone_time_zones: defineObject(s.alarmZoneTimeZones),
  // Single global "access rule used in contingency mode" setting.
  contingency_card_access_rules: defineObject(s.contingencyCardAccessRules),
  area_access_rules: defineObject(s.areaAccessRules),
  network_interlocking_rules: defineObject(s.networkInterlockingRules),
});
