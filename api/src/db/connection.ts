/** `sec_boxs` keeps its 64-bit hardware uid as TEXT (a JS number would round it above 2^53). */
function sqliteSecBoxsDdl(table: string): string {
  return `CREATE TABLE IF NOT EXISTS ${table} (
    id TEXT PRIMARY KEY,
    version TEXT,
    name TEXT,
    enabled TEXT,
    relay_timeout TEXT,
    door_sensor_enabled TEXT,
    door_sensor_idle TEXT,
    auto_close_enabled TEXT,
    give_up_enabled TEXT,
    rex_mode TEXT
  )`;
}

/**
 * Database connection factory for the Control-iD Facial Emulator.
 *
 * This module owns the raw SQLite driver (`better-sqlite3`) and wraps it with
 * Drizzle. It supports two operating modes (Req 9.1, 9.2):
 *
 *   - `ephemeral`  → opens an in-memory database (`:memory:`) that is discarded
 *     when the process stops. Intended for CI and tests.
 *   - `persistent` → opens a SQLite file at `filePath`, retained across restarts
 *     when backed by a mounted volume.
 *
 * `schema.ts` is the source of truth for table definitions; the idempotent DDL
 * emitted by `createTables` is kept in sync with it. Raw `CREATE TABLE IF NOT
 * EXISTS` is intentional here: for a single-file embedded DB it is the simplest
 * reliable bootstrap and avoids shipping a migrations runner in the runtime image.
 *
 * See design.md → "Data Models" and "Bootstrap / StateMode selector".
 */
import Database from 'better-sqlite3';
import type { Database as SqliteDatabase } from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { schema } from './schema.js';

/** State mode selecting where the database is opened. */
export type DbMode = 'ephemeral' | 'persistent';

/** Options accepted by {@link createDb}. */
export interface CreateDbOptions {
  mode: DbMode;
  /** Required when `mode === 'persistent'`; the SQLite file path. */
  filePath?: string;
}

/**
 * The typed Drizzle database used throughout the emulator. Includes the
 * `$client` handle exposed by the better-sqlite3 driver so callers can run raw
 * DDL/pragmas when needed.
 */
export type DrizzleDb = BetterSQLite3Database<typeof schema> & {
  $client: SqliteDatabase;
};

/**
 * A Drizzle database bundled with a handle to its underlying driver, so callers
 * can run raw pragmas/DDL and close the connection deterministically.
 */
export interface Connection {
  db: DrizzleDb;
  sqlite: SqliteDatabase;
  /** Close the underlying SQLite connection. */
  close(): void;
}

/**
 * Idempotent DDL kept in sync with `schema.ts`. Every statement uses
 * `CREATE TABLE IF NOT EXISTS`, so calling it repeatedly on an existing database
 * is safe and never destroys data.
 */
