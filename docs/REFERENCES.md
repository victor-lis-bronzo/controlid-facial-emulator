# References and fidelity sources

Back to the [README](../README.md).

Endpoint paths, methods, request field names, response shapes, and webhook payloads are
grounded in Control-iD's official materials. Those are the single sources of truth for
behavior (see [ADR 0001](adr/0001-access-api-fidelity-source-of-truth.md)):

- **API documentation**: [Control-iD Access API (pt)](https://www.controlid.com.br/docs/access-api-pt/): endpoint paths, request/response field names, configuration modules, and the Monitor/Push notification payloads.
- **Integration examples**: [`controlid/integracao`](https://github.com/controlid/integracao) (folder `Controle de Acesso`). The NodeJS samples were used to validate the emulator's request/response shapes and webhook flows:
  - **`Exemplo API Monitor - NodeJS`**: configures the device Monitor via `set_configuration.fcgi` with a `monitor` block `{ request_timeout, hostname, port, path: "api/notifications" }`, and receives device notifications at `POST /api/notifications/{dao,door,operation_mode,template,face_template,card,secbox,user_image,catra_event,usb_drive}`. This is the mechanism the emulator's Push Engine reproduces.
  - **`Exemplo API Modo Push - NodeJS`**: the alternative proactive Push mode, configured with a `push_server` block (`push_request_timeout`, `push_request_period`, `push_remote_address`).
  - **`Servidor Online - NodeJS`**: an online-identification server replying to identification events with the *Mensagem de Retorno* shape `{ result: { event, user_id, ... } }` (event `7` granted, `3` not identified, `4` pending), and serving `user_get_image.fcgi` / `face_create.fcgi`.

Where the emulator deliberately simplifies these behaviors, the difference is listed in
[DIVERGENCES.md](DIVERGENCES.md).
