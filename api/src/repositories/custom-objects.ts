/**
 * Custom object schema ("Schema de Objeto Customizado"): lets clients define
 * their own object types at runtime and then use them through the regular
 * `create/load/modify/destroy_objects.fcgi` calls.
 *
 * Each custom object is a real SQLite table named after the object; its schema
 * is also recorded in `custom_objects` / `custom_object_fields` so it survives
 * restarts in persistent mode and so `object_metadata.fcgi` can describe it.
 * Column changes (add / update / remove) are applied by rebuilding the table
 * from that metadata, which is the portable way to alter a column in SQLite.
 *
 * Foreign keys are recorded and reported by `object_metadata` but not enforced
 * by the database (documented divergence).
 */
import { getTableColumns } from 'drizzle-orm';
import { blob, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import type { SQLiteColumn, SQLiteColumnBuilderBase } from 'drizzle-orm/sqlite-core';
import type { DrizzleDb } from '../db/connection.js';
import { ValidationError } from './errors.js';
import type { ColumnDefinition, ObjectDefinition } from './object-registry.js';

export const CUSTOM_FIELD_TYPES = ['INTEGER', 'BIGINT', 'TEXT', 'BLOB'] as const;
export type CustomFieldType = (typeof CUSTOM_FIELD_TYPES)[number];

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
/** Scratch table used while rebuilding; leading `__` + `$` can never match IDENTIFIER. */
const SCRATCH_TABLE = '__rebuild$tmp';
const PROTOTYPE_NAMES = new Set(['__proto__', 'constructor', 'prototype', 'toString', 'valueOf', 'hasOwnProperty']);

interface ObjectRow {
  id: number;
  object: string;
  name: string;
}

interface FieldRow {
  id: number;
  object_id: number;
  column_name: string;
  name: string;
  type: CustomFieldType;
  not_null: number;
  is_unique: number;
  default_value: string | null;
  fk_object: string | null;
  fk_field: string | null;
}

/** A field as sent by `object_add` / `object_add_field` / `object_update_field`. */
export interface FieldInput {
  column_name?: unknown;
  name?: unknown;
  type?: unknown;
  constraint?: unknown;
  unique?: unknown;
  default_value?: unknown;
  foreign_key?: unknown;
}

/** One entry of the `object_metadata.fcgi` response. */
export interface ObjectMetadata {
  fields: Record<
    string,
    {
      type: string;
      'primary key': boolean;
      'not null': boolean;
      'default value': string;
      unique: boolean;
      'foreign key'?: { object: string; field: string };
    }
  >;
  joins: Record<string, { object: string; field: string }[]>;
}

/** What the custom-schema layer needs to know about built-in objects. */
export interface BuiltInObjects {
  has(object: string): boolean;
  hasField(object: string, field: string): boolean;
  /** True when `name` is the SQL table of a built-in object. */
  hasTable(name: string): boolean;
}

function fail(message: string, parameter?: string): never {
  throw new ValidationError(message, parameter);
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value === '') {
    fail(`Missing or invalid required field: '${field}'.`, field);
  }
  return value;
}

function requireIdentifier(value: unknown, field: string): string {
  const v = requireString(value, field);
  if (!IDENTIFIER.test(v)) {
    fail(`Field '${field}' must be a valid identifier (letters, digits, underscore).`, field);
  }
  return v;
}

function requireType(value: unknown): CustomFieldType {
  if (typeof value !== 'string' || !(CUSTOM_FIELD_TYPES as readonly string[]).includes(value)) {
    fail(`Field 'type' must be one of ${CUSTOM_FIELD_TYPES.join(', ')}.`, 'type');
  }
  return value as CustomFieldType;
}

function parseConstraint(value: unknown, required: boolean): boolean {
  if (value === undefined || value === null) {
    if (required) {
      fail("Missing required field: 'constraint'.", 'constraint');
    }
    return false;
  }
  if (value !== 'NONE' && value !== 'NOT_NULL') {
    fail("Field 'constraint' must be \"NONE\" or \"NOT_NULL\".", 'constraint');
  }
  return value === 'NOT_NULL';
}

