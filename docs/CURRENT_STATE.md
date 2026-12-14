# Control-iD Facial Emulator: Current State & Architecture

## Overview
The `controlid-facial-emulator` is a plug-and-play, open-source emulator of the Control-iD facial access control reader. It faithfully reproduces the device's HTTP (`.fcgi`) REST API, its configuration persistence, and its proactive Push/webhook communication. It is packaged as a single lightweight Docker container containing both an API server and a built-in web control panel.

**Sources:**
- `README.md` (Lines 1-20)
- `package.json`

## Architecture & Workspaces
The project is structured as an npm-workspaces monorepo running Node.js >=22.
- **`api` Workspace (`api/`)**: A backend server built with Fastify, Drizzle ORM, and `better-sqlite3`. It provides the `.fcgi` API surface and a dedicated `/api/...` for the control panel.
- **`web` Workspace (`web/`)**: A frontend control panel built with React and Vite. It is served by the API at the `/admin` path in production.

**Sources:**
- `package.json` (Workspaces definition)
- `api/package.json` (Dependencies: `fastify`, `drizzle-orm`, `better-sqlite3`, `undici`)
- `web/package.json` (Dependencies: `react`, `react-dom`, `vite`)
- `README.md` (Lines 200-205)

## Main Functionality & Components

### 1. State Modes & Persistence
The emulator operates in two modes defined by `EMULATOR_STATE_MODE`:
- **Ephemeral (default)**: Uses an in-memory SQLite database. Storage is discarded when the container stops.
- **Persistent**: Uses a file-based SQLite database (default path: `/data/emulator.sqlite`). Requires a writable mounted volume.

**Sources:**
- `api/src/composition/bootstrap.ts` (StateMode selector, `resolveConfig`, `openStore`)
- `README.md` (Lines 87-95)

### 2. Database Schema
The database uses SQLite and models device internal state with these main tables
(plus `device_state`, a key/value store for the web credentials, clock offset, NTP,
OEM code and recovery/master passwords, and `audit_logs`, the device audit log
behind `export_audit_logs.fcgi`):
- `config`: Stores configuration modules as JSON blobs.
- `users`: Stores user identities (id, registration, name, password, imagePath).
- `accessLogs`: Logs of biometric access events (event type, identifiers).
- `sessions`: Token-based session management for `.fcgi` routes.
- `interceptionLog`: Stores all inbound API requests and outbound webhook events.
- `groups`: Named collections of users, used to compose access rules (backs `/api/admin/groups`; no WebGUI section yet).
- `portals`: The doors / access points the device controls (backs `/api/admin/portals`; no WebGUI section yet).
- `timeZones`: Named weekly schedules built from time ranges (backs `/api/admin/time-zones`; no WebGUI section yet).
- `accessRules`: Compositions associating Groups, Time Zones, and Portals (backs `/api/admin/access-rules`; no WebGUI section yet).

Scope is facial readers only ([ADR 0003](adr/0003-facial-readers-only-scope.md)). The Access API documents ~40 object types in total, of which the facial readers use a subset; only 6 of them
(`users`, `groups`, `portals`, `time_zones`, `access_rules`, `access_logs`)
are implemented today. The full object-by-object breakdown, and the
remaining action endpoints, are tracked in
[docs/route-gaps.md](route-gaps.md) against
[ADR 0002](adr/0002-full-route-coverage-mocked-hardware.md), not as
divergences — see [CONTEXT.md](../CONTEXT.md) for the distinction.

**Sources:**
- `api/src/db/schema.ts`

### 3. Emulated API (`.fcgi`)
The emulator provides high-fidelity API endpoints matching the Control-iD specifications:
- **Session Management**: `/login.fcgi`, `/session_is_valid.fcgi`, `/logout.fcgi`, `/change_login.fcgi`
- **Configuration**: `/set_configuration.fcgi`, `/get_configuration.fcgi` (driven by the per-model Config Catalog, `shared/config-catalog.ts`), `/get_ntp_server.fcgi`, `/set_ntp_server.fcgi`, `/get_ntp_server_status.fcgi`
- **System**: `/system_information.fcgi`, `/reboot.fcgi`, `GET /reboot`, `/reboot_recovery.fcgi`, `/reset_to_factory_default.fcgi`, `/set_system_time.fcgi`, `/delete_admins.fcgi`, `/recovery_password.fcgi`, `/master_password.fcgi`, `/request_redirect.fcgi`, OEM code endpoints
- **Export & reports**: `/export_object.fcgi`, `/export_objects.fcgi`, `/export_custom_tables_metadata.fcgi`, `/export_afd.fcgi`, `/export_audit_logs.fcgi`, `/report_generate.fcgi`
- **Object Management**: `/create_objects.fcgi`, `/load_objects.fcgi`, `/modify_objects.fcgi`, `/destroy_objects.fcgi`
- **User Actions**: `/user_get_image.fcgi`, `/new_user_identified.fcgi`
- **Mocked hardware**: `/execute_actions.fcgi`, `/doors_state.fcgi`, `/gpio_state.fcgi`, `/io_state.fcgi`, `/led_rgb_refresh.fcgi`, `/buzzer_buzz.fcgi`, `/message_to_screen.fcgi`, `/remote_user_authorization.fcgi`, `/alarm_status.fcgi`, the RFID / HID endpoints and the diagnostics (`ping_test`, `nslookup_test`, `connection_test`, `get_*_log`, `check_port_availability`). All state lives in the in-memory `DeviceHardware` module (`api/src/services/device-hardware.ts`) and is injectable through `/api/hardware/*`.

