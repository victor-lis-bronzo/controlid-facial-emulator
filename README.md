# Control-iD Facial Emulator

> **Unofficial project, for testing only.** This emulator has no affiliation with, and is not
> endorsed by, Control iD. It reproduces the documented behaviour of the facial readers for
> development and testing and must not be used in production or as a substitute for the real
> device. "Control iD" and product names belong to their respective owners.

A plug-and-play, open-source emulator of the **Control-iD facial access control reader**.
It faithfully reproduces the device's HTTP (`.fcgi`) REST API, its configuration
persistence, and its proactive Push/webhook communication — packaged as two
lightweight Docker images: the API and the web control panel.

Point an existing Control-iD integration at the emulator instead of physical hardware:
drive simulated access events (authorized / denied / keep-alive) from the `/admin` panel,
watch the emulator dispatch webhooks to your server, and inspect every request and
response in a live interception log — no scarce hardware and no external HTTP client
required.

> **Fidelity sources.** Endpoint paths, methods, request field names, response shapes, and
> webhook payloads are grounded in the official
> [Control-iD Access API documentation](https://www.controlid.com.br/docs/access-api-pt/)
> and the official
> [Control-iD integration examples](https://github.com/controlid/integracao) repository
> (see its `Controle de Acesso` folder, including the NodeJS Push, Monitor, and
> Online-server samples). Those are the single sources of truth for behavior; see
> [Documented divergences](#documented-divergences) for where the emulator deliberately
> simplifies the hardware.

---

## Quick start (Docker)

The project ships **two images**, published to Docker Hub as `controlid-emulator`
(tags `api-<version>` / `api-latest` and `web-<version>` / `web-latest`):

- **`api`**: the Fastify API (`.fcgi` endpoints, Push/Monitor/Online clients), port 8080.
- **`web`**: the control panel (Nginx serving the React app and proxying to the API), port 80.

Start both with Docker Compose (persistent mode with a named `/data` volume):

```bash
docker compose up
```

Or run the published images yourself (ephemeral state):

```bash
docker network create emulator
docker run -d --rm --name api --network emulator -p 8080:8080 \
  -e EMULATOR_STATE_MODE=ephemeral \
  <your-dockerhub-username>/controlid-emulator:api-latest
docker run -d --rm --name web --network emulator -p 80:80 \
  -e API_HOST=http://api:8080 \
  <your-dockerhub-username>/controlid-emulator:web-latest
```

The API image works on its own if you only need the device endpoints (no control panel).

Once running:

- **API server** (`.fcgi` endpoints + control-panel API): <http://localhost:8080>
- **Web control panel**: <http://localhost/admin>

> Replace `<your-dockerhub-username>` with the Docker Hub namespace the images are
> published under (the [CD pipeline](#cicd) pushes to `${DOCKERHUB_USERNAME}/controlid-emulator`).

### Verify it's running

Log in with the default credentials — a `200` response carrying a `session` token confirms
the emulator is up:

```bash
curl -X POST localhost:8080/login.fcgi \
  -H 'content-type: application/json' \
  -d '{"login":"admin","password":"admin"}'
```

Expected response:

```json
{ "session": "apx7NM2CErTcvXpuvExuzaZ" }
```

You can also open <http://localhost/admin> in a browser to reach the control panel (the `web` image).

---

## Configuration

The emulator is configured entirely through environment variables. Every option has a
documented default, so the container runs with zero configuration.

| Variable             | Purpose                                        | Accepted values                     | Default                                          |
| -------------------- | ---------------------------------------------- | ----------------------------------- | ------------------------------------------------ |
| `EMULATOR_STATE_MODE`| Selects the state mode (see below)             | `persistent` \| `ephemeral`         | `ephemeral` (a warning is logged if unset/unknown) |
| `EMULATOR_DB_PATH`   | SQLite file path used in **persistent** mode   | any writable path on a mounted volume | `/data/emulator.sqlite`                          |
| `EMULATOR_PORT`      | TCP port the server listens on                 | `1`–`65535`                         | `8080`                                           |
| `EMULATOR_DEVICE_ID` | Synthetic `device_id` used in payloads         | integer                             | a generated synthetic id (kept across restarts in `persistent` mode, new on every start in `ephemeral`) |
| `EMULATOR_LOGIN`     | Admin username for `/login.fcgi`               | string, ≤ 64 characters             | `admin`                                          |
| `EMULATOR_PASSWORD`  | Admin password for `/login.fcgi`               | string, ≤ 64 characters             | `admin`                                          |
| `EMULATOR_DEVICE_MODEL` | Emulated model; selects the configuration catalog, license limits and `device_two_names` | `idface` \| `idface-max` (case and `_`/`-` tolerant) | `idface` (an invalid value aborts startup) |
| `EMULATOR_PUSH_STRICT_PERIOD` | Push mode: always wait `push_request_period` between polls, also right after a command ran (to reproduce the latency of a real reader) | `1` \| `true` \| `yes` | off (polls again at once after a command) |
| `EMULATOR_DEVICE_SERIAL` | Serial reported by `system_information.fcgi` and used in the AFD file name | string                | the docs' prefix for the model/firmware line (`0M01` iDFace V6, `0X01` Max V7, `0M05`/`0X05` V8) + the device id padded to 10 digits |
| `EMULATOR_FIRMWARE_VERSION` | Firmware version reported by `system_information.fcgi` and used by the OEM firmware rules. **Its major number selects the firmware line** (6 = V6, 7 = V7, 8 = V8), which gates endpoints and fields: camera calibration and `is_identifying` (V6 only, `404` elsewhere), `new_user_enrolled` (not V6), `match_similarity` (not V6), `ihm_enterprise_mode` (rejected on V7), kiosk module `guiFaceID` (V7) / `guiFaceIDMax` (V8), Wi-Fi fields (V8) | `major.minor.patch` | `6.24.0` (idface) / `7.14.0` (idface-max) |

**Scope: facial readers only.** The emulator covers the Control iD facial line — **iDFace**
(firmware V6/V8) and **iDFace Max** (V7/V8), including the Lite/Pro face-capacity tiers.
What the device *decides* (granting or denying access, real face matching, relay hardware)
is mocked; the HTTP contract — paths, fields, responses and the Monitor / Push / Online
payloads sent to the external system — is reproduced. Anything that exists only on other
products (turnstiles / `catra`, UHF, OSDP, fingerprint readers, iDBlock/iDFlex/iDAccess) is
permanently out of scope and not implemented (see [ADR 0003](docs/adr/0003-facial-readers-only-scope.md)).

> **Security note.** The default `admin`/`admin` credentials mirror the device defaults for
> fidelity. This is a development tool — do not expose it to untrusted networks.

### Persistent vs. ephemeral state

- **`ephemeral`** (default) — the configuration store and interception log live in
  in-memory / discardable storage that is wiped when the container stops. Every fresh start
  presents default configuration and an empty log. This is the mode to use in CI pipelines.
- **`persistent`** — the configuration store and interception log are written to the SQLite
  file at `EMULATOR_DB_PATH` (default `/data/emulator.sqlite`). Mount a volume at `/data`
  (the provided `docker-compose.yml` does this with a named `emulator-data` volume) so data
  survives container restarts. If persistent mode is selected but the volume is missing or
  not writable, the emulator aborts startup with a clear error instead of listening.

---

## Emulated Control-iD `.fcgi` endpoints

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
| `/api/enrollment`, `/api/enrollment/complete` | GET / POST | Pending remote enrollment; inject the capture (`image_base64`, `value`, `num_bits`) or a failure (`error`) |
| `/api/camera`, `/api/camera/snapshot` | GET / GET, POST, DELETE | Camera state; read, inject (JSON `image_base64` or raw bytes) or clear the last snapshot |
| `/api/face/force-error`, `/api/face/identifying` | POST | `{ code }`: force a face analysis error (1-12, `null` clears); `{ active }`: what `is_identifying` reports |
| `/api/operation-mode`      | GET / POST | Read or change the operation mode (`DEFAULT`, `CONTINGENCY`); notifies the Monitor |
| `/api/sip-call`, `/api/usb-drive` | POST | Emit a `sip_call` / `usb_drive` Monitor notification |

---

## Simulating events

The `/api/simulate/*` endpoints trigger simulated access events directly (there is
currently no panel UI for this — see [WebGUI](#webgui) below):

```bash
curl -X POST localhost:8080/api/simulate/authorized -H 'content-type: application/json' -d '{"userId":1}'
curl -X POST localhost:8080/api/simulate/denied
curl -X POST localhost:8080/api/simulate/keep-alive
```

- **Authorized access** — pick an identity (`/api/identities` lists the enrolled users),
  then trigger the event. The emulator dispatches an authorized-identification webhook
  (`event=7`) that includes the selected identity.
- **Denied access** — dispatches a denied-identification webhook (`event=6`).
- **Keep-alive** — dispatches a `device_is_alive` keep-alive webhook.

Each action runs through the **Push/webhook engine**, which reads the configured push
target and POSTs the grounded payload to it. Every inbound request and every outbound
webhook (with its dispatch outcome) is recorded in the interception log
(`/api/interception`, newest-first).

### Online mode

Register your server as a `devices` object, point `online_client.server_id` at it and set
`general.online=1` (`local_identification=1` for Pro, `0` for Enterprise). Then present a
credential from the Debug Console or the API; the server's `result` drives the screen, the doors
and the access log.

```bash
curl -X POST localhost:8080/api/online/identify -H 'content-type: application/json' -d '{"type":"card","card_value":123456}'
curl -X POST localhost:8080/api/online/identify -H 'content-type: application/json' -d '{"type":"user","user_id":1}'
curl -X POST localhost:8080/api/online/user-enrolled -H 'content-type: application/json' -d '{"user_id":1}'
# the exit (REX) button: sends new_rex_log.fcgi
curl -X POST localhost:8080/api/online/rex-log -H 'content-type: application/json' -d '{"user_id":1,"portal_id":1}'
```

`type` is `user` (Pro only), `card`, `qrcode`, `pin`, `user_password` or `face`. In Pro mode every
type becomes `new_user_identified`; pass `user_id` with the identified user (without it the event is
"not identified").

With `online_client.contingency_enabled=1`, `max_connection_attempts` consecutive failures put the
device in contingency; it sends `device_is_alive.fcgi` every `alive_interval` ms until the server
answers.

### Push mode

Set `push_server.push_remote_address` (and `push_request_period`, in seconds) and the device polls
`GET /push` on it, runs the returned command (or `transactions` batch) against its own `.fcgi`
routes and answers on `POST /result`. `POST /api/push/poll` asks immediately.

These targets can also be set on the WebGUI's **Configurações** screen. Under Docker Compose a
server running on your computer is `host.docker.internal:<port>` (it must listen on all
interfaces, not only on `127.0.0.1`).

### Presenting a credential

The device decides from users, groups, access rules, portals, time zones and holidays (or asks the
server, in online mode). The Debug Console shows which rules matched.

```bash
curl -X POST localhost:8080/api/simulate/identify -H 'content-type: application/json' -d '{"type":"card","card_value":123456,"portal_id":1}'
```

`type` is `card`, `qrcode`, `pin` (needs `identifier.pin_identification_enabled=1`), `user_password`
(needs it `0`), `face` (`image_base64`, or `user_id` to use that user's photo) or `user`.

### Configuring the push target

The push destination is the `monitor` block, set via `/set_configuration.fcgi`:

```bash
curl -X POST "localhost:8080/set_configuration.fcgi?session=<token>" \
  -H 'content-type: application/json' \
  -d '{"monitor":{"hostname":"192.168.0.20","port":"8000","path":"api/notifications","alive_interval":30000,"enable_photo_upload":1,"request_timeout":"5000"}}'
```

The engine composes the destination as
`http://<hostname>:<port>/<path>/<endpoint>` (e.g. `.../api/notifications/dao`). It treats
any `2xx` response as success, waits up to `monitor.request_timeout` ms per attempt (5000 by default), and retries up to
**3** additional times at a fixed 5-second interval. If no target is configured, the event
is recorded in the interception log as `no_target` and no POST is made.

#### Monitor notifications

Every notification goes through one seam, `MonitorNotifier`, over the push engine: fire and
forget (a failure never blocks or fails the request that caused it), retried and logged in the
interception log like any push. Without a configured target the notifications are skipped
silently, except the ones triggered from the Debug Console, which show `no_target`.

| Endpoint        | Sent when                                                                                  |
| --------------- | ------------------------------------------------------------------------------------------ |
| `dao`           | a row is inserted, updated or deleted in `access_logs`, `templates`, `cards` or `alarm_logs` |
| `door`          | a door opens or closes (`access_event_id` only when `monitor.inform_access_event_id=1`)    |
| `access_photo`  | an access is simulated or authorized remotely, when `monitor.enable_photo_upload=1`        |
| `operation_mode`| the mode changes, `general.exception_mode` changes, at boot and after a reboot             |
| `usb_drive`     | a USB drive is plugged / removed (`/api/usb-drive`, audit category `usb`)                  |
| `sip_call`      | `/api/sip-call`                                                                            |
| `user_image`, `face_template`, `card`, `pin`, `password` | a remote enrollment with `save: false` and `sync: false` completes |

---

## WebGUI

The web app at <http://localhost/admin> is a from-scratch rewrite that mirrors the
Control-iD device's own admin UI, built exclusively against the `.fcgi` compatibility
surface above (no separate control-panel API). Today it covers:

- **Login** — authenticates via `login.fcgi` and gates the rest of the panel behind the
  session.
- **Users** — create, edit, and delete users, and upload/remove a **facial photo** (via
  `user_set_image.fcgi` / `user_destroy_image.fcgi`) shown as the user's avatar.

Groups, Time Zones, Access Rules, Portals, and a Dashboard are planned as `.fcgi`-native
additions to this WebGUI; they are not implemented yet. An earlier, separate admin
interface (its own REST API under `/api/admin/*` plus Simulate/Interception-Log controls)
was built first, then superseded by this rewrite; its now-unused frontend code has been
removed. The `/api/admin/*` backend routes described below remain available as a REST
surface distinct from `.fcgi`, but nothing in the WebGUI calls them today.

### Creating a user (and using it in Simulate)

Create a user from the **Users** section (or via the API below). Once created, the user
immediately appears in the `/api/identities` list used by
[Simulating events](#simulating-events), and you can attach a facial photo to it. The
stored photo is served back through the existing `user_get_image.fcgi` endpoint and
rendered as the user's avatar.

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
directory. The data directory is resolved as follows:

- If `EMULATOR_DATA_DIR` is set, photos are stored under that directory.
- Otherwise, in **persistent** mode the data directory is the directory that contains
  `EMULATOR_DB_PATH` — by default `/data`, which is the mounted volume — so stored photos
  survive container restarts alongside the SQLite file (mount a volume at `/data`, as the
  provided `docker-compose.yml` does).
- Otherwise, in **ephemeral** mode photos are written to a discardable per-run temporary
  directory and are wiped when the container stops (matching ephemeral state semantics).

| Variable            | Purpose                                              | Default                                                    |
| ------------------- | ---------------------------------------------------- | ---------------------------------------------------------- |
| `EMULATOR_DATA_DIR` | Root directory under which `photos/` is created      | persistent: `dirname(EMULATOR_DB_PATH)` (i.e. `/data`); ephemeral: a temp dir |

---

## Device extras (mocked)

All state is in memory (files are never decoded or played; a factory reset forgets them).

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

## Conformance tests

`api/src/conformance/official-samples.test.ts` holds contract tests: it runs the emulator over **real HTTP**
against recording fakes of the official Control iD sample servers (*Servidor Online*, *Exemplo API Monitor*,
*Exemplo API Modo Push*) that follow the routes, content types and answers those samples document. They are
not the official code, so a pass shows the emulator honours the documented contract, not that it was run against
the samples themselves. They assert what an integrator server receives (paths, content types, fields, `uuid`
pairing of `/push` and `/result`, `transactions` batches) and run with `npm test`.

## Documented divergences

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
- **`load_objects.fcgi` limits.** Constraints on other objects, ordering/grouping by another
  object's field, and `join` (accepted, validated, ignored) are not supported — such a
  `where`/`order` returns `400`. In the array form of `where`, `connector` strings are
  ignored and all constraints are ANDed. `limit`/`offset` and the `IN` list cap (999) follow
  the docs.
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
  `general.daylight_savings_time_*` configuration and the device clock.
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
  with NSR = access-log id, trailer; employer fields zeroed) with CRLF line ends;
  `export_audit_logs.fcgi` writes `YYYY-MM-DD HH:MM:SS [category] message` lines in
  English, and treats omitted category flags as "all"; the push-delivery variant of the
  exports is not implemented (not in the referenced documentation). `report_generate.fcgi`
  does not resolve columns of other objects (they render empty) and `format.format`
  supports `%Y %m %d %H %M %S` on epoch seconds (UTC).
- **Mocked hardware (Phase 2).** The device state behind `execute_actions`, `doors_state`,
  `gpio_state`, `io_state`, `buzzer_buzz`, `message_to_screen`, `alarm_status` and the HID
  endpoints lives in memory (`DeviceHardware`) and starts clean at every process start.
  `reboot` / `reboot_recovery` close the doors and drop their timers (without a `door`
  notification); `reset_to_factory_default` returns all of it (including the HID reader and
  the injected inputs) to its power-on state. The `/api/hardware/*` control endpoints
  inject what sensors would report (door sensor, tamper, cards, alarm triggers), and
  `GET /api/hardware/state` shows what the device was asked to do (last screen message and
  buzzer calls); there is no Debug Console section for them yet.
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
  - **SecBox ids above 2^53-1 are not supported.** The official examples show ids such as
    `122641794705017745`, which a JSON number cannot represent exactly; the emulator only
    accepts ids up to 9007199254740991 in `execute_actions` and reports them as plain numbers.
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
    this follows what star-condomine reads from physical readers. Where /
    order by another object stays unsupported.
  - `user_set_image_list` accepts a body for images of up to 2 MB once base64-encoded (about
    2.8 MB of JSON); larger bodies answer `413`.
- **Monitor and Push gaps.**
  - Standalone mode sends `device_is_alive` every `monitor.alive_interval` ms (default 30000, applied
    at once when changed) while a Monitor target is set and `general.online` is off.
  - Sessions use the host clock: `set_system_time` does not expire them.
  - `set_configuration` always answers `{}` (the docs say an object with the modified parameters
    without showing one). With `monitor.infer=1` the Monitor hostname follows the address of the last
    (non-loopback) caller of a `.fcgi` endpoint. The `/template`, `/fingerprint`, `/tag` and `/catra_event`
    notifications are never emitted. The Monitor always uses `http://`; there is no
    https support.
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

---

## Development

The project is an npm-workspaces monorepo (Node.js 22):

```
.
├── api/   # Fastify + Drizzle/SQLite API server (the .fcgi + control-panel API)
├── web/   # React + Vite control panel, built and served at /admin
├── Dockerfile
├── docker-compose.yml
└── package.json  # workspaces: ["api", "web"]
```

Install and run the standard checks from the repository root:

```bash
npm ci          # install all workspace dependencies
npm run build   # build api (tsc) and web (vite)
npm run lint    # lint api and web
npm test        # run the vitest suites (api includes property-based tests)
```

Run the pieces individually during development:

```bash
npm run dev       # start the API server in watch mode (port 8080)
npm run dev:web   # start the Vite dev server for the control panel
```

The Vite dev server proxies `/api` to `http://localhost:8080`, so run the API
(`npm run dev`) alongside the web dev server (`npm run dev:web`) and the panel's API client
works same-origin without CORS. In production the compiled SPA is served directly by the
API at `/admin`.

---

## CI/CD

- **CI** (`.github/workflows/ci.yml`) runs on every push to `main` and on pull requests
  targeting `main`. It installs the workspace and runs `lint`, `build`, and `test`; any lint
  error or failing test fails the run, and the job is capped at 15 minutes.
- **CD** (`.github/workflows/cd.yml`) runs when a semantic-version tag `vMAJOR.MINOR.PATCH`
  is pushed. It builds the API and Web Docker images (`api.Dockerfile`, `web.Dockerfile`) and publishes them to Docker Hub as `controlid-emulator` with the tags
  `api-<version>` / `api-latest` and `web-<version>` / `web-latest` (the version has the leading `v` stripped, e.g. `v1.2.3` → `1.2.3`) — then
  creates a GitHub release named with the tag whose notes are an auto-generated changelog of
  commits since the previous tag. A build or publish failure aborts the pipeline before the
  release is created. Non-matching tags do not trigger a build or publish.

### Required secrets

Configure these repository secrets for the CD pipeline to publish to Docker Hub:

| Secret               | Purpose                                                     |
| -------------------- | ----------------------------------------------------------- |
| `DOCKERHUB_USERNAME` | Docker Hub account/namespace that owns the image            |
| `DOCKERHUB_TOKEN`    | Docker Hub access token with push permission                |

To cut a release:

```bash
git tag v1.0.0
git push origin v1.0.0
```

---

## References

The emulator's behavior is grounded in Control-iD's official materials:

- **API documentation** — [Control-iD Access API (pt)](https://www.controlid.com.br/docs/access-api-pt/): endpoint paths, request/response field names, configuration modules, and the Monitor/Push notification payloads.
- **Integration examples** — [`controlid/integracao`](https://github.com/controlid/integracao) (folder `Controle de Acesso`). The NodeJS samples were used to validate the emulator's request/response shapes and webhook flows:
  - **`Exemplo API Monitor - NodeJS`** — configures the device Monitor via `set_configuration.fcgi` with a `monitor` block `{ request_timeout, hostname, port, path: "api/notifications" }`, and receives device notifications at `POST /api/notifications/{dao,door,operation_mode,template,face_template,card,secbox,user_image,catra_event,usb_drive}`. This is the mechanism the emulator's Push Engine reproduces.
  - **`Exemplo API Modo Push - NodeJS`** — the alternative proactive Push mode, configured with a `push_server` block (`push_request_timeout`, `push_request_period`, `push_remote_address`).
  - **`Servidor Online - NodeJS`** — an online-identification server replying to identification events with the *Mensagem de Retorno* shape `{ result: { event, user_id, ... } }` (event `7` granted, `3` not identified, `4` pending), and serving `user_get_image.fcgi` / `face_create.fcgi`.

Where the emulator deliberately simplifies these behaviors, the difference is listed under [Documented divergences](#documented-divergences).

---

## License

Released under the [MIT License](./LICENSE).
