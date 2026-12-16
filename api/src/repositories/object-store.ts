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
  count,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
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
import { compareForOrder, matches, type CrossCondition } from './cross-object.js';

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
  /** Wire columns to return; all columns when omitted. `{ object, field }` entries read a joined object. */
  fields?: (string | { object?: string; field: string })[];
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
  /** `LEFT` or `INNER`; applies to joined `fields`. */
  join?: string;
  /**
   * Return the fields the docs type as int / int64 / bool as JSON numbers (what the
   * device does on the wire). Internal callers keep the stringified records.
   */
  typed?: boolean;
}

/** Result of a {@link ObjectStore.create} call. */
export interface CreateResult {
  /** The auto-incremented ids assigned to the inserted rows, in order. */
  ids: (number | bigint)[];
}

/** Result of a {@link ObjectStore.modify}/{@link ObjectStore.destroy} call. */
export interface ChangesResult {
  /** The number of rows affected. */
  changes: number;
}

/** Valid values of the enum / flag fields whose value sets the docs list. */
const ENUM_VALUES: Record<string, Record<string, readonly number[]>> = {
  access_rules: { type: [0, 1] },
  groups: { identification_mode: [0, 1, 2] },
  time_spans: Object.fromEntries(
    ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'hol1', 'hol2', 'hol3'].map((d) => [d, [0, 1]]),
  ),
  holidays: { hol1: [0, 1], hol2: [0, 1], hol3: [0, 1], repeats: [0, 1] },
};

/** Largest unsigned int64: the range of `cards.value`. */
const UINT64_MAX = (1n << 64n) - 1n;
/** Unsigned int64 fields (docs: "unsigned int 64"). */
const UNSIGNED_FIELDS = new Set(['cards.value']);
const INTEGER_TEXT = /^[+-]?\d+$/;

