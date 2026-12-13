/**
 * Drizzle SQLite schema for the Control-iD Facial Emulator.
 *
 * This module is the single source of truth for the emulator's database table
 * definitions. It contains ONLY table definitions and inferred types — no
 * driver wiring, no connection logic (that lives in `connection.ts`).
 *
 * Timestamps: the interception log stores ISO 8601 UTC strings with millisecond
 * precision; other time fields mirror the device's Unix-epoch string/number
 * conventions for fidelity with the Official Control-iD API.
 *
 * See design.md → "Data Models".
 */
import { sqliteTable, integer, text, primaryKey } from 'drizzle-orm/sqlite-core';

// Configuration stored per module as a JSON blob keyed by module name.
export const config = sqliteTable('config', {
  module: text('module').primaryKey(), // e.g. 'monitor'
  json: text('json').notNull(), // serialized Record<string, unknown>
  updatedAt: text('updated_at').notNull(), // ISO 8601 UTC
});

export const users = sqliteTable('users', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  registration: text('registration').notNull(),
  name: text('name').notNull(),
  password: text('password'),
  imagePath: text('image_path'), // optional stored face image (internal; not on the wire)
  // Documented `users` fields (lista-de-objetos). `password` is a hash; `salt`
  // is the salt used to compute it (see `user_hash_password.fcgi`).
  salt: text('salt').notNull().default(''),
  userTypeId: integer('user_type_id'), // 1 = visitor, null = regular user
  beginTime: integer('begin_time').notNull().default(0), // Unix ts; 0 = unchecked
  endTime: integer('end_time').notNull().default(0), // Unix ts; 0 = unchecked
  imageTimestamp: integer('image_timestamp').notNull().default(0), // 0 = no image
  lastAccess: integer('last_access').notNull().default(0), // 0 = never accessed
  expires: integer('expires').notNull().default(0), // legacy, reserved
  panicPassword: text('panic_password').notNull().default(''),
  panicSalt: text('panic_salt').notNull().default(''),
});

export const accessLogs = sqliteTable('access_logs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  time: text('time').notNull(), // Unix epoch seconds (string, device shape)
  event: text('event').notNull(), // '7' granted, '6' denied, '3' not identified
  deviceId: text('device_id').notNull(),
  identifierId: text('identifier_id').notNull().default('0'),
  userId: text('user_id').notNull().default('0'),
  portalId: text('portal_id').notNull().default('1'),
  identificationRuleId: text('identification_rule_id').notNull().default('0'),
  cardValue: text('card_value').notNull().default('0'),
  logTypeId: text('log_type_id').notNull().default('-1'),
  qrcodeValue: text('qrcode_value').notNull().default(''),
  uhfTag: text('uhf_tag').notNull().default(''),
  pinValue: text('pin_value').notNull().default(''),
  confidence: integer('confidence').notNull().default(0), // 0..1800
  mask: integer('mask').notNull().default(0), // 1 = wearing a mask
  equipmentId: integer('equipment_id').notNull().default(0), // legacy, reserved
  componentId: integer('component_id').notNull().default(0),
});

export const changeLogs = sqliteTable('change_logs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  operationType: text('operation_type').notNull(),
  tableName: text('table_name').notNull(),
  tableId: text('table_id').notNull(),
  timestamp: text('timestamp').notNull(),
});

export const templates = sqliteTable('templates', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  fingerPosition: text('finger_position'), // reserved field
  fingerType: text('finger_type').notNull(), // 0 common finger, 1 panic finger
  template: text('template'), // base64 biometric template payload
  userId: text('user_id').notNull(),
});

// Mocked face templates (not a documented object): one opaque 1024-byte blob per
// user, derived from the registered photo (see services/face-template.ts).
export const faceTemplates = sqliteTable('face_templates', {
  userId: integer('user_id').primaryKey(),
  template: text('template').notNull(), // base64
});