**Sources:**
- `api/src/routes/fcgi/`
- `README.md` (Lines 100-125)

### 4. Push/Webhook Engine
Outbound webhooks (Monitor mechanism) are dispatched to a configured push target. The `PushEngine` reads the target from the `monitor` configuration module, appends the endpoint, and POSTs the JSON payload.
- Requests use the `monitor.request_timeout` limit (5s default).
- If a request fails, it retries up to 3 times (4 attempts total) with a 5s interval.
- Emitted events include Authorized access (`event=7`), Denied access (`event=6`), and Keep-alive (`device_is_alive`).

**Sources:**
- `api/src/services/push-engine.ts` (PushEngine dispatch and retry logic)
- `README.md` (Lines 151-170)

### 4a. Online and Push Modes
`OnlineClientService` sends identification events to the server registered in `devices` (`online_client.server_id`), applies its `result` and handles contingency. `PushClientService` polls `push_server.push_remote_address` and runs the commands through the app's own `.fcgi` routes. Both use the injectable `deviceHttp` client, separate from `PushEngine` because they read the answer. Control-panel triggers: `/api/online/*` and `/api/push/poll`.

**Sources:**
- `api/src/services/online-client-service.ts`, `api/src/services/push-client-service.ts`, `api/src/services/device-http.ts`

### 4c. Access Decision Engine
Pure modules in `api/src/services/access-decision/` (credential resolution, rule and time evaluation, special cases); `AccessControlService` loads the objects and applies the effects (access log, matching rules, portal actions, screen, alarm), or forwards to the online server. Entry point: `POST /api/simulate/identify`.

**Sources:**
- `api/src/services/access-decision/`, `api/src/services/access-control-service.ts`

### 4b. Mocked Hardware
`DeviceHardware` is the single owner of the emulated physical state: relays/doors (auto-close after `relayN_timeout` on the injected device clock), door sensors, GPIO inputs, the screen message, the buzzer, the HID reader (`HidReader`: keys, OIDs, last card) and the alarm. Opening a door writes the access log, and emits the `door` monitor notification when a monitor target is configured (fire-and-forget). Alarm transitions write `alarm_logs`. `DiagnosticsService` returns fixed mock output and never performs network I/O. Nothing here is persisted.

**Sources:**
- `api/src/services/device-hardware.ts`, `api/src/services/hid-reader.ts`, `api/src/services/diagnostics-service.ts`
- `api/src/routes/fcgi/hardware-routes.ts`, `api/src/routes/control-panel/hardware-control-routes.ts`

### 4c. Faces, Enrollment, Camera and Monitor notifications
- `MonitorNotifier` is the single seam over `PushEngine` for every Monitor notification (`dao`, `door`, `access_photo`, `operation_mode`, `usb_drive`, `sip_call`, enrollment results). Fire and forget; errors are swallowed. `ObjectStore` reports row changes of `access_logs`, `templates`, `cards` and `alarm_logs` to it.
- `FaceService` mocks face and fingerprint templates (hash-derived, `face_templates` table) and validates photos by header; `EnrollmentService` is the remote enrollment state machine (capture injected through `/api/enrollment/complete`); `CameraService` holds the calibration and snapshot; `OperationModeService` owns the operation mode.
- On reboot and factory reset `SystemService` resets these peripherals.

**Sources:**
- `api/src/services/monitor-notifier.ts`, `face-service.ts`, `face-template.ts`, `image-utils.ts`, `enrollment-service.ts`, `camera-service.ts`, `operation-mode-service.ts`
- `api/src/routes/fcgi/face-routes.ts`, `device-routes.ts`, `api/src/routes/control-panel/device-control-routes.ts`

### 5. Control-Panel API & Interception Logger
The backend exposes a control-panel API (`/api/identities`, `/api/simulate/*`,
`/api/interception`, `/api/hardware/*`, `/api/enrollment`, `/api/camera`, `/api/face/*`, `/api/operation-mode`, `/api/sip-call`, `/api/usb-drive`) to simulate access events (Authorized, Denied, Keep-alive) and inspect
the interception log of inbound requests and outbound webhooks. The Debug Console
(`/admin/debug`) exposes the simulate, credential, `/api/hardware/*`, `/api/enrollment*`, `/api/camera*` and `/api/face/*` endpoints; the others
(`/api/operation-mode`, `/api/sip-call`, `/api/usb-drive`) are called directly (e.g. via `curl`); see [WebGUI](../README.md#webgui) in the README.

**Sources:**
- `api/src/routes/control-panel/control-panel-routes.ts`
- `api/src/services/interception-logger.ts`

### 6. Packaging & Deployment
The repository is packaged into a single, multi-stage Docker image using `node:22-alpine`.
- Stage 1: Builds the React SPA.
- Stage 2: Compiles the Fastify API using `tsc`.
- Stage 3: Installs production dependencies and compiles `better-sqlite3` native bindings for `musl`.
- Stage 4: Packages only the compiled API, SPA, and production `node_modules` into a slim runner image. The API serves the SPA directly from `/app/web/dist` on port 8080.

**Sources:**
- `Dockerfile`