function parseBool(value: unknown, field: string): boolean | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== 'boolean') {
    fail(`Field '${field}' must be a boolean.`, field);
  }
  return value;
}

/** Validate a default value against the column type; returns its JSON form. */
function encodeDefault(type: CustomFieldType, value: unknown): string {
  const ok =
    type === 'TEXT' || type === 'BLOB'
      ? typeof value === 'string'
      : typeof value === 'number' && Number.isInteger(value);
  if (!ok) {
    fail(`Field 'default_value' must match the field type (${type}).`, 'default_value');
  }
  return JSON.stringify(value);
}

function quote(identifier: string): string {
  return `"${identifier}"`;
}

function sqlLiteral(type: CustomFieldType, json: string): string {
  const value = JSON.parse(json) as string | number;
  if (type === 'TEXT') {
    return `'${String(value).replace(/'/g, "''")}'`;
  }
  if (type === 'BLOB') {
    return `X'${Buffer.from(String(value), 'base64').toString('hex')}'`;
  }
  return String(value);
}

export class CustomObjectSchema {
  constructor(
    private readonly db: DrizzleDb,
    private readonly builtIns: BuiltInObjects,
  ) {}

  private get sqlite(): DrizzleDb['$client'] {
    return this.db.$client;
  }

  // ----- reads --------------------------------------------------------------

  /** A custom object whose name collides with a built-in is never adopted. */
  private shadowed(object: string): boolean {
    return this.builtIns.has(object) || this.builtIns.hasTable(object);
  }

  private objectRow(object: string): ObjectRow | undefined {
    return this.sqlite.prepare('SELECT * FROM custom_objects WHERE object = ?').get(object) as
      | ObjectRow
      | undefined;
  }

  private fieldRows(objectId: number): FieldRow[] {
    return this.sqlite
      .prepare('SELECT * FROM custom_object_fields WHERE object_id = ? ORDER BY id')
      .all(objectId) as FieldRow[];
  }

  has(object: string): boolean {
    return this.objectRow(object) !== undefined && !this.shadowed(object);
  }

  hasField(object: string, field: string): boolean {
    const row = this.objectRow(object);
    if (row === undefined) {
      return false;
    }
    return field === 'id' || this.fieldRows(row.id).some((f) => f.column_name === field);
  }

  /** Build the {@link ObjectDefinition} for a custom object, if it exists. */
  definition(object: string): ObjectDefinition | undefined {
    const row = this.objectRow(object);
    if (row === undefined || this.shadowed(object)) {
      return undefined;
    }
    const cols: Record<string, SQLiteColumnBuilderBase> = {
      id: integer('id').primaryKey({ autoIncrement: true }),
    };
    const blobs = new Set<string>();
    for (const f of this.fieldRows(row.id)) {
      if (f.type === 'TEXT') {
        cols[f.column_name] = text(f.column_name);
      } else if (f.type === 'BLOB') {
        cols[f.column_name] = blob(f.column_name, { mode: 'buffer' });
        blobs.add(f.column_name);
      } else {
        cols[f.column_name] = integer(f.column_name);
      }
    }
    const table = sqliteTable(row.object, cols as never);
    const columns = Object.create(null) as Record<string, ColumnDefinition>;
    for (const [name, column] of Object.entries(
      getTableColumns(table) as Record<string, SQLiteColumn>,
    )) {
      columns[name] = {
        column,
        schemaKey: name,
        numeric: !blobs.has(name) && column.dataType === 'number',
        blob: blobs.has(name),
      };
    }
    return { table, columns, primaryKey: ['id'] };
  }