export const cards = sqliteTable('cards', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  value: text('value').notNull().unique(), // docs: unique across the database
  userId: text('user_id').notNull(),
  wiegandFormatId: integer('wiegand_format_id'), // -> wiegand_modes.id
  credentialType: integer('credential_type').notNull().default(0), // 0 card, 1 face+card, 2 QR
  secret: text('secret').notNull().default(''),
});

// Read-only lookup of Wiegand formats; seeded by the DB bootstrap.
export const wiegandModes = sqliteTable('wiegand_modes', {
  id: integer('id').primaryKey(),
  name: text('name').notNull(),
  size: integer('size').notNull(),
  format: text('format').notNull().default(''),
  parities: text('parities').notNull().default(''),
  paritiesCalculationOrder: text('parities_calculation_order').notNull().default(''),
  invertedFacility: integer('inverted_facility').notNull().default(0),
  invertedCard: integer('inverted_card').notNull().default(0),
});

export const qrcodes = sqliteTable('qrcodes', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  value: text('value').notNull().unique(),
  userId: text('user_id').notNull(),
});

export const uhfTags = sqliteTable('uhf_tags', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  value: text('value').notNull().unique(),
  userId: text('user_id').notNull(),
});

export const pins = sqliteTable('pins', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  value: text('value').notNull().unique(),
  userId: text('user_id').notNull().unique(), // docs: one PIN per user
  pinType: integer('pin_type').notNull().default(0), // 0 regular, 1 panic
});

// `zone` (not `id`) is the device-assigned primary key for this object, per
// docs/route-gaps-field-reference.md.
export const alarmZones = sqliteTable('alarm_zones', {
  zone: integer('zone').primaryKey(),
  enabled: text('enabled').notNull(),
  activeLevel: text('active_level').notNull(),
  alarmDelay: text('alarm_delay').notNull(),
});

// `user_id` (not `id`) is the device-assigned primary key for this object,
// per docs/route-gaps-field-reference.md — one role row per user.
export const userRoles = sqliteTable('user_roles', {
  userId: integer('user_id').primaryKey(),
  role: text('role').notNull(),
});

export const scheduledUnlocks = sqliteTable('scheduled_unlocks', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  message: text('message'),
  timestamp: integer('timestamp').notNull().default(0), // device-managed
});

// Scheduled unlock <-> access rule association (Padrão A, composite PK).
export const scheduledUnlockAccessRules = sqliteTable(
  'scheduled_unlock_access_rules',
  {
    scheduledUnlockId: integer('scheduled_unlock_id').notNull(),
    accessRuleId: integer('access_rule_id').notNull(),
  },
  (t) => ({ pk: primaryKey({ columns: [t.scheduledUnlockId, t.accessRuleId] }) }),
);

// The official docs (lista-de-objetos) name the primary key `id`.
export const actions = sqliteTable('actions', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  action: text('action').notNull(),
  parameters: text('parameters').notNull(),
  runAt: text('run_at').notNull(), // 0 device, 1 all devices, 2 server
});

export const areas = sqliteTable('areas', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
});

export const timeSpans = sqliteTable('time_spans', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  timeZoneId: text('time_zone_id').notNull(),
  start: text('start').notNull(),
  end: text('end').notNull(),
  sun: text('sun').notNull(),
  mon: text('mon').notNull(),
  tue: text('tue').notNull(),
  wed: text('wed').notNull(),
  thu: text('thu').notNull(),
  fri: text('fri').notNull(),
  sat: text('sat').notNull(),
  hol1: text('hol1').notNull(),
  hol2: text('hol2').notNull(),
  hol3: text('hol3').notNull(),
});

export const contingencyCards = sqliteTable('contingency_cards', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  value: text('value').notNull(),
});

export const holidays = sqliteTable('holidays', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  start: text('start').notNull(),
  end: text('end').notNull(),
  hol1: text('hol1').notNull(),
  hol2: text('hol2').notNull(),
  hol3: text('hol3').notNull(),
  repeats: text('repeats').notNull(),
});

