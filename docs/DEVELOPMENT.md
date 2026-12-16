# Development and release

How to build, test and release the project. Back to the [README](../README.md) ·
[architecture](CURRENT_STATE.md).

## Repository layout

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

## Standard checks

Install and run them from the repository root:

```bash
npm ci          # install all workspace dependencies
npm run build   # build api (tsc) and web (vite)
npm run lint    # lint api and web
npm test        # run the vitest suites (api includes property-based tests)
```

## Run the pieces during development

```bash
npm run dev       # start the API server in watch mode (port 8080)
npm run dev:web   # start the Vite dev server for the control panel
```

The Vite dev server proxies `/api` to `http://localhost:8080`, so run the API
(`npm run dev`) alongside the web dev server (`npm run dev:web`) and the panel's API client
works same-origin without CORS. In production the compiled SPA is served by the `web` image
(Nginx) at `/admin`.

## CI/CD

- **CI** (`.github/workflows/ci.yml`) runs on every push to `main` and on pull requests
  targeting `main`. It installs the workspace and runs `lint`, `build`, and `test`; any lint
  error or failing test fails the run, and the job is capped at 15 minutes.
- **CD** (`.github/workflows/cd.yml`) runs when a semantic-version tag `vMAJOR.MINOR.PATCH`
  is pushed. It builds the API and Web Docker images (`api.Dockerfile`, `web.Dockerfile`) and
  publishes them to Docker Hub as `controlid-emulator` with the tags
  `api-<version>` / `api-latest` and `web-<version>` / `web-latest` (the version has the
  leading `v` stripped, e.g. `v1.2.3` → `1.2.3`). Then it creates a GitHub release named with
  the tag whose notes are an auto-generated changelog of commits since the previous tag. A
  build or publish failure aborts the pipeline before the release is created. Non-matching
  tags do not trigger a build or publish.

### Required secrets

Configure these repository secrets for the CD pipeline to publish to Docker Hub:

| Secret               | Purpose                                                     |
| -------------------- | ----------------------------------------------------------- |
| `DOCKERHUB_USERNAME` | Docker Hub account/namespace that owns the image            |
| `DOCKERHUB_TOKEN`    | Docker Hub access token with push permission                |

### Cut a release

```bash
git tag v1.0.0
git push origin v1.0.0
```