  /** `object_metadata.fcgi` entries for custom objects. */
  metadata(): Record<string, ObjectMetadata> {
    const out: Record<string, ObjectMetadata> = {};
    const objects = this.sqlite.prepare('SELECT * FROM custom_objects ORDER BY id').all() as ObjectRow[];
    for (const o of objects) {
      if (this.shadowed(o.object)) {
        continue;
      }
      const fields: ObjectMetadata['fields'] = {
        id: {
          type: 'INTEGER',
          'primary key': true,
          'not null': true,
          'default value': '',
          unique: false,
        },
      };
      const joins: ObjectMetadata['joins'] = {};
      for (const f of this.fieldRows(o.id)) {
        const entry: ObjectMetadata['fields'][string] = {
          type: f.type,
          'primary key': false,
          'not null': f.not_null === 1,
          'default value': f.default_value === null ? '' : String(JSON.parse(f.default_value)),
          unique: f.is_unique === 1,
        };
        if (f.fk_object !== null && f.fk_field !== null) {
          entry['foreign key'] = { object: f.fk_object, field: f.fk_field };
          joins[f.column_name] = [{ object: f.fk_object, field: f.fk_field }];
        }
        fields[f.column_name] = entry;
      }
      out[o.object] = { fields, joins };
    }
    return out;
  }

  /** Schema of every custom object with its table id/label, for `export_custom_tables_metadata.fcgi`. */
  describe(): {
    id: number;
    object: string;
    name: string;
    fields: {
      column_name: string;
      default_value: string;
      type: string;
      constraint: 'NONE' | 'NOT_NULL';
      unique: boolean;
      name: string;
      fk_object: string;
      fk_field: string;
    }[];
  }[] {
    const objects = this.sqlite.prepare('SELECT * FROM custom_objects ORDER BY id').all() as ObjectRow[];
    return objects
      .filter((o) => !this.shadowed(o.object))
      .map((o) => ({
        id: o.id,
        object: o.object,
        name: o.name,
        fields: this.fieldRows(o.id).map((f) => ({
          column_name: f.column_name,
          default_value: f.default_value === null ? '' : String(JSON.parse(f.default_value)),
          type: f.type,
          constraint: f.not_null === 1 ? ('NOT_NULL' as const) : ('NONE' as const),
          unique: f.is_unique === 1,
          name: f.name,
          fk_object: f.fk_object ?? '',
          fk_field: f.fk_field ?? '',
        })),
      }));
  }

  // ----- writes -------------------------------------------------------------

  /** `object_add.fcgi`: returns the id of the created table. */
  add(input: Record<string, unknown>): number {
    const object = requireIdentifier(input.object, 'object');
    const name = requireString(input.name, 'name');
    const fieldsInput = input.fields;
    if (!Array.isArray(fieldsInput) || fieldsInput.length === 0) {
      fail("Field 'fields' must be a non-empty array.", 'fields');
    }
    if (
      PROTOTYPE_NAMES.has(object) ||
      this.builtIns.has(object) ||
      this.tableExists(object) ||
      this.has(object)
    ) {
      fail(`Object '${object}' already exists.`, 'object');
    }
    let customId: number | undefined;
    if (input.id !== undefined && input.id !== null) {
      if (typeof input.id !== 'number' || !Number.isInteger(input.id) || input.id <= 0) {
        fail("Field 'id' must be a positive integer.", 'id');
      }
      customId = input.id;
      if (this.sqlite.prepare('SELECT 1 FROM custom_objects WHERE id = ?').get(customId)) {
        fail(`Custom object id ${String(customId)} already exists.`, 'id');
      }
    }

    const seen = new Set<string>();
    const parsed = (fieldsInput as FieldInput[]).map((f) => {
      const p = this.parseField(f, { forAdd: true });
      if (p.column_name === 'id' || seen.has(p.column_name)) {
        fail(`Duplicate or reserved column_name '${p.column_name}'.`, 'column_name');
      }
      seen.add(p.column_name);
      return p;
    });

    return this.transaction(() => {
      const res = this.sqlite
        .prepare('INSERT INTO custom_objects (id, object, name) VALUES (?, ?, ?)')
        .run(customId ?? null, object, name);
      const objectId = Number(res.lastInsertRowid);
      for (const p of parsed) {
        this.insertField(objectId, p);
      }
      this.rebuild(objectId, new Map());
      return objectId;
    });
  }

