/**
 * The official field list of every Access API object, transcribed from the
 * documentation ("Lista de Objetos",
 * https://www.controlid.com.br/docs/access-api-pt/objetos/lista-de-objetos/).
 *
 * It is the reference the registry is diffed against (`object-registry.test.ts`)
 * and the source of the column types reported by `object_metadata.fcgi`.
 *
 * Notation, one space-separated token per field: `name:type[*]`
 *   i = int, l = int 64 (also unsigned int 64), s = string, b = bool,
 *   x = string Base64; a trailing `*` marks a field the docs declare unique.
 */
export type DocumentedType = 'i' | 'l' | 's' | 'b' | 'x';

export interface DocumentedField {
  type: DocumentedType;
  unique: boolean;
}

const SPEC: Record<string, string> = {
  users:
    'id:l registration:s name:s password:s salt:s user_type_id:i begin_time:i end_time:i ' +
    'image_timestamp:i last_access:i expires:i panic_password:s panic_salt:s',
  change_logs: 'id:l operation_type:s table_name:s table_id:i timestamp:i',
  templates: 'id:l finger_position:i finger_type:i template:x user_id:l',
  cards: 'id:l value:l* user_id:l wiegand_format_id:i credential_type:i secret:s',
  wiegand_modes:
    'id:i name:s size:i format:s parities:s parities_calculation_order:s ' +
    'inverted_facility:i inverted_card:i',
  qrcodes: 'id:l value:s* user_id:l',
  uhf_tags: 'id:l value:s* user_id:l',
  pins: 'id:l value:s* user_id:l* pin_type:i',
  alarm_zones: 'zone:i enabled:i active_level:i alarm_delay:i',
  user_roles: 'user_id:l role:i',
  groups: 'id:l name:s identification_mode:i',
  group_compatibility: 'group_id:l compatible_group_id:l',
  user_groups: 'user_id:l group_id:l',
  scheduled_unlocks: 'id:l name:s message:s timestamp:i',
  actions: 'id:l name:s action:s parameters:s run_at:i',
  areas: 'id:l name:s',
  portals: 'id:l name:s area_from_id:l area_to_id:l',
  portal_actions: 'portal_id:l action_id:l',
  access_rules: 'id:l name:s type:i priority:i',
  portal_access_rules: 'portal_id:l access_rule_id:l',
  group_access_rules: 'group_id:l access_rule_id:l',
  scheduled_unlock_access_rules: 'scheduled_unlock_id:l access_rule_id:l',
  time_zones: 'id:l name:s',
  time_spans: 'id:l time_zone_id:l start:i end:i sun:i mon:i tue:i wed:i thu:i fri:i sat:i hol1:i hol2:i hol3:i',
  contingency_cards: 'id:i value:l',
  contingency_card_access_rules: 'access_rule_id:l',
  holidays: 'id:i name:s start:i end:i hol1:i hol2:i hol3:i repeats:i',
  alarm_zone_time_zones: 'alarm_zone_id:l time_zone_id:l',
  access_rule_time_zones: 'access_rule_id:l time_zone_id:l',
  access_logs:
    'id:l time:i event:i device_id:l identifier_id:i user_id:i portal_id:i ' +
    'identification_rule_id:i qrcode_value:s uhf_tag:s pin_value:s card_value:l confidence:l ' +
    'mask:l log_type_id:l equipment_id:l component_id:i',
  access_log_access_rules: 'access_log_id:l access_rule_id:l',
  alarm_logs: 'id:l event:i cause:i user_id:l time:i access_log_id:i door_id:i',
  devices: 'id:l name:s ip:s public_key:x',
  user_access_rules: 'user_id:i access_rule_id:i',
  area_access_rules: 'area_id:i access_rule_id:i',
  catra_infos: 'id:i left_turns:l right_turns:l entrance_turns:l exit_turns:l',
  log_types: 'id:i name:s',
  sec_boxs:
    'id:l version:i name:s enabled:b relay_timeout:i door_sensor_enabled:b door_sensor_idle:b ' +
    'auto_close_enabled:i give_up_enabled:i rex_mode:i',
  contacts: 'id:i name:s number:s info:s user_id:i',
  contact_groups: 'id:i name:s description:s parent_id:i',
  contact_contact_groups: 'contact_id:i contact_group_id:i',
  kiosk_buttons:
    'id:i color:s text:s text_color:s font:s icon_name:s action:s font_size:i icon_width:i icon_height:i',
  timed_alarms: 'id:l name:s time:i sun:i mon:i tue:i wed:i thu:i fri:i sat:i',
  access_events: 'id:l event:s type:s identification:s device_id:l timestamp:i uuid:s',
  custom_thresholds: 'id:i user_id:i threshold:i',
  network_interlocking_rules: 'id:i ip:s login:s password:s portal_name:s enabled:i port:s session_hash:s',
};

/** Parsed documented fields: object → field → {type, unique}. */
export const DOCUMENTED_OBJECTS: Readonly<
  Record<string, Readonly<Record<string, DocumentedField>>>
> = Object.fromEntries(
  Object.entries(SPEC).map(([object, spec]) => [
    object,
    Object.fromEntries(
      spec.split(/\s+/).map((token) => {
        const [name, rawType] = token.split(':') as [string, string];
        const unique = rawType.endsWith('*');
        const type = (unique ? rawType.slice(0, -1) : rawType) as DocumentedType;
        return [name, { type, unique }];
      }),
    ),
  ]),
);
