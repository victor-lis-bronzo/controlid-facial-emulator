/**
 * Catalog of the object types the panel's object browser (`GET /api/objects`) lists: every
 * type `load_objects.fcgi` and friends accept (built-in and custom), with its columns, tab
 * order, label and row count. The columns and types come from `object_metadata`; what is
 * specific to the browser (which columns are sensitive, the tab order and the labels) is
 * data kept here, in one place.
 */
import { DOCUMENTED_OBJECTS } from './documented-objects.js';
import { OBJECT_REGISTRY } from './object-registry.js';
import type { ObjectStore } from './object-store.js';

/** Columns whose value never leaves the API through the browser (shown as dots). */
export const SENSITIVE_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  users: ['password', 'salt', 'panic_password', 'panic_salt'],
  cards: ['secret'],
  network_interlocking_rules: ['password', 'session_hash'],
};

/** Tab order, most used first; the types that are not listed go before {@link TAB_ORDER_LAST}. */
export const TAB_ORDER_FIRST: readonly string[] = [
  'users',
  'groups',
  'access_rules',
  'portals',
  'time_zones',
  'access_logs',
  'cards',
  'qrcodes',
  'pins',
  'templates',
  'areas',
  'time_spans',
  'holidays',
  'devices',
  'alarm_zones',
  'alarm_logs',
  'actions',
];

/** Association tables, then the read-only lookup tables, at the end of the strip. */
export const TAB_ORDER_LAST: readonly string[] = [
  'user_groups',
  'user_roles',
  'user_access_rules',
  'group_access_rules',
  'group_compatibility',
  'portal_access_rules',
  'portal_actions',
  'access_rule_time_zones',
  'area_access_rules',
  'alarm_zone_time_zones',
  'access_log_access_rules',
  'scheduled_unlock_access_rules',
  'contingency_card_access_rules',
  'contact_contact_groups',
  'wiegand_modes',
];

/** Portuguese label of the main types; the others show the wire name. */
export const OBJECT_LABELS: Readonly<Record<string, string>> = {
  users: 'Usuários',
  groups: 'Grupos',
  access_rules: 'Regras de acesso',
  portals: 'Portais',
  time_zones: 'Horários',
  access_logs: 'Logs de acesso',
  cards: 'Cartões',
  qrcodes: 'QR codes',
  pins: 'PINs',
  templates: 'Templates biométricos',
  areas: 'Áreas',
  time_spans: 'Intervalos de horário',
  holidays: 'Feriados',
  devices: 'Dispositivos',
  alarm_zones: 'Zonas de alarme',
  alarm_logs: 'Logs de alarme',
  actions: 'Ações',
  wiegand_modes: 'Modos Wiegand',
};

export type ObjectColumnType = 'int' | 'int64' | 'string' | 'bool' | 'base64';

export interface ObjectColumnInfo {
  name: string;
  type: ObjectColumnType;
  primaryKey: boolean;
  sensitive: boolean;
  blob: boolean;
}

export interface ObjectTypeInfo {
  /** Wire name, the `object` of the `.fcgi` calls. */
  name: string;
  /** Portuguese label (the wire name when the type has none). */
  label: string;
  columns: ObjectColumnInfo[];
  readOnly: boolean;
  /** `true` for a type created at runtime with `object_add.fcgi`. */
  custom: boolean;
  rowCount: number;
}

const DOCUMENTED_TO_TYPE = { i: 'int', l: 'int64', s: 'string', b: 'bool', x: 'base64' } as const;
const SQL_TO_TYPE: Record<string, ObjectColumnType> = {
  INTEGER: 'int',
  BIGINT: 'int64',
  TEXT: 'string',
  BLOB: 'base64',
};

function rank(name: string): number {
  const first = TAB_ORDER_FIRST.indexOf(name);
  if (first !== -1) {
    return first;
  }
  const last = TAB_ORDER_LAST.indexOf(name);
  return last !== -1 ? 10_000 + last : 5_000;
}

/** Every object type, in tab order (types without a place sort by name between the two lists). */
export function listObjectTypes(store: ObjectStore): ObjectTypeInfo[] {
  const metadata = store.metadata();
  const types: ObjectTypeInfo[] = Object.entries(metadata).map(([name, meta]) => {
    const builtIn = OBJECT_REGISTRY[name];
    const documented = Object.hasOwn(DOCUMENTED_OBJECTS, name) ? DOCUMENTED_OBJECTS[name] : undefined;
    const sensitive = new Set(SENSITIVE_COLUMNS[name] ?? []);
    const columns = Object.entries(meta.fields).map(([column, field]): ObjectColumnInfo => {
      const doc = documented?.[column];
      const type = doc ? DOCUMENTED_TO_TYPE[doc.type] : (SQL_TO_TYPE[field.type] ?? 'string');
      return {
        name: column,
        type,
        primaryKey: field['primary key'],
        sensitive: sensitive.has(column),
        blob: type === 'base64',
      };
    });
    return {
      name,
      label: OBJECT_LABELS[name] ?? name,
      columns,
      readOnly: builtIn?.readOnly === true,
      custom: builtIn === undefined,
      rowCount: store.count(name),
    };
  });
  return types.sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name));
}
