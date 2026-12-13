/**
 * ObjectStore — CRUD over the Control-iD object model via Drizzle/SQLite.
 *
 * The store exposes the device object operations mirrored by the `.fcgi`
 * object endpoints:
 *
 *   - `create(object, values[])`     → `create_objects.fcgi`  → `{ ids: [...] }`
 *   - `load(object, filters?, opts?)`→ `load_objects.fcgi`    → matching records
 *   - `modify(object, values, where)`→ `modify_objects.fcgi`  → `{ changes }`
 *   - `destroy(object, where)`       → `destroy_objects.fcgi` → `{ changes }`
 *   - `createOrModify(object, values[])` → `create_or_modify_objects.fcgi`
 *                                      → `{ changes }` (upsert on the primary key)
 *
 * The built-in objects, their known columns, and the mapping between the
 * device wire column names (snake_case, e.g. `user_id`) and the Drizzle schema
 * columns come from the data-driven {@link OBJECT_REGISTRY}. Objects created at
 * runtime through the custom-schema calls (`object_add` & friends, see
 * {@link CustomObjectSchema}) are resolved dynamically alongside it, so every
 * operation below works on them too.
 *
 *   - `load` returns records where EVERY supplied filter matches (AND
 *     semantics, Req 4.4); an empty store or a no-match filter yields `[]`
 *     (Req 4.2).
 *   - Any filter/where/value key that is not a known column for the object is
 *     rejected with a {@link ValidationError} naming the offending parameter
 *     (Req 4.5).
 *
 * Records are returned keyed by the device wire column names (snake_case) and
 * stringified so the returned shape matches the device wire format (see the
 * `access_logs` shape in the API catalog).
 *
 * See design.md → "ObjectStore / UserRepository", "Data Models", Requirement 4.
 */
import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  like,
  lt,
  lte,
  ne,
  notInArray,
  notLike,
  sql,
} from 'drizzle-orm';
import { getTableName } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import type { DrizzleDb } from '../db/connection.js';
import { CustomObjectSchema, type ObjectMetadata } from './custom-objects.js';
import type { DaoObjectChange } from '../shared/index.js';
import { DOCUMENTED_OBJECTS, type DocumentedType } from './documented-objects.js';
import { ValidationError } from './errors.js';
import {
  OBJECT_REGISTRY,
  type ColumnDefinition,
  type ObjectDefinition,
} from './object-registry.js';

/** SQL table names backing the built-in objects (never droppable as custom). */
const BUILT_IN_TABLES = new Set(
  Object.values(OBJECT_REGISTRY).map((d) => getTableName(d.table)),
);

/**
 * Objects whose writes the Monitor reports (`dao` notification, docs: "Introdução
 * ao Monitor"): inserts, updates and deletes of these tables only.
 */
export const MONITORED_OBJECTS: ReadonlySet<string> = new Set([
  'access_logs',
  'templates',
  'cards',
  'alarm_logs',
]);

/** Ids per `IN (...)` statement when loading the records of a write. */
const RECORD_CHUNK = 500;

/** Receives the changes one write made to a monitored object (the Monitor's `dao`). */
export type ObjectChangeListener = (changes: DaoObjectChange[]) => void;

/** Tables a factory reset must NOT empty (not user data, or emptied elsewhere). */
const NOT_USER_DATA_TABLES = new Set([
  'config',
  'sessions',
  'device_state',
  'audit_logs',
  'interception_log',
  'wiegand_modes',
  'custom_objects',
  'custom_object_fields',
]);

/** Comparison operators accepted in a `where` constraint (load_objects docs). */
const OPERATORS = new Set([
  '=',
  '==',
  'LIKE',
  '!=',
  '<>',
  'NOT LIKE',
  '>',
  '<',
  '>=',
  '<=',
  'IN',
  'NOT IN',
]);

/** One normalized `where` constraint. */
interface Condition {
  field: string;
  op: string;
  value: unknown;
}