const CREATE_TABLE_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS config (
    module TEXT PRIMARY KEY,
    json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    registration TEXT NOT NULL,
    name TEXT NOT NULL,
    password TEXT,
    image_path TEXT,
    salt TEXT NOT NULL DEFAULT '',
    user_type_id INTEGER,
    begin_time INTEGER NOT NULL DEFAULT 0,
    end_time INTEGER NOT NULL DEFAULT 0,
    image_timestamp INTEGER NOT NULL DEFAULT 0,
    last_access INTEGER NOT NULL DEFAULT 0,
    expires INTEGER NOT NULL DEFAULT 0,
    panic_password TEXT NOT NULL DEFAULT '',
    panic_salt TEXT NOT NULL DEFAULT ''
  )`,
  `CREATE TABLE IF NOT EXISTS access_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    time TEXT NOT NULL,
    event TEXT NOT NULL,
    device_id TEXT NOT NULL,
    identifier_id TEXT NOT NULL DEFAULT '0',
    user_id TEXT NOT NULL DEFAULT '0',
    portal_id TEXT NOT NULL DEFAULT '1',
    identification_rule_id TEXT NOT NULL DEFAULT '0',
    card_value TEXT NOT NULL DEFAULT '0',
    log_type_id TEXT NOT NULL DEFAULT '-1',
    qrcode_value TEXT NOT NULL DEFAULT '',
    uhf_tag TEXT NOT NULL DEFAULT '',
    pin_value TEXT NOT NULL DEFAULT '',
    confidence INTEGER NOT NULL DEFAULT 0,
    mask INTEGER NOT NULL DEFAULT 0,
    equipment_id INTEGER NOT NULL DEFAULT 0,
    component_id INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS change_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    operation_type TEXT NOT NULL,
    table_name TEXT NOT NULL,
    table_id TEXT NOT NULL,
    timestamp TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS templates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    finger_position TEXT,
    finger_type TEXT NOT NULL,
    template TEXT,
    user_id TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS face_templates (
    user_id INTEGER PRIMARY KEY,
    template TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS cards (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    value TEXT NOT NULL,
    user_id TEXT NOT NULL,
    wiegand_format_id INTEGER,
    credential_type INTEGER NOT NULL DEFAULT 0,
    secret TEXT NOT NULL DEFAULT ''
  )`,
  `CREATE TABLE IF NOT EXISTS wiegand_modes (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    size INTEGER NOT NULL,
    format TEXT NOT NULL DEFAULT '',
    parities TEXT NOT NULL DEFAULT '',
    parities_calculation_order TEXT NOT NULL DEFAULT '',
    inverted_facility INTEGER NOT NULL DEFAULT 0,
    inverted_card INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS qrcodes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    value TEXT NOT NULL,
    user_id TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS pins (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    value TEXT NOT NULL,
    user_id TEXT NOT NULL,
    pin_type INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS alarm_zones (
    zone INTEGER PRIMARY KEY,
    enabled TEXT NOT NULL,
    active_level TEXT NOT NULL,
    alarm_delay TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS user_roles (
    user_id INTEGER PRIMARY KEY,
    role TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS scheduled_unlocks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    message TEXT,
    timestamp INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS scheduled_unlock_access_rules (
    scheduled_unlock_id INTEGER NOT NULL,
    access_rule_id INTEGER NOT NULL,
    PRIMARY KEY (scheduled_unlock_id, access_rule_id)
  )`,
  `CREATE TABLE IF NOT EXISTS actions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    action TEXT NOT NULL,
    parameters TEXT NOT NULL,
    run_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS areas (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS time_spans (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    time_zone_id TEXT NOT NULL,
    start TEXT NOT NULL,
    end TEXT NOT NULL,
    sun TEXT NOT NULL,
    mon TEXT NOT NULL,
    tue TEXT NOT NULL,
    wed TEXT NOT NULL,
    thu TEXT NOT NULL,
    fri TEXT NOT NULL,
    sat TEXT NOT NULL,
    hol1 TEXT NOT NULL,
    hol2 TEXT NOT NULL,
    hol3 TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS contingency_cards (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    value TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS holidays (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    start TEXT NOT NULL,
    end TEXT NOT NULL,
    hol1 TEXT NOT NULL,
    hol2 TEXT NOT NULL,
    hol3 TEXT NOT NULL,
    repeats TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS alarm_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event TEXT NOT NULL,
    cause TEXT NOT NULL,
    user_id TEXT,
    time TEXT NOT NULL,
    access_log_id TEXT,
    door_id TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS devices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    ip TEXT NOT NULL,
    public_key TEXT NOT NULL DEFAULT ''
  )`,
  `CREATE TABLE IF NOT EXISTS log_types (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL
  )`,
  sqliteSecBoxsDdl('sec_boxs'),
  `CREATE TABLE IF NOT EXISTS contacts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT,
    number TEXT,
    info TEXT,
    user_id INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS contact_groups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT,
    description TEXT,
    parent_id INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS contact_contact_groups (
    contact_id INTEGER NOT NULL,
    contact_group_id INTEGER NOT NULL,
    PRIMARY KEY (contact_id, contact_group_id)
  )`,
  `CREATE TABLE IF NOT EXISTS kiosk_buttons (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    color TEXT,
    text TEXT,
    text_color TEXT,
    font TEXT,
    icon_name TEXT,
    action TEXT,
    font_size INTEGER,
    icon_width INTEGER,
    icon_height INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS timed_alarms (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    time TEXT NOT NULL,
    sun TEXT NOT NULL,
    mon TEXT NOT NULL,
    tue TEXT NOT NULL,
    wed TEXT NOT NULL,
    thu TEXT NOT NULL,
    fri TEXT NOT NULL,
    sat TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS access_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event TEXT NOT NULL,
    type TEXT NOT NULL,
    identification TEXT NOT NULL,
    device_id TEXT NOT NULL,
    timestamp TEXT NOT NULL,
    uuid TEXT NOT NULL DEFAULT ''
  )`,
  `CREATE TABLE IF NOT EXISTS custom_thresholds (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL,
    threshold TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS user_access_rules (
    user_id INTEGER NOT NULL,
    access_rule_id INTEGER NOT NULL,
    PRIMARY KEY (user_id, access_rule_id)
  )`,
  `CREATE TABLE IF NOT EXISTS access_log_access_rules (
    access_log_id INTEGER NOT NULL,
    access_rule_id INTEGER NOT NULL,
    PRIMARY KEY (access_log_id, access_rule_id)
  )`,
  `CREATE TABLE IF NOT EXISTS portal_actions (
    portal_id INTEGER NOT NULL,
    action_id INTEGER NOT NULL,
    PRIMARY KEY (portal_id, action_id)
  )`,
  `CREATE TABLE IF NOT EXISTS alarm_zone_time_zones (
    alarm_zone_id INTEGER NOT NULL,
    time_zone_id INTEGER NOT NULL,
    PRIMARY KEY (alarm_zone_id, time_zone_id)
  )`,
  `CREATE TABLE IF NOT EXISTS contingency_card_access_rules (
    access_rule_id INTEGER PRIMARY KEY DEFAULT 1
  )`,
  `CREATE TABLE IF NOT EXISTS area_access_rules (
    area_id INTEGER NOT NULL,
    access_rule_id INTEGER NOT NULL,
    PRIMARY KEY (area_id, access_rule_id)
  )`,
  `CREATE TABLE IF NOT EXISTS network_interlocking_rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ip TEXT NOT NULL,
    login TEXT NOT NULL,
    password TEXT NOT NULL,
    portal_name TEXT NOT NULL,
    enabled TEXT NOT NULL,
    port TEXT NOT NULL DEFAULT '',
    session_hash TEXT NOT NULL DEFAULT ''
  )`,
  `CREATE TABLE IF NOT EXISTS custom_objects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    object TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS custom_object_fields (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    object_id INTEGER NOT NULL,
    column_name TEXT NOT NULL,
    name TEXT NOT NULL,
    type TEXT NOT NULL,
    not_null INTEGER NOT NULL DEFAULT 0,
    is_unique INTEGER NOT NULL DEFAULT 0,
    default_value TEXT,
    fk_object TEXT,
    fk_field TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    issued_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS device_state (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    time INTEGER NOT NULL,
    category TEXT NOT NULL,
    message TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS interception_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    direction TEXT NOT NULL,
    method TEXT NOT NULL,
    path TEXT NOT NULL,
    timestamp TEXT NOT NULL,
    body TEXT NOT NULL,
    truncated INTEGER NOT NULL DEFAULT 0,
    outcome TEXT,
    status_code INTEGER,
    attempts INTEGER,
    failure_category TEXT
  )`,
  // --- Admin Management Panel additions (strictly additive; kept in sync with
  // schema.ts). Ordered parent-before-child so referenced tables exist first.
  // See design.md → "Data Models → Idempotent DDL additions". ---
  `CREATE TABLE IF NOT EXISTS groups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    identification_mode INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS group_compatibility (
    group_id INTEGER NOT NULL,
    compatible_group_id INTEGER NOT NULL,
    PRIMARY KEY (group_id, compatible_group_id)
  )`,
  `CREATE TABLE IF NOT EXISTS users_groups (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    PRIMARY KEY (user_id, group_id)
  )`,
  `CREATE TABLE IF NOT EXISTS portals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    area_from_id INTEGER,
    area_to_id INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS time_zones (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS time_ranges (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    time_zone_id INTEGER NOT NULL REFERENCES time_zones(id) ON DELETE CASCADE,
    days INTEGER NOT NULL,
    start_time TEXT NOT NULL,
    end_time TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS access_rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    type INTEGER NOT NULL DEFAULT 1,
    priority INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS access_rule_groups (
    access_rule_id INTEGER NOT NULL REFERENCES access_rules(id) ON DELETE CASCADE,
    group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE RESTRICT,
    PRIMARY KEY (access_rule_id, group_id)
  )`,
  `CREATE TABLE IF NOT EXISTS access_rule_time_zones (
    access_rule_id INTEGER NOT NULL REFERENCES access_rules(id) ON DELETE CASCADE,
    time_zone_id INTEGER NOT NULL REFERENCES time_zones(id) ON DELETE RESTRICT,
    PRIMARY KEY (access_rule_id, time_zone_id)
  )`,
  `CREATE TABLE IF NOT EXISTS access_rule_portals (
    access_rule_id INTEGER NOT NULL REFERENCES access_rules(id) ON DELETE CASCADE,
    portal_id INTEGER NOT NULL REFERENCES portals(id) ON DELETE RESTRICT,
    PRIMARY KEY (access_rule_id, portal_id)
  )`,
];

/**
 * Columns added after a table first shipped. `CREATE TABLE IF NOT EXISTS`
 * never alters an existing (persisted) table, so each entry is applied with
 * `ALTER TABLE ... ADD COLUMN` only when the column is missing. Every
 * definition is nullable or carries a DEFAULT, as SQLite requires.
 */
const ADDED_COLUMNS: readonly (readonly [table: string, column: string, ddl: string])[] = [
  ['users', 'salt', "TEXT NOT NULL DEFAULT ''"],
  ['users', 'user_type_id', 'INTEGER'],
  ['users', 'begin_time', 'INTEGER NOT NULL DEFAULT 0'],
  ['users', 'end_time', 'INTEGER NOT NULL DEFAULT 0'],
  ['users', 'image_timestamp', 'INTEGER NOT NULL DEFAULT 0'],
  ['users', 'last_access', 'INTEGER NOT NULL DEFAULT 0'],
  ['users', 'expires', 'INTEGER NOT NULL DEFAULT 0'],
  ['users', 'panic_password', "TEXT NOT NULL DEFAULT ''"],
  ['users', 'panic_salt', "TEXT NOT NULL DEFAULT ''"],
  ['access_logs', 'qrcode_value', "TEXT NOT NULL DEFAULT ''"],
  ['access_logs', 'uhf_tag', "TEXT NOT NULL DEFAULT ''"],
  ['access_logs', 'pin_value', "TEXT NOT NULL DEFAULT ''"],
  ['access_logs', 'confidence', 'INTEGER NOT NULL DEFAULT 0'],
  ['access_logs', 'mask', 'INTEGER NOT NULL DEFAULT 0'],
  ['access_logs', 'equipment_id', 'INTEGER NOT NULL DEFAULT 0'],
  ['access_logs', 'component_id', 'INTEGER NOT NULL DEFAULT 0'],
  ['cards', 'wiegand_format_id', 'INTEGER'],
  ['cards', 'credential_type', 'INTEGER NOT NULL DEFAULT 0'],
  ['cards', 'secret', "TEXT NOT NULL DEFAULT ''"],
  ['pins', 'pin_type', 'INTEGER NOT NULL DEFAULT 0'],
  ['scheduled_unlocks', 'timestamp', 'INTEGER NOT NULL DEFAULT 0'],
  ['devices', 'public_key', "TEXT NOT NULL DEFAULT ''"],
  ['sec_boxs', 'give_up_enabled', 'TEXT'],
  ['sec_boxs', 'rex_mode', 'TEXT'],
  ['contacts', 'info', 'TEXT'],
  ['contacts', 'user_id', 'INTEGER'],
  ['access_events', 'uuid', "TEXT NOT NULL DEFAULT ''"],
  ['network_interlocking_rules', 'port', "TEXT NOT NULL DEFAULT ''"],
  ['network_interlocking_rules', 'session_hash', "TEXT NOT NULL DEFAULT ''"],
  ['groups', 'identification_mode', 'INTEGER'],
  ['portals', 'area_from_id', 'INTEGER'],
  ['portals', 'area_to_id', 'INTEGER'],
  ['access_rules', 'type', 'INTEGER NOT NULL DEFAULT 1'],
  ['access_rules', 'priority', 'INTEGER NOT NULL DEFAULT 0'],
];

/** Columns renamed to match the official docs (applied only on legacy tables). */
const RENAMED_COLUMNS: readonly (readonly [table: string, from: string, to: string])[] = [
  ['actions', 'group_id', 'id'],
  ['timed_alarms', 'start', 'time'],
];

/**
 * Uniqueness the official docs require. Implemented as unique indexes (not
 * inline constraints) so the same statements also upgrade persisted databases.
 */
const UNIQUE_INDEXES: readonly (readonly [name: string, table: string, column: string])[] = [
  ['ux_cards_value', 'cards', 'value'],
  ['ux_qrcodes_value', 'qrcodes', 'value'],
  ['ux_pins_value', 'pins', 'value'],
  ['ux_pins_user_id', 'pins', 'user_id'],
];

/**
 * Seed rows for the read-only `wiegand_modes` lookup table. The documentation
 * defines the columns but not the row contents, so the layouts below are the
 * standard industry Wiegand formats (documented divergence in the README).
 */
const WIEGAND_MODE_SEED: readonly (readonly [
  id: number,
  name: string,
  size: number,
  format: string,
  parities: string,
  order: string,
])[] = [
  [1, '26', 26, 'F[2:9], C[10:25]', 'E(1)[2:13], O(26)[14:25]', '1, 26'],
  [2, '34', 34, 'F[2:17], C[18:33]', 'E(1)[2:17], O(34)[18:33]', '1, 34'],
  [3, '35', 35, 'F[3:14], C[15:34]', 'E(2)[3:34], O(35)[2:34]', '2, 35'],
  [4, '37(H10302)', 37, 'C[2:36]', 'E(1)[2:19], O(37)[19:36]', '1, 37'],
  [5, '37(H10304)', 37, 'F[2:17], C[18:36]', 'E(1)[2:19], O(37)[19:36]', '1, 37'],
  [6, '48', 48, 'F[3:24], C[25:47]', 'E(2)[3:47], O(48)[2:47]', '2, 48'],
  [7, '56', 56, 'F[2:21], C[22:55]', '', ''],
  [8, '64', 64, 'F[2:9], C[10:57]', '', ''],
  [9, '32', 32, 'C[1:32]', '', ''],
  [10, '40', 40, 'C[1:40]', '', ''],
  [11, '42', 42, 'C[1:42]', '', ''],
  [12, '66', 66, 'C[1:66]', '', ''],
  [13, 'custom', 0, '', '', ''],
];

function tableColumns(db: DrizzleDb, table: string): string[] {
  const rows = db.$client.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  return rows.map((r) => r.name);
}

/**
 * Databases of earlier releases keep `sec_boxs.id` as INTEGER. Rebuild the table with a TEXT id,
 * copying every row and column, so 64-bit uids survive a read.
 */
function migrateSecBoxIds(db: DrizzleDb): void {
  const info = db.$client.prepare('PRAGMA table_info(sec_boxs)').all() as { name: string; type: string }[];
  if (info.find((c) => c.name === 'id')?.type.toUpperCase() !== 'INTEGER') {
    return;
  }
  const rebuild = db.$client.transaction(() => {
    db.$client.exec('ALTER TABLE sec_boxs RENAME TO sec_boxs_old');
    db.$client.exec(sqliteSecBoxsDdl('sec_boxs'));
    const shared = info
      .map((c) => c.name)
      .filter((name) => tableColumns(db, 'sec_boxs').includes(name));
    const list = shared.join(', ');
    const values = shared.map((name) => (name === 'id' ? 'CAST(id AS TEXT)' : name)).join(', ');
    db.$client.exec(`INSERT INTO sec_boxs (${list}) SELECT ${values} FROM sec_boxs_old`);
    db.$client.exec('DROP TABLE sec_boxs_old');
  });
  rebuild();
}

/**
 * Bring a database created by an older version up to the current schema:
 * rename columns, add missing columns, enforce documented uniqueness and seed
 * the read-only lookup tables. Idempotent, additive, and never drops data.
 */
function migrate(db: DrizzleDb): void {
  migrateSecBoxIds(db);
  for (const [table, from, to] of RENAMED_COLUMNS) {
    const cols = tableColumns(db, table);
    if (cols.includes(from) && !cols.includes(to)) {
      db.$client.exec(`ALTER TABLE ${table} RENAME COLUMN ${from} TO ${to}`);
    }
  }
  for (const [table, column, ddl] of ADDED_COLUMNS) {
    if (!tableColumns(db, table).includes(column)) {
      db.$client.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
    }
  }
  for (const [name, table, column] of UNIQUE_INDEXES) {
    try {
      db.$client.exec(`CREATE UNIQUE INDEX IF NOT EXISTS ${name} ON ${table}(${column})`);
    } catch {
      // A legacy database that already holds duplicates cannot take the unique
      // index; keep it usable rather than refusing to boot.
    }
  }
  const seed = db.$client.prepare(
    `INSERT OR IGNORE INTO wiegand_modes
       (id, name, size, format, parities, parities_calculation_order)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  for (const row of WIEGAND_MODE_SEED) {
    seed.run(...row);
  }
}

/**
 * Create all emulator tables if they do not already exist, then upgrade any
 * pre-existing (persisted) tables to the current shape. Idempotent: safe to
 * call on every startup regardless of whether the database is new or existing.
 */
export function createTables(db: DrizzleDb): void {
  for (const statement of CREATE_TABLE_STATEMENTS) {
    db.$client.exec(statement);
  }
  migrate(db);
}

/**
 * Open a database connection and wrap it with Drizzle.
 *
 * - `ephemeral` opens an in-memory database (`:memory:`).
 * - `persistent` opens the file at `options.filePath` and enables WAL journaling
 *   and foreign-key enforcement.
 *
 * @throws Error when `mode === 'persistent'` but no `filePath` is supplied.
 */
export function openConnection(options: CreateDbOptions): Connection {
  let sqlite: SqliteDatabase;

  if (options.mode === 'persistent') {
    if (!options.filePath || options.filePath.trim() === '') {
      throw new Error(
        "createDb: 'persistent' mode requires a non-empty 'filePath' option",
      );
    }
    sqlite = new Database(options.filePath);
    // Durability/concurrency tuning appropriate for a file-backed DB.
    sqlite.pragma('journal_mode = WAL');
    sqlite.pragma('foreign_keys = ON');
  } else {
    sqlite = new Database(':memory:');
    sqlite.pragma('foreign_keys = ON');
  }

  const db = drizzle(sqlite, { schema });

  return {
    db,
    sqlite,
    close(): void {
      sqlite.close();
    },
  };
}

/**
 * Convenience factory: open a connection AND bootstrap the tables, returning the
 * ready-to-use typed Drizzle database. Use {@link openConnection} directly when
 * you need the underlying driver handle or explicit `close()`.
 *
 * @throws Error when `mode === 'persistent'` but no `filePath` is supplied.
 */
export function createDb(options: CreateDbOptions): DrizzleDb {
  const { db } = openConnection(options);
  createTables(db);
  return db;
}
