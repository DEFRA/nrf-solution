# AGENTS.md

Guidance for AI coding agents working in this meta-repo. Keep this file **distilled and compact** — it loads on every agent run. See [README.md](./README.md) for human-facing setup, ports, and troubleshooting.

## Always

- **Never commit to `main` in any repo**, including the submodules. Create a branch before editing; changes reach `main` only through a PR.
- Before making code changes, read [.ai/rules/index.md](./.ai/rules/index.md) for coding standards.
- Before committing, re-check every changed file against the Checklist at the top of `.ai/rules/javascript.md` and `.ai/rules/tests.md`, and run `npm run lint` and `node .ai/skills/tools/check-fixture-literals.mjs <repo-dir>`.
- After changing anything under `.ai/skills/`, run `node .ai/skills/tools/check-skill-links.mjs`.
- Before reporting code work as done, run the `review-nrf-code` skill (`.ai/skills/review-nrf-code/SKILL.md`) in a fresh subagent, passing the repo and branch, never inline in the session that wrote the code. It reviews every file changed on the branch, including uncommitted work carried over from earlier.
- Before working on an area (reading, reviewing, editing, or debugging), scan the available skills and load any whose trigger matches — skills only auto-load when a user types `/name`, so it's on you to pick them up. This applies to reviews too, not just edits.
- Run `nvm use` before any npm/node commands (Node >=24). There is no `.nvmrc` at the meta-repo root — each npm submodule has its own, so run it inside the submodule you are working in.
- **Never read `.env*`, `compose.override.yml`, or secrets files.** Secrets are managed outside version control; read config via `convict` or environment variables at runtime.
- When writing any Mermaid diagram, use GitHub-safe syntax: double-quote every node label (`id["text"]`, `id{"text"}`, `id(["text"])`), and never use reserved words as node ids (`call`, `end`, `start`, `graph`, `subgraph`, `click`, `style`, `class`, `default`). Validate with `mermaid.parse` before committing, since GitHub fails the whole block silently.

- Windows: if `.claude/skills` or `.claude/agents` is a small text file instead of a folder (symlinks disabled), run `powershell -File .claude/setup-windows-links.ps1`, then `/reload-skills`.

## Global Behavior Guidelines
- Be direct and concise: no greetings, filler, or post-text summaries. Show results immediately, keep responses to the length the task needs, and don't repeat points already made.
- Internal reasoning inside <think> tags must be restricted to a single short sentence.
- Alternative options are welcome, but you must limit them to a single sentence or bullet point. Do not write alternative code blocks or lengthy comparisons unless explicitly asked.
- Provide only ONE definitive code solution block.

## Repo layout

Meta-repo. Service code lives in git submodules — each is an independent repo with its own CI/CD:

| Path | Repo | Stack | Role |
| --- | --- | --- | --- |
| `frontend/` | `nrf-frontend` | Hapi.js + Nunjucks | Public web frontend |
| `backend/` | `nrf-backend` | Node.js + Hapi | API backend |
| `impact-assessor/` | `nrf-impact-assessor` | Python + FastAPI | Spatial analysis API |
| `journey-tests/` | `nrf-journey-tests` | Cucumber + Playwright | Cross-service E2E |
| `admin-frontend/` | `nrf-admin-frontend` | Hapi.js + Nunjucks | Internal admin UI |
| `performance-tests/` | `nrf-performance-tests` | JMeter | Load/performance tests |

## Service comms

- All services run in Docker on the `cdp-tenant` network and reach each other by Docker service name (e.g. `http://backend:3001`).
- Outbound internet calls go through Squid (`HTTP_PROXY=http://squid:3128`) to mirror DEFRA CDP. HTTP clients must be proxy-aware: undici `ProxyAgent` (Node) or `httpx` (Python). A new external domain requires **both** `compose/squid.conf` AND a PR to `cdp-tenant-config` for each environment.
- Auth locally defaults to the real Defra ID pre-prod tenant, with secrets supplied via `compose.override.yml`. The `defra-id-stub` service is available as an opt-in offline alternative (point the `DEFRA_ID_*` env at it in `compose.override.yml`).
- File uploads go via `cdp-uploader`.

## Data stores

- **Postgres** — two DBs on one instance:
  - `nrf_backend` (schema `public`) — backend; migrations via **Liquibase**, run on `tilt up`. See the `develop-backend-database` skill before reading/writing this database.
  - `nrf_impact` (schema `public`) — impact-assessor; migrations via **Alembic** + `load_data.py` fixtures, run on `tilt up`.