export const alarmLogs = sqliteTable('alarm_logs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  event: text('event').notNull(), // 1 Alarm On, 2 Alarm Off
  cause: text('cause').notNull(),
  userId: text('user_id'),
  time: text('time').notNull(),
  accessLogId: text('access_log_id'),
  doorId: text('door_id'),
});

export const devices = sqliteTable('devices', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  ip: text('ip').notNull(),
  publicKey: text('public_key').notNull().default(''), // device-managed
});

export const catraInfos = sqliteTable('catra_infos', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  leftTurns: text('left_turns'),
  rightTurns: text('right_turns'),
  entranceTurns: text('entrance_turns'),
  exitTurns: text('exit_turns'),
});

export const logTypes = sqliteTable('log_types', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
});

// Per docs/route-gaps-field-reference.md the official `id` is a fixed
// hardware constant (65793), not sequentially assigned — modeled without
// AUTOINCREMENT so a specific value can be provided on create.
export const secBoxs = sqliteTable('sec_boxs', {
  id: integer('id').primaryKey(),
  version: text('version'),
  name: text('name'),
  enabled: text('enabled'),
  relayTimeout: text('relay_timeout'),
  doorSensorEnabled: text('door_sensor_enabled'),
  doorSensorIdle: text('door_sensor_idle'),
  autoCloseEnabled: text('auto_close_enabled'),
  giveUpEnabled: text('give_up_enabled'),
  rexMode: text('rex_mode'),
});

export const contacts = sqliteTable('contacts', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name'),
  number: text('number'),
  info: text('info'),
  userId: integer('user_id'),
});

export const contactGroups = sqliteTable('contact_groups', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name'),
  description: text('description'),
  parentId: integer('parent_id'), // nullable
});

export const contactContactGroups = sqliteTable(
  'contact_contact_groups',
  {
    contactId: integer('contact_id').notNull(),
    contactGroupId: integer('contact_group_id').notNull(),
  },
  (t) => ({ pk: primaryKey({ columns: [t.contactId, t.contactGroupId] }) }),
);

export const kioskButtons = sqliteTable('kiosk_buttons', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  color: text('color'),
  text: text('text'),
  textColor: text('text_color'),
  font: text('font'),
  iconName: text('icon_name'),
  action: text('action'),
  fontSize: integer('font_size'),
  iconWidth: integer('icon_width'),
  iconHeight: integer('icon_height'),
});

export const timedAlarms = sqliteTable('timed_alarms', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  time: text('time').notNull(), // seconds since 00:00
  sun: text('sun').notNull(),
  mon: text('mon').notNull(),
  tue: text('tue').notNull(),
  wed: text('wed').notNull(),
  thu: text('thu').notNull(),
  fri: text('fri').notNull(),
  sat: text('sat').notNull(),
});

export const accessEvents = sqliteTable('access_events', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  event: text('event').notNull(), // catra, secbox, or door
  type: text('type').notNull(), // TURN_LEFT/TURN_RIGHT/GIVE_UP/OPEN/CLOSE
  identification: text('identification').notNull(),
  deviceId: text('device_id').notNull(),
  timestamp: text('timestamp').notNull(),
  uuid: text('uuid').notNull().default(''),
});

export const customThresholds = sqliteTable('custom_thresholds', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  userId: text('user_id').notNull(),
  threshold: text('threshold').notNull(),
});

// `user_id`/`access_rule_id` form the device-assigned composite PK for this
// object, per docs/route-gaps-field-reference.md.
export const userAccessRules = sqliteTable(
  'user_access_rules',
  {
    userId: integer('user_id').notNull(),
    accessRuleId: integer('access_rule_id').notNull(),
  },
  (t) => ({ pk: primaryKey({ columns: [t.userId, t.accessRuleId] }) }),
);

// `access_log_id`/`access_rule_id` form the device-assigned composite PK,
// per docs/route-gaps-field-reference.md.
export const accessLogAccessRules = sqliteTable(
  'access_log_access_rules',
  {
    accessLogId: integer('access_log_id').notNull(),
    accessRuleId: integer('access_rule_id').notNull(),
  },
  (t) => ({ pk: primaryKey({ columns: [t.accessLogId, t.accessRuleId] }) }),
);