/** Optional `load_objects.fcgi` parameters other than `where`. */
export interface LoadOptions {
  /** Wire columns to return; all columns when omitted. */
  fields?: string[];
  /** Maximum number of records. */
  limit?: number;
  /** Records to skip; ignored unless `limit` is set (per the docs). */
  offset?: number;
  /**
   * Fields to sort by. The special entries `ascending` / `descending` set the
   * direction (the last one wins). `{ object, field }` entries are accepted
   * when `object` is the object being loaded.
   */
  order?: (string | { object?: string; field: string })[];
  /** Fields to group by (SQL GROUP BY). */
  group?: (string | { object?: string; field: string })[];
  /** `LEFT` or `INNER`; accepted for compatibility, cross-object joins are not supported. */
  join?: string;
}

/** Result of a {@link ObjectStore.create} call. */
export interface CreateResult {
  /** The auto-incremented ids assigned to the inserted rows, in order. */
  ids: number[];
}

/** Result of a {@link ObjectStore.modify}/{@link ObjectStore.destroy} call. */
export interface ChangesResult {
  /** The number of rows affected. */
  changes: number;
}

function isConstraintError(error: unknown): boolean {
  const code = error instanceof Error ? (error as Error & { code?: unknown }).code : undefined;
  return typeof code === 'string' && code.startsWith('SQLITE_CONSTRAINT');
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Documented type → `object_metadata.fcgi` type name. */
const METADATA_TYPES: Record<DocumentedType, string> = {
  i: 'INTEGER',
  l: 'BIGINT',
  s: 'TEXT',
  b: 'INTEGER',
  x: 'TEXT',
};

/**
 * CRUD facade over the Control-iD object model backed by Drizzle/SQLite.
 */
export class ObjectStore {
  /** Runtime-defined object types (`object_add` & friends). */
  readonly custom: CustomObjectSchema;

  constructor(
    private readonly db: DrizzleDb,
    /** Called after every committed write to a {@link MONITORED_OBJECTS} table. */
    private readonly onChange?: ObjectChangeListener,
    /** Whether anyone would receive a change right now; when it says no, no record is loaded. */
    private readonly hasInterest?: () => Promise<boolean>,
  ) {
    this.custom = new CustomObjectSchema(db, {
      has: (object) => OBJECT_REGISTRY[object] !== undefined,
      hasField: (object, field) => OBJECT_REGISTRY[object]?.columns[field] !== undefined,
      hasTable: (name) => BUILT_IN_TABLES.has(name),
    });
  }

  /**
   * Resolve an object definition or throw a {@link ValidationError} naming the
   * unknown object (Req 4.5). Built-in objects win over custom ones.
   */
  private definition(object: string): ObjectDefinition {
    const def = OBJECT_REGISTRY[object] ?? this.custom.definition(object);
    if (!def) {
      throw new ValidationError(`Unknown object type: '${object}'`, object);
    }
    return def;
  }

  /** Like {@link definition}, and rejects read-only (lookup) objects. */
  private writableDefinition(object: string): ObjectDefinition {
    const def = this.definition(object);
    if (def.readOnly) {
      throw new ValidationError(`Object '${object}' is read-only.`, object);
    }
    return def;
  }

  /**
   * Validate that every key in `params` is a recognized column for the object.
   * Throws a {@link ValidationError} naming the first unrecognized parameter
   * (Req 4.5). Returns the resolved {@link ColumnDefinition}s keyed by wire name.
   */
  private resolveColumns(
    def: ObjectDefinition,
    params: Record<string, unknown>,
    kind: 'filter' | 'where' | 'value',
  ): Record<string, ColumnDefinition> {
    const resolved: Record<string, ColumnDefinition> = {};
    for (const key of Object.keys(params)) {
      const col = def.columns[key];
      if (col === undefined) {
        throw new ValidationError(`Unrecognized ${kind} parameter: '${key}'`, key);
      }
      resolved[key] = col;
    }
    return resolved;
  }

  /**
   * Normalize a `where` argument into conditions. Accepts the documented
   * `{ object: { field: value | { op: value } } }` form, the flat
   * `{ field: value | { op: value } }` form, and the documented array form
   * `[{ object, field, operator, value }]` (connectors are treated as AND).
   */
  private conditions(
    def: ObjectDefinition,
    object: string,
    where: unknown,
    kind: 'filter' | 'where',
  ): Condition[] {
    if (where === undefined || where === null) {
      return [];
    }
    const out: Condition[] = [];
    const push = (field: string, spec: unknown): void => {
      if (def.columns[field] === undefined) {
        throw new ValidationError(`Unrecognized ${kind} parameter: '${field}'`, field);
      }
      if (isPlainObject(spec) && !(spec instanceof Date)) {
        for (const [op, value] of Object.entries(spec)) {
          const normalized = op.toUpperCase();
          if (!OPERATORS.has(normalized)) {
            throw new ValidationError(`Unsupported operator '${op}' on '${field}'`, field);
          }
          out.push({ field, op: normalized, value });
        }
      } else {
        out.push({ field, op: '=', value: spec });
      }
    };

    if (Array.isArray(where)) {
      for (const item of where) {
        if (!isPlainObject(item) || typeof item.field !== 'string') {
          throw new ValidationError("Each 'where' entry needs a 'field'", 'where');
        }
        if (item.object !== undefined && item.object !== object) {
          throw new ValidationError(
            `Filtering by another object ('${String(item.object)}') is not supported`,
            String(item.object),
          );
        }
        const op = typeof item.operator === 'string' ? item.operator : '=';
        push(item.field, { [op]: item.value });
      }
      return out;
    }
    if (!isPlainObject(where)) {
      throw new ValidationError(`'${kind}' must be an object`, kind);
    }
    // Documented nested form: the single key is the object name.
    const nested = where[object];
    if (def.columns[object] === undefined && isPlainObject(nested)) {
      for (const key of Object.keys(where)) {
        if (key !== object) {
          throw new ValidationError(
            `Filtering by another object ('${key}') is not supported`,
            key,
          );
        }
      }
      for (const [field, spec] of Object.entries(nested)) {
        push(field, spec);
      }
      return out;
    }
    for (const [field, spec] of Object.entries(where)) {
      push(field, spec);
    }
    return out;
  }

  /**
   * True when the documentation types the field as a number but it is stored as
   * TEXT (the wire format is stringified), so ordering/comparison must cast.
   */
  private needsCast(object: string, wire: string, col: ColumnDefinition): boolean {
    if (col.numeric || col.blob) {
      return false;
    }
    const t = Object.hasOwn(DOCUMENTED_OBJECTS, object)
      ? DOCUMENTED_OBJECTS[object]?.[wire]?.type
      : undefined;
    return t === 'i' || t === 'l' || t === 'b';
  }

  private buildCondition(
    def: ObjectDefinition,
    object: string,
    cond: Condition,
  ): SQL {
    const col = def.columns[cond.field];
    const expr = (): SQL | ColumnDefinition['column'] =>
      this.needsCast(object, cond.field, col) ? sql`CAST(${col.column} AS REAL)` : col.column;
    const value = (): unknown => this.toColumnValue(col, cond.value);
    const numericCompare = (): unknown => {
      const n = typeof cond.value === 'number' ? cond.value : Number(cond.value);
      return this.needsCast(object, cond.field, col) && !Number.isNaN(n) ? n : value();
    };
    const list = (): unknown[] => {
      if (!Array.isArray(cond.value)) {
        throw new ValidationError(`Operator ${cond.op} on '${cond.field}' needs an array`, cond.field);
      }
      if (cond.value.length > 999) {
        throw new ValidationError(`Operator ${cond.op} accepts at most 999 elements`, cond.field);
      }
      return cond.value.map((v) => this.toColumnValue(col, v));
    };

    switch (cond.op) {
      case '=':
      case '==':
        return eq(col.column, value());
      case 'LIKE':
        return like(col.column, String(cond.value));
      case '!=':
      case '<>':
        return ne(col.column, value());
      case 'NOT LIKE':
        return notLike(col.column, String(cond.value));
      case '>':
        return gt(expr() as never, numericCompare());
      case '<':
        return lt(expr() as never, numericCompare());
      case '>=':
        return gte(expr() as never, numericCompare());
      case '<=':
        return lte(expr() as never, numericCompare());
      case 'IN':
        return inArray(col.column, list() as never[]);
      default:
        return notInArray(col.column, list() as never[]);
    }
  }

  private whereClause(
    def: ObjectDefinition,
    object: string,
    where: unknown,
    kind: 'filter' | 'where',
  ): SQL | undefined {
    const conditions = this.conditions(def, object, where, kind).map((c) =>
      this.buildCondition(def, object, c),
    );
    return conditions.length === 0 ? undefined : and(...conditions);
  }

  /**
   * Translate a validated wire record (snake_case keys) into a Drizzle
   * insert/update object keyed by the schema JS property (camelCase).
   */
  private toSchemaValues(
    resolved: Record<string, ColumnDefinition>,
    values: Record<string, unknown>,
  ): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(values)) {
      const def = resolved[key];
      out[def.schemaKey] = this.toColumnValue(def, value);
    }
    return out;
  }

  /**
   * Convert a raw Drizzle row (keyed by camelCase schema keys) into a wire
   * record keyed by the object's snake_case wire column names, stringifying
   * non-null values so the returned shape matches the device wire format.
   */
  private toWireRecord(
    def: ObjectDefinition,
    row: Record<string, unknown>,
    fields?: string[],
  ): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const wireKey of fields ?? Object.keys(def.columns)) {
      const colDef = def.columns[wireKey];
      const value = row[colDef.schemaKey];
      if (value === null || value === undefined) {
        out[wireKey] = value;
      } else if (Buffer.isBuffer(value)) {
        out[wireKey] = value.toString('base64');
      } else {
        out[wireKey] = String(value);
      }
    }
    return out;
  }

  /**
   * Coerce a filter/where/value into the column's storage type. Numeric columns
   * coerce to a number so equality matches the INTEGER column; BLOB columns take
   * base64 strings; everything else is stringified to match the TEXT columns.
   */
  private toColumnValue(def: ColumnDefinition, value: unknown): unknown {
    if (value === null || value === undefined) {
      return value;
    }
    if (def.blob) {
      return typeof value === 'string' ? Buffer.from(value, 'base64') : value;
    }
    if (def.numeric) {
      const n = typeof value === 'number' ? value : Number(value);
      return Number.isNaN(n) ? value : n;
    }
    return typeof value === 'string' ? value : String(value);
  }

  /** Insert one record, mapping constraint failures to a {@link ValidationError}. */
  private insertOne(
    def: ObjectDefinition,
    object: string,
    value: Record<string, unknown>,
  ): number {
    const resolved = this.resolveColumns(def, value, 'value');
    const insertValues = this.toSchemaValues(resolved, value);
    try {
      const result = this.db
        // Drizzle's generic insert type cannot be expressed over the dynamic
        // registry; the values are validated/translated above.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .insert(def.table as any)
        .values(insertValues)
        .run();
      return Number(result.lastInsertRowid);
    } catch (error) {
      if (isConstraintError(error)) {
        throw new ValidationError(
          `Duplicate or invalid ${object} entry: ${JSON.stringify(value)}`,
          object,
        );
      }
      throw error;
    }
  }

  /** Whether a write to `object` has to be reported (monitored table and someone listening). */
  private async isWatched(object: string): Promise<boolean> {
    if (this.onChange === undefined || !MONITORED_OBJECTS.has(object)) {
      return false;
    }
    if (this.hasInterest === undefined) {
      return true;
    }
    try {
      return await this.hasInterest();
    } catch {
      return false;
    }
  }

  /** Wire records of the given ids, in chunks (SQLite caps the bound variables of one statement). */
  private async recordsById(object: string, ids: number[]): Promise<Record<string, string>[]> {
    const records: Record<string, string>[] = [];
    for (let i = 0; i < ids.length; i += RECORD_CHUNK) {
      const rows = await this.load(object, { id: { IN: ids.slice(i, i + RECORD_CHUNK) } });
      records.push(...(rows as Record<string, string>[]));
    }
    return records;
  }

  /**
   * Report a write to the change listener. Loading the records is part of the guarded
   * path: a committed write is never failed by the Monitor.
   */
  private async report(
    object: string,
    type: string,
    source: number[] | Record<string, string>[],
  ): Promise<void> {
    if (this.onChange === undefined || source.length === 0) {
      return;
    }
    try {
      const values =
        typeof source[0] === 'number' ? await this.recordsById(object, source as number[]) : (source as Record<string, string>[]);
      if (values.length > 0) {
        this.onChange(values.map((row) => ({ object, type, values: row })));
      }
    } catch {
      /* the Monitor must never break a write */
    }
  }

  /**
   * Insert one or more rows for `object`, returning the assigned ids in order
   * (Req 4.1). Value keys are validated against the object's known columns; an
   * unrecognized key throws a {@link ValidationError} (Req 4.5).
   */
  async create(
    object: string,
    values: Record<string, unknown>[],
  ): Promise<CreateResult> {
    const def = this.writableDefinition(object);
    const ids: number[] = [];
    for (const value of values) {
      ids.push(this.insertOne(def, object, value));
    }
    if (await this.isWatched(object)) {
      await this.report(object, 'inserted', ids);
    }
    return { ids };
  }

  /**
   * Return records matching EVERY supplied filter (AND semantics, Req 4.4).
   * With no filters, all records for the object are returned. An empty store or
   * a filter set that matches nothing yields `[]` (Req 4.2). Unrecognized
   * filter keys throw a {@link ValidationError} naming the parameter (Req 4.5).
   *
   * `filters` may use the documented `{ object: { field: value } }` form, the
   * flat `{ field: value }` form, comparison operators (`{ id: { '>': 1 } }`),
   * or the documented array-of-constraints form. `options` carries the other
   * `load_objects.fcgi` parameters (`fields`, `limit`, `offset`, `order`,
   * `group`).
   */
  async load(
    object: string,
    filters?: unknown,
    options: LoadOptions = {},
  ): Promise<Record<string, unknown>[]> {
    const def = this.definition(object);
    const where = this.whereClause(def, object, filters, 'filter');

    const fields = options.fields;
    if (fields !== undefined) {
      for (const f of fields) {
        if (def.columns[f] === undefined) {
          throw new ValidationError(`Unrecognized field: '${f}'`, f);
        }
      }
    }
    const fieldRef = (entry: string | { object?: string; field: string }): string => {
      const name = typeof entry === 'string' ? entry : entry.field;
      if (typeof entry !== 'string' && entry.object !== undefined && entry.object !== object) {
        throw new ValidationError(
          `Ordering/grouping by another object ('${entry.object}') is not supported`,
          entry.object,
        );
      }
      if (def.columns[name] === undefined) {
        throw new ValidationError(`Unrecognized field: '${name}'`, name);
      }
      return name;
    };

    let direction: 'asc' | 'desc' = 'asc';
    const orderBy: SQL[] = [];
    const orderFields: string[] = [];
    for (const entry of options.order ?? []) {
      if (entry === 'ascending') {
        direction = 'asc';
      } else if (entry === 'descending') {
        direction = 'desc';
      } else {
        orderFields.push(fieldRef(entry));
      }
    }
    for (const f of orderFields) {
      const col = def.columns[f];
      const expr = this.needsCast(object, f, col) ? sql`CAST(${col.column} AS REAL)` : col.column;
      orderBy.push(direction === 'asc' ? asc(expr) : desc(expr));
    }
    const groupBy = (options.group ?? []).map((g) => def.columns[fieldRef(g)].column);

    if (options.join !== undefined && options.join !== 'LEFT' && options.join !== 'INNER') {
      throw new ValidationError("Field 'join' must be \"LEFT\" or \"INNER\".", 'join');
    }
    for (const [name, value] of [
      ['limit', options.limit],
      ['offset', options.offset],
    ] as const) {
      if (value !== undefined && (!Number.isInteger(value) || value < 0)) {
        throw new ValidationError(`Field '${name}' must be a non-negative integer.`, name);
      }
    }

    let query = this.db
      .select()
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .from(def.table as any)
      .where(where)
      .$dynamic();
    if (groupBy.length > 0) {
      query = query.groupBy(...groupBy);
    }
    if (orderBy.length > 0) {
      query = query.orderBy(...orderBy);
    }
    if (options.limit !== undefined) {
      query = query.limit(options.limit);
      if (options.offset !== undefined) {
        query = query.offset(options.offset);
      }
    }
    const rows = query.all() as Record<string, unknown>[];
    return rows.map((row) => this.toWireRecord(def, row, fields));
  }

  /**
   * Update rows matching `where` with `values`, returning the number of rows
   * changed. Both `values` and `where` keys are validated against the object's
   * known columns (Req 4.5).
   */
  async modify(
    object: string,
    values: Record<string, unknown>,
    where: unknown,
  ): Promise<ChangesResult> {
    const def = this.writableDefinition(object);
    const valueCols = this.resolveColumns(def, values, 'value');
    const whereClause = this.whereClause(def, object, where, 'where');
    const watched = await this.isWatched(object);
    let affected: number[] = [];
    if (watched) {
      try {
        affected = (await this.load(object, where, { fields: ['id'] })).map((r) => Number(r.id));
      } catch {
        /* the Monitor must never break a write */
      }
    }

    try {
      const result = this.db
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .update(def.table as any)
        .set(this.toSchemaValues(valueCols, values))
        .where(whereClause)
        .run();
      if (watched && result.changes > 0) {
        await this.report(object, 'updated', affected);
      }
      return { changes: result.changes };
    } catch (error) {
      if (isConstraintError(error)) {
        throw new ValidationError(
          `Duplicate or invalid ${object} entry: ${JSON.stringify(values)}`,
          object,
        );
      }
      throw error;
    }
  }

  /**
   * Upsert (`create_or_modify_objects.fcgi`): for each record, when its primary
   * key (`id` for most objects; the documented key columns otherwise) is given
   * and a row with that key exists, the row is modified; otherwise a row is
   * inserted. Returns the number of records created or modified. Runs in one
   * transaction, so an invalid record leaves nothing behind.
   */
  async createOrModify(
    object: string,
    values: Record<string, unknown>[],
  ): Promise<ChangesResult> {
    const def = this.writableDefinition(object);
    // Validate every record up front (unknown columns → 400) before writing.
    for (const value of values) {
      this.resolveColumns(def, value, 'value');
    }
    const sqlite = this.db.$client;
    const inserted: number[] = [];
    const updated: number[] = [];
    const changes = sqlite.transaction(() => {
      let count = 0;
      for (const value of values) {
        const keyGiven = def.primaryKey.length > 0 && def.primaryKey.every((k) => value[k] !== undefined && value[k] !== null);
        if (keyGiven) {
          const keyWhere = and(
            ...def.primaryKey.map((k) => eq(def.columns[k].column, this.toColumnValue(def.columns[k], value[k]))),
          );
          const existing = this.db
            .select()
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            .from(def.table as any)
            .where(keyWhere)
            .get();
          if (existing !== undefined) {
            const rest = Object.fromEntries(
              Object.entries(value).filter(([k]) => !def.primaryKey.includes(k)),
            );
            if (Object.keys(rest).length > 0) {
              try {
                this.db
                  // eslint-disable-next-line @typescript-eslint/no-explicit-any
                  .update(def.table as any)
                  .set(this.toSchemaValues(this.resolveColumns(def, rest, 'value'), rest))
                  .where(keyWhere)
                  .run();
              } catch (error) {
                if (isConstraintError(error)) {
                  throw new ValidationError(
                    `Duplicate or invalid ${object} entry: ${JSON.stringify(value)}`,
                    object,
                  );
                }
                throw error;
              }
            }
            updated.push(Number((existing as { id?: number }).id));
            count += 1;
            continue;
          }
        }
        inserted.push(this.insertOne(def, object, value));
        count += 1;
      }
      return count;
    })();
    if (await this.isWatched(object)) {
      await this.report(object, 'inserted', inserted);
      await this.report(object, 'updated', updated);
    }
    return { changes };
  }

  /**
   * Delete rows matching `where`, returning the number of rows removed. `where`
   * keys are validated against the object's known columns (Req 4.5).
   */
  async destroy(object: string, where: unknown): Promise<ChangesResult> {
    const def = this.writableDefinition(object);
    const whereClause = this.whereClause(def, object, where, 'where');
    let removed: Record<string, string>[] = [];
    if (await this.isWatched(object)) {
      try {
        removed = (await this.load(object, where)) as Record<string, string>[];
      } catch {
        /* the Monitor must never break a write */
      }
    }

    try {
      const result = this.db
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .delete(def.table as any)
        .where(whereClause)
        .run();
      if (result.changes > 0) {
        await this.report(object, 'deleted', removed);
      }
      return { changes: result.changes };
    } catch (error) {
      if (isConstraintError(error)) {
        throw new ValidationError(
          `Cannot delete ${object}: still referenced by another object`,
          object,
        );
      }
      throw error;
    }
  }

  /** Wire column names of an object (built-in or custom), in declaration order. */
  columnsOf(object: string): string[] {
    return Object.keys(this.definition(object).columns);
  }

  /**
   * Factory reset: drop every custom object and delete all rows of every data
   * table (built-in objects, their join tables, access logs, ...). Tables that
   * are not user data are kept: configuration, sessions, device state, audit and
   * interception logs, the read-only Wiegand lookup, and custom-object metadata
   * (emptied through {@link CustomObjectSchema.remove}).
   */
  wipeData(): void {
    const sqlite = this.db.$client;
    const customIds = (sqlite.prepare('SELECT id FROM custom_objects').all() as { id: number }[]).map(
      (r) => r.id,
    );
    if (customIds.length > 0) {
      this.custom.remove(customIds);
    }
    const tables = (
      sqlite
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
        .all() as { name: string }[]
    )
      .map((r) => r.name)
      .filter((name) => !NOT_USER_DATA_TABLES.has(name));
    // Children and parents are wiped together, so the order of deletion must not
    // trip over foreign keys.
    sqlite.pragma('foreign_keys = OFF');
    try {
      sqlite.transaction(() => {
        for (const table of tables) {
          sqlite.prepare(`DELETE FROM "${table.replace(/"/g, '""')}"`).run();
        }
      })();
    } finally {
      sqlite.pragma('foreign_keys = ON');
    }
  }

  /**
   * `object_metadata.fcgi`: schema metadata of the built-in (`default`) and/or
   * custom objects. Column types of built-in objects are the documented types.
   */
  metadata(filter?: unknown): Record<string, ObjectMetadata> {
    if (filter !== undefined && filter !== null && filter !== 'custom' && filter !== 'default') {
      throw new ValidationError("Field 'filter' must be \"custom\" or \"default\".", 'filter');
    }
    const out: Record<string, ObjectMetadata> = {};
    if (filter !== 'custom') {
      for (const [object, def] of Object.entries(OBJECT_REGISTRY)) {
        const fields: ObjectMetadata['fields'] = {};
        for (const [wire, col] of Object.entries(def.columns)) {
          const documented = DOCUMENTED_OBJECTS[object]?.[wire];
          fields[wire] = {
            type: documented
              ? METADATA_TYPES[documented.type]
              : col.column.getSQLType().toUpperCase(),
            'primary key': def.primaryKey.includes(wire),
            'not null': col.column.notNull || def.primaryKey.includes(wire),
            'default value': col.column.hasDefault ? String(col.column.default) : '',
            unique: documented?.unique ?? col.column.isUnique,
          };
        }
        out[object] = { fields, joins: {} };
      }
    }
    if (filter !== 'default') {
      Object.assign(out, this.custom.metadata());
    }
    return out;
  }
}
