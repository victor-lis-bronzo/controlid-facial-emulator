/** Types and helpers of the object browser (`GET /api/objects` + the `.fcgi` object calls). */

export type ObjectColumnType = 'int' | 'int64' | 'string' | 'bool' | 'base64';

export interface ObjectColumn {
  name: string;
  type: ObjectColumnType;
  primaryKey: boolean;
  sensitive: boolean;
  blob: boolean;
}

export interface ObjectType {
  name: string;
  label: string;
  columns: ObjectColumn[];
  readOnly: boolean;
  custom: boolean;
  rowCount: number;
}

export type ObjectRow = Record<string, unknown>;

export const MASK = '••••••••';
export const PAGE_SIZE = 20;

export const isNumeric = (column: ObjectColumn): boolean =>
  column.type === 'int' || column.type === 'int64' || column.type === 'bool';

/** Columns whose values are requested: everything but the sensitive ones, which never leave the API. */
export function readableColumns(type: ObjectType): ObjectColumn[] {
  return type.columns.filter((c) => !c.sensitive);
}

/** Columns the generic form can write: no sensitive (they have their own screens) and no blob columns. */
export function writableColumns(type: ObjectType): ObjectColumn[] {
  return type.columns.filter((c) => !c.sensitive && !c.blob);
}

/** A table keyed by one `id` column gets the id from the device; any other key is typed by hand. */
export function hasAutoId(type: ObjectType): boolean {
  const keys = type.columns.filter((c) => c.primaryKey);
  return keys.length === 1 && keys[0].name === 'id';
}

/** Columns shown in the create form. */
export function createColumns(type: ObjectType): ObjectColumn[] {
  return writableColumns(type).filter((c) => !(c.primaryKey && hasAutoId(type)));
}

/** Columns that can change in an existing row (the key identifies the row). */
export function editableColumns(type: ObjectType): ObjectColumn[] {
  return writableColumns(type).filter((c) => !c.primaryKey);
}

/** The `where` that selects one row by its primary key. */
export function rowKey(type: ObjectType, row: ObjectRow): Record<string, unknown> {
  return Object.fromEntries(type.columns.filter((c) => c.primaryKey).map((c) => [c.name, row[c.name]]));
}

export function rowId(type: ObjectType, row: ObjectRow): string {
  return JSON.stringify(rowKey(type, row));
}

/** Size in bytes of the data a base64 string stands for. */
export function base64Bytes(value: string): number {
  const clean = value.replace(/\s+/g, '');
  const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1).replace('.', ',')} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;
}

/** Text shown for a cell: dots for a sensitive column, a size for a blob, the value otherwise. */
export function displayValue(column: ObjectColumn, value: unknown): string {
  if (column.sensitive) return MASK;
  if (value === null || value === undefined) return '—';
  if (column.blob) return typeof value === 'string' && value !== '' ? formatBytes(base64Bytes(value)) : '—';
  return String(value);
}

/** A typed form value for the wire; `undefined` when the field is empty. Invalid numbers are sent as typed so the API answers. */
export function wireValue(column: ObjectColumn, text: string): string | number | undefined {
  const trimmed = text.trim();
  if (trimmed === '') return undefined;
  if (isNumeric(column) && /^-?\d+$/.test(trimmed)) {
    const n = Number(trimmed);
    return Number.isSafeInteger(n) ? n : trimmed;
  }
  return column.type === 'string' ? text : trimmed;
}

/** The `where` constraint of the filter box: equality on numbers, "contains" on text. */
export function filterConstraint(
  type: ObjectType,
  columnName: string,
  text: string,
): { object: string; field: string; operator: string; value: string | number } | null {
  const column = type.columns.find((c) => c.name === columnName);
  const value = text.trim();
  if (!column || value === '') return null;
  if (isNumeric(column)) {
    return { object: type.name, field: column.name, operator: '=', value: wireValue(column, value) as string | number };
  }
  return { object: type.name, field: column.name, operator: 'LIKE', value: `%${value}%` };
}

/** Association tables that point at `type` through a `<singular>_id` column (only keys, no data). */
export function relatedAssociations(type: ObjectType, all: ObjectType[]): ObjectType[] {
  const singular = type.name.replace(/s$/, '');
  const fk = `${singular}_id`;
  return all.filter(
    (other) =>
      other.name !== type.name &&
      other.columns.length >= 2 &&
      other.columns.every((c) => c.primaryKey) &&
      other.columns.some((c) => c.name === fk),
  );
}