// `portal_id`/`action_id` form the device-assigned composite PK. `action_id`
// refers to `actions.id` (that table's PK) — Padrão
// A, no `.references()`, per docs/route-gaps-field-reference.md.
export const portalActions = sqliteTable(
  'portal_actions',
  {
    portalId: integer('portal_id').notNull(),
    actionId: integer('action_id').notNull(),
  },
  (t) => ({ pk: primaryKey({ columns: [t.portalId, t.actionId] }) }),
);

// `alarm_zone_id`/`time_zone_id` form the device-assigned composite PK.
// `alarm_zone_id` refers to `alarm_zones.zone` (that table's PK), not
// `alarm_zones.id` (no `id` column exists), per
// docs/route-gaps-field-reference.md.
export const alarmZoneTimeZones = sqliteTable(
  'alarm_zone_time_zones',
  {
    alarmZoneId: integer('alarm_zone_id').notNull(),
    timeZoneId: integer('time_zone_id').notNull(),
  },
  (t) => ({ pk: primaryKey({ columns: [t.alarmZoneId, t.timeZoneId] }) }),
);

// Single global "which access rule governs contingency mode" setting — not a
// per-card association despite the name (no FK to `contingency_cards`).
// `access_rule_id` is the sole column and PK, defaulting to 1, per
// docs/route-gaps-field-reference.md.
export const contingencyCardAccessRules = sqliteTable('contingency_card_access_rules', {
  accessRuleId: integer('access_rule_id').primaryKey().default(1),
});

// `area_id`/`access_rule_id` form the device-assigned composite PK, per
// docs/route-gaps-field-reference.md.
export const areaAccessRules = sqliteTable(
  'area_access_rules',
  {
    areaId: integer('area_id').notNull(),
    accessRuleId: integer('access_rule_id').notNull(),
  },
  (t) => ({ pk: primaryKey({ columns: [t.areaId, t.accessRuleId] }) }),
);

// Standalone entity: no FK columns at all — a remote-device (device-to-
// device) network interlock configuration, per
// docs/route-gaps-field-reference.md.
export const networkInterlockingRules = sqliteTable('network_interlocking_rules', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  ip: text('ip').notNull(),
  login: text('login').notNull(),
  password: text('password').notNull(),
  portalName: text('portal_name').notNull(),
  enabled: text('enabled').notNull(),
  port: text('port').notNull().default(''),
  sessionHash: text('session_hash').notNull().default(''), // device-managed
});

// Custom object schema metadata (object_add & friends). The data tables
// themselves are created dynamically, one SQL table per custom object.
export const customObjects = sqliteTable('custom_objects', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  object: text('object').notNull().unique(), // internal / SQL table name
  name: text('name').notNull(), // display label
});

export const customObjectFields = sqliteTable('custom_object_fields', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  objectId: integer('object_id').notNull(),
  columnName: text('column_name').notNull(),
  name: text('name').notNull(),
  type: text('type').notNull(), // INTEGER | BIGINT | TEXT | BLOB
  notNull: integer('not_null').notNull().default(0),
  isUnique: integer('is_unique').notNull().default(0),
  defaultValue: text('default_value'), // JSON-encoded, null when absent
  fkObject: text('fk_object'),
  fkField: text('fk_field'),
});

export const sessions = sqliteTable('sessions', {
  token: text('token').primaryKey(),
  issuedAt: integer('issued_at').notNull(), // epoch ms
  expiresAt: integer('expires_at').notNull(), // issuedAt + 3600_000
});

/**
 * Small key/value store for device-level state that is not a configuration
 * module: web-interface credentials changed via `change_login.fcgi`, the
 * system-time offset, NTP servers, OEM code, recovery/master passwords.
 */
export const deviceState = sqliteTable('device_state', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
});

