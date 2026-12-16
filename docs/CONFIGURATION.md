# Configuration

The emulator is configured entirely through environment variables. Every option has a
documented default, so the container runs with zero configuration. Back to the
[README](../README.md) · [getting started](GETTING-STARTED.md).

## Environment variables

| Variable             | Purpose                                        | Accepted values                     | Default                                          |
| -------------------- | ---------------------------------------------- | ----------------------------------- | ------------------------------------------------ |
| `EMULATOR_STATE_MODE`| Selects the state mode (see below)             | `persistent` \| `ephemeral`         | `ephemeral` (a warning is logged if unset/unknown) |
| `EMULATOR_DB_PATH`   | SQLite file path used in **persistent** mode   | any writable path on a mounted volume | `/data/emulator.sqlite`                          |
| `EMULATOR_PORT`      | TCP port the server listens on                 | `1`–`65535`                         | `8080`                                           |
| `EMULATOR_DEVICE_ID` | Synthetic `device_id` used in payloads         | positive integer (locks the field in the panel) | a generated synthetic id (kept across restarts in `persistent` mode, new on every start in `ephemeral`) |
| `EMULATOR_LOGIN`     | Admin username for `/login.fcgi`               | string, ≤ 64 characters             | `admin`                                          |
| `EMULATOR_PASSWORD`  | Admin password for `/login.fcgi`               | string, ≤ 64 characters             | `admin`                                          |
| `EMULATOR_DEVICE_MODEL` | Emulated model; selects the configuration catalog, license limits and `device_two_names` | `idface` \| `idface-max` (case and `_`/`-` tolerant) | `idface` (an invalid value aborts startup) |
| `EMULATOR_PUSH_STRICT_PERIOD` | Push mode: always wait `push_request_period` between polls, also right after a command ran (to reproduce the latency of a real reader) | `1` \| `true` \| `yes` | off (polls again at once after a command) |
| `EMULATOR_SESSIONS_FOLLOW_DEVICE_CLOCK` | Sessions expire on the device clock, so `set_system_time` past the 3600 s TTL invalidates the token | `1` \| `true` \| `yes` | off (sessions use the host clock) |
| `EMULATOR_TLS_INSECURE` | Accept a self-signed certificate when the Monitor target is `https://` (set `monitor.hostname` to `https://host`) | `1` \| `true` \| `yes` | off (the certificate is validated) |
| `EMULATOR_AFD_EMPLOYER_ID` | CNPJ (14 digits) or CPF (11) written in the AFD header of `export_afd.fcgi`; a CPF sets the employer type to 2 | digits, dots, dashes and slashes allowed | unset (zeroed) |
| `EMULATOR_AFD_EMPLOYER_CEI` | CEI (up to 12 digits) of the AFD header | digits | unset (zeroed) |
| `EMULATOR_AFD_EMPLOYER_NAME` | Company name of the AFD header (up to 150 printable-ASCII characters; accents are folded) | text | `CONTROL ID EMULATOR` |
| `EMULATOR_DEVICE_SERIAL` | Serial reported by `system_information.fcgi` and used in the AFD file name | string (locks the field in the panel) | the docs' prefix for the model/firmware line (`0M01` iDFace V6, `0X01` Max V7, `0M05`/`0X05` V8) + the device id padded to 10 digits |
| `EMULATOR_FIRMWARE_VERSION` | Firmware version reported by `system_information.fcgi` and used by the OEM firmware rules. **Its major number selects the firmware line** (6 = V6, 7 = V7, 8 = V8), which gates endpoints and fields: camera calibration and `is_identifying` (V6 only, `404` elsewhere), `new_user_enrolled` (not V6), `match_similarity` (not V6), `ihm_enterprise_mode` (rejected on V7), kiosk module `guiFaceID` (V7) / `guiFaceIDMax` (V8), Wi-Fi fields (V8) | `major.minor.patch` | `6.24.0` (idface) / `7.14.0` (idface-max) |

## Persistent vs. ephemeral state

- **`ephemeral`** (default): the configuration store and interception log live in
  in-memory / discardable storage that is wiped when the container stops. Every fresh start
  presents default configuration and an empty log. This is the mode to use in CI pipelines.
- **`persistent`**: the configuration store and interception log are written to the SQLite
  file at `EMULATOR_DB_PATH` (default `/data/emulator.sqlite`). Mount a volume at `/data`
  (the provided `docker-compose.yml` does this with a named `emulator-data` volume) so data
  survives container restarts. If persistent mode is selected but the volume is missing or
  not writable, the emulator aborts startup with a clear error instead of listening.

## Reader identity: editable at runtime

The serial and the `device_id` can be viewed and changed without a restart from the panel
(**Dispositivo > Identidade**, `/admin/device`) or through `GET` / `PUT /api/device/identity`
(`{ "deviceId"?, "deviceSerial"? }`; `"deviceSerial": null` restores the generated serial).
The change is used at once by `system_information.fcgi`, the AFD export (file name and header),
Monitor, Push and Online, and is recorded in the interception log.

- **Device id**: a positive integer.
- **Serial**: 1 to 17 letters or digits (the AFD code pads and truncates it to 17 characters);
  any other character is rejected with `400`. While the serial was never typed by hand it
  follows the device id (prefix + id padded to 10 digits); a typed serial is kept when the id
  changes, until you restore the generated one.
- **Locked by environment**: a field set through `EMULATOR_DEVICE_ID` / `EMULATOR_DEVICE_SERIAL`
  is read-only. `PUT` answers `409` and `GET` lists the variable under `locked`, which the panel
  shows as a note. Environment values are never stored.
- **Model, firmware version and firmware line** are read-only (shown in the tab): they select
  the configuration catalog and the endpoint gating and are only read at startup.
- **Persistence**: in `persistent` mode the edit is stored in Device State and survives a
  restart (the environment variables still win); in `ephemeral` mode it lives in memory and is
  lost on restart.

## Scope: facial readers only

The emulator covers the Control iD facial line: **iDFace** (firmware V6/V8) and
**iDFace Max** (V7/V8), including the Lite/Pro face-capacity tiers. What the device *decides*
(granting or denying access, real face matching, relay hardware) is mocked; the HTTP
contract (paths, fields, responses and the Monitor / Push / Online payloads sent to the
external system) is reproduced. Anything that exists only on other products (turnstiles /
`catra`, UHF, OSDP, fingerprint readers, iDBlock/iDFlex/iDAccess) is permanently out of scope
and not implemented (see [ADR 0003](adr/0003-facial-readers-only-scope.md)).

For the full list of what is implemented, see [COVERAGE.md](COVERAGE.md); for where it
differs from the real device, see [DIVERGENCES.md](DIVERGENCES.md).

## Security note

The default `admin`/`admin` credentials mirror the device defaults for fidelity. This is a
development tool: do not expose it to untrusted networks.
