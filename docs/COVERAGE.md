# Coverage and implementation status

What the emulator covers and what is already implemented. For how to use it in tests and CI see
[CI-USAGE.md](CI-USAGE.md); for the places where it differs from the real device see
[DIVERGENCES.md](DIVERGENCES.md). Back to the [README](../README.md).

## Scope and devices

The emulator covers the Control iD **facial readers** only. What the device *decides* (granting
or denying access, real face matching, relay hardware) is mocked. The HTTP contract (paths,
fields, responses and the Monitor / Push / Online payloads sent to your server) is reproduced.
Other products (turnstiles, UHF, OSDP, fingerprint readers, iDBlock, iDFlex, iDAccess) are out
of scope for good, see [ADR 0003](adr/0003-facial-readers-only-scope.md).

| Reader | Firmware lines | Face capacity (licence) |
| --- | --- | --- |
| iDFace | V6, V8 | Lite 3k; Pro 10k, 15k, 30k |
| iDFace Max | V7, V8 | Lite 10k; Pro 20k (V7 only), 50k, 100k |

The model comes from `EMULATOR_DEVICE_MODEL` and the line from the major number of
`EMULATOR_FIRMWARE_VERSION` (6, 7 or 8). The line gates endpoints and fields (for example camera
calibration is V6 only and Wi-Fi is V8 only). See the configuration table in [CONFIGURATION.md](CONFIGURATION.md).

## Status at a glance

