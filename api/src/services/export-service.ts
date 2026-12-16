/**
 * ExportService — the export and report endpoints (issue #115):
 * `export_object`, `export_objects`, `export_custom_tables_metadata`,
 * `export_afd`, `export_audit_logs` and `report_generate`.
 *
 * Output is generated from what is currently stored (objects, access logs,
 * audit log) and returned as `{ contentType, filename, body }`; the routes turn
 * that into the HTTP response. Pure over its collaborators — no HTTP here.
 *
 * Layouts the docs do not specify (CSV quoting, the section layout of
 * `export_objects`, the audit log line format, the exact AFD record layouts) are
 * documented divergences in the README.
 */
import type { DeviceIdentityView } from './device-identity.js';
import type { ObjectStore } from '../repositories/object-store.js';
import { ValidationError } from '../repositories/errors.js';
import { AUDIT_CATEGORIES, type AuditCategory, type AuditService } from './audit-service.js';

/** A generated file. */
export interface ExportedFile {
  contentType: string;
  filename: string;
  body: string;
}

export interface ExportServiceDeps {
  store: ObjectStore;
  audit: AuditService;
  now: () => number;
  /** The reader's identity, read on every use (editable at runtime). */
  identity: Pick<DeviceIdentityView, 'deviceSerial'>;
  /** Employer data of the AFD header; the zeroed header when absent. */
  employer?: { document: string; cei: string; name: string };
}

const CSV = 'text/csv; charset=utf-8';
const TEXT = 'text/plain; charset=utf-8';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** RFC 4180 field: quoted only when it contains a comma, quote, CR or LF. */
function csvField(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function csvLine(values: readonly unknown[]): string {
  return `${values.map(csvField).join(',')}\n`;
}

function requireObjectName(value: unknown, field = 'object'): string {
  if (typeof value !== 'string' || value === '') {
    throw new ValidationError(`Missing or invalid required field: '${field}'.`, field);
  }
  return value;
}

function optionalColumns(value: unknown): string[] | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (!Array.isArray(value) || value.some((c) => typeof c !== 'string')) {
    throw new ValidationError("Field 'columns' must be an array of column names.", 'columns');
  }
  return value.length === 0 ? undefined : (value as string[]);
}

const pad = (n: number, width = 2): string => String(n).padStart(width, '0');

/** `strftime`-style rendering (UTC) for the tokens the docs list: %d %m %Y %H %M %S. */
function formatEpoch(seconds: number, format: string): string {
  const d = new Date(seconds * 1000);
  return format
    .replace(/%Y/g, String(d.getUTCFullYear()))
    .replace(/%m/g, pad(d.getUTCMonth() + 1))
    .replace(/%d/g, pad(d.getUTCDate()))
    .replace(/%H/g, pad(d.getUTCHours()))
    .replace(/%M/g, pad(d.getUTCMinutes()))
    .replace(/%S/g, pad(d.getUTCSeconds()));
}

