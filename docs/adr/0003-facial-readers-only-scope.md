# Scope: facial readers only (iDFace and iDFace Max)

[Original em português](0003-facial-readers-only-scope.pt-BR.md)

This project is the **Control iD Facial Emulator**. The goal of "covering every route of the
Access API" ([ADR 0002](0002-full-route-coverage-mocked-hardware.md)) is replaced by: **cover
everything a facial reader exposes** (iDFace V6/V8 and iDFace Max V7/V8, with the Lite/Pro
licenses) and the way it talks to the external system (Monitor, Push and Online).

- **Mocked:** the access decision, real facial recognition, the hardware (relays, camera,
  network). The route exists and answers like the device.
- **Faithful (not mocked):** paths, methods, fields, response formats, device-to-server
  payloads.
- **Out of scope, for good:** turnstile (`catra_*`, `open_collector`), UHF, OSDP, fingerprint
  reading (`new_biometric_*`, `template_*`, `bio_id`) and the iDBlock/iDFlex/iDAccess/iDFit/iDBox
  lines. The `uhf_tags` and `catra_infos` objects were removed.

**Consequences:** "Route Gap" now means only a facial reader route that is not implemented yet.
The roadmap lives in issue #107.
