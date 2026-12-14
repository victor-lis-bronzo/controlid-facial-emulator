# Using the emulator in CI

The emulator can stand in for a facial reader in your pipeline, so you can check that your
integration speaks the Control iD protocol (the `.fcgi` API, Monitor, Push and Online modes)
without hardware. Back to the [README](../README.md) · [what is covered](COVERAGE.md) ·
[known divergences](DIVERGENCES.md).

## What it is good for

- Catching **contract regressions**: paths, fields, content types, the `uuid` pairing of Push,
  the answer your Online server returns, Monitor payloads.
- Running the same suite against **several readers**: iDFace V6, iDFace Max V7 and V8.
- Deterministic runs: the default `ephemeral` state starts clean every time.

It does not prove the real reader behaves the same in every detail (face matching, timing and
hardware are mocked, see [DIVERGENCES.md](DIVERGENCES.md)). Use it for regressions and keep a
real reader for final validation.

## 1. Start the emulator

Only the `api` image is needed (the control panel is optional). Pin a version in CI so it does
not change under you.

```bash
docker run -d --name emulator -p 8080:8080 \
  --add-host host.docker.internal:host-gateway \
  -e EMULATOR_STATE_MODE=ephemeral \
  -e EMULATOR_DEVICE_MODEL=idface-max \
  -e EMULATOR_FIRMWARE_VERSION=7.14.0 \
  <dockerhub-user>/controlid-emulator:api-1.3.0
```

| Variable | Use in CI |
| --- | --- |
| `EMULATOR_STATE_MODE=ephemeral` | Clean state on every start (default) |
| `EMULATOR_DEVICE_MODEL` | `idface` or `idface-max` |
| `EMULATOR_FIRMWARE_VERSION` | `6.x`, `7.x` or `8.x`: selects the firmware line |
| `EMULATOR_DEVICE_ID`, `EMULATOR_DEVICE_SERIAL` | Fixed identity, so your assertions do not change between runs |
| `EMULATOR_LOGIN`, `EMULATOR_PASSWORD` | Credentials (default `admin` / `admin`) |
| `EMULATOR_PUSH_STRICT_PERIOD=1` | Reproduce the real wait between Push polls |

Wait until it answers before running tests:

```bash
until curl -sf -X POST localhost:8080/login.fcgi \
  -H 'content-type: application/json' \
  -d '{"login":"admin","password":"admin"}' >/dev/null; do sleep 1; done
```

## 2. GitHub Actions example

```yaml
jobs:
  integration:
    runs-on: ubuntu-latest
    strategy:
      matrix:
        reader:
          - { model: idface, firmware: 6.24.0 }
          - { model: idface-max, firmware: 7.14.0 }
          - { model: idface-max, firmware: 8.7.0 }
    steps:
      - uses: actions/checkout@v4
      - name: Start the emulator
        run: |
          docker run -d --name emulator -p 8080:8080 \
            --add-host host.docker.internal:host-gateway \
            -e EMULATOR_DEVICE_MODEL=${{ matrix.reader.model }} \
            -e EMULATOR_FIRMWARE_VERSION=${{ matrix.reader.firmware }} \
            ${{ secrets.DOCKERHUB_USERNAME }}/controlid-emulator:api-1.3.0
          until curl -sf -X POST localhost:8080/login.fcgi \
            -H 'content-type: application/json' \
            -d '{"login":"admin","password":"admin"}' >/dev/null; do sleep 1; done
      - name: Run the integration tests
        run: npm test
        env:
          READER_URL: http://localhost:8080
      - name: Emulator logs on failure
        if: failure()
        run: docker logs emulator
```

## 3. Reaching your server from the emulator

In Monitor, Push and Online modes the **emulator calls your server**. Pick the address that
fits where your server runs:

- Server on the runner (a process on the host): use `host.docker.internal:<port>` and start the
  emulator with `--add-host host.docker.internal:host-gateway`. The server must listen on all
  interfaces, not only on `127.0.0.1`.
- Server in a container: put both on the same Docker network and use the service name.
- Docker Compose: add the `api` image as a service next to yours and use `http://api:8080`.

## 4. A typical test flow

1. Log in (`POST /login.fcgi`) and keep the `session` token.
2. Point the emulator at your server with `set_configuration.fcgi` (`monitor`, `push_server`
   or `online_client` plus `general.online`).
3. Create the data your case needs (`create_objects.fcgi` for users, groups, rules; a photo with
   `user_set_image.fcgi`).
4. Trigger the event: `POST /api/simulate/authorized`, `/api/simulate/identify` or
   `/api/online/identify` (see [Simulating events](#simulating-events)).
5. Assert on **your server** (what it received) and on the emulator's **interception log**:

```bash
curl -s localhost:8080/api/interception?limit=20
```

   The log lists every inbound request and outbound webhook with its outcome (`no_target`,
   status code, retries), newest first.

## 5. Tips

- Run one emulator per job. State is shared by everything that talks to the same container.
- To test failure paths, make your server answer `500` or time out: the emulator retries up to 3
  more times, 5 s apart, and records each attempt.
- A licence upgrade or a reboot ends every session: log in again afterwards.
- Do not expose port 8080 outside the runner; the default credentials are the device defaults.

## Simulating events

The `/api/simulate/*` endpoints trigger simulated access events directly (there is
also a Debug Console in the panel, see [Web panel](COVERAGE.md#web-panel)):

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

## This repository's own conformance tests

`api/src/conformance/official-samples.test.ts` holds contract tests: it runs the emulator over **real HTTP**
against recording fakes of the official Control iD sample servers (*Servidor Online*, *Exemplo API Monitor*,
*Exemplo API Modo Push*) that follow the routes, content types and answers those samples document. They are
not the official code, so a pass shows the emulator honours the documented contract, not that it was run against
the samples themselves. They assert what an integrator server receives (paths, content types, fields, `uuid`
pairing of `/push` and `/result`, `transactions` batches) and run with `npm test`.