- **MongoDB** — used by frontend/backend (sessions, app state).
- **Redis** — caching / session store.
- **LocalStack** — emulates AWS S3, SQS, SNS for local dev.

## Submodule pointers

When raising a PR on `nrf-solution`, **do not commit submodule pointer updates alongside feature changes**. Submodule pointers (the SHA recorded for each submodule) are updated separately once the submodule PRs are merged into their `main` branches. Mixing pointer bumps into a feature PR creates confusing diffs and makes it hard to review the actual changes.

## Cross-repo PR dependencies & PR descriptions

Before running `gh pr create`, `gh pr edit` or `gh stack`, load the `manage-pull-requests` skill: it covers the title format, keeping descriptions short, no "Test plan" section, the `Depends-On` rules and stacked PRs (use `gh stack`, not `--base`). See [docs/contributing.md](./docs/contributing.md) for the cross-repo `Depends-On` background.

## Symlinks

**Always create symlinks with relative paths** — never absolute. Absolute symlinks break for every other developer and in CI. Use `ln -s ../relative/path target` and verify with `ls -la`.

## Local dev

- `tilt up` from repo root brings the whole stack up. Hot reload watches `backend/src/`, `frontend/src/`, `impact-assessor/app/`.
- `compose.yml` + `compose/` define the Docker Compose stack.
- Journey tests run locally from the Tilt dashboard (`journey-tests` resource, which runs `run-journey-tests.sh`) against the root `compose.yml` stack.
- `compose.yml` (root, local dev) and `journey-tests/compose.yml` (journey tests, CI) overlap: shared infra services (localstack, redis, mongo, postgres, liquibase, cdp-uploader, defra-id-stub) and app env vars (API keys, Defra ID stub, `IMPACT_ASSESSOR_BASE_URL`). When you change one of these in either file, check whether the other needs the same change.
- `check-submodules.sh` reports if any submodule is behind its remote `main`.
- `format.sh` runs formatters for all three code services.

## Frontend architecture (`frontend/`)

Entry point: `src/index.js` → `src/server/server.js` creates the Hapi server. Routes are registered via `src/server/router.js`. Each route is a Hapi plugin in its own directory under `src/server/`.

**Configuration:** `convict` (`src/config/config.js`) with environment variable overrides. Access via `config.get('key.path')`.

### Views (Nunjucks)

- **Layout:** `src/server/common/templates/layouts/page.njk` extends `govuk/template.njk`
- **Page templates:** Located alongside their route module (e.g. `src/server/home/index.njk`), extend `layouts/page.njk`
- **Custom components:** `src/server/common/components/{name}/` with `macro.njk`, `template.njk`, and optional SCSS
- **Nunjucks path resolution:** Views are resolved relative to `src/server/` — so `h.view('home/index')` maps to `src/server/home/index.njk`
- **Filters/globals:** `src/config/nunjucks/filters/` and `src/config/nunjucks/globals/`

### Client-side assets

- **JS:** `src/client/javascripts/application.js` — bundled by Webpack
- **SCSS:** `src/client/stylesheets/application.scss` — imports GOV.UK Frontend styles
- **Built output:** `.public/` (gitignored)

## Backend architecture (`backend/`)

Entry point: `src/index.js` → `src/common/helpers/start-server.js` → `src/server.js` (`createServer()`).

Plugins registered in order: `requestLogger` → `requestTracing` → `secureContext` → `pulse` → `router`.

**Configuration:** `convict` (`src/config.js`) with environment-based values and strict validation.

**Routes:** Defined in `src/routes/`, registered via `src/plugins/router.js`. Each file exports an array of route configs.

**Proxy:** All outbound HTTP uses a forward proxy. `src/common/helpers/proxy/setup-proxy.js` configures a global `undici` ProxyAgent so `fetch()` is automatically proxy-aware.

**Testing:** Vitest (`vitest.config.js`). `mockReset: true` is set globally — do not add `vi.clearAllMocks()` or `vi.resetAllMocks()` to individual test files. Set mock return values in `beforeEach`.

**Error handling:** Use `@hapi/boom` for HTTP errors (`Boom.notFound()`, etc.).

**Module system:** ES modules (`"type": "module"`). All imports use `.js` extensions.