  /** `object_remove.fcgi`: drops the tables with the given ids. */
  remove(ids: unknown): void {
    const list = this.requireIds(ids);
    this.transaction(() => {
      for (const id of list) {
        const row = this.sqlite.prepare('SELECT * FROM custom_objects WHERE id = ?').get(id) as
          | ObjectRow
          | undefined;
        if (row === undefined) {
          continue;
        }
        if (this.shadowed(row.object)) {
          fail(`Refusing to drop built-in table '${row.object}'.`, 'ids');
        }
        this.sqlite.exec(`DROP TABLE IF EXISTS ${quote(row.object)}`);
        // Other custom objects no longer have a target for their foreign keys.
        this.sqlite
          .prepare(
            'UPDATE custom_object_fields SET fk_object = NULL, fk_field = NULL WHERE fk_object = ?',
          )
          .run(row.object);
        this.sqlite.prepare('DELETE FROM custom_object_fields WHERE object_id = ?').run(row.id);
        this.sqlite.prepare('DELETE FROM custom_objects WHERE id = ?').run(row.id);
      }
    });
  }

  /** `object_add_field.fcgi`: returns the id of the created column. */
  addField(input: Record<string, unknown>): number {
    const object = requireString(input.object, 'object');
    const row = this.objectRow(object);
    if (row === undefined) {
      fail(`Unknown custom object: '${object}'.`, 'object');
    }
    const parsed = this.parseField(input as FieldInput, { forAdd: true });
    if (parsed.not_null && parsed.default_value === null) {
      fail("Field 'default_value' is required when constraint is NOT_NULL.", 'default_value');
    }
    if (parsed.column_name === 'id' || this.fieldRows(row.id).some((f) => f.column_name === parsed.column_name)) {
      fail(`Column '${parsed.column_name}' already exists on '${object}'.`, 'column_name');
    }
    return this.transaction(() => {
      const fieldId = this.insertField(row.id, parsed);
      this.rebuild(row.id, new Map());
      return fieldId;
    });
  }

  /** `object_remove_fields.fcgi`: returns the ids actually removed. */
  removeFields(ids: unknown): number[] {
    const list = this.requireIds(ids);
    const removed: number[] = [];
    this.transaction(() => {
      const touched = new Set<number>();
      for (const id of list) {
        const f = this.sqlite.prepare('SELECT * FROM custom_object_fields WHERE id = ?').get(id) as
          | FieldRow
          | undefined;
        if (f === undefined) {
          continue;
        }
        this.sqlite.prepare('DELETE FROM custom_object_fields WHERE id = ?').run(id);
        touched.add(f.object_id);
        removed.push(id);
      }
      for (const objectId of touched) {
        this.rebuild(objectId, new Map());
      }
    });
    return removed;
  }

  /** `object_update_field.fcgi`. */
  updateField(input: Record<string, unknown>): void {
    if (typeof input.id !== 'number' || !Number.isInteger(input.id)) {
      fail("Missing or invalid required field: 'id'.", 'id');
    }
    const existing = this.sqlite
      .prepare('SELECT * FROM custom_object_fields WHERE id = ?')
      .get(input.id) as FieldRow | undefined;
    if (existing === undefined) {
      fail(`Unknown field id: ${String(input.id)}.`, 'id');
    }
    const parsed = this.parseField(input as FieldInput, { forAdd: false, existing });
    if (
      parsed.column_name === 'id' ||
      this.fieldRows(existing.object_id).some(
        (f) => f.id !== existing.id && f.column_name === parsed.column_name,
      )
    ) {
      fail(`Column '${parsed.column_name}' already exists.`, 'column_name');
    }
    this.transaction(() => {
      this.sqlite
        .prepare(
          `UPDATE custom_object_fields SET column_name = ?, name = ?, type = ?, not_null = ?,
             is_unique = ?, default_value = ?, fk_object = ?, fk_field = ? WHERE id = ?`,
        )
        .run(
          parsed.column_name,
          parsed.name,
          parsed.type,
          parsed.not_null ? 1 : 0,
          parsed.unique ? 1 : 0,
          parsed.default_value,
          parsed.fk?.object ?? null,
          parsed.fk?.field ?? null,
          existing.id,
        );
      this.rebuild(existing.object_id, new Map([[existing.id, existing.column_name]]));
    });
  }