| Area | Status | Notes |
| --- | --- | --- |
| Session and login (`login`, `logout`, `session_is_valid`, `change_login`) | Implemented | Token TTL 3600 s |
| Configuration (`get/set_configuration`) | Implemented | Per-model and per-line parameter catalog, type and range checked |
| Object CRUD (44 object types) | Implemented | No route gaps left, see [route-gaps.md](route-gaps.md) |
| Custom objects (`object_add`, fields, metadata) | Implemented | |
| Face photos and templates | Implemented, matching mocked | Templates are deterministic hashes; quality errors can be forced from the panel |
| Remote enrolment (face, card, PIN, password) | Implemented | Capture injected through `/api/enrollment/complete` |
| Access decision (users, groups, rules, portals, time zones, holidays) | Implemented | The decision engine is real; the hardware is mocked |
| Monitor mode (device to server) | Implemented | `dao`, `door`, `secbox`, `access_photo`, `operation_mode`, `usb_drive`, `sip_call`, enrolment notifications, heartbeat |
| Push mode (`GET /push`, `POST /result`, `transactions`) | Implemented | Optional strict polling period |
| Online mode (Pro and Enterprise) | Implemented | `new_user_identified`, `new_face_template`, `face_create`, `new_rex_log`, dynamic QR (TOTP), contingency |
| Firmware line gating (V6, V7, V8) | Implemented | Serial prefixes, endpoints, fields, catalog keys |
| Face capacity tiers and licence upgrades | Implemented | Upgrades wipe data and reboot; the licence password is mocked |
| Mocked hardware (doors, SecBox, GPIO, alarm, HID, Wiegand, buzzer, screen) | Mocked | Controlled through `/api/hardware/*` |
| SIP intercom, spoken messages, kiosk icons, streaming logo and video | Mocked | Files kept in memory, a call only emits `sip_call` |
| Network, Wi-Fi (V8) and SNMP flag | Settings only | Saved and reported, never applied to the host |
| Exports and reports (CSV, AFD, audit log) | Implemented | Exports are only returned in the response; the docs describe no push delivery |
| Web panel | Implemented | See [Web panel](#web-panel) |
| Turnstile, UHF, OSDP, fingerprint hardware | Out of scope | Actions answer `400` |

The detailed object and action lists are in [route-gaps.md](route-gaps.md) and
[route-gaps-field-reference.md](route-gaps-field-reference.md); the architecture is in
[CURRENT_STATE.md](CURRENT_STATE.md).

## Endpoints

Every endpoint below matches the paths, methods, field names, and response shapes described
in the official
[Control-iD Access API documentation](https://www.controlid.com.br/docs/access-api-pt/),
which is the fidelity source for their behavior. Requests and responses use
`Content-Type: application/json` unless noted. Protected routes require a valid session
token (passed as `?session=<token>`); the token TTL is 3600 seconds.

| Path                        | Method     | Auth | Purpose                                                        |
| --------------------------- | ---------- | ---- | -------------------------------------------------------------- |
| `/login.fcgi`               | POST       | No   | Authenticate and receive a session token                       |
| `/session_is_valid.fcgi`    | POST       | No   | Check whether a session token is still valid                   |
| `/set_configuration.fcgi`   | POST       | Yes  | Write configuration modules (e.g. the `monitor` push target)   |
| `/get_configuration.fcgi`   | POST       | Yes  | Read configuration values (defaults filled for unset keys)     |
| `/create_objects.fcgi`      | POST       | Yes  | Create objects (e.g. `users`)                                  |
| `/load_objects.fcgi`        | POST       | Yes  | Query objects with filters (e.g. `access_logs`)                |
| `/modify_objects.fcgi`      | POST       | Yes  | Update objects matching a `where` clause                       |
| `/destroy_objects.fcgi`     | POST       | Yes  | Delete objects matching a `where` clause                       |
| `/create_or_modify_objects.fcgi` | POST  | Yes  | Upsert objects by primary key (`id` when the object has one)   |
| `/user_hash_password.fcgi`  | POST       | Yes  | Hash a plain-text password; returns `password` hash + `salt`   |
| `/object_metadata.fcgi`     | POST       | Yes  | Schema metadata of built-in and custom objects                 |
| `/object_add.fcgi`          | POST       | Yes  | Define a custom object (table) with its initial fields         |
| `/object_remove.fcgi`       | POST       | Yes  | Remove custom objects by id                                    |
| `/object_add_field.fcgi`    | POST       | Yes  | Add a field to a custom object                                 |
| `/object_update_field.fcgi` | POST       | Yes  | Update a custom object's field                                 |
| `/object_remove_fields.fcgi`| POST       | Yes  | Remove fields from custom objects by id                        |
| `/user_get_image.fcgi`      | GET / POST | Yes  | Retrieve a user's stored face image (image bytes)              |
| `/user_set_image.fcgi`      | POST       | Yes  | Register a user's face image: the documented octet-stream form (`user_id`, `timestamp`, `match`, `bypass_quality_score` in the query; answers scores / errors) or the legacy multipart upload |
| `/user_destroy_image.fcgi`  | POST       | Yes  | Remove stored face images (`user_id`, `user_ids` or `all`)     |
| `/user_set_image_list.fcgi`, `/user_get_image_list.fcgi`, `/user_list_images.fcgi`, `/user_test_image.fcgi` | POST / POST / GET / POST | Yes | Batch photo upload and download, list of users with a photo (`get_timestamp`), validate a photo without storing it |
| `/face_template_extract.fcgi`, `/face_template_extract_list.fcgi`, `/face_template_enroll.fcgi`, `/face_template_destroy.fcgi`, `/face_template_count_distinct.fcgi`, `/face_template_match.fcgi`, `/is_identifying.fcgi` | POST / GET | Yes | Face template operations over deterministic hash-derived mock templates |
| `/template_extract.fcgi`, `/template_match.fcgi`, `/template_merge.fcgi`, `/is_valid_biometry.fcgi`, `/template_sync_init.fcgi`, `/template_sync_end.fcgi` | POST | Yes | Fingerprint template operations (mocked; the device has no reader) |
| `/remote_enroll.fcgi`, `/cancel_remote_enroll.fcgi`, `/enroller_state.fcgi` | POST / POST / GET | Yes | Remote enrollment of a face, card, PIN or password; the capture is injected through `/api/enrollment/complete` |
| `/remote_camera_calibration.fcgi`, `/cancel_remote_camera_calibration.fcgi`, `/camera_calibration_status.fcgi`, `/get_last_snapshot.fcgi`, `/save_screenshot.fcgi` | POST / GET | Yes | Mocked camera: calibration over the device clock, last snapshot and screenshots |
| `/new_user_identified.fcgi` | POST       | No   | Online-identification callback returning the reply message     |
| `/logout.fcgi`, `/change_login.fcgi` | POST | Yes | End the session; change the web login/password (persisted in persistent mode) |
| `/get_ntp_server.fcgi`, `/set_ntp_server.fcgi`, `/get_ntp_server_status.fcgi` | GET / POST / GET | Yes | NTP servers and status |
| `/system_information.fcgi`  | POST       | Yes  | Uptime, time, memory, license, network, serial, firmware       |
| `/reboot.fcgi`, `/reboot` (GET, session-less, needs `general.url_reboot_enabled=1`), `/reboot_recovery.fcgi` | POST / GET | Yes / No | Reboot (ends every session, restarts uptime) |
| `/reset_to_factory_default.fcgi` | POST  | Yes  | Wipe data and restore defaults (`keep_all_config`, `keep_network_info`, `keep_osdp_info`) |
| `/set_system_time.fcgi`     | POST       | Yes  | Shift the device clock (used by access-log timestamps)         |
| `/delete_admins.fcgi`       | POST       | Yes  | Remove every administrator role                                |
| `/recovery_password.fcgi`, `/master_password.fcgi` | POST | Yes | Update-mode and master passwords                       |
| `/request_redirect.fcgi`    | POST       | Yes  | Forward a call to another device (`device_id` or `address`+`login`+`password`) |
| `/get_oem_code.fcgi`, `/set_oem_code.fcgi`, `/set_oem_approved_fw.fcgi`, `/get_oem_downgrade_approved_versions.fcgi` | GET / POST | Yes | OEM code and approved firmware |
| `/export_object.fcgi`, `/export_objects.fcgi`, `/export_custom_tables_metadata.fcgi` | POST / POST / GET | Yes | CSV exports of stored tables and custom-table schema |
| `/export_afd.fcgi`, `/export_audit_logs.fcgi`, `/report_generate.fcgi` | POST | Yes | AFD file, audit log text, configurable CSV report |
| `/execute_actions.fcgi`     | POST       | Yes  | Open the mocked door relay (`door`) or SecBox (`sec_box`); logs the access, emits the `door` notification |
| `/doors_state.fcgi`         | POST       | Yes  | Open / closed state of the doors (auto-closes after `relayN_timeout`) |
| `/gpio_state.fcgi`, `/io_state.fcgi` | POST | Yes | State of one GPIO / of every GPIO, relay and SecBox            |
| `/led_rgb_refresh.fcgi`     | POST       | Yes  | Signal the LED configuration reload (no-op, counted)           |
| `/buzzer_buzz.fcgi`, `/message_to_screen.fcgi` | POST | Yes | Record the buzzer call / the message on screen          |
| `/remote_user_authorization.fcgi` | POST | Yes  | Log an access with the given event, show the user name, run the actions |
| `/alarm_status.fcgi`        | POST       | Yes  | Read the alarm (`active`, `cause`) or silence it (`stop: true`) |
| `/device_rfid_module.fcgi`, `/get_hid_last_card.fcgi`, `/get_wiegand_card_read.fcgi` | GET | Yes | RFID module type, last HID card, last Wiegand read |
| `/hid_inject_default_kek.fcgi`, `/hid_inject_custom_kek.fcgi`, `/hid_inject_media_key.fcgi`, `/hid_get_key_info.fcgi`, `/hid_set_oid.fcgi`, `/hid_get_oid.fcgi`, `/hid_reset_config.fcgi` | POST | Yes | HID reader key hierarchy, OIDs and reset (in-memory mock) |
| `/connection_test.fcgi`, `/ping_test.fcgi`, `/nslookup_test.fcgi`, `/check_port_availability.fcgi` | GET / POST | Yes | Mock diagnostics (no real network I/O) and port-conflict check |
| `/get_ac_log.fcgi`, `/get_wpa_log.fcgi`, `/get_wpasupplicant_log.fcgi`, `/get_openvpn_log.fcgi` | GET | Yes | Plain-text device logs |

`get_configuration.fcgi` / `set_configuration.fcgi` are driven by a per-model parameter
catalog (`api/src/shared/config-catalog.ts`): known keys are type/range checked, unknown
keys and modules are rejected, writes are all-or-nothing. `session_is_valid.fcgi` accepts the
session in the query string as well as in the body.

Validation follows the reference API: an invalid body (bad JSON, missing required field, or
wrong field type) returns `400` with an `error-description`; an unknown path returns `404`;
a wrong HTTP method returns `405`; and a missing/expired/invalid session on a protected
route returns `401`.

### Control-panel API (`/api/...`)

These are the emulator's own control endpoints, consumed by the `/admin` panel — distinct
from the Control-iD compatibility surface above.

| Path                          | Method | Purpose                                                      |
| ----------------------------- | ------ | ------------------------------------------------------------ |
| `/api/identities`             | GET    | List selectable identities for the authorized-access picker  |
| `/api/objects`                | GET    | Every object type the object calls accept (built-in and custom) in tab order: Portuguese label, columns (`name`, `type`, `primaryKey`, `sensitive`, `blob`), `readOnly`, `custom` and `rowCount`; the rows go through `load/create/modify/destroy_objects.fcgi` |
| `/api/simulate/authorized`    | POST   | Simulate an authorized access for a selected identity        |
| `/api/simulate/denied`        | POST   | Simulate a denied access                                     |
| `/api/simulate/keep-alive`    | POST   | Force a device keep-alive event now (standalone mode also sends one every `alive_interval`) |
| `/api/interception`           | GET    | Read the interception log (newest-first; `?limit=<n>`)       |
| `/api/hardware/state`         | GET    | Snapshot of the mocked hardware: doors, GPIO, screen, buzzer, alarm, HID |
| `/api/hardware/door-sensor`   | POST   | `{ door, open }`: move a door sensor                         |
| `/api/hardware/gpio`          | POST   | `{ index, value }`: set an input GPIO (tamper switch, SIP button, expansion inputs) |
| `/api/hardware/hid-card`      | POST   | Inject the last HID card (`csn`, `pac`, `type`, `bits`, `custom`) |
| `/api/hardware/wiegand-card`  | POST   | Inject the last Wiegand read (`card_read_value`, `facility_code`, `card_number`, ...) |
| `/api/hardware/rfid-module`   | POST   | `{ module }`: `mifare`, `ASK` or `HID`                       |
| `/api/hardware/alarm`         | POST   | `{ cause, user_id? }`: raise an alarm as the matching sensor would |
| `/api/hardware/connection`    | POST   | `{ connection_result }`: what `connection_test.fcgi` reports |
| `/api/device/identity`        | GET / PUT | Read or change the reader's serial and `device_id` (`{ deviceId?, deviceSerial? }`, `null` serial restores the generated one); `400` on invalid values, `409` on a field fixed by `EMULATOR_DEVICE_ID` / `EMULATOR_DEVICE_SERIAL` |
| `/api/enrollment`, `/api/enrollment/complete` | GET / POST | Pending remote enrollment; inject the capture (`image_base64`, `value`, `num_bits`) or a failure (`error`) |
| `/api/camera`, `/api/camera/snapshot` | GET / GET, POST, DELETE | Camera state; read, inject (JSON `image_base64` or raw bytes) or clear the last snapshot |
| `/api/face/force-error`, `/api/face/identifying` | POST | `{ code }`: force a face analysis error (1-12, `null` clears); `{ active }`: what `is_identifying` reports |
| `/api/operation-mode`      | GET / POST | Read or change the operation mode (`DEFAULT`, `CONTINGENCY`); notifies the Monitor |
| `/api/sip-call`, `/api/usb-drive` | POST | Emit a `sip_call` / `usb_drive` Monitor notification |

## Web panel

The control panel is a React app served at `/admin` (port 80 in the `web` image, or by Vite in
development). It talks to the emulator only through the `.fcgi` surface above and mirrors the
Control-iD device's own admin UI. The theme is neutral and every screen carries a fixed
"NOT OFFICIAL" footer.

| Screen | Route | What it does |
| --- | --- | --- |
| Login | `/admin/login` | Authenticates via `login.fcgi` |
| Início | `/admin/dashboard` | Reader identity, face capacity, integration status, counts, recent activity |
| Usuários | `/admin/users` | Create, edit and delete users, upload or remove the face photo; paged (see below) |
| Grupos, Horários, Portais, Regras de Acesso | `/admin/groups`, `/time-zones`, `/portals`, `/access-rules` | CRUD of the access-control objects and their associations (access rules also show and edit `type` and `priority`) |
| Logs de Acesso | `/admin/access-logs` | Access log listing, filter by event and user; paged (see below) |
| Configurações | `/admin/settings` | Push, Monitor and Online targets, Monitor test, TOTP / REX log |
| Licença e capacidade | `/admin/capacity` | Face capacity tiers and licence upgrade |
| Rede e Wi-Fi | `/admin/network` | Network settings, IP conflict check, Wi-Fi (V8), SNMP |
| Interfonia SIP | `/admin/sip` | SIP status, call, account, ring tone, phone icon |
| Personalização | `/admin/customization` | Spoken messages, kiosk, streaming logo and video |
| Identidade | `/admin/device` | Serial and `device_id` (editable, with a restore of the generated serial), model and firmware (read-only) |
| Objetos | `/admin/objects` | Object browser: one tab per object type (`?tipo=<name>` opens one), jump search, `Dados` (filter on one column, server-side pagination, create, edit in the row, delete) and `Esquema` (columns, types, primary key, related association tables); read-only types hide the write actions; sensitive columns (`password`, `salt`, `panic_*`, `cards.secret`, ...) are shown as dots and never requested, blob columns as a size |
| Debug Console | `/admin/debug` | Simulate events, present credentials, simulated hardware (door sensors, GPIO, alarm, HID / Wiegand cards, RFID module, connection test), remote enrollment, camera and face analysis, Monitor event triggers (operation mode, SIP call, USB drive), interception log |

Every table (Usuários, Grupos, Horários, Portais, Regras de Acesso, Logs de Acesso and Objetos)
ends with the same footer: record count, page `X de Y`, `Anterior` / `Próxima` and a `Linhas por
página` selector (10, 20, 50 or 100; default 10). The size is one value for the whole panel, kept in
`sessionStorage` for the browser session. The list screens load their whole list and page it in the
browser; Objetos pages on the server with `limit` / `offset` and, while a column filter is applied,
shows the page without a total. The Dashboard "Atividade recente" list is a fixed summary and is not
paged.

An older REST surface under `/api/admin/*` is still served (below); the panel does not use it.

### Admin API (`/api/admin/...`)

A REST surface under `/api/admin`, distinct from the Control-iD `.fcgi` compatibility
surface and not currently consumed by the WebGUI. **Reads are open; every mutation
(create/update/delete and photo upload/delete) requires a valid session token** obtained from
`POST /login.fcgi` and passed as `?session=<token>` (the same session mechanism the `.fcgi`
routes use; token TTL is 3600 seconds). A missing/expired/invalid session on a mutation
returns `401` and persists no change.

| Method                | Path                             | Auth | Purpose                                             |
| --------------------- | -------------------------------- | ---- | --------------------------------------------------- |
| `GET`                 | `/api/admin/dashboard`           | No   | Aggregate counts + 10 most-recent access logs       |
| `GET`                 | `/api/admin/access-logs`         | No   | Filterable logs (`user_id`, `event`, `from`, `to`)  |
| `GET`                 | `/api/admin/users`               | No   | List users                                          |
| `POST`                | `/api/admin/users`               | Yes  | Create a user                                       |
| `GET`                 | `/api/admin/users/:id`           | No   | Read one user                                       |
| `PUT`                 | `/api/admin/users/:id`           | Yes  | Update a user                                       |
| `DELETE`              | `/api/admin/users/:id`           | Yes  | Delete a user (and its photo + memberships)         |
| `POST`                | `/api/admin/users/:id/photo`     | Yes  | Upload a JPEG/PNG facial photo (≤ 5 MB, multipart)  |
| `DELETE`              | `/api/admin/users/:id/photo`     | Yes  | Remove a user's stored photo                        |
| `GET` / `POST`        | `/api/admin/groups`              | No/Yes | List / create groups                              |
| `GET` / `PUT` / `DELETE` | `/api/admin/groups/:id`       | No/Yes | Read / update / delete a group                    |
| `GET` / `POST`        | `/api/admin/time-zones`          | No/Yes | List / create time zones                          |
| `GET` / `PUT` / `DELETE` | `/api/admin/time-zones/:id`   | No/Yes | Read / update / delete a time zone                |
| `GET` / `POST`        | `/api/admin/access-rules`        | No/Yes | List / create access rules                        |
| `GET` / `PUT` / `DELETE` | `/api/admin/access-rules/:id` | No/Yes | Read / update / delete an access rule             |
| `GET` / `POST`        | `/api/admin/portals`             | No/Yes | List / create portals                             |
| `GET` / `PUT` / `DELETE` | `/api/admin/portals/:id`      | No/Yes | Read / update / delete a portal                   |

Validation mirrors the rest of the API: invalid input returns `400` with an
`error-description`; an unknown id returns `404`; deleting a Group, Time Zone, or Portal that
is still referenced by an Access Rule returns `409`; a photo larger than 5 MB returns `413`.

### Photo persistence (`EMULATOR_DATA_DIR`)

Uploaded facial photos are stored on disk under a `photos/` subfolder of the emulator's data
directory; the device extras files (kiosk icons, streaming logo, custom video, spoken and SIP audio
messages, SIP phone icon) live next to it under `assets/` (see "Device extras (mocked)"). The data directory is resolved as follows:

- If `EMULATOR_DATA_DIR` is set, photos and assets are stored under that directory.
- Otherwise, in **persistent** mode the data directory is the directory that contains
  `EMULATOR_DB_PATH` — by default `/data`, which is the mounted volume — so stored photos
  and assets survive container restarts alongside the SQLite file (mount a volume at `/data`, as the
  provided `docker-compose.yml` does).
- Otherwise, in **ephemeral** mode photos are written to a discardable per-run temporary
  directory and are wiped when the container stops (matching ephemeral state semantics). The
  `assets/` folder is also emptied at every start in ephemeral mode, even when the directory is
  reused.

| Variable            | Purpose                                              | Default                                                    |
| ------------------- | ---------------------------------------------------- | ---------------------------------------------------------- |
| `EMULATOR_DATA_DIR` | Root directory under which `photos/` and `assets/` are created | persistent: `dirname(EMULATOR_DB_PATH)` (i.e. `/data`); ephemeral: a temp dir |

## Device extras (mocked)

The files are opaque (never decoded or played). They are kept in `<dataDir>/assets/`, one folder per feature
(`kiosk-icons/`, `streaming-logo/`, `custom-video/`, `access-audio/`, `sip-audio/`, `phone-icon/`), written
atomically and loaded back at startup, so in persistent mode they survive a restart; in ephemeral mode they are
discarded. Deleting an icon, logo, video or the phone icon removes its file, and a factory reset removes them all
(memory and disk). Half-finished chunked uploads stay in memory and are dropped on reboot. The custom-video
`enabled` flag and name are not persisted. The rest of this state is in memory.

- **SIP intercom** (`make_sip_call`, `make_sip_conference`, `finalize_sip_call`, `get_sip_status`, the
  `*_pjsip_audio_message` chunked upload and the `*_phone_icon` endpoints). Available on the iDFace Max and,
  on the iDFace, only with a Pro licence (otherwise `400`). A call only starts when `pjsip.enabled=1`; it emits the
  `sip_call` Monitor notification. `get_sip_status.status` is `-1` (disabled) or `200` (connected); the docs give
  no example, `in_call` follows the call.
- **Spoken access messages** (`set_audio_access_message`, `get_audio_access_message`, `has_audio_access_messages`).
- **Kiosk icons** (`get_kiosk_icons_list`, `get_kiosk_icon`, `set_kiosk_icon`, `delete_kiosk_icon`): iDFace Max or
  any V8; at most 4 files (`.png`, `.jpg`, `.jpeg`, `.svg`).
- **Streaming** (`get/set/remove_streaming_logo`, PNG only; `send_video`, `set_custom_video`, `remove_custom_video`
  on V7/V8; 2 MB per chunk, 5 MB audio, 20 MB video). The docs show no error bodies: errors are the usual
  `error-description` JSON (`400` invalid, `404` nothing set).
- **Network** (`set_system_network`, `check_ip_conflict`; `snmp_agent.snmp_enabled`). Values are saved and shown in
  `system_information.network`, never applied to the host. On V8 `set_system_network` answers `{"result": 5}` on success
  (`0` invalid IP, `1` netmask, `2` gateway, `3` port, `4` failure); earlier lines answer nothing and reject with `400`.
- **Wi-Fi** (V8 only, `404` elsewhere): `set_wifi_source`, `wifi_scan`, `set_wifi_settings`, `get_wifi_data`,
  `forget_wifi_connected_network`. The scan finds two mock networks, `Corporativa` (psk `senha123`) and the open
  `Visitantes`; `set_wifi_settings` answers `{"result": 0|1|2|4}`.

## Face capacity tiers (licences)

`system_information.fcgi` reports `biometrics.max_num_records` for the active tier and
`max_possible_num_records` for the best upgrade the model/firmware offers. iDFace starts on
**Lite (3,000 faces, no SIP)**; Pro tiers are 10k, 15k and 30k (15k/30k need the 10k licence).
iDFace Max starts on **Lite (10,000 faces, SIP included)**; Pro tiers are 20k (V7 only), 50k and
100k (V7/V8; the enrolment photo is not kept). Endpoints: `upgrade_{ten,fifteen,thirty,twenty,fifty,hundred}_thousand_face_templates.fcgi`
(`{"password": "..."}`, any non-empty password is accepted) and `set_pro_operation_mode_and_reboot.fcgi`
(`{"pro_operation_mode": "15k"}`, only licensed tiers). Every change wipes the data and reboots
(sessions end), as on the device. A new face past the limit is rejected (`user_set_image` error
code 1, `face_template_enroll` error); replacing an existing face never is.
