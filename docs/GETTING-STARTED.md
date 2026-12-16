# Getting started

Run the emulator in a minute and check that it answers. Back to the [README](../README.md).

## Images

The project ships **two images**, published to Docker Hub as
[`victorlisbronzo/controlid-emulator`](https://hub.docker.com/r/victorlisbronzo/controlid-emulator)
(tags `api-<version>` / `api-latest` and `web-<version>` / `web-latest`):

- **`api`**: the Fastify API (`.fcgi` endpoints, Push/Monitor/Online clients), port 8080.
- **`web`**: the control panel (Nginx serving the React app and proxying to the API), port 80.

## Start with Docker Compose

Persistent mode with a named `/data` volume:

```bash
docker compose up
```

## Start the published images

Ephemeral state:

```bash
docker network create emulator
docker run -d --rm --name api --network emulator -p 8080:8080 \
  -e EMULATOR_STATE_MODE=ephemeral \
  victorlisbronzo/controlid-emulator:api-latest
docker run -d --rm --name web --network emulator -p 80:80 \
  -e API_HOST=http://api:8080 \
  victorlisbronzo/controlid-emulator:web-latest
```

The API image works on its own if you only need the device endpoints (no control panel).

Once running:

- **API server** (`.fcgi` endpoints + control-panel API): <http://localhost:8080>
- **Web control panel**: <http://localhost/admin>

> If you fork the project, replace `victorlisbronzo` with the Docker Hub namespace your
> [CD pipeline](DEVELOPMENT.md#cicd) publishes to (`${DOCKERHUB_USERNAME}/controlid-emulator`).

## Verify it's running

Log in with the default credentials. A `200` response carrying a `session` token confirms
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

## Next

- [Configuration](CONFIGURATION.md): environment variables, state modes, scope.
- [Using it in CI](CI-USAGE.md): pin a version, run your suite, simulate events.
- [Coverage](COVERAGE.md): what is implemented.