  // ----- helpers ------------------------------------------------------------

  private transaction<T>(fn: () => T): T {
    return this.sqlite.transaction(fn)();
  }

  private tableExists(name: string): boolean {
    return (
      this.sqlite
        .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND lower(name) = lower(?)")
        .get(name) !== undefined || name.toLowerCase().startsWith('sqlite_')
    );
  }

  private requireIds(ids: unknown): number[] {
    if (
      !Array.isArray(ids) ||
      ids.some((i) => typeof i !== 'number' || !Number.isInteger(i))
    ) {
      fail("Field 'ids' must be an array of integers.", 'ids');
    }
    return ids as number[];
  }

  private parseField(
    input: FieldInput,
    ctx: { forAdd: boolean; existing?: FieldRow },
  ): {
    column_name: string;
    name: string;
    type: CustomFieldType;
    not_null: boolean;
    unique: boolean;
    default_value: string | null;
    fk: { object: string; field: string } | null;
  } {
    if (input === null || typeof input !== 'object') {
      fail('Each field must be an object.', 'fields');
    }
    const column_name = requireIdentifier(input.column_name, 'column_name');
    const type = requireType(input.type);
    const name = ctx.forAdd
      ? requireString(input.name, 'name')
      : input.name === undefined
        ? (ctx.existing as FieldRow).name
        : requireString(input.name, 'name');
    const not_null = parseConstraint(input.constraint, !ctx.forAdd);
    const uniqueInput = parseBool(input.unique, 'unique');
    const unique = uniqueInput ?? (ctx.forAdd ? false : (ctx.existing as FieldRow).is_unique === 1);

    let default_value: string | null = null;
    if (input.default_value !== undefined && input.default_value !== null) {
      default_value = encodeDefault(type, input.default_value);
    } else if (!ctx.forAdd && ctx.existing !== undefined) {
      default_value = ctx.existing.default_value;
    }
    if (!ctx.forAdd && uniqueInput === true && input.default_value === undefined) {
      fail("Field 'default_value' is required when 'unique' is set.", 'default_value');
    }

    let fk: { object: string; field: string } | null = null;
    if (input.foreign_key !== undefined && input.foreign_key !== null) {
      const raw = input.foreign_key as { object?: unknown; field?: unknown };
      if (typeof raw !== 'object') {
        fail("Field 'foreign_key' must be an object.", 'foreign_key');
      }
      const object = requireString(raw.object, 'foreign_key.object');
      const field = requireString(raw.field, 'foreign_key.field');
      if (!this.referenceExists(object, field)) {
        fail(`Foreign key target '${object}.${field}' does not exist.`, 'foreign_key');
      }
      fk = { object, field };
    } else if (!ctx.forAdd && ctx.existing?.fk_object) {
      fk = { object: ctx.existing.fk_object, field: ctx.existing.fk_field as string };
    }
    return { column_name, name, type, not_null, unique, default_value, fk };
  }

  private referenceExists(object: string, field: string): boolean {
    if (this.builtIns.has(object)) {
      return this.builtIns.hasField(object, field);
    }
    return this.hasField(object, field);
  }

