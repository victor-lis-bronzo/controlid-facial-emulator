# Screenshots

A tour of the control panel served at `/admin`. Back to the [README](../README.md) ·
[what each screen does](COVERAGE.md#web-panel).

The captures use an iDFace on firmware V6.24.0 with a few sample users, groups and access
events created through the `.fcgi` API and the simulation buttons. The panel is in Portuguese,
like the device's own admin UI.

## Login

![Login](screenshots/login.png)

## Início (dashboard)

Reader identity, face capacity, integration status, object counts and recent activity.

![Dashboard](screenshots/dashboard.png)

## Usuários

![Users](screenshots/users.png)

## Grupos

![Groups](screenshots/groups.png)

## Horários

![Time zones](screenshots/time-zones.png)

## Portais

![Portals](screenshots/portals.png)

## Regras de Acesso

![Access rules](screenshots/access-rules.png)

## Logs de Acesso

![Access logs](screenshots/access-logs.png)

## Configurações

Push, Monitor and Online targets.

![Settings](screenshots/settings.png)

## Licença e capacidade

Face capacity tiers (Lite / Pro) and licence upgrade.

![Capacity](screenshots/capacity.png)

## Rede e Wi-Fi

![Network](screenshots/network.png)

## Interfonia SIP

![SIP](screenshots/sip.png)

## Personalização

![Customization](screenshots/customization.png)

## Identidade

Edit the reader's serial and device id without restarting. This control exists only in the
emulator; the physical reader does not allow it. Model and firmware are read-only.

![Identity](screenshots/device.png)

## Debug Console

Simulate access events, present credentials, drive the mocked hardware and read the
interception log. This is the screen to use when testing an integration.

![Debug Console](screenshots/debug.png)
