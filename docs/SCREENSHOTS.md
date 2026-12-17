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

## Objetos

Browse and edit every object type the API accepts. One tab per type (44), from the most used to
the least used, with a jump search. Each tab has a `Dados` view (filter, pagination, create, edit
in the row, delete) and an `Esquema` view (columns, types, primary key). Sensitive columns are
masked and read-only types hide the write actions.

Every table in the panel has the same footer: total, current page, `Anterior`/`Próxima` and a
`Linhas por página` selector (10, 20, 50 or 100; the default is 10).

![Objects: access rules](screenshots/objects.png)

![Objects: schema](screenshots/objects-schema.png)

![Objects: masked columns](screenshots/objects-users.png)

![Objects: read-only type](screenshots/objects-readonly.png)

## Debug Console

Simulate access events, present credentials, drive the mocked hardware and read the
interception log. This is the screen to use when testing an integration.

![Debug Console](screenshots/debug.png)
