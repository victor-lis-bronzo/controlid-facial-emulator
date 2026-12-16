# Documented divergences

Where the emulator intentionally differs from the official documentation or from the real hardware.
Back to the [README](../README.md) · [coverage](COVERAGE.md).

- **Face-recognition tuning keys live in `face_id`.** The docs name `match_score_threshold` (default `700`),
  `match_similarity_threshold` (default `3.5`) and `face_enroll_mode` (`1` = strict: grayscale images are rejected with
  error 11, unless `import=1`) but not their module; the emulator keeps them in `face_id`. The multiple-faces check (error 12)
  and every other quality error can only be provoked through the control panel (`/api/face/*`), there is no real image
  analysis. `custom_thresholds.threshold` (the access-log `confidence` scale, 0..1800) is compared with `1.8 x match_score`.

The emulator intentionally simplifies some hardware behavior. Wherever it diverges from the
[official documentation](https://www.controlid.com.br/docs/access-api-pt/), the difference
is called out here so you can distinguish emulated behavior from the reference:

- **No real biometric matching.** The emulator performs no face detection, real template
  extraction, or 1:N identification of a person at the door. "Authorized" vs. "denied" is a
  **developer-selected outcome** in the control panel, not the result of a biometric
  comparison. The face template operations are mocked (see below).
- **Facial photos are not analyzed.** A user's facial photo is stored, previewed in the panel,
  and served via `user_get_image.fcgi`. Registering one derives a mock face template from it
  (see "Face templates and photo validation"); no real face detection happens.
- **Access outcomes are not sensed.** Credentials are presented through the control panel, not
  read from a person at a door; the outcome is decided by the engine, by the online server, or
  forced with the **Simulate** controls.
- **Admin entities are emulated data structures.** Users, Groups, Time Zones, Access Rules,
  and Portals are persisted data structures intended for **building and integration-testing
  client software**, not a faithful reproduction of the device's internal access-decision
  engine. Access rules are evaluated when a credential is presented (see "Access decision
  engine" below).
- **Control-iD concept mapping.** Where an admin concept corresponds to a Control-iD object
  concept in the [official API](https://www.controlid.com.br/docs/access-api-pt/), the names
  align so you can relate the emulated entity to the reference: Users ↔ `users`, Groups ↔
  `groups`, Portals ↔ `portals`, Access Rules ↔ `access_rules`, and Time Zones ↔
  `time_zones`.
- **Synthetic `device_id`.** The device identifier used in payloads is a synthetic value
  (configurable via `EMULATOR_DEVICE_ID`) rather than a hardware serial. Without `EMULATOR_DEVICE_ID`, persistent mode generates it once and reuses it on every restart.
  Both the `device_id` and the serial are also editable at runtime (panel tab **Identidade**,
  `/api/device/identity`). This is an emulator-only control: a physical reader does not allow
  changing its serial or device id. A field fixed by `EMULATOR_DEVICE_ID` / `EMULATOR_DEVICE_SERIAL`
  stays read-only. See [CONFIGURATION.md](CONFIGURATION.md#reader-identity-editable-at-runtime).
- **Push polling after a command.** The emulator polls again right after a command ran; set
  `EMULATOR_PUSH_STRICT_PERIOD=1` to always wait `push_request_period`. Which one a physical
  reader does is not documented.
- **Simplified `identifier_id`.** The identifier field on access events is simplified and
  does not reflect a real biometric identifier registry.
- **Synthetic biometry data.** Face-image and biometry responses return synthetic /
  placeholder data, not captured biometric samples.
- **Single logical device.** One running container represents a single device
  (`device_id`); it is not a multi-device fleet simulator.
- **Object values on the wire.** `load_objects.fcgi` returns the fields the documentation types
  as int / int64 / bool as JSON numbers (`"id": 1`), like the device; text fields, `''`, `null`
  and integers beyond 2^53 (`cards.value` up to 2^64-1, which must not lose precision) stay
  strings. The documented `dao` Monitor notification keeps stringified values, as in its
  examples. Request values may be numbers or strings.
- **`user_hash_password.fcgi` algorithm.** The documentation specifies the contract (hash
  plus the random salt used, different on every call) but not the algorithm; the emulator
  uses SHA-256 of `password + salt` (64 hex characters) with a 32-character random salt.
  Hashes are not interchangeable with those produced by a physical device.
- **Passwords set in the control panel.** The WebGUI stores the PIN in `users.password`
  as typed (with an empty `salt`); only objects written through the `.fcgi` API are
  expected to carry the hash + salt pair produced by `user_hash_password.fcgi`.
- **Device-managed fields are plain data.** Fields the docs say the equipment manages
  (`users.panic_password`/`panic_salt`, `cards.secret`, `devices.public_key`,
  `network_interlocking_rules.session_hash`, `scheduled_unlocks.timestamp`) are stored and
  returned verbatim but never computed. Only `users.image_timestamp` (set/cleared with the
  image) and `users.last_access` (set on a granted simulated access) are maintained.
- **Required fields are not enforced.** The docs mark most fields "(obrigatório)"; the
  emulator enforces them only where the column is `NOT NULL` in its schema (and the
  documented uniqueness: `cards`/`qrcodes`/`pins` `value`, `pins.user_id`).
  Relationships between objects (`portals.area_*_id`, `cards.user_id`, ...) are not checked
  for existence, except for the tables shared with the control panel (`user_groups`,
  `portal_access_rules`, `group_access_rules`, `access_rule_time_zones`).
- **`wiegand_modes` contents.** The docs define the columns of this read-only lookup but
  not its rows; the emulator seeds the standard Wiegand formats (26, 34, 35, 37 H10302,
  37 H10304, 48, 56, 64, 32, 40, 42, 66, custom). The layouts of the less common formats
  are approximations. Writes to it are rejected with `400`.
- **`actions` / `timed_alarms` renamed columns.** Following the Portuguese docs,
  `actions` is keyed by `id` (the earlier English-mirror reading used `group_id`) and
  `timed_alarms` uses `time` (not `start`). Persisted databases are migrated in place.
- **`create_or_modify_objects.fcgi` upserts on the primary key.** `id` for most objects;
  for objects without an `id` (join tables, `alarm_zones.zone`, `user_roles.user_id`) the
  documented key columns. The response counts every processed record as one change,
  including records that existed and were left as-is. The whole call is atomic.
- **`load_objects.fcgi` limits.** `where` (nested or array form), `order` and `group` accept a
  field of another object, and `join` (`LEFT` / `INNER`) is honoured, when the loaded object carries
  the `<singular>_id` field that links the two (see the `fields` note further down). Without
  that link they answer `400`. A row without a match fails any constraint on the other object, and
  sorts first under an ascending `order` on it. Such requests are filtered, ordered, grouped and paged
  in memory (`limit` / `offset` count the rows left after the filter). In the array form of `where`,
  `connector` strings are ignored and all constraints are ANDed. `limit`/`offset` and the `IN` list
  cap (999) follow the docs.
- **Legacy databases and uniqueness.** When a persisted database from an older release
  already holds duplicate `cards`/`qrcodes` values or duplicate `pins`
  values/`user_id`s, the documented unique index cannot be created; the emulator boots
  anyway, silently skips that index and keeps the duplicates (new databases are enforced).
- **`users.image_path` is not on the wire.** The stored image path is internal; it is no
  longer returned by `load_objects.fcgi` nor accepted in `create`/`modify` (it was never a
  documented `users` field).
- **Custom object schema.** Custom objects are real SQLite tables named after the
  `object` (an identifier; names clashing with built-in objects or internal tables are
  rejected) with an implicit `id INTEGER PRIMARY KEY AUTOINCREMENT`. `foreign_key`
  references are recorded and reported by `object_metadata.fcgi` (as `foreign key` and
  `joins`) but not enforced by the database. `BLOB` values are exchanged as base64
  strings, `BIGINT` is a 64-bit SQLite integer (exact up to 2^53 in JSON). Built-in objects
  report `joins: {}` in `object_metadata.fcgi`, and their field types are the documented
  ones. `object_remove` ignores unknown ids; `object_remove_fields` returns only the ids it
  removed.
- **Configuration catalog defaults.** Each catalog parameter is marked `doc` (default taken
  from the documentation) or `mock` (the docs state none; a plausible value is used).
  `monitor.path` defaults to the documented `api/notifications` (so hostname + port alone enable the
  Monitor; an explicitly empty path still disables it) and
  `monitor.request_timeout` keeps its legacy string form. Integer values are accepted as
  numbers or numeric strings and stored normalized (the `monitor` module stays strict).
  Cross-parameter constraints (e.g. the `rfid` 40-bit rule, a single HID format) are not
  enforced; the relay / door-sensor / interlock parameters are expanded for N = 1–4
  regardless of model; `light_threshold_led_activation` accepts 0–100 (the docs describe
  0–3 but their own example sends `"40"`); `relayN_timeout` is only checked to be >= 0 (the
  docs give an example, not a range); `show_logo` is 0–8 (documented); parameters the docs
  list for HID / "Max" are treated as iDFace Max-only. The `osdp` module and the
  non-`catra_*` keys of `sec_box` are in the catalog for both models (the docs attribute
  them to iDFace); only the `catra_*` keys, `card_readerN`, `uhf`, `gpio` and the
  other catra/fingerprint parameters are skipped. `osdp.pd_address`, `osdp.baud_rate`,
  `osdp.auto_keypad_timeout`, `sec_box.wiegand_out_size` and `sec_box.v2_check_timeout`
  have no documented default (mock).
  `general.oem_approved_fw` is read-only through `set_configuration` and changes only via
  `set_oem_approved_fw.fcgi`. `set_configuration` writes an audit entry listing key names
  only, never values.
- **NTP.** `set_ntp_server` requires `server1`; `get_ntp_server_status` is a mock
  (`true` whenever `server1` is set) — no time is ever fetched from an NTP server.
- **`system_information.fcgi` values.** Memory sizes, license counts, MAC (derived from the
  device id), IP / netmask / gateway / DNS, hostname, 802.1x block, `secbox_version` and
  `iDCloud_code` are fixed mock values. `daylight_savings_time_active` is derived from the
  `general.daylight_savings_time_*` configuration and the device clock. The docs give no example
  response for this endpoint, so the field set is inferred; the model and the firmware line come from
  `EMULATOR_DEVICE_MODEL` / `EMULATOR_FIRMWARE_VERSION`, and the serial prefix is derived from them
  (`EMULATOR_DEVICE_SERIAL` overrides only the serial string, not the model or the line).
- **Event codes.** The docs list the access event types in an ordered list, so the numbering is
  implicit by position (3 not identified, 6 denied, 7 granted, 10 opened by the API with no reason,
  11 REX, 12 web, ...) and only 16-18 (iDAccess only) are numbered in the text; the mapping from the
  `reason` of a remote opening to an event is not documented. The emulator uses 0/none = 10,
  1 = 7, 2 = 11 and 3 = 12, and accepts 1-15 in `remote_user_authorization`; a client should not
  rely on a mapping the docs do not state.
- **Temperature.** The docs mention a temperature only as the `cpuTemperature` OID (`.6`, unit
  T*1000 °C) of the SNMP support page, and the emulator has no SNMP agent (SNMP is settings only).
  There is no body or access-event temperature in the docs, so the emulator exposes no temperature
  field, configuration key or event.
- **Reboot.** Only ends sessions, restarts the uptime counter and writes a `boot` audit
  entry; nothing is dispatched to the monitor. `reboot_recovery.fcgi` is a plain reboot
  (there is no real update mode).
- **Factory reset.** Wipes every object table, custom tables, photos, access and audit logs;
  unless `keep_all_config`, it restores configuration defaults, NTP, recovery / master
  passwords and the web credentials to `admin`/`admin` (not the `EMULATOR_LOGIN` /
  `EMULATOR_PASSWORD` values) and resets the clock offset. The OEM code is preserved, as
  documented. Photos are deleted after the database wipe, so a failure leaves orphan files,
  never users pointing at missing images. `keep_network_info` / `keep_osdp_info` are accepted and ignored (the emulator
  has no network or OSDP state).
- **`set_system_time.fcgi`.** The wall-clock fields are read as UTC and applied as an offset
  to the (injectable) host clock; the offset survives restarts in persistent mode. The
  simulated access logs and `last_access` use this device clock.
- **Secrets in the interception log.** Bodies of `login`, `change_login`,
  `master_password`, `recovery_password`, `set_oem_code`, `set_oem_approved_fw`,
  `request_redirect` and `user_hash_password`, and secret-like keys (`password`, `secret`,
  `license`, `oem_code`, ...) in the `onvif`, `pjsip`, `push_server`, `monitor` and
  `online_client` modules of `set_configuration`, are stored as `[REDACTED]`. Everything else
  is recorded as received. `change_login` also ends every other session.
- **`delete_admins.fcgi`.** Removes the `user_roles` rows with the administrator role; the
  web login used by `login.fcgi` is not affected.
- **Recovery / master passwords.** The recovery password must be 6 digits and not
  `001818`; it is stored only as a salted hash. The master password starts as a generated
  default and its hash/salt use the emulator's SHA-256 scheme (not interchangeable with a
  device's).
- **OEM license.** The real license is derived by Control iD from the serial number and
  code; the emulator accepts any 10-character alphanumeric license. The downgrade list is
  synthetic (two earlier releases of the current major).
- **`request_redirect.fcgi`.** Logs in on the target through `/login.fcgi` and relays the
  call over plain HTTP. The target must be a bare IP or `host[:port]`; loopback,
  link-local, unspecified and multicast addresses, this host's own interface addresses
  and host names resolving to them are refused (400), HTTP redirects are never followed,
  and the relayed response is capped at 10 MB. Host names are connected to through the
  address they were validated as. For `device_id` the `devices` table holds no credentials, so
  `admin`/`admin` is used. The emulator's own address is the mock `192.168.0.129`.
  Unreachable targets or refused logins return `502`.
- **Exports.** Layouts the docs do not detail are approximations: CSV is RFC 4180 with `\n`
  line ends; `export_objects.fcgi` writes the custom-tables metadata block, then for each
  table a line with its name, the header, the rows and an empty line; AFD files (Portaria
  595 by default, 671 with `mode=671`) are simplified (header, granted-access punches
  with NSR = access-log id, trailer; employer fields zeroed unless `EMULATOR_AFD_EMPLOYER_ID` / `_CEI` / `_NAME` are set; the docs list no employer data for the AFD, so this is an opt-in extension) with CRLF line ends;
  `export_audit_logs.fcgi` writes `YYYY-MM-DD HH:MM:SS [category] message` lines in
  English, and treats omitted category flags as "all"; there is no push-delivery variant of the
  exports: the official documentation (checked 2026-12-14: report export, import/export data and Push
  pages) describes none, so the exports are only returned in the HTTP response. `report_generate.fcgi`
  reads columns, `where`, `order`, `group` and `join` of another object through the same
  `<singular>_id` link as `load_objects` (a column of an object no field links answers `400`; a row
  with no match renders an empty column), and `format.format` supports the six documented tokens
  `%Y %m %d %H %M %S` on epoch seconds (UTC).
- **Mocked hardware (Phase 2).** The device state behind `execute_actions`, `doors_state`,
  `gpio_state`, `io_state`, `buzzer_buzz`, `message_to_screen`, `alarm_status` and the HID
  endpoints lives in memory (`DeviceHardware`) and starts clean at every process start.
  `reboot` / `reboot_recovery` close the doors and drop their timers (without a `door`
  notification); `reset_to_factory_default` returns all of it (including the HID reader and
  the injected inputs) to its power-on state. The `/api/hardware/*` control endpoints
  inject what sensors would report (door sensor, tamper, cards, alarm triggers), and
  `GET /api/hardware/state` shows what the device was asked to do (last screen message and
  buzzer calls); the Debug Console has a "Hardware simulado" panel over them.
  - **`execute_actions`.** Only `door` (`door=N`, the relay must be enabled) and `sec_box`
    (`id=<uid>` of an enabled `sec_boxs` row; `reason` 0-3 optional) are
    accepted; `catra` and `open_collector` (turnstile-only) and unknown actions return `400`
    with an `error-description`, validated before any action runs. Each opened door writes an
    access log whose event follows the documented `reason`: 0 / none = 10, 1 = 7, 2 = 11,
    3 = 12 (the docs name the reasons and the event list but not the mapping; this is the
    emulator's reading). Relays close after `relayN_timeout` (default 3000 ms) on the device
    clock; opening again extends it; `relayN_auto_close` closes it when the injected door
    sensor opens. The response is empty unless network interlocking rules are enabled, in
    which case every `sec_box` action answers `allowed` (there is no remote-door state).
  - **Default SecBox.** `sec_box` actions on id `65793` (the fixed hardware id, what integrations send
    to open the door) work on a fresh emulator without creating the `sec_boxs` row (3000 ms
    open time). A stored row with that id, even a disabled one, takes over. The docs do not say
    whether the physical device ships the row, so `load_objects sec_boxs` still starts empty.
  - **SecBox ids above 2^53-1.** The official examples show ids such as `122641794705017745`.
    `sec_boxs.id` is stored as text (older databases are migrated in place), `execute_actions`
    reads `id=<digits>` up to the int64 range, and `doors_state`, `io_state` and the `secbox`
    Monitor notification write the id as an exact JSON number. A client that parses JSON numbers
    as doubles still rounds it on its side. A `sec_boxs` created without `id` gets the next
    number after the highest one.
  - **`doors_state`.** Lists enabled relays as `doors` and enabled `sec_boxs` rows as
    `sec_boxes`; `open` follows the door sensor when `door_sensorN_enabled`, else the relay.
    With neither, it fails with the documented `{"error":"Fail to retrieve doors states","code":1}`
    (HTTP 500).
  - **`door` notification.** `POST <monitor>/door` is sent when a monitor target is configured
    and the reported door state changes (open, and the auto-close), not awaited by the
    request; nothing is logged without a target. `access_event_id` is included only with
    `monitor.inform_access_event_id=1` for a door change tied to an access event; the iDAccess
    `event` object is never included. The iDFace relay (SecBox) sends the documented `secbox`
    notification on open and close (`event.type` 1 OPEN / 2 CLOSE; `access_event_id` with
    `inform_access_event_id=1`); `door` covers the numbered doors.
  - **GPIO / IO.** The pin map is a mock: 0 tamper, 1 SIP button (iDFace) or expansion input 1
    (Max; 2-3 for the other expansions, enabled by `gpio_extN_mode`), 4-7 relays 1-4, 8
    speaker. `pin` names, `pullup`, `activation_mode` (1) and `debounce_ms` (50) are fixed;
    tamper idles at 1. `io_state` is served on both models although the docs list V7 only.
    SecBox `serial` and `version` are synthetic. `led_rgb_refresh` only counts the call.
  - **Buzzer / screen / remote authorization.** `buzzer_buzz` requires all three parameters
    (`timeout` <= 3000) and drives the speaker GPIO for that long. `message_to_screen` keeps
    the message until `timeout` elapses (0 = until replaced or cleared). There is no
    identification flow, so `remote_user_authorization` has no pending identification to
    complete: it logs the access with the given `event` (1-15; 16-18 are iDAccess-only and
    rejected), shows `user_name` for a mock 3 s, runs the actions without a second log and
    sends the `dao` notification (when a monitor is configured). The custom event messages
    (`identifier.custom_*_message` / `enable_custom_*_message`) are plain configuration; the
    emulator has no identification flow that displays them.
  - **Alarm.** `alarm_status` without `stop` reads the status (the docs give `stop` a default
    of `true` but show a parameterless call as a status query); `stop: true` silences it and
    returns `{}`. Causes 1-5 need an enabled `alarm_zones` row, 6-12 the matching `alarm.*`
    flag (the `panic_*` keys were added to the catalog with mock default 0); a raised alarm
    stays until stopped. Automatic triggers: tamper input (9), door sensor opening with the
    relay closed (7, `forced_access_enabled`), door left open `door_sensor_delay` ms after
    the relay closes (6; the docs say ms, default 5). `forced_access_debounce`,
    `door_sensor_alarm_timeout_after_closure`, `panic_finger_delay` and `timed_alarms` have no
    effect. Transitions write `alarm_logs` (`event` 1 activated, 2 deactivated).
  - **RFID / HID.** `device_rfid_module` defaults to `mifare` (iDFace) / `HID` (iDFace Max)
    and can be changed through `/api/hardware/rfid-module`. The HID endpoints are served on
    both models (docs: V7 only) and are not gated by the module type. Key material is kept
    in memory only and never returned; the default KEK slot is `03F000`, and an injection through a KEK
    slot that is empty fails with "Key injection failed". Reader errors return `400` with an
    `error-description`. `hid_reset_config` reports `running` on the call that starts it and
    `done` on the next one; a raw `.orco` body also starts it; a reset wipes keys and OIDs.
    Reading an OID that was never written fails with "OID not found" (a real reader knows
    its factory OIDs). `get_hid_last_card` / `get_wiegand_card_read` return empty values until
    a card is injected.
  - **Diagnostics never touch the network.** `ping_test`, `nslookup_test` and
    `connection_test` return fixed, plausible output (every host resolves to `203.0.113.10`,
    four replies, 0% loss) and perform no ping, DNS query or socket connection: the host
    name is caller-chosen, so a real probe would be an SSRF vector. `connection_test`
    reports `true` unless changed through `/api/hardware/connection`. `get_ac_log` is the
    audit log as text; the WPA logs are fixed text; `get_openvpn_log` always returns the
    documented "no log file" error (400), since no VPN client runs. `check_port_availability`
    checks WEB (80, 443), RTSP (`onvif.rtsp_port`), SIP (`pjsip.server_port`), SIP Outbound
    (`pjsip.server_outbound_port` + range) and ONVIF (`onvif.onvif_port`, 8080), in that order.

  - **Face templates and photo validation (mock).** A face template is 1024 bytes derived
    from the SHA-256 hash chain of the image bytes: the same image always gives the same
    template, different images give unrelated ones. `match_score` is
    `1000 * (1 - 2 * differing-bit-share)` against the documented threshold of 700;
    `match_similarity` (score x 5) is only reported on iDFace Max. Photos are validated by
    their JPEG / PNG header only: under 2 MB, at least 160x160 and at most 1920x1080 pixels;
    the 32-bit pixel depth and `keep_user_image=0` are not applied. The quality scores are
    derived from the image and always good; a failure of the other codes (2, 4-9, 11, 12) is
    injected through `/api/face/force-error`. The docs cap `center_pose_quality` at 400 while
    some success examples show higher values; the mock stays within 400. Templates live in
    the `face_templates` table, are removed with the user or the photo and are wiped by a
    factory reset. `user_get_image_list` / `user_list_images` consider a user to have a photo
    when `image_timestamp > 0`. `user_set_image` keeps accepting the multipart upload of the
    admin panel next to the documented octet-stream form.
  - **Fingerprints.** The devices have no fingerprint reader: `remote_enroll` with
    `type: biometry` is a `400`. The `template_*` calls are mocked (512-byte templates,
    quality 60-99, `template_match` picks the capture most like the others, `template_merge`
    hashes them together); `is_valid_biometry` means valid Base64 of at least 16 bytes;
    `template_sync_init` / `template_sync_end` only flip an in-memory flag.
  - **Remote enrollment.** The capture cannot come from a person, so a pending enrollment
    waits for `/api/enrollment/complete`, `cancel_remote_enroll` or a mock 30 s timeout (below nginx's default 60 s, so a held `sync` request answers instead of a 504).
    `auto` (face only) completes the capture by itself after `countdown` seconds (default 5) with the
    mocked camera photo; `extract_template` is accepted and ignored; starting one while
    another runs is a `400`; with `sync: false` the call answers `{}`. Failures use the
    documented names (`FACE_EXISTS`, `CARD_EXISTS`, `PIN_EXISTS`, `USER_NONEXISTENT`,
    `CANCELLED`, `TIMEOUT`, `TEMPLATE_LIMIT_REACHED`). `pin` and `password` values are
    redacted from the interception log (requests, `/api/enrollment/complete` and the
    notifications).
  - **Camera.** Calibration is a mock of 5 s on the device clock (then `calibrated: true`,
    `discrepancy_offset: 0.0123`); the state is in memory and a reboot only closes the screen.
    The default snapshot is a 1x1 JPEG, `access_photo` is always a JPEG, and the screenshots
    are generated PNGs unless a snapshot was injected for the camera frame.
  - **Monitor.** `dao` batches the changes of one write and carries a numeric `time` at the envelope
    level (next to `device_id`). For `access_logs` it carries the 10 fields the documentation shows
    plus `qrcode_value`, `pin_value`, `confidence`, `mask` and `component_id` (all strings, the
    shape real integrations validate). The mode names (`DEFAULT` = 0, `CONTINGENCY` = 1) are mock.
    `access_event_id` creates an `access_events` row on demand. `monitor.request_timeout` is
    now honored (it was a fixed 10 s). `sip_call` and `usb_drive` have no hardware trigger
    and are fired from the control panel; no UHF or turnstile notification exists on these devices.

- **Online mode (Phase 5).**
  - `/api/online/identify` in Pro mode takes the identified `user_id` from the caller;
    `/api/simulate/identify` looks the credential up first.
  - `identifier_id` defaults to `win0` for every credential (override with `identifier`);
    `component_id` is `1`; the face template is the same hash-derived mock as elsewhere.
  - No `new_biometric_image` / `new_biometric_template` (no fingerprint reader) or `new_uhf_tag`,
    and the server's `session_is_valid.fcgi` is never called. `face_create.fcgi` is sent after an
    asynchronous `remote_enroll` of a face when `enroller.return_face_template` is 0 (otherwise
    `face_template_create.fcgi`); `new_rex_log.fcgi` is fired from `/api/online/rex-log`.
  - A server answer with `event` 4 (identification pending, sample-server extension `next_event`)
    is reported as applied with its `next_event`; nothing is logged or opened until the next credential.
  - Dynamic QR Code (TOTP): with `face_id.totp_enabled=1` a QR whose 64 bits are a 24-bit one-time
    code over a 40-bit `cards.value` is accepted for a card with a `secret` (`totp_window_size`,
    `totp_window_num`, `totp_tz_offset`). The docs give neither the secret encoding nor the code
    truncation: the emulator uses the secret's UTF-8 bytes, HMAC-SHA1 and the low 24 bits of the
    RFC 4226 truncation; `totp_single_use` is accepted but not enforced.
  - `duress` in the result is not acted on, and a fetched `user_image` is not stored.
  - In contingency nothing is sent; `/api/simulate/identify` then decides locally
    (`/api/online/identify` only reports the mode). `server_default_response_time` is ignored. The heartbeat follows
    `online_client.alive_interval` (the docs' prose says "every minute").
  - `POST /new_user_identified.fcgi` on the emulator itself (the old echo reply) is kept for
    compatibility with earlier versions; it is not part of the device API.
- **Push mode (Phase 5).**
  - `push_remote_address` also accepts a URL with scheme and path, as in the iDCloud example.
  - Commands run with a session of their own. Only `.fcgi` endpoints can be called.
  - Idle polls are not written to the interception log, an unreachable server only once.
  - `change_idcloud_code.fcgi` generates a random 8-digit code; nothing connects to iDCloud.

- **Object API validation and consistency.** The docs list valid values but no error texts, so
  every error carries a descriptive `error-description` (always a 400, never a 500).
  - Values are checked: integer / boolean / int64 fields reject non-integers and non-numeric
    strings (`"abc"`, `1.5`), `cards.value` is an unsigned int64 (0 to 2^64-1), enum and flag
    fields accept only the documented values (`access_rules.type` 0-1, `groups.identification_mode`
    0-2, time span day / holiday flags 0-1) and a time span must not end before it starts.
  - Integer literals beyond 2^53 in a JSON request body are read exactly (as strings), so
    `cards.value` round-trips unchanged; they are returned as strings, like every object field.
  - `create_objects` is all or nothing (like `create_or_modify_objects`) and requires the same
    fields in every record. The docs do not define either; a reference-device capture could differ.
  - `where` with `null` matches NULL rows (`IS NULL` / `IS NOT NULL` with `=` / `!=`); a list of
    values (`{"id":[1,2]}`) reads as `IN`. An unset `users.password` reads as `""`.
  - Cascade: deleting a user also deletes its `user_groups` and `user_access_rules`; a `groups`,
    `time_zones` or `portals` row that is still referenced is refused. Constraint errors name the
    failed constraint (`UNIQUE constraint failed: cards.value`).
  - `load_objects` `fields` accepts `{"object","field"}` entries of another object when the loaded
    object carries its `<singular>_id` field (`time_spans` + `time_zones`). Each row of the loaded
    object gets the joined columns under flat `"object.field"` keys (`time_zones.name`), `null` when
    nothing matches under `LEFT`; `INNER` drops such rows. The docs do not show the response shape;
    this follows what star-condomine reads from physical readers. Constraints, `order` and
    `group` on the other object work through the same link (see "`load_objects.fcgi` limits").
  - `user_set_image_list` accepts a body for images of up to 2 MB once base64-encoded (about
    2.8 MB of JSON); larger bodies answer `413`.
- **Monitor and Push gaps.**
  - Standalone mode sends `device_is_alive` every `monitor.alive_interval` ms (default 30000, applied
    at once when changed) while a Monitor target is set and `general.online` is off.
  - Sessions use the host clock: `set_system_time` does not expire them. The docs say nothing about sessions
    when the time changes, so `EMULATOR_SESSIONS_FOLLOW_DEVICE_CLOCK=1` opts into expiry on the device clock.
  - `set_configuration` always answers `{}` (the docs say an object with the modified parameters
    without showing one). With `monitor.infer=1` the Monitor hostname follows the address of the last
    (non-loopback) caller of a `.fcgi` endpoint. The `/template`, `/fingerprint`, `/tag` and `/catra_event`
    notifications are never emitted. The Monitor sends `http://` unless `monitor.hostname`
    starts with `https://` (the docs only show `http://` examples and describe no TLS setting; this is
    an opt-in extension). `EMULATOR_TLS_INSECURE=1` accepts a self-signed receiver.
  - A single Push command reports `response` as a JSON string, like the `transactions` branch and
    the docs' field table (the docs' example shows an object, but consumers parse the string).
  - Errors for an unknown endpoint never echo the query string, so the session token is not leaked
    (also not into the Push `error` field).

- **Access decision engine (Phase 6).**
  - No portal is created for you: a rule opens a door only when linked to a portal (the real
    device ships with one). An area rule applies to portals leading into that area
    (`area_to_id`).
  - A granted access runs the portal's `door` / `sec_box` actions, or else opens the relay with
    the portal's number. Other action scripts are ignored.
  - Cards have no documented panic marker: pass `panic: true` for a panic card, `duress: true`
    for a panic finger.
  - `antipassback_mode` other than `timed` (turnstile modes) is ignored.
  - `face_id.mask_detection_enabled=1` denies a face without mask (assumed meaning of `1`).
  - Two-person authentication waits 10 s for the second person (event 5 afterwards); the docs
    give no timeout.
  - A holiday that belongs to no `hol*` group is ignored; repeating holidays match month and day.
  - `multi_factor_authentication`, visitor credential deletion and `log_type` selection are not
    emulated. The face match is the hash-derived mock; confidence is `match_score × 1.8`.