/** Device audit log (`export_audit_logs.fcgi`); capped at 25000 rows (rotation). */
export const auditLogs = sqliteTable('audit_logs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  time: integer('time').notNull(), // epoch ms (device clock)
  category: text('category').notNull(), // config|api|usb|network|time|online|menu|boot|push
  message: text('message').notNull(),
});

export const interceptionLog = sqliteTable('interception_log', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  direction: text('direction').notNull(), // 'inbound' | 'outbound'
  method: text('method').notNull(),
  path: text('path').notNull(), // inbound path or outbound target URL
  timestamp: text('timestamp').notNull(), // ISO 8601 UTC, ms precision
  body: text('body').notNull(),
  truncated: integer('truncated', { mode: 'boolean' }).notNull().default(false), // Req 8.2 (> 64 KB)
  outcome: text('outcome'), // 'success' | 'failure' | 'no_target'
  statusCode: integer('status_code'),
  attempts: integer('attempts'),
  failureCategory: text('failure_category'),
});

// ---------------------------------------------------------------------------
// Admin Management Panel additions (strictly additive; existing tables above
// are left untouched — Req 1.5). New tables model Groups, Portals, Time Zones
// (with Time Ranges), and Access Rules and their associations.
//
// Foreign keys are enforced at the DB level (connection.ts sets
// `PRAGMA foreign_keys = ON`). Owned children (`users_groups`, `time_ranges`,
// and the `access_rule_*` rows toward the owning Access Rule) use ON DELETE
// CASCADE. Join columns pointing at Groups/Time Zones/Portals use ON DELETE
// RESTRICT as a defense-in-depth backstop; the authoritative referential-
// integrity check (409) runs in the service layer (Req 7.7).
//
// See design.md → "Data Models → Drizzle schema additions".
// ---------------------------------------------------------------------------

// --- Groups (Control-iD `groups`) ---
export const groups = sqliteTable('groups', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  identificationMode: integer('identification_mode'), // 0 1:N, 1 1:1, 2 ToC, null = global
});

// One-directional "second person" compatibility between groups (iDFace Max HID).
export const groupCompatibility = sqliteTable(
  'group_compatibility',
  {
    groupId: integer('group_id').notNull(),
    compatibleGroupId: integer('compatible_group_id').notNull(),
  },
  (t) => ({ pk: primaryKey({ columns: [t.groupId, t.compatibleGroupId] }) }),
);

// User↔Group membership: many-to-many (Req 1.2). Composite PK prevents dup rows.
export const usersGroups = sqliteTable(
  'users_groups',
  {
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    groupId: integer('group_id')
      .notNull()
      .references(() => groups.id, { onDelete: 'cascade' }),
  },
  (t) => ({ pk: primaryKey({ columns: [t.userId, t.groupId] }) }),
);

// --- Portals (Control-iD `portals`; doors) ---
export const portals = sqliteTable('portals', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  areaFromId: integer('area_from_id'), // -> areas.id (Padrão A; no FK)
  areaToId: integer('area_to_id'), // -> areas.id (Padrão A; no FK)
});

// --- Time Zones (Control-iD `time_zones`; horários) ---
export const timeZones = sqliteTable('time_zones', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
});

// A Time Range belongs to exactly one Time Zone (owned child; cascade on delete).
// `days` is a 7-bit mask (bit 0 = Sunday … bit 6 = Saturday); start/end are 'HH:MM'.
export const timeRanges = sqliteTable('time_ranges', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  timeZoneId: integer('time_zone_id')
    .notNull()
    .references(() => timeZones.id, { onDelete: 'cascade' }),
  days: integer('days').notNull(), // 7-bit weekday mask, 1..127
  startTime: text('start_time').notNull(), // 'HH:MM' 24-hour
  endTime: text('end_time').notNull(), // 'HH:MM' 24-hour, strictly after startTime
});

// --- Access Rules (Control-iD `access_rules`) ---
export const accessRules = sqliteTable('access_rules', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  type: integer('type').notNull().default(1), // 0 block rule, 1 permission rule
  priority: integer('priority').notNull().default(0), // reserved
});

