![Control-iD Facial Emulator control panel](docs/screenshots/banner.png)

> **Unofficial project, for testing only.** This emulator has no affiliation with, and is not
> endorsed by, Control iD. It reproduces the documented behaviour of the facial readers for
> development and testing and must not be used in production or as a substitute for the real
> device. "Control iD" and product names belong to their respective owners.

## What it is

An open-source, plug-and-play emulator that imitates the physical Control iD facial access readers (iDFace and iDFace Max). It reproduces the device's HTTP (`.fcgi`) API, its configuration persistence and its Monitor, Push and Online communication with your server, and ships as two lightweight Docker images: the API and a web control panel.

## Why it exists

It exists so that integrations with the reader can run in automated tests and CI. Instead of depending on scarce hardware, a pipeline can start the emulator on every run and assert that the contracts with the reader (paths, fields, payloads and webhooks) keep working, catching regressions before they reach a real device. It also serves my own day-to-day development and testing.

## Summary

| Document | Content |
| --- | --- |
| [docs/GETTING-STARTED.md](docs/GETTING-STARTED.md) | Run the images with Docker, verify it is up |
| [docs/CONFIGURATION.md](docs/CONFIGURATION.md) | Environment variables, persistent vs. ephemeral state, scope, security note |
| [docs/CI-USAGE.md](docs/CI-USAGE.md) | Using the emulator in tests and CI, simulating events |
| [docs/SCREENSHOTS.md](docs/SCREENSHOTS.md) | Screenshots of the control panel |
| [docs/COVERAGE.md](docs/COVERAGE.md) | What is implemented: endpoints, panel screens, extras, capacity tiers |
| [docs/DIVERGENCES.md](docs/DIVERGENCES.md) | Documented divergences from the docs and the real device |
| [docs/route-gaps.md](docs/route-gaps.md) | Object and action coverage against the official API |
| [docs/CURRENT_STATE.md](docs/CURRENT_STATE.md) | Architecture and components |
| [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) | Repository layout, build/lint/test, CI/CD, releases |
| [docs/REFERENCES.md](docs/REFERENCES.md) | Official Control iD sources the behaviour is grounded in |
| [docs/adr/](docs/adr/) | Architecture decision records: [source of truth](docs/adr/0001-access-api-fidelity-source-of-truth.md), [route coverage](docs/adr/0002-full-route-coverage-mocked-hardware.md), [facial readers only](docs/adr/0003-facial-readers-only-scope.md) |

License: [MIT](LICENSE).
