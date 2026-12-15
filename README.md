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
> [Documented divergences](docs/DIVERGENCES.md) for where the emulator deliberately
> simplifies the hardware.

---

## Quick start (Docker)

The project ships **two images**, published to Docker Hub as
[`devvictorlis/controlid-emulator`](https://hub.docker.com/r/devvictorlis/controlid-emulator)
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
  devvictorlis/controlid-emulator:api-latest
docker run -d --rm --name web --network emulator -p 80:80 \
  -e API_HOST=http://api:8080 \
  devvictorlis/controlid-emulator:web-latest
```

The API image works on its own if you only need the device endpoints (no control panel).

Once running:

- **API server** (`.fcgi` endpoints + control-panel API): <http://localhost:8080>
- **Web control panel**: <http://localhost/admin>

> If you fork the project, replace `devvictorlis` with the Docker Hub namespace your
> [CD pipeline](#cicd) publishes to (`${DOCKERHUB_USERNAME}/controlid-emulator`).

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
| `EMULATOR_SESSIONS_FOLLOW_DEVICE_CLOCK` | Sessions expire on the device clock, so `set_system_time` past the 3600 s TTL invalidates the token | `1` \| `true` \| `yes` | off (sessions use the host clock) |
| `EMULATOR_TLS_INSECURE` | Accept a self-signed certificate when the Monitor target is `https://` (set `monitor.hostname` to `https://host`) | `1` \| `true` \| `yes` | off (the certificate is validated) |
| `EMULATOR_AFD_EMPLOYER_ID` | CNPJ (14 digits) or CPF (11) written in the AFD header of `export_afd.fcgi`; a CPF sets the employer type to 2 | digits, dots, dashes and slashes allowed | unset (zeroed) |
| `EMULATOR_AFD_EMPLOYER_CEI` | CEI (up to 12 digits) of the AFD header | digits | unset (zeroed) |
| `EMULATOR_AFD_EMPLOYER_NAME` | Company name of the AFD header (up to 150 printable-ASCII characters; accents are folded) | text | `CONTROL ID EMULATOR` |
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

## What it covers

The emulator covers the Control iD **facial readers** (iDFace and iDFace Max, firmware V6, V7 and V8).
What the device decides (access granted or denied, face matching, relays) is mocked; the HTTP
contract and the messages sent to your server are reproduced.

- The `.fcgi` API: sessions, per-model configuration, 44 object types, face photos and templates, remote
  enrolment, exports, system and diagnostics endpoints.
- The three ways the reader talks to your system: **Monitor**, **Push** and **Online** (Pro and Enterprise).
- Firmware line gating (V6, V7, V8) and the Lite / Pro **face capacity tiers**.
- Mocked hardware and extras: doors and SecBox, GPIO, alarm, HID, SIP intercom, spoken messages, kiosk,
  streaming, network and Wi-Fi settings.
- A web control panel at `/admin`.

Full status table, endpoint list and panel screens: **[docs/COVERAGE.md](docs/COVERAGE.md)**.
Where it differs from the real device: **[docs/DIVERGENCES.md](docs/DIVERGENCES.md)**.

## Using it in CI

Run the `api` image as a service, point your integration at it and assert on what your server
receives. Pin the version and start it clean on every run:

```bash
docker run -d --name emulator -p 8080:8080 \
  --add-host host.docker.internal:host-gateway \
  -e EMULATOR_STATE_MODE=ephemeral \
  devvictorlis/controlid-emulator:api-1.3.0
```

The guide has a GitHub Actions matrix over iDFace V6, iDFace Max V7 and V8, how the emulator reaches your
server, how to trigger events and how to read the interception log:
**[docs/CI-USAGE.md](docs/CI-USAGE.md)**. It also covers simulating events in Monitor, Push and Online mode.

## Documentation

| Document | Content |
| --- | --- |
| [docs/COVERAGE.md](docs/COVERAGE.md) | What is covered and implemented, endpoints, panel screens, extras, capacity tiers |
| [docs/CI-USAGE.md](docs/CI-USAGE.md) | Using the emulator in tests and CI, simulating events |
| [docs/DIVERGENCES.md](docs/DIVERGENCES.md) | Documented divergences from the docs and the real device |
| [docs/route-gaps.md](docs/route-gaps.md) | Object and action coverage against the official API |
| [docs/CURRENT_STATE.md](docs/CURRENT_STATE.md) | Architecture and components |
| [docs/adr/](docs/adr/) | Architecture decision records |

## Development

The project is an npm-workspaces monorepo (Node.js 22):

```
.
├── api/   # Fastify + Drizzle/SQLite API server (the .fcgi + control-panel API)
├── web/   # React + Vite control panel, built and served at /admin
├── api.Dockerfile   # API image
├── web.Dockerfile   # control panel image (Nginx)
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
works same-origin without CORS. In production the compiled SPA is served by the `web` image (Nginx) at `/admin`.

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

## References

The emulator's behavior is grounded in Control-iD's official materials:

- **API documentation** — [Control-iD Access API (pt)](https://www.controlid.com.br/docs/access-api-pt/): endpoint paths, request/response field names, configuration modules, and the Monitor/Push notification payloads.
- **Integration examples** — [`controlid/integracao`](https://github.com/controlid/integracao) (folder `Controle de Acesso`). The NodeJS samples were used to validate the emulator's request/response shapes and webhook flows:
  - **`Exemplo API Monitor - NodeJS`** — configures the device Monitor via `set_configuration.fcgi` with a `monitor` block `{ request_timeout, hostname, port, path: "api/notifications" }`, and receives device notifications at `POST /api/notifications/{dao,door,operation_mode,template,face_template,card,secbox,user_image,catra_event,usb_drive}`. This is the mechanism the emulator's Push Engine reproduces.
  - **`Exemplo API Modo Push - NodeJS`** — the alternative proactive Push mode, configured with a `push_server` block (`push_request_timeout`, `push_request_period`, `push_remote_address`).
  - **`Servidor Online - NodeJS`** — an online-identification server replying to identification events with the *Mensagem de Retorno* shape `{ result: { event, user_id, ... } }` (event `7` granted, `3` not identified, `4` pending), and serving `user_get_image.fcgi` / `face_create.fcgi`.

Where the emulator deliberately simplifies these behaviors, the difference is listed under [Documented divergences](docs/DIVERGENCES.md).

## License

Released under the [MIT License](./LICENSE).
