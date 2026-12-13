/**
 * The configuration parameter catalog for `get_configuration.fcgi` /
 * `set_configuration.fcgi`, as ONE data table.
 *
 * Source of truth (ADR 0001): "Parâmetros de Configuração" plus the feature
 * pages that introduce extra modules (face recognition, audible messages,
 * streaming, SIP, kiosk, Max signals, ...). Each row drives the defaults, the
 * validation (type / enum / range / pattern) and the device-model scoping of
 * a single `module.key`; nothing is hand-coded per key in the service.
 *
 * Device scope: iDFace and iDFace Max only. Deliberately NOT in the catalog
 * (family iDBlock/iDFlex/iDAccess or hardware the two devices lack): `catra`,
 * `opening_times` (an object table, not a module), `card_readerN`,
 * `uhf`, the `catra_*` keys of `sec_box`, `gpio` (catra relays),
 * `bio_id` and `identifier.biometry_identification_enabled` (fingerprint),
 * `general.catra_timeout`, `general.doorN_exception_mode`
 * (V3 line), `alarm.siren_*`.
 *
 * `defaultSource` records provenance: `'doc'` when the documentation states the
 * default, `'mock'` when it does not and the emulator picked a plausible one
 * (listed under "Documented divergences" in the README).
 *
 * Wire typing: `int`/`number` values are accepted as JSON numbers or numeric
 * strings (the docs send `"1"` for int-typed flags) and stored as numbers;
 * `string` values are stored as strings. Rows flagged `strict` (the original
 * `monitor` module) require the exact JSON type instead.
 *
 * Data only: no service/DB imports.
 */

import type { FirmwareLine } from './firmware-line.js';

/** The emulated hardware models. */
export const DEVICE_MODELS = ['idface', 'idface-max'] as const;
export type DeviceModel = (typeof DEVICE_MODELS)[number];

export type ParamType = 'string' | 'int' | 'number';

export interface ParamSpec {
  module: string;
  key: string;
  type: ParamType;
  default: string | number;
  defaultSource: 'doc' | 'mock';
  /** Allowed values (compared as strings after normalization). */
  oneOf?: readonly (string | number)[];
  /** Inclusive numeric bounds (`int`/`number`). */
  min?: number;
  max?: number;
  /** Maximum string length (`string`). */
  maxLength?: number;
  /** Required shape (`string`). */
  pattern?: RegExp;
  /** Extra rule applied after normalization; returns an error message or `null`. */
  check?: (value: string | number) => string | null;
  /** Exact JSON type required (no numeric-string coercion). */
  strict?: boolean;
  /** Rejected by `set_configuration`; the message names the command to use instead. */
  readOnly?: string;
  /** Restrict to these models (absent = both). */
  models?: readonly DeviceModel[];
  /** Restrict to these firmware lines (absent = every line). */
  lines?: readonly FirmwareLine[];
}

const MAX_ONLY: readonly DeviceModel[] = ['idface-max'];
const V7_ONLY: readonly FirmwareLine[] = ['V7'];
const MAX_STRING = 2048;

interface Opts {
  doc?: boolean;
  oneOf?: readonly (string | number)[];
  min?: number;
  max?: number;
  maxLength?: number;
  pattern?: RegExp;
  check?: (value: string | number) => string | null;
  strict?: boolean;
  readOnly?: string;
  models?: readonly DeviceModel[];
  lines?: readonly FirmwareLine[];
}

function row(
  module: string,
  key: string,
  type: ParamType,
  def: string | number,
  { doc, ...rest }: Opts = {},
): ParamSpec {
  return { module, key, type, default: def, defaultSource: doc === true ? 'doc' : 'mock', ...rest };
}

/** Row builders bound to a module. */
function mod(module: string): {
  str: (key: string, def: string, o?: Opts) => ParamSpec;
  int: (key: string, def: number, o?: Opts) => ParamSpec;
  num: (key: string, def: number, o?: Opts) => ParamSpec;
  flag: (key: string, def: 0 | 1, o?: Opts) => ParamSpec;
} {
  return {
    str: (key, def, o) => row(module, key, 'string', def, o),
    int: (key, def, o) => row(module, key, 'int', def, o),
    num: (key, def, o) => row(module, key, 'number', def, o),
    flag: (key, def, o) => row(module, key, 'int', def, { oneOf: [0, 1], ...o }),
  };
}