/** The failed constraint of a SQLite error ("UNIQUE constraint failed: cards.value"), when it names one. */
function constraintDetail(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  const match = /(UNIQUE|NOT NULL|FOREIGN KEY|CHECK|PRIMARY KEY) constraint failed(?:: ([\w., ]+))?/i.exec(message);
  if (match === null) {
    return '';
  }
  return ` (${match[1].toUpperCase()} constraint failed${match[2] === undefined ? '' : `: ${match[2]}`})`;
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
      } else if (Array.isArray(spec)) {
        // A list of values reads as `IN`, like the explicit `{ "IN": [...] }` form.
        out.push({ field, op: 'IN', value: spec });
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
  /** SQL type to cast a documented-numeric TEXT column to: ids above 2^53 need an exact integer. */
  private castType(object: string, wire: string): 'INTEGER' | 'REAL' {
    return object === 'sec_boxs' && wire === 'id' ? 'INTEGER' : 'REAL';
  }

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
      this.needsCast(object, cond.field, col) ?
        sql`CAST(${col.column} AS ${sql.raw(this.castType(object, cond.field))})`
      : col.column;
    const value = (): unknown => this.toColumnValue(col, cond.value);
    const numericCompare = (): unknown => {
      if (this.castType(object, cond.field) === 'INTEGER' && /^-?\d+$/.test(String(cond.value))) {
        return String(cond.value); // exact: SQLite applies the INTEGER affinity of the cast
      }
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
        return cond.value === null ? isNull(col.column) : eq(col.column, value());
      case 'LIKE':
        return like(col.column, String(cond.value));
      case '!=':
      case '<>':
        return cond.value === null ? isNotNull(col.column) : ne(col.column, value());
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
    object: string,
    resolved: Record<string, ColumnDefinition>,
    values: Record<string, unknown>,
  ): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(values)) {
      const def = resolved[key];
      out[def.schemaKey] = this.writeValue(object, key, def, value);
    }
    return out;
  }

  /**
   * Check a value written to a field (create/modify/upsert) against the documented
   * type and value set, then convert it to the storage type. A bad value is a
   * {@link ValidationError} (400), never a database error.
   */
  private writeValue(object: string, wire: string, def: ColumnDefinition, value: unknown): unknown {
    if (value === null || value === undefined || def.blob) {
      return this.toColumnValue(def, value);
    }
    const documented = Object.hasOwn(DOCUMENTED_OBJECTS, object) ? DOCUMENTED_OBJECTS[object]?.[wire]?.type : undefined;
    const fail = (what: string): never => {
      throw new ValidationError(`Field '${wire}' of '${object}' must be ${what}.`, wire);
    };
    const isInteger = def.numeric || documented === 'i' || documented === 'l' || documented === 'b';
    if (!isInteger) {
      if (typeof value === 'object') {
        return fail('a string');
      }
      return typeof value === 'string' ? value : String(value);
    }
    let digits: string;
    if (typeof value === 'boolean') {
      digits = value ? '1' : '0';
    } else if (typeof value === 'number') {
      if (!Number.isSafeInteger(value)) {
        return fail('an integer');
      }
      digits = String(value);
    } else if (typeof value === 'string' && INTEGER_TEXT.test(value.trim())) {
      digits = value.trim().replace(/^\+/, '');
    } else {
      return fail('an integer');
    }
    const big = BigInt(digits);
    if (UNSIGNED_FIELDS.has(`${object}.${wire}`)) {
      if (big < 0n || big > UINT64_MAX) {
        return fail('an unsigned 64-bit integer');
      }
    } else if (big > 9223372036854775807n || big < -9223372036854775808n) {
      return fail('a 64-bit integer');
    }
    const allowed = Object.hasOwn(ENUM_VALUES, object) ? ENUM_VALUES[object]?.[wire] : undefined;
    if (allowed !== undefined && !allowed.includes(Number(big))) {
      return fail(`one of ${allowed.join(', ')}`);
    }
    if (def.numeric) {
      return Number(big);
    }
    return big.toString();
  }

  /** Cross-field rules of one record: a time span must not end before it starts. */
  private checkRecord(object: string, value: Record<string, unknown>): void {
    if (object !== 'time_spans') {
      return;
    }
    const start = Number(value.start);
    const end = Number(value.end);
    if (value.start !== null && value.start !== undefined && value.end !== null && value.end !== undefined && Number.isFinite(start) && Number.isFinite(end) && end < start) {
      throw new ValidationError(`Field 'end' of '${object}' must not be lower than 'start'.`, 'end');
    }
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
      if ((value === null || value === undefined) && def === OBJECT_REGISTRY.users && wireKey === 'password') {
        out[wireKey] = ''; // docs: an unset password reads as an empty string
      } else if (value === null || value === undefined) {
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
  ): number | bigint {
    const resolved = this.resolveColumns(def, value, 'value');
    this.checkRecord(object, value);
    const insertValues = this.toSchemaValues(object, resolved, value);
    if (object === 'sec_boxs' && (value.id === undefined || value.id === null)) {
      // A text key has no rowid alias to auto-assign: take the next free number.
      // Read as bigint: a double would round an id above 2^53.
      const max = this.db.$client
        .prepare('SELECT MAX(CAST(id AS INTEGER)) AS m FROM sec_boxs')
        .safeIntegers()
        .get() as { m: bigint | null };
      const next = (max.m ?? 0n) + 1n;
      if (next > 9223372036854775807n) {
        throw new ValidationError('No SecBox id left above the highest one.', 'id');
      }
      (insertValues as Record<string, unknown>).id = String(next);
    }
    try {
      const result = this.db
        // Drizzle's generic insert type cannot be expressed over the dynamic
        // registry; the values are validated/translated above.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .insert(def.table as any)
        .values(insertValues)
        .run();
      if (object === 'sec_boxs') {
        // The key is the hardware uid, not the rowid.
        const id = BigInt(String((insertValues as Record<string, unknown>).id));
        return id <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(id) : id;
      }
      return Number(result.lastInsertRowid);
    } catch (error) {
      if (isConstraintError(error)) {
        throw new ValidationError(
          `Duplicate or invalid ${object} entry${constraintDetail(error)}: ${JSON.stringify(value)}`,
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
  private async recordsById(object: string, ids: (number | bigint)[]): Promise<Record<string, string>[]> {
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
    source: (number | bigint)[] | Record<string, string>[],
  ): Promise<void> {
    if (this.onChange === undefined || source.length === 0) {
      return;
    }
    try {
      const values =
        typeof source[0] === 'number' || typeof source[0] === 'bigint' ?
          await this.recordsById(object, source as (number | bigint)[])
        : (source as Record<string, string>[]);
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
    // Docs: every record of a batch carries the same fields.
    const shape = (value: Record<string, unknown>): string => Object.keys(value).sort().join(',');
    for (const value of values) {
      if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        throw new ValidationError("Field 'values' must be an array of records.", 'values');
      }
    }
    if (values.length > 1 && values.some((v) => shape(v) !== shape(values[0]))) {
      throw new ValidationError('All records of create_objects must have the same fields.', 'values');
    }
    // All or nothing: a failing record leaves none of the batch behind.
    const ids = this.db.$client.transaction(() => values.map((value) => this.insertOne(def, object, value)))();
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

    const fields = options.fields?.map((entry) => {
      if (typeof entry !== 'string' && entry.object !== undefined && entry.object !== object) {
        throw new ValidationError(
          `Reading a field of another object ('${entry.object}') needs loadWithJoins`,
          entry.object,
        );
      }
      return typeof entry === 'string' ? entry : entry.field;
    });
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
      const expr =
        this.needsCast(object, f, col) ?
          sql`CAST(${col.column} AS ${sql.raw(this.castType(object, f))})`
        : col.column;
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

  /** Number of rows of an object (built-in or custom); `Unknown object type` otherwise. */
  count(object: string): number {
    const def = this.definition(object);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const row = this.db.select({ n: count() }).from(def.table as any).get() as { n: number };
    return row.n;
  }

  /**
   * Turn the stringified integer fields of wire records into JSON numbers. Only exact
   * safe integers are converted: `''`, `null` and values beyond 2^53 (`cards.value` up
   * to 2^64-1) stay as they are.
   */
  private typedRecords(object: string, rows: Record<string, unknown>[]): Record<string, unknown>[] {
    const isNumber = (owner: string, wire: string): boolean => {
      const documented = Object.hasOwn(DOCUMENTED_OBJECTS, owner) ? DOCUMENTED_OBJECTS[owner] : undefined;
      const type = documented?.[wire]?.type;
      if (documented !== undefined) {
        return type === 'i' || type === 'l' || type === 'b';
      }
      return this.definition(owner).columns[wire]?.numeric === true;
    };
    const check = (key: string): boolean => {
      const dot = key.indexOf('.');
      return dot === -1 ? isNumber(object, key) : isNumber(key.slice(0, dot), key.slice(dot + 1));
    };
    return rows.map((row) =>
      Object.fromEntries(
        Object.entries(row).map(([wire, value]) => {
          if (typeof value === 'string' && check(wire) && INTEGER_TEXT.test(value)) {
            const n = Number(value);
            return [wire, Number.isSafeInteger(n) ? n : value];
          }
          return [wire, value];
        }),
      ),
    );
  }

  /**
   * `load_objects` with `fields` that read a joined object (`{ object, field }`).
   * The joined object is reached through the foreign key the current object carries
   * (`time_spans.time_zone_id` → `time_zones.id`, the `<singular>_id` convention). Each
   * row of the loaded object carries the joined columns under flat `"object.field"` keys
   * (`null` when there is no match under a `LEFT` join; such rows are dropped under
   * `INNER`). Filtering or ordering by a joined object stays unsupported.
   */
  async loadWithJoins(
    object: string,
    filters: unknown,
    options: LoadOptions = {},
  ): Promise<Record<string, Record<string, unknown>[]>> {
    const result = await this.loadJoined(object, filters, options);
    return options.typed === true ? { [object]: this.typedRecords(object, result[object]) } : result;
  }

  private async loadJoined(
    object: string,
    filters: unknown,
    options: LoadOptions,
  ): Promise<Record<string, Record<string, unknown>[]>> {
    const cross = this.splitCrossWhere(object, filters);
    const otherOf = (e: string | { object?: string; field: string }): string | undefined =>
      typeof e === 'string' || e.object === undefined || e.object === object ? undefined : e.object;
    if (
      cross.conditions.length > 0 ||
      (options.order ?? []).some((e) => otherOf(e) !== undefined) ||
      (options.group ?? []).some((e) => otherOf(e) !== undefined)
    ) {
      return this.loadCrossFiltered(object, cross, options);
    }
    const entries = options.fields ?? [];
    const joined = new Map<string, string[]>();
    const own: string[] = [];
    for (const entry of entries) {
      if (typeof entry === 'string' || entry.object === undefined || entry.object === object) {
        own.push(typeof entry === 'string' ? entry : entry.field);
      } else {
        joined.set(entry.object, [...(joined.get(entry.object) ?? []), entry.field]);
      }
    }
    if (joined.size === 0) {
      return { [object]: await this.load(object, filters, options) };
    }


    const def = this.definition(object);
    const links = new Map<string, string>();
    for (const [other, otherFields] of joined) {
      const otherDef = this.definition(other);
      for (const f of otherFields) {
        if (otherDef.columns[f] === undefined) {
          throw new ValidationError(`Unrecognized field: '${f}'`, f);
        }
      }
      links.set(other, this.linkField(object, def, other, otherDef));
    }

    const rows = (await this.load(object, filters, { ...options, fields: undefined })) as Record<string, string>[];
    const cache = new Map<string, Record<string, unknown> | null>();
    const lookup = async (other: string, id: string | undefined): Promise<Record<string, unknown> | null> => {
      const key = `${other}:${String(id)}`;
      if (!cache.has(key)) {
        cache.set(key, id === undefined || id === null ? null : ((await this.load(other, { id }))[0] ?? null));
      }
      return cache.get(key) ?? null;
    };
    const inner = options.join === 'INNER';
    const out: Record<string, Record<string, unknown>[]> = { [object]: [] };
    for (const row of rows) {
      const matches = new Map<string, Record<string, unknown> | null>();
      for (const [other, link] of links) {
        matches.set(other, await lookup(other, row[link]));
      }
      if (inner && [...matches.values()].some((m) => m === null)) {
        continue;
      }
      const record: Record<string, unknown> = Object.fromEntries(own.map((f) => [f, row[f]]));
      for (const [other, otherFields] of joined) {
        const match = matches.get(other) ?? null;
        for (const f of otherFields) {
          record[`${other}.${f}`] = match === null ? null : match[f];
        }
      }
      out[object].push(record);
    }
    return out;
  }

  /** The `<singular>_id` field of `object` that points at `other`, or a `400`. */
  private linkField(
    object: string,
    def: ObjectDefinition,
    other: string,
    otherDef: ObjectDefinition,
  ): string {
    const link = `${other.endsWith('s') ? other.slice(0, -1) : other}_id`;
    if (def.columns[link] === undefined || otherDef.columns.id === undefined) {
      throw new ValidationError(
        `Cannot join '${other}' to '${object}': no '${link}' field links them`,
        other,
      );
    }
    return link;
  }

  private isKnownObject(name: string): boolean {
    try {
      this.definition(name);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Split a `where` into what constrains the loaded object (returned as `own`, in a form
   * {@link conditions} reads) and the constraints on other objects (nested form
   * `{ other: { field: spec } }`, or array entries whose `object` is another object).
   */
  private splitCrossWhere(
    object: string,
    where: unknown,
  ): { own: unknown; conditions: CrossCondition[] } {
    const conditions: CrossCondition[] = [];
    if (where === undefined || where === null || (!Array.isArray(where) && !isPlainObject(where))) {
      return { own: where, conditions };
    }
    const def = this.definition(object);
    const add = (other: string, field: string, spec: unknown): void => {
      const specs: [string, unknown][] =
        isPlainObject(spec) && !(spec instanceof Date)
          ? Object.entries(spec)
          : Array.isArray(spec)
            ? [['IN', spec]]
            : [['=', spec]];
      for (const [op, value] of specs) {
        const normalized = op.toUpperCase();
        if (!OPERATORS.has(normalized)) {
          throw new ValidationError(`Unsupported operator '${op}' on '${field}'`, field);
        }
        conditions.push({ object: other, field, op: normalized, value });
      }
    };
    if (Array.isArray(where)) {
      const own: unknown[] = [];
      for (const item of where) {
        if (isPlainObject(item) && typeof item.object === 'string' && item.object !== object && typeof item.field === 'string') {
          add(item.object, item.field, { [typeof item.operator === 'string' ? item.operator : '=']: item.value });
        } else {
          own.push(item);
        }
      }
      return { own, conditions };
    }
    const own: Record<string, unknown> = {};
    for (const [key, spec] of Object.entries(where)) {
      if (key === object && def.columns[object] === undefined && isPlainObject(spec)) {
        Object.assign(own, spec);
      } else if (def.columns[key] === undefined && isPlainObject(spec) && this.isKnownObject(key)) {
        for (const [field, fieldSpec] of Object.entries(spec)) {
          add(key, field, fieldSpec);
        }
      } else {
        own[key] = spec;
      }
    }
    return { own, conditions };
  }

  /**
   * `load_objects` with `where`, `order` or `group` on a field of another object. The loaded
   * rows are joined to that object through the `<singular>_id` link (as in {@link loadJoined}),
   * then filtered, ordered, grouped and paged in memory, so `limit` / `offset` count the rows
   * that survive the filter. A row with no match fails any constraint on the other object.
   */
  private async loadCrossFiltered(
    object: string,
    cross: { own: unknown; conditions: CrossCondition[] },
    options: LoadOptions,
  ): Promise<Record<string, Record<string, unknown>[]>> {
    const def = this.definition(object);
    type Entry = string | { object?: string; field: string };
    const ref = (e: Entry): { object: string; field: string } =>
      typeof e === 'string'
        ? { object, field: e }
        : { object: e.object ?? object, field: e.field };
    const fields = (options.fields ?? []).map(ref);
    const order = (options.order ?? []).filter((e) => e !== 'ascending' && e !== 'descending').map(ref);
    const descending = [...(options.order ?? [])].reverse().find((e) => e === 'ascending' || e === 'descending') === 'descending';
    const group = (options.group ?? []).map(ref);

    const others = new Set<string>();
    for (const r of [...fields, ...order, ...group, ...cross.conditions]) {
      if (r.object !== object) {
        others.add(r.object);
      }
      const d = this.definition(r.object);
      if (d.columns[r.field] === undefined) {
        throw new ValidationError(`Unrecognized field: '${r.field}'`, r.field);
      }
    }
    const links = new Map<string, string>();
    for (const other of others) {
      links.set(other, this.linkField(object, def, other, this.definition(other)));
    }
    for (const c of cross.conditions) {
      if ((c.op === 'IN' || c.op === 'NOT IN') && (!Array.isArray(c.value) || c.value.length > 999)) {
        throw new ValidationError(`Operator ${c.op} on '${c.field}' needs an array of at most 999 elements`, c.field);
      }
    }
    if (options.join !== undefined && options.join !== 'LEFT' && options.join !== 'INNER') {
      throw new ValidationError("Field 'join' must be \"LEFT\" or \"INNER\".", 'join');
    }
    for (const [name, value] of [['limit', options.limit], ['offset', options.offset]] as const) {
      if (value !== undefined && (!Number.isInteger(value) || value < 0)) {
        throw new ValidationError(`Field '${name}' must be a non-negative integer.`, name);
      }
    }

    const numeric = (owner: string, field: string): boolean => {
      const col = this.definition(owner).columns[field];
      return col.numeric === true || this.needsCast(owner, field, col);
    };
    const rows = (await this.load(object, cross.own, {})) as Record<string, unknown>[];
    const cache = new Map<string, Record<string, unknown> | null>();
    const lookup = async (other: string, id: unknown): Promise<Record<string, unknown> | null> => {
      const key = `${other}:${String(id)}`;
      if (!cache.has(key)) {
        cache.set(key, id === undefined || id === null ? null : ((await this.load(other, { id }))[0] ?? null));
      }
      return cache.get(key) ?? null;
    };

    type Joined = { row: Record<string, unknown>; matched: Map<string, Record<string, unknown> | null> };
    let kept: Joined[] = [];
    for (const row of rows) {
      const matched = new Map<string, Record<string, unknown> | null>();
      for (const [other, link] of links) {
        matched.set(other, await lookup(other, row[link]));
      }
      if (options.join === 'INNER' && [...matched.values()].some((m) => m === null)) {
        continue;
      }
      kept.push({ row, matched });
    }
    const valueOf = (j: Joined, r: { object: string; field: string }): unknown =>
      r.object === object ? j.row[r.field] : (j.matched.get(r.object)?.[r.field] ?? null);
    kept = kept.filter((j) =>
      cross.conditions.every((c) => {
        const record = j.matched.get(c.object);
        return record !== null && record !== undefined && matches(record[c.field], c.op, c.value, numeric(c.object, c.field));
      }),
    );
    if (order.length > 0) {
      kept.sort((a, b) => {
        for (const r of order) {
          const d = compareForOrder(valueOf(a, r), valueOf(b, r), numeric(r.object, r.field));
          if (d !== 0) {
            return descending ? -d : d;
          }
        }
        return 0;
      });
    }
    if (group.length > 0) {
      const seen = new Set<string>();
      kept = kept.filter((j) => {
        const key = JSON.stringify(group.map((r) => valueOf(j, r) ?? null));
        return seen.has(key) ? false : (seen.add(key), true);
      });
    }
    if (options.limit !== undefined) {
      kept = kept.slice(options.offset ?? 0, (options.offset ?? 0) + options.limit);
    }
    const result = kept.map((j) =>
      options.fields === undefined
        ? j.row
        : Object.fromEntries(
            fields.map((r) => [r.object === object ? r.field : `${r.object}.${r.field}`, valueOf(j, r)]),
          ),
    );
    return { [object]: result };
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
    const schemaValues = this.toSchemaValues(object, valueCols, values);
    this.checkRecord(object, values);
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
        .set(schemaValues)
        .where(whereClause)
        .run();
      if (watched && result.changes > 0) {
        await this.report(object, 'updated', affected);
      }
      return { changes: result.changes };
    } catch (error) {
      if (isConstraintError(error)) {
        throw new ValidationError(
          `Duplicate or invalid ${object} entry${constraintDetail(error)}: ${JSON.stringify(values)}`,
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
      this.checkRecord(object, value);
    }
    const sqlite = this.db.$client;
    const inserted: (number | bigint)[] = [];
    const updated: number[] = [];
    const changes = sqlite.transaction(() => {
      let count = 0;
      for (const value of values) {
        const keyGiven = def.primaryKey.length > 0 && def.primaryKey.every((k) => value[k] !== undefined && value[k] !== null);
        if (keyGiven) {
          const keyWhere = and(
            ...def.primaryKey.map((k) => eq(def.columns[k].column, this.writeValue(object, k, def.columns[k], value[k]))),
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
                  .set(this.toSchemaValues(object, this.resolveColumns(def, rest, 'value'), rest))
                  .where(keyWhere)
                  .run();
              } catch (error) {
                if (isConstraintError(error)) {
                  throw new ValidationError(
                    `Duplicate or invalid ${object} entry${constraintDetail(error)}: ${JSON.stringify(value)}`,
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
      const sqlite = this.db.$client;
      const result = sqlite.transaction(() => {
        // One cascade rule for the users' join tables: `user_groups` follows by its foreign
        // key, `user_access_rules` (no foreign key) is cleared here, in the same transaction.
        const userIds =
          object === 'users' ?
            this.db
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              .select({ id: (def.table as any).id })
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              .from(def.table as any)
              .where(whereClause)
              .all()
              .map((r: { id: number }) => r.id)
          : [];
        const deleted = this.db
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          .delete(def.table as any)
          .where(whereClause)
          .run();
        for (let i = 0; i < userIds.length; i += RECORD_CHUNK) {
          const chunk = userIds.slice(i, i + RECORD_CHUNK);
          sqlite
            .prepare(`DELETE FROM user_access_rules WHERE user_id IN (${chunk.map(() => '?').join(',')})`)
            .run(...chunk);
        }
        return deleted;
      })();
      if (result.changes > 0) {
        await this.report(object, 'deleted', removed);
      }
      return { changes: result.changes };
    } catch (error) {
      if (isConstraintError(error)) {
        throw new ValidationError(
          `Cannot delete ${object}: still referenced by another object${constraintDetail(error)}`,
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