// Access Rule associations: three many-to-many join tables (Req 1.3, 7).
export const accessRuleGroups = sqliteTable(
  'access_rule_groups',
  {
    accessRuleId: integer('access_rule_id')
      .notNull()
      .references(() => accessRules.id, { onDelete: 'cascade' }),
    groupId: integer('group_id')
      .notNull()
      .references(() => groups.id, { onDelete: 'restrict' }),
  },
  (t) => ({ pk: primaryKey({ columns: [t.accessRuleId, t.groupId] }) }),
);

export const accessRuleTimeZones = sqliteTable(
  'access_rule_time_zones',
  {
    accessRuleId: integer('access_rule_id')
      .notNull()
      .references(() => accessRules.id, { onDelete: 'cascade' }),
    timeZoneId: integer('time_zone_id')
      .notNull()
      .references(() => timeZones.id, { onDelete: 'restrict' }),
  },
  (t) => ({ pk: primaryKey({ columns: [t.accessRuleId, t.timeZoneId] }) }),
);

export const accessRulePortals = sqliteTable(
  'access_rule_portals',
  {
    accessRuleId: integer('access_rule_id')
      .notNull()
      .references(() => accessRules.id, { onDelete: 'cascade' }),
    portalId: integer('portal_id')
      .notNull()
      .references(() => portals.id, { onDelete: 'restrict' }),
  },
  (t) => ({ pk: primaryKey({ columns: [t.accessRuleId, t.portalId] }) }),
);

/**
 * The full schema object, convenient for `drizzle(client, { schema })` and for
 * `db.query.*` typed access.
 */
export const schema = {
  config,
  users,
  accessLogs,
  sessions,
  deviceState,
  auditLogs,
  interceptionLog,
  // Admin Management Panel additions.
  groups,
  usersGroups,
  portals,
  timeZones,
  timeRanges,
  accessRules,
  accessRuleGroups,
  accessRuleTimeZones,
  accessRulePortals,
};

// --- Inferred row types (source of truth for DB record shapes) ---

export type ConfigRow = typeof config.$inferSelect;
export type ConfigInsert = typeof config.$inferInsert;

export type UserRow = typeof users.$inferSelect;
export type UserInsert = typeof users.$inferInsert;

export type AccessLogRow = typeof accessLogs.$inferSelect;
export type AccessLogInsert = typeof accessLogs.$inferInsert;

export type SessionRow = typeof sessions.$inferSelect;
export type SessionInsert = typeof sessions.$inferInsert;

export type InterceptionLogRow = typeof interceptionLog.$inferSelect;
export type InterceptionLogInsert = typeof interceptionLog.$inferInsert;

// --- Admin Management Panel inferred row/insert types ---

export type GroupRow = typeof groups.$inferSelect;
export type GroupInsert = typeof groups.$inferInsert;

export type UsersGroupsRow = typeof usersGroups.$inferSelect;
export type UsersGroupsInsert = typeof usersGroups.$inferInsert;

export type PortalRow = typeof portals.$inferSelect;
export type PortalInsert = typeof portals.$inferInsert;

export type TimeZoneRow = typeof timeZones.$inferSelect;
export type TimeZoneInsert = typeof timeZones.$inferInsert;

export type TimeRangeRow = typeof timeRanges.$inferSelect;
export type TimeRangeInsert = typeof timeRanges.$inferInsert;

export type AccessRuleRow = typeof accessRules.$inferSelect;
export type AccessRuleInsert = typeof accessRules.$inferInsert;

export type AccessRuleGroupRow = typeof accessRuleGroups.$inferSelect;
export type AccessRuleGroupInsert = typeof accessRuleGroups.$inferInsert;

export type AccessRuleTimeZoneRow = typeof accessRuleTimeZones.$inferSelect;
export type AccessRuleTimeZoneInsert = typeof accessRuleTimeZones.$inferInsert;

export type AccessRulePortalRow = typeof accessRulePortals.$inferSelect;
export type AccessRulePortalInsert = typeof accessRulePortals.$inferInsert;