// --- reusable rules ----------------------------------------------------------

function validDate(day: number, month: number, year: number): boolean {
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

/** `ddmmaaaa` calendar date, or empty (removes the date). */
const checkDdmmyyyy = (value: string | number): string | null => {
  const v = String(value);
  if (v === '') {
    return null;
  }
  if (!/^\d{8}$/.test(v)) {
    return 'Invalid parameter value: expected a date as ddmmaaaa (or empty)';
  }
  return validDate(Number(v.slice(0, 2)), Number(v.slice(2, 4)), Number(v.slice(4))) ?
      null
    : 'Invalid parameter value: not a valid calendar date';
};

/** `hhmm` time, or empty (equivalent to 00:00). */
const checkHhmm = (value: string | number): string | null => {
  const v = String(value);
  if (v === '') {
    return null;
  }
  if (!/^\d{4}$/.test(v) || Number(v.slice(0, 2)) > 23 || Number(v.slice(2)) > 59) {
    return 'Invalid parameter value: expected a time as hhmm (or empty)';
  }
  return null;
};

/** `monitor.port`: empty ("no target") or a numeric string in 1-65535. */
const checkMonitorPort = (value: string | number): string | null => {
  const v = String(value);
  if (v === '') {
    return null;
  }
  if (!/^\d+$/.test(v)) {
    return 'must be a numeric string';
  }
  const port = Number(v);
  return port >= 1 && port <= 65535 ? null : 'must be a port number between 1 and 65535';
};

/** `ntp.timezone`: `UTC-12` .. `UTC+12`. */
const checkTimezone = (value: string | number): string | null => {
  const m = /^UTC([+-])(\d{1,2})$/.exec(String(value));
  return m !== null && Number(m[2]) <= 12 ? null : 'must be between "UTC-12" and "UTC+12"';
};

const N = [1, 2, 3, 4] as const;
const OSDP_BAUD = [9600, 19200, 38400, 57600, 115200, 230400];

// --- modules -----------------------------------------------------------------

const general = mod('general');
const GENERAL: ParamSpec[] = [
  general.int('auto_reboot_hour', 1, { doc: true, min: 0, max: 23 }),
  general.int('auto_reboot_minute', 0, { doc: true, min: 0, max: 59 }),
  general.flag('auto_reboot', 0),
  general.str('auto_reboot_days', '1111111', { doc: true, pattern: /^[01]{7}$/ }),
  general.str('clear_expired_users', 'disable', { oneOf: ['all', 'visitors', 'disable'] }),
  general.flag('url_reboot_enabled', 0),
  general.flag('keep_user_image', 1, { doc: true }),
  general.flag('beep_enabled', 1),
  general.flag('ssh_enabled', 1, { doc: true }),
  ...N.flatMap((n) => [
    general.flag(`relay${String(n)}_enabled`, n === 1 ? 1 : 0),
    general.int(`relay${String(n)}_timeout`, 3000, { min: 0 }),
    general.flag(`relay${String(n)}_auto_close`, 0),
    general.flag(`door_sensor${String(n)}_enabled`, 0),
    general.flag(`door_sensor${String(n)}_idle`, 0),
    general.str(`door${String(n)}_interlock`, '', { pattern: /^(\d(,\d)*)?$/ }),
  ]),
  general.flag('bell_enabled', 0),
  general.int('bell_relay', 2, { doc: true, min: 1, max: 4 }),
  general.flag('online', 0),
  general.flag('local_identification', 0),
  // Any value other than emergency/lock_down leaves the exception mode.
  general.str('exception_mode', 'none', { doc: true, maxLength: 64 }),
  general.str('language', 'pt_BR', { oneOf: ['pt_BR', 'spa_SPA', 'en_US'] }),
  general.str('daylight_savings_time_start', '', { check: checkDdmmyyyy }),
  general.str('daylight_savings_time_end', '', { check: checkDdmmyyyy }),
  general.str('daylight_savings_time_start_time', '', { check: checkHhmm, lines: V7_ONLY }),
  general.str('daylight_savings_time_end_time', '', { check: checkHhmm, lines: V7_ONLY }),
  // Not available on the iDFace Max V7 (the docs: remove it or the request fails).
  general.flag('ihm_enterprise_mode', 0, { doc: true, lines: ['V6', 'V8'] }),
  // iDFace Max only: factor applied to screenshots.
  general.num('screenshot_resize', 0.42, { doc: true, min: 0.01, max: 1, models: MAX_ONLY }),
  general.flag('password_only', 0),
  general.flag('hide_password_only', 1, { doc: true }),
  general.str('password_only_tip', '', { doc: true, maxLength: MAX_STRING }),
  general.flag('hide_name_on_identification', 0),
  general.int('denied_transaction_code', 0, { min: 0 }),
  general.flag('send_code_when_not_identified', 0),
  general.flag('send_code_when_not_authorized', 0),
  general.flag('screen_always_on', 0),
  general.flag('web_server_enabled', 1),
  general.str('oem_approved_fw', '', {
    doc: true,
    readOnly: 'Use the set_oem_approved_fw command to change this parameter',
  }),
  general.flag('attendance_mode', 0),
  general.flag('usb_port_enabled', 1),
  // Doc (gerenciar-logotipo): "show_logo: string (de 0 a 8)".
  general.int('show_logo', 0, { doc: true, min: 0, max: 8 }),
  // iDFace Max signals (relay/SecBox output modes, expansion GPIOs).
  general.int('relay_out_mode', 0, { oneOf: [0, 1, 2, 3], models: MAX_ONLY }),
  general.int('sec_box_out_mode', 0, { oneOf: [0, 1, 2, 3], models: MAX_ONLY }),
  ...([1, 2, 3] as const).flatMap((n) => [
    general.int(`gpio_ext${String(n)}_mode`, 0, {
      oneOf: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
      models: MAX_ONLY,
    }),
    general.flag(`gpio_ext${String(n)}_idle`, 0, { models: MAX_ONLY }),
  ]),
  // iDFace Max energy parameters.
  general.int('energy_mode', 0, { doc: true, oneOf: [0, 1, 2, 3], models: MAX_ONLY }),
  general.num('energy_display_custom', 0, { min: 0, models: MAX_ONLY }),
  general.num('energy_sound_custom', 0, { min: 0, models: MAX_ONLY }),
  general.num('energy_ir_custom', 0, { min: 0, models: MAX_ONLY }),
  general.num('energy_led_custom', 0, { min: 0, models: MAX_ONLY }),
];

// OSDP and SecBox (MAE) are documented for the iDFace family too (the sec_box
// page names iDFace; `keep_osdp_info` and rs485 point to iDFace support), so both
// modules are part of the catalog.
const osdp = mod('osdp');
const OSDP: ParamSpec[] = [
  osdp.flag('enabled', 0, { doc: true }),
  osdp.str('pd_address', '0', { pattern: /^\d{1,2}$/ }),
  osdp.int('baud_rate', 9600, { oneOf: OSDP_BAUD }),
  osdp.str('card_read_report_format', 'raw', { doc: true, oneOf: ['raw', 'wiegand', 'ascii'] }),
  osdp.int('wiegand_size', 26, { doc: true, oneOf: [26, 32, 34, 66] }),
  osdp.flag('enforce_secure_channel', 0),
  osdp.int('out_mode', 1, { doc: true, oneOf: [0, 1, 2, 3] }),
  osdp.flag('remote_validation_enabled', 0, { doc: true }),
  osdp.int('remote_validation_timeout_ms', 5000, { doc: true, min: 0 }),
  osdp.flag('use_ascii_prefix', 0, { doc: true }),
  osdp.flag('led_controller_confirmation', 0, { doc: true }),
  osdp.flag('bypass_unlock_status', 0, { doc: true }),
  osdp.flag('special_function_keys_enabled', 1, { doc: true }),
  osdp.flag('auto_keypad_after_card', 0, { doc: true }),
  osdp.int('auto_keypad_timeout', 10, { min: 0 }),
  osdp.int('osdp_text_debounce_time', 10, { doc: true, min: 0 }),
  osdp.flag('expansion_rs485', 0, { doc: true }),
  osdp.int('serial_port_timeout', 5000, { doc: true }),
];

const secBox = mod('sec_box');
const SEC_BOX: ParamSpec[] = [
  secBox.str('mode', '', { doc: true, oneOf: ['', 'LSB'] }),
  secBox.str('wiegand_out_size', '26', {
    oneOf: ['26', '32', '34', '35', '37', '40', '42', '66'],
  }),
  secBox.str('out_mode', '', { doc: true, oneOf: ['', 'CARD', 'RELAY_CARD', 'USERS_CARD'] }),
  secBox.flag('passthrough_enabled', 0),
  secBox.str('alarm_uid', '0', { doc: true, pattern: /^\d+$/ }),
  secBox.int('v2_check_timeout', 1000, { min: 0 }),
  secBox.flag('security_mode', 0),
];

const rs485 = mod('rs485');
const RS485: ParamSpec[] = [
  rs485.flag('enabled', 0, { doc: true }),
  rs485.int('legacy_mode', 0, { doc: true, oneOf: [0, 1, 2] }),
  rs485.int('receive_timeout', 2000, { doc: true, min: 0 }),
];

const mifare = mod('mifare');
const MIFARE: ParamSpec[] = [
  // Anything other than "W_26" operates as LSB, so the value is not an enum.
  mifare.str('byte_order', 'LSB', { maxLength: 16 }),
  mifare.str('read_sector', '', { doc: true, maxLength: 16 }),
  mifare.str('read_block', '', { doc: true, maxLength: 16 }),
  mifare.str('authentication_type', 'A', { doc: true, oneOf: ['A', 'B'] }),
  mifare.str('authentication_key', '////////', { doc: true, maxLength: MAX_STRING }),
];

const rfid = mod('rfid');
const RFID: ParamSpec[] = [
  rfid.int('ask_site_code_size', 8, { doc: true, oneOf: [0, 8] }),
  rfid.int('ask_user_code_size', 16, { doc: true, oneOf: [16, 24, 32, 40] }),
  rfid.int('ask_site_code_shift', 0, { min: 0 }),
];

const hid = mod('hid_reader');
const HID: ParamSpec[] = [
  hid.flag('format_w37', 0),
  hid.int('w37_cardid_size', 35, { oneOf: [19, 25, 35] }),
  hid.flag('format_w26', 1),
  hid.flag('format_mifare', 0),
  hid.flag('format_indala_b1', 0),
  hid.flag('format_ask', 0),
  hid.flag('ignore_facility', 0),
  hid.int('card_process', 0, { oneOf: [0, 1, 2, 3, 4] }),
  hid.int('custom_use_index', 0, { doc: true, min: 0 }),
  hid.int('toc_crypt_mode', 0, { doc: true, oneOf: [0, 1, 2], models: MAX_ONLY }),
  hid.str('toc_crypt_key', '', { doc: true, maxLength: MAX_STRING, models: MAX_ONLY }),
  hid.str('toc_site_key', '', { doc: true, maxLength: MAX_STRING, models: MAX_ONLY }),
];

const alarm = mod('alarm');
const ALARM: ParamSpec[] = [
  alarm.flag('door_sensor_enabled', 0),
  alarm.int('door_sensor_delay', 5, { doc: true, min: 0 }),
  alarm.flag('forced_access_enabled', 0),
  alarm.int('timed_alarm_timeout', 30, { min: 0 }),
  alarm.flag('device_violation_enabled', 0),
  alarm.int('door_sensor_alarm_timeout_after_closure', 0, { min: 0 }),
  alarm.int('forced_access_debounce', 2, { min: 0 }),
  alarm.flag('panic_card_enabled', 0),
  alarm.int('panic_finger_delay', 1, { min: 0 }),
  alarm.flag('panic_finger_enabled', 0),
  alarm.flag('panic_password_enabled', 0),
  alarm.flag('panic_pin_enabled', 0),
];

const identifier = mod('identifier');
const IDENTIFIER: ParamSpec[] = [
  identifier.flag('card_identification_enabled', 1),
  identifier.flag('face_identification_enabled', 1),
  identifier.flag('qrcode_identification_enabled', 1),
  identifier.flag('pin_identification_enabled', 0),
  identifier.flag('log_type', 0),
  identifier.flag('multi_factor_authentication', 0),
  identifier.flag('verbose_logging', 0),
  identifier.flag('antipassback_enabled', 0),
  identifier.str('antipassback_mode', 'timed', {
    doc: true,
    oneOf: ['daily_catra', 'timed_catra', 'timed'],
  }),
  identifier.int('antipassback_timeout', 0, { min: 0 }),
  identifier.flag('two_person_auth_enabled', 1, { doc: true, models: MAX_ONLY }),
  identifier.flag('enable_custom_auth_message', 0),
  identifier.str('custom_auth_message', '', { maxLength: MAX_STRING }),
  identifier.flag('enable_custom_deny_message', 0),
  identifier.str('custom_deny_message', '', { maxLength: MAX_STRING }),
  identifier.flag('enable_custom_not_identified_message', 0),
  identifier.str('custom_not_identified_message', '', { maxLength: MAX_STRING }),
  identifier.flag('enable_custom_mask_message', 0),
  identifier.str('custom_mask_message', '', { maxLength: MAX_STRING }),
  identifier.flag('kiosk_block_enabled', 1, { doc: true }),
  identifier.int('kiosk_max_attempts', 3, { doc: true, min: 1 }),
  identifier.int('kiosk_block_interval', 60, { doc: true, min: 0 }),
  identifier.int('identifier_event_timeout', 5000, { min: 0 }),
  identifier.int('multi_factor_delay', 10000, { min: 0 }),
  identifier.int('attendance_id_timeout', 10000, { min: 0 }),
];

const faceModule = mod('face_module');
const FACE_MODULE: ParamSpec[] = [
  faceModule.int('led_ir_brightness', 100, { min: 0, max: 100 }),
  // The text documents 0-3, but the same page's own example sends "40": accept
  // a wider 0-100 range so the documented example is valid (README divergence).
  faceModule.int('light_threshold_led_activation', 0, { doc: true, min: 0, max: 100 }),
];

const faceId = mod('face_id');
const FACE_ID: ParamSpec[] = [
  faceId.int('mask_detection_enabled', 0, { doc: true, oneOf: [0, 1, 2] }),
  faceId.flag('vehicle_mode', 0, { doc: true }),
  faceId.int('max_identified_duration', 30000, { doc: true, min: 0 }),
  faceId.flag('limit_identification_to_display_region', 0),
  faceId.flag('liveness_mode', 0),
  // 11.6 / distance_cm, for the documented 30-200 cm range.
  faceId.num('min_detect_bounds_width', 0.2, { min: 11.6 / 200, max: 11.6 / 30 }),
  faceId.flag('qrcode_legacy_mode_enabled', 0),
  // Not documented under a module name (README, "Documented divergences"): the emulator keeps
  // the documented thresholds, the enrolment mode (1 = strict) and the dynamic QR (TOTP) here.
  faceId.int('match_score_threshold', 700, { doc: true, min: 0, max: 1000 }),
  faceId.num('match_similarity_threshold', 3.5, { doc: true, min: 0 }),
  faceId.int('face_enroll_mode', 0, { oneOf: [0, 1] }),
  faceId.flag('totp_enabled', 0),
  faceId.int('totp_window_size', 30, { min: 1, max: 3600 }),
  faceId.int('totp_window_num', 1, { min: 0, max: 10 }),
  faceId.flag('totp_single_use', 0),
  faceId.num('totp_tz_offset', 0, { min: -12, max: 14 }),
];

const cameraOverlay = mod('camera_overlay');
const CAMERA_OVERLAY: ParamSpec[] = [
  cameraOverlay.num('zoom', 1.5, { doc: true, min: 1.0, max: 3.25 }),
  cameraOverlay.num('vertical_crop', -0.06, { doc: true, min: -0.36, max: 0.36 }),
];

const ledWhite = mod('led_white');
const LED_WHITE: ParamSpec[] = [ledWhite.int('brightness', 100, { min: 0, max: 100 })];

const audio = ['disabled', 'default', 'custom'] as const;
const buzzer = mod('buzzer');
const BUZZER: ParamSpec[] = [
  buzzer.str('audio_message_not_identified', 'default', { oneOf: audio }),
  buzzer.str('audio_message_authorized', 'default', { oneOf: audio }),
  buzzer.str('audio_message_not_authorized', 'default', { oneOf: audio }),
  buzzer.str('audio_message_use_mask', 'default', { oneOf: audio }),
  buzzer.int('audio_message_volume_gain', 1, { doc: true, oneOf: [1, 2, 3] }),
];

const onlineClient = mod('online_client');
const ONLINE_CLIENT: ParamSpec[] = [
  onlineClient.int('server_id', 0, { min: 0 }),
  onlineClient.flag('extract_template', 0),
  onlineClient.flag('contingency_enabled', 0),
  onlineClient.int('max_connection_attempts', 3, { min: 1 }),
  onlineClient.int('server_default_response_time', 5000, { min: 0 }),
  onlineClient.flag('extract_face_template', 0),
  onlineClient.int('max_request_attempts', 3, { min: 1 }),
  onlineClient.int('request_timeout', 5000, { doc: true, min: 0, max: 5000 }),
  onlineClient.int('alive_interval', 5000, { min: 1 }),
];

const monitor = mod('monitor');
// The original module: exact JSON types, empty hostname/port/path = "no target".
const MONITOR: ParamSpec[] = [
  monitor.str('request_timeout', '5000', { strict: true, maxLength: MAX_STRING }),
  monitor.str('hostname', '', { strict: true, maxLength: MAX_STRING }),
  monitor.str('port', '', { strict: true, check: checkMonitorPort }),
  monitor.str('path', 'api/notifications', { strict: true, maxLength: MAX_STRING }),
  monitor.int('alive_interval', 30000, { strict: true, min: 1 }),
  monitor.flag('enable_photo_upload', 0, { strict: true }),
  monitor.flag('infer', 0),
  monitor.flag('inform_access_event_id', 0),
];

const pushServer = mod('push_server');
const PUSH_SERVER: ParamSpec[] = [
  pushServer.int('push_request_timeout', 5000, { min: 0 }),
  pushServer.int('push_request_period', 60, { min: 1 }),
  pushServer.str('push_remote_address', '', { pattern: /^(https?:\/\/\S+|[^:\s/]+:\d{1,5}(\/\S*)?)?$/ }),
];

const wiegandSizes = [26, 32, 34, 35, 37, 40, 42, 66] as const;
const wOut0 = mod('w_out0');
const W_OUT0: ParamSpec[] = [
  wOut0.int('size', 26, { oneOf: wiegandSizes }),
  wOut0.str('data', '', { doc: true, oneOf: ['', 'CARD', 'RELAY_CARD'] }),
];

const wiegand = mod('wiegand');
const WIEGAND: ParamSpec[] = [
  wiegand.int('wiegand_format_size', 26, { min: 1 }),
  wiegand.int('default_issue_code', 0, { min: 0 }),
  wiegand.int('biometric_mismatch_issue_code', 0, { min: 0 }),
  wiegand.flag('parse_user_id_as_card', 0),
];

const onvif = mod('onvif');
const ONVIF: ParamSpec[] = [
  onvif.flag('rtsp_enabled', 0),
  onvif.flag('rtsp_rgb', 0),
  onvif.str('rtsp_username', '', { maxLength: MAX_STRING }),
  onvif.str('rtsp_password', '', { maxLength: MAX_STRING }),
  onvif.int('rtsp_video_width', 360, { doc: true, min: 1 }),
  onvif.int('rtsp_video_height', 640, { doc: true, min: 1 }),
  onvif.int('rtsp_port', 554, { doc: true, min: 1, max: 65535 }),
  onvif.str('rtsp_codec', 'mjpeg', { doc: true, oneOf: ['mjpeg', 'h264'] }),
  onvif.flag('rtsp_flipped', 0),
  onvif.flag('onvif_enabled', 0),
  onvif.int('onvif_port', 8000, { doc: true, min: 1, max: 65535 }),
  onvif.str('onvif_username', '', { maxLength: MAX_STRING }),
  onvif.str('onvif_password', '', { maxLength: MAX_STRING }),
];

const videoStream = mod('video_stream');
const VIDEO_STREAM: ParamSpec[] = [
  videoStream.flag('rtsp_watermark', 0),
  videoStream.flag('rtsp_watermark_logo_enabled', 0),
  videoStream.flag('rtsp_watermark_custom_logo_enabled', 0),
  videoStream.int('max_bitrate', 2000, { doc: false, min: 600, max: 6000 }),
  videoStream.flag('onvif_discoverable', 1, { doc: true }),
];

const ntp = mod('ntp');
const NTP: ParamSpec[] = [
  ntp.flag('enabled', 0),
  ntp.str('timezone', 'UTC-3', { check: checkTimezone }),
];

const enroller = mod('enroller');
const ENROLLER: ParamSpec[] = [enroller.flag('return_face_template', 0)];

const videoPlayer = mod('video_player');
const VIDEO_PLAYER: ParamSpec[] = [
  videoPlayer.flag('custom_video_enabled', 0),
  videoPlayer.flag('hide_control_bar', 0),
  videoPlayer.flag('hide_clock', 0),
  videoPlayer.flag('hide_menu_button', 0),
  videoPlayer.flag('hide_logo', 0),
  videoPlayer.flag('hide_device_name', 0),
  videoPlayer.flag('hide_call_buttons', 0),
  videoPlayer.flag('slide_show_enabled', 0),
  videoPlayer.str('slide_show_images_name', '', { maxLength: MAX_STRING }),
  videoPlayer.int('slide_show_interval', 5000, { min: 1 }),
];

const snmpAgent = mod('snmp_agent');
const SNMP_AGENT: ParamSpec[] = [snmpAgent.flag('snmp_enabled', 0)];

const pjsip = mod('pjsip');
const PJSIP: ParamSpec[] = [
  pjsip.flag('enabled', 0),
  pjsip.str('server_ip', '', { maxLength: MAX_STRING }),
  pjsip.int('server_port', 5060, { doc: true, min: 1, max: 65535 }),
  pjsip.int('server_outbound_port', 0, { min: 0, max: 65535 }),
  pjsip.int('server_outbound_port_range', 0, { min: 0 }),
  pjsip.flag('numeric_branch_enabled', 0),
  pjsip.str('branch', '', { maxLength: 64 }),
  pjsip.str('login', '', { maxLength: 64 }),
  pjsip.str('password', '', { maxLength: 64 }),
  pjsip.flag('peer_to_peer_enabled', 0),
  pjsip.str('audio_codecs_enabled', 'PCMU/8000/1;PCMA/8000/1', { maxLength: MAX_STRING }),
  pjsip.int('reg_status_query_period', 60, { min: 1 }),
  pjsip.int('server_retry_interval', 5, { min: 1 }),
  pjsip.int('max_call_time', 300, { min: 0 }),
  pjsip.int('push_button_debounce', 1000, { min: 0 }),
  pjsip.flag('auto_answer_enabled', 0),
  pjsip.int('auto_answer_delay', 5, { min: 0 }),
  pjsip.flag('auto_call_button_enabled', 1),
  pjsip.flag('rex_enabled', 0),
  pjsip.int('dialing_display_mode', 0, { oneOf: [0, 1] }),
  pjsip.str('auto_call_target', '', { maxLength: 64 }),
  pjsip.flag('video_enabled', 0),
  pjsip.flag('pjsip_custom_audio_enabled', 0),
  pjsip.int('custom_audio_volume_gain', 1, { oneOf: [1, 2, 3] }),
  pjsip.flag('search_contacts_by_info', 0),
  pjsip.int('show_contact_mode', 0, { oneOf: [0, 1, 2] }),
  pjsip.int('main_contact_group_id', 0, { min: 0 }),
  pjsip.num('tx_level_gain', 1, { doc: false, min: 0, max: 5 }),
  pjsip.num('rx_level_gain', 1, { doc: false, min: 0, max: 5 }),
  pjsip.int('tail_ms', 20, { min: 0 }),
  pjsip.str('ec_algorithm', 'webrtc', { oneOf: ['webrtc', 'webrtc_aec3', 'speex', 'simple'] }),
  pjsip.str('ec_aggressiveness', 'moderate', {
    oneOf: ['conservative', 'moderate', 'aggressive'],
  }),
  pjsip.flag('noise_suppression_enabled', 0),
  pjsip.flag('open_door_enabled', 0),
  pjsip.str('open_door_command', '', { maxLength: 64 }),
  pjsip.str('open_door_wiegand_code', '', { maxLength: 64 }),
  pjsip.flag('facial_id_during_call_enabled', 0),
];

const hexColor = /^(#[0-9a-fA-F]{6})?$/;
const guiFaceId = mod('guiFaceID');
const GUI_FACE_ID_BASE: ParamSpec[] = [
  guiFaceId.flag('kiosk_mode_enabled', 0),
  guiFaceId.str('kiosk_header_title', '', { maxLength: MAX_STRING }),
  guiFaceId.str('kiosk_header_subtitle', '', { maxLength: MAX_STRING }),
  guiFaceId.str('kiosk_message_title', '', { maxLength: MAX_STRING }),
  guiFaceId.str('kiosk_message_subtitle', '', { maxLength: MAX_STRING }),
  guiFaceId.str('kiosk_text_color', '#FFFFFF', { pattern: hexColor }),
  guiFaceId.str('kiosk_device_name', '', { maxLength: MAX_STRING }),
  guiFaceId.str('kiosk_general_icons_color', '#FFFFFF', { pattern: hexColor }),
];

/** Kiosk module name by line: `guiFaceID` on V7 (Max only), `guiFaceIDMax` on V8 (both models). */
const GUI_FACE_ID: ParamSpec[] = [
  ...GUI_FACE_ID_BASE.map((spec) => ({ ...spec, models: MAX_ONLY, lines: ['V7'] as const })),
  ...GUI_FACE_ID_BASE.map((spec) => ({ ...spec, module: 'guiFaceIDMax', lines: ['V8'] as const })),
];

const barras = mod('barras');
const BARRAS: ParamSpec[] = [barras.flag('qrcode_legacy_mode_enabled', 0)];

/** THE catalog: every recognized `module.key` for iDFace / iDFace Max. */
export const CONFIG_CATALOG: readonly ParamSpec[] = [
  ...GENERAL,
  ...RS485,
  ...OSDP,
  ...SEC_BOX,
  ...MIFARE,
  ...RFID,
  ...HID,
  ...ALARM,
  ...IDENTIFIER,
  ...FACE_MODULE,
  ...FACE_ID,
  ...CAMERA_OVERLAY,
  ...LED_WHITE,
  ...BUZZER,
  ...ONLINE_CLIENT,
  ...MONITOR,
  ...PUSH_SERVER,
  ...W_OUT0,
  ...WIEGAND,
  ...ONVIF,
  ...VIDEO_STREAM,
  ...NTP,
  ...ENROLLER,
  ...VIDEO_PLAYER,
  ...PJSIP,
  ...GUI_FACE_ID,
  ...SNMP_AGENT,
  ...BARRAS,
];

/** Whether a row applies to `model`. */
export function appliesTo(spec: ParamSpec, model: DeviceModel, line?: FirmwareLine): boolean {
  return (
    (spec.models === undefined || spec.models.includes(model)) &&
    (line === undefined || spec.lines === undefined || spec.lines.includes(line))
  );
}

/** The catalog rows available on `model`, indexed `module -> key -> spec`. */
export function catalogFor(model: DeviceModel, line?: FirmwareLine): Map<string, Map<string, ParamSpec>> {
  const out = new Map<string, Map<string, ParamSpec>>();
  for (const spec of CONFIG_CATALOG) {
    if (!appliesTo(spec, model, line)) {
      continue;
    }
    let keys = out.get(spec.module);
    if (keys === undefined) {
      keys = new Map();
      out.set(spec.module, keys);
    }
    keys.set(spec.key, spec);
  }
  return out;
}

/** Documented defaults for `model`, as `module -> key -> value`. */
export function defaultsFor(
  model: DeviceModel,
  line?: FirmwareLine,
): Record<string, Record<string, string | number>> {
  const out: Record<string, Record<string, string | number>> = {};
  for (const spec of CONFIG_CATALOG) {
    if (appliesTo(spec, model, line)) {
      (out[spec.module] ??= {})[spec.key] = spec.default;
    }
  }
  return out;
}