/** CRC-16/CCITT-FALSE as 4 uppercase hex digits (AFD 671 record check). */
function crc16(text: string): string {
  let crc = 0xffff;
  for (const byte of Buffer.from(text, 'latin1')) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i += 1) {
      crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

/**
 * A file name safe for a `Content-Disposition` header: printable ASCII only
 * (anything else becomes `_`), no path separators or quotes, at most 128 chars.
 */
function safeFileName(value: unknown, fallback: string): string {
  if (typeof value !== 'string') {
    return fallback;
  }
  const cleaned = value.replace(/[^\x20-\x7e]|[\\/"]/g, '_').trim().slice(0, 128);
  return cleaned === '' ? fallback : cleaned;
}

/** Replace the escape text `\r`, `\n`, `\t` (as sent in `line_break`) by the characters. */
function unescapeBreaks(value: string): string {
  return value.replace(/\\r/g, '\r').replace(/\\n/g, '\n').replace(/\\t/g, '\t');
}

export class ExportService {
  constructor(private readonly deps: ExportServiceDeps) {}

  // --- export_object / export_objects / export_custom_tables_metadata ----------

  /** CSV of one table: header line of column names, then one line per row. */
  private async tableCsv(object: string, columns: string[] | undefined): Promise<string> {
    const cols = columns ?? this.deps.store.columnsOf(object);
    const rows = await this.deps.store.load(object, undefined, { fields: cols });
    let out = csvLine(cols);
    for (const row of rows) {
      out += csvLine(cols.map((c) => row[c]));
    }
    return out;
  }

  /** `export_object.fcgi`: `<object>.csv`. */
  async exportObject(input: Record<string, unknown>): Promise<ExportedFile> {
    const object = requireObjectName(input.object);
    const body = await this.tableCsv(object, optionalColumns(input.columns));
    return { contentType: CSV, filename: `${object}.csv`, body };
  }

  /**
   * `export_objects.fcgi`: `exported.csv` — the custom-tables metadata block
   * first, then each requested table in the requested order, each introduced by
   * a line with its name and followed by an empty line.
   */
  async exportObjects(input: Record<string, unknown>): Promise<ExportedFile> {
    const list = input.objects;
    if (!Array.isArray(list) || list.length === 0) {
      throw new ValidationError("Field 'objects' must be a non-empty array.", 'objects');
    }
    const requests = list.map((item, i) => {
      if (!isPlainObject(item)) {
        throw new ValidationError(`Field 'objects[${String(i)}]' must be an object.`, 'objects');
      }
      return {
        object: requireObjectName(item.object, `objects[${String(i)}].object`),
        columns: optionalColumns(item.columns),
      };
    });
    let body = this.customMetadataCsv();
    for (const { object, columns } of requests) {
      body += csvLine([object]);
      body += await this.tableCsv(object, columns);
      body += '\n';
    }
    return { contentType: CSV, filename: 'exported.csv', body };
  }

  private customMetadataCsv(): string {
    let out = csvLine(['cid_metadata']);
    for (const table of this.deps.store.custom.describe()) {
      out += csvLine([table.object, table.name, table.id]);
      out += csvLine([
        'column_name',
        'default_value',
        'type',
        'constraint',
        'unique',
        'name',
        'foreign_key_object',
        'foreign_key_field',
      ]);
      for (const f of table.fields) {
        out += csvLine([
          f.column_name,
          f.default_value,
          f.type,
          f.constraint,
          f.unique ? 1 : 0,
          f.name,
          f.fk_object,
          f.fk_field,
        ]);
      }
    }
    return out;
  }

  /** `export_custom_tables_metadata.fcgi`: `exported.csv`, schema only. */
  customTablesMetadata(): ExportedFile {
    return { contentType: CSV, filename: 'exported.csv', body: this.customMetadataCsv() };
  }

  // --- export_afd ---------------------------------------------------------------

  /**
   * `export_afd.fcgi`: AFD text of every granted access record (the
   * time-and-attendance register), Portaria 595 layout by default and Portaria
   * 671 when `mode` is 671. Filters: `initial_date`, `initial_nsr`; `limit` /
   * `offset` paginate (default page size 1500, only when either is sent).
   */
  async exportAfd(input: Record<string, unknown>, queryMode?: unknown): Promise<ExportedFile> {
    const mode671 = String(input.mode ?? queryMode ?? '') === '671';
    const filters = this.afdFilters(input);

    const logs = (await this.deps.store.load('access_logs', { event: '7' })) as Record<string, string>[];
    let records = logs
      .map((l) => ({ nsr: Number(l.id), time: Number(l.time), userId: l.user_id ?? '0' }))
      .filter((r) => r.nsr >= filters.initialNsr && r.time >= filters.fromSeconds)
      .sort((a, b) => a.nsr - b.nsr);
    if (filters.paginate) {
      records = records.slice(filters.offset, filters.offset + filters.limit);
    }

    const users = new Map<string, string>();
    for (const u of (await this.deps.store.load('users')) as Record<string, string>[]) {
      users.set(String(u.id), u.registration ?? '');
    }
    const personId = (userId: string): string => {
      const digits = (users.get(userId) ?? '').replace(/\D/g, '');
      return (digits === '' ? userId : digits).padStart(12, '0').slice(-12);
    };

    const nowSeconds = Math.floor(this.deps.now() / 1000);
    const first = records[0]?.time ?? filters.fromSeconds;
    const last = records.at(-1)?.time ?? nowSeconds;
    const body = mode671
      ? this.afd671(records, personId, first, last, nowSeconds)
      : this.afd595(records, personId, first, last, nowSeconds);
    return { contentType: TEXT, filename: `AFD${this.deps.identity.deviceSerial}.txt`, body };
  }

  private afdFilters(input: Record<string, unknown>): {
    initialNsr: number;
    fromSeconds: number;
    paginate: boolean;
    limit: number;
    offset: number;
  } {
    const intField = (value: unknown, name: string, min: number): number | undefined => {
      if (value === undefined) {
        return undefined;
      }
      if (typeof value !== 'number' || !Number.isInteger(value) || value < min) {
        throw new ValidationError(`Field '${name}' must be an integer >= ${String(min)}.`, name);
      }
      return value;
    };
    let fromSeconds = 0;
    const date = input.initial_date;
    if (date !== undefined) {
      if (!isPlainObject(date)) {
        throw new ValidationError("Field 'initial_date' must be an object.", 'initial_date');
      }
      const day = intField(date.day, 'initial_date.day', 1);
      const month = intField(date.month, 'initial_date.month', 1);
      const year = intField(date.year, 'initial_date.year', 1970);
      if (day === undefined || month === undefined || year === undefined) {
        throw new ValidationError("Field 'initial_date' needs day, month and year.", 'initial_date');
      }
      const ms = Date.UTC(year, month - 1, day);
      if (month > 12 || new Date(ms).getUTCDate() !== day) {
        throw new ValidationError("Field 'initial_date' is not a valid date.", 'initial_date');
      }
      fromSeconds = ms / 1000;
    }
    const limit = intField(input.limit, 'limit', 0);
    const offset = intField(input.offset, 'offset', 0);
    return {
      initialNsr: intField(input.initial_nsr, 'initial_nsr', 0) ?? 0,
      fromSeconds,
      paginate: limit !== undefined || offset !== undefined,
      limit: limit ?? 1500,
      offset: offset ?? 0,
    };
  }

  /** Header field 3: `2` for a CPF, `1` (CNPJ) otherwise. */
  private employerType(): string {
    return this.deps.employer?.document.length === 11 ? '2' : '1';
  }

  private employerDocument(width: number): string {
    return (this.deps.employer?.document ?? '').padStart(width, '0');
  }

  private employerCei(width: number): string {
    return (this.deps.employer?.cei ?? '').padStart(width, '0');
  }

  private employerName(): string {
    const name = this.deps.employer?.name;
    return (name === undefined || name === '' ? 'CONTROL ID EMULATOR' : name).padEnd(150, ' ');
  }

  /** Portaria 595 (MTE 1510 / Inmetro 595) AFD: header (1), punches (3), trailer (9). */
  private afd595(
    records: { nsr: number; time: number; userId: string }[],
    personId: (userId: string) => string,
    first: number,
    last: number,
    generated: number,
  ): string {
    const ddmmyyyy = (s: number): string => formatEpoch(s, '%d%m%Y');
    const hhmm = (s: number): string => formatEpoch(s, '%H%M');
    const lines: string[] = [];
    lines.push(
      [
        '000000000',
        '1',
        this.employerType(), // 1 = CNPJ, 2 = CPF
        this.employerDocument(14),
        this.employerCei(12),
        this.employerName(),
        this.deps.identity.deviceSerial.padStart(17, '0').slice(-17),
        ddmmyyyy(first),
        ddmmyyyy(last),
        ddmmyyyy(generated),
        hhmm(generated),
      ].join(''),
    );
    for (const r of records) {
      lines.push(
        `${pad(r.nsr, 9)}3${ddmmyyyy(r.time)}${hhmm(r.time)}${personId(r.userId)}`,
      );
    }
    lines.push(`999999999${pad(0, 9)}${pad(records.length, 9)}${pad(0, 9)}${pad(0, 9)}9`);
    return lines.map((l) => `${l}\r\n`).join('');
  }

  /** Portaria 671 AFD (simplified): header (1), punches (7) with CRC-16, trailer (9). */
  private afd671(
    records: { nsr: number; time: number; userId: string }[],
    personId: (userId: string) => string,
    first: number,
    last: number,
    generated: number,
  ): string {
    const iso = (s: number): string => `${formatEpoch(s, '%Y-%m-%dT%H:%M:%S')}+0000`;
    const day = (s: number): string => formatEpoch(s, '%Y-%m-%d');
    const withCrc = (line: string): string => `${line}${crc16(line)}`;
    const lines: string[] = [];
    lines.push(
      withCrc(
        [
          '000000000',
          '1',
          this.employerType(),
          this.employerDocument(14),
          this.employerCei(14),
          this.employerName(),
          this.deps.identity.deviceSerial.padStart(17, '0').slice(-17),
          day(first),
          day(last),
          iso(generated),
          '003',
        ].join(''),
      ),
    );
    for (const r of records) {
      lines.push(withCrc(`${pad(r.nsr, 9)}7${iso(r.time)}${personId(r.userId)}`));
    }
    lines.push(`999999999${pad(records.length, 9)}9`);
    return lines.map((l) => `${l}\r\n`).join('');
  }

  // --- export_audit_logs ----------------------------------------------------------

  /**
   * `export_audit_logs.fcgi`: the most recent audit entries (at most 25000) of
   * the selected categories, oldest first, one per line, always in English. Each
   * category flag is `0`/`1`; when no flag is sent, every category is included.
   */
  exportAuditLogs(input: Record<string, unknown>): ExportedFile {
    const anyFlag = AUDIT_CATEGORIES.some((c) => input[c] !== undefined);
    const selected: AuditCategory[] = [];
    for (const category of AUDIT_CATEGORIES) {
      const flag = input[category];
      if (flag !== undefined && flag !== 0 && flag !== 1 && flag !== '0' && flag !== '1') {
        throw new ValidationError(`Field '${category}' must be 0 or 1.`, category);
      }
      if (!anyFlag || flag === 1 || flag === '1') {
        selected.push(category);
      }
    }
    const body = this.deps.audit
      .list(selected)
      .map((e) => `${formatEpoch(Math.floor(e.time / 1000), '%Y-%m-%d %H:%M:%S')} [${e.category}] ${e.message}\n`)
      .join('');
    return { contentType: TEXT, filename: 'audit_logs.txt', body };
  }

  // --- report_generate -----------------------------------------------------------

  /**
   * `report_generate.fcgi`: a delimiter-separated report of `object`, with the
   * same search parameters as `load_objects` and the documented column kinds
   * (`object_field`, `counter`, `fixed`) and per-column formatting.
   */
  async reportGenerate(input: Record<string, unknown>): Promise<ExportedFile> {
    const object = requireObjectName(input.object);
    const delimiter = typeof input.delimiter === 'string' ? unescapeBreaks(input.delimiter) : ',';
    const lineBreak = typeof input.line_break === 'string' ? unescapeBreaks(input.line_break) : '\n';
    const header = typeof input.header === 'string' ? input.header : '';
    const fileName = safeFileName(input.file_name, `${object}.csv`);

    type Column = {
      type: 'object_field' | 'counter' | 'fixed';
      field: string;
      object: string;
      offset: number;
      step: number;
      fixed: string;
      format: { adjustment: number; fill: string; format: string; width: number };
    };
    const rawColumns = input.columns;
    const columns: Column[] = [];
    if (rawColumns !== undefined && !Array.isArray(rawColumns)) {
      throw new ValidationError("Field 'columns' must be an array.", 'columns');
    }
    for (const [i, raw] of (rawColumns ?? []).entries()) {
      if (!isPlainObject(raw)) {
        throw new ValidationError(`Field 'columns[${String(i)}]' must be an object.`, 'columns');
      }
      const type = raw.type ?? 'object_field';
      if (type !== 'object_field' && type !== 'counter' && type !== 'fixed') {
        throw new ValidationError(
          `Field 'columns[${String(i)}].type' must be object_field, counter or fixed.`,
          'columns',
        );
      }
      const fmt = isPlainObject(raw.format) ? raw.format : {};
      const num = (v: unknown, d: number): number =>
        typeof v === 'number' && Number.isFinite(v) ? v : d;
      columns.push({
        type,
        field: typeof raw.field === 'string' ? raw.field : '',
        object: typeof raw.object === 'string' ? raw.object : object,
        offset: num(raw.offset, 0),
        step: num(raw.step, 1),
        // The docs do not name the attribute holding a fixed value: accept the
        // obvious spellings.
        fixed: String(raw.value ?? raw.fixed ?? raw.field ?? ''),
        format: {
          adjustment: num(fmt.adjustment, 0),
          fill: typeof fmt.fill === 'string' && fmt.fill !== '' ? fmt.fill.charAt(0) : ' ',
          format: typeof fmt.format === 'string' ? fmt.format : '',
          width: num(fmt.width, 0),
        },
      });
    }
    if (columns.length === 0) {
      for (const field of this.deps.store.columnsOf(object)) {
        columns.push({
          type: 'object_field',
          field,
          object,
          offset: 0,
          step: 1,
          fixed: '',
          format: { adjustment: 0, fill: ' ', format: '', width: 0 },
        });
      }
    }

    for (const c of columns) {
      if (c.type === 'object_field' && c.field === '') {
        throw new ValidationError("Each 'object_field' column needs a 'field'.", 'columns');
      }
    }
    // Columns of another object are read through the `<singular>_id` link, as in `load_objects`.
    const wanted = new Map<string, string | { object?: string; field: string }>();
    for (const c of columns) {
      if (c.type === 'object_field') {
        wanted.set(`${c.object}.${c.field}`, c.object === object ? c.field : { object: c.object, field: c.field });
      }
    }
    const fields = [...wanted.values()];
    const orderEntries = Array.isArray(input.order) ? (input.order as (string | { object?: string; field: string })[]) : undefined;
    const groupEntries = Array.isArray(input.group) ? (input.group as (string | { object?: string; field: string })[]) : undefined;
    const rows = (
      await this.deps.store.loadWithJoins(object, this.reportWhere(object, input.where), {
        ...(fields.length > 0 ? { fields } : {}),
        ...(orderEntries !== undefined ? { order: orderEntries } : {}),
        ...(groupEntries !== undefined ? { group: groupEntries } : {}),
        ...(typeof input.join === 'string' ? { join: input.join } : {}),
        ...(typeof input.limit === 'number' ? { limit: input.limit } : {}),
        ...(typeof input.offset === 'number' ? { offset: input.offset } : {}),
      })
    )[object];

    const render = (c: Column, row: Record<string, unknown>, index: number): string => {
      let value: string;
      if (c.type === 'counter') {
        value = String(c.offset + c.step * index);
      } else if (c.type === 'fixed') {
        value = c.fixed;
      } else {
        const raw = row[c.object === object ? c.field : `${c.object}.${c.field}`];
        value = raw === null || raw === undefined ? '' : String(raw);
        if (/%[YmdHMS]/.test(c.format.format) && /^-?\d+$/.test(value)) {
          value = formatEpoch(Number(value), c.format.format);
        }
      }
      const { adjustment, fill, width } = c.format;
      if (width > 0 && adjustment !== 0) {
        value = value.length > width ? value.slice(0, width) : value;
        value = adjustment === 2 ? value.padStart(width, fill) : value.padEnd(width, fill);
      }
      return value;
    };

    let body = header === '' ? '' : `${header}${lineBreak}`;
    rows.forEach((row, index) => {
      body += `${columns.map((c) => render(c, row, index)).join(delimiter)}${lineBreak}`;
    });
    return { contentType: CSV, filename: fileName, body };
  }

  /**
   * The report's `where` lists the joined objects too (`{ users: {}, groups: {} }`): an object
   * with no constraint is dropped, one with constraints is applied through its link. Arrays mean `IN`.
   */
  private reportWhere(object: string, where: unknown): unknown {
    if (!isPlainObject(where)) {
      return where;
    }
    const kept = Object.entries(where).filter(
      ([key, spec]) => key === object || !isPlainObject(spec) || Object.keys(spec).length > 0,
    );
    return Object.fromEntries(
      kept.map(([key, spec]) => [
        key,
        isPlainObject(spec)
          ? Object.fromEntries(
              Object.entries(spec).map(([field, value]) => [field, Array.isArray(value) ? { IN: value } : value]),
            )
          : Array.isArray(spec)
            ? { IN: spec }
            : spec,
      ]),
    );
  }
}