  private insertField(
    objectId: number,
    p: ReturnType<CustomObjectSchema['parseField']>,
  ): number {
    const res = this.sqlite
      .prepare(
        `INSERT INTO custom_object_fields
           (object_id, column_name, name, type, not_null, is_unique, default_value, fk_object, fk_field)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        objectId,
        p.column_name,
        p.name,
        p.type,
        p.not_null ? 1 : 0,
        p.unique ? 1 : 0,
        p.default_value,
        p.fk?.object ?? null,
        p.fk?.field ?? null,
      );
    return Number(res.lastInsertRowid);
  }

  /**
   * (Re)create the SQL table of a custom object from its metadata, copying the
   * existing rows. `renamed` maps a field id to its previous column name so
   * data survives a column rename.
   */
  private rebuild(objectId: number, renamed: Map<number, string>): void {
    const row = this.sqlite.prepare('SELECT * FROM custom_objects WHERE id = ?').get(objectId) as ObjectRow;
    const fields = this.fieldRows(objectId);
    const existed = this.tableExists(row.object);
    const oldColumns = existed
      ? new Set(
          (this.sqlite.prepare(`PRAGMA table_info(${quote(row.object)})`).all() as { name: string }[]).map(
            (c) => c.name,
          ),
        )
      : new Set<string>();

    const defs = fields.map((f) => {
      let ddl = `${quote(f.column_name)} ${f.type}`;
      if (f.not_null === 1) {
        ddl += ' NOT NULL';
      }
      if (f.default_value !== null) {
        ddl += ` DEFAULT ${sqlLiteral(f.type, f.default_value)}`;
      }
      if (f.is_unique === 1) {
        ddl += ' UNIQUE';
      }
      return ddl;
    });
    const createSql = (table: string): string =>
      `CREATE TABLE ${quote(table)} (id INTEGER PRIMARY KEY AUTOINCREMENT${
        defs.length > 0 ? `, ${defs.join(', ')}` : ''
      })`;

    if (!existed) {
      this.sqlite.exec(createSql(row.object));
      return;
    }

    const tmp = SCRATCH_TABLE; // not a valid IDENTIFIER, so never a custom object
    this.sqlite.exec(`DROP TABLE IF EXISTS ${quote(tmp)}`);
    this.sqlite.exec(createSql(tmp));

    const targets = ['id'];
    const sources = ['id'];
    for (const f of fields) {
      const previous = renamed.get(f.id) ?? f.column_name;
      if (!oldColumns.has(previous)) {
        continue; // brand-new column: takes its DEFAULT
      }
      targets.push(quote(f.column_name));
      sources.push(
        f.not_null === 1 && f.default_value !== null
          ? `COALESCE(${quote(previous)}, ${sqlLiteral(f.type, f.default_value)})`
          : quote(previous),
      );
    }
    try {
      this.sqlite.exec(
        `INSERT INTO ${quote(tmp)} (${targets.join(', ')}) SELECT ${sources.join(', ')} FROM ${quote(row.object)}`,
      );
    } catch (error) {
      this.sqlite.exec(`DROP TABLE IF EXISTS ${quote(tmp)}`);
      const code = (error as { code?: unknown }).code;
      if (typeof code === 'string' && code.startsWith('SQLITE_CONSTRAINT')) {
        fail(`Existing rows of '${row.object}' violate the new column constraints.`, row.object);
      }
      throw error;
    }
    const seq = this.sqlite
      .prepare('SELECT seq FROM sqlite_sequence WHERE name = ?')
      .get(row.object) as { seq: number } | undefined;
    this.sqlite.exec(`DROP TABLE ${quote(row.object)}`);
    this.sqlite.exec(`ALTER TABLE ${quote(tmp)} RENAME TO ${quote(row.object)}`);
    if (seq !== undefined) {
      // Keep AUTOINCREMENT monotonic: ids of deleted rows are never reused.
      this.sqlite
        .prepare('UPDATE sqlite_sequence SET seq = MAX(seq, ?) WHERE name = ?')
        .run(seq.seq, row.object);
    }
  }
}
