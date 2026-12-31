# AGENTS.md

Guidance for AI coding agents working in this meta-repo. Keep this file **distilled and compact** — it loads on every agent run. See [README.md](./README.md) for human-facing setup, ports, and troubleshooting.

## Always

- **Never commit to `main` in any repo**, including the submodules. Create a branch before editing; changes reach `main` only through a PR.
- Before making code changes, read [.ai/rules/index.md](./.ai/rules/index.md) for coding standards.
- Before committing, run `npm run format`, `npm run lint` and `node .ai/skills/tools/check-fixture-literals.mjs <repo-dir>` in the repo you changed.
- After changing anything under `.ai/skills/`, run `node .ai/skills/tools/check-skill-links.mjs`.
- Before reporting code work as done, run the `review-nrf-code` skill on the repo and branch. It runs in a fresh context and reviews every file changed on the branch, committed or not. Always pass on to the user any question, or list of findings left for them, in its report, even if it found nothing to fix.
- Run each repo's full test suite once per batch of work, as it's slow. While coding, run only the tests in the folder you're changing (in the Vitest repos, `npm test -- --coverage.enabled=false <folder>`), plus the folders that use any shared code you change. Don't use `vitest related`: it runs most of the suite and misses template changes. Then run `review-nrf-code` and fix what it finds before the first commit, whose hook runs the suite. Run it yourself only where the hook doesn't (check the repo's `.husky/pre-commit` or `.pre-commit-config.yaml`).
- After pushing, don't wait for CI unless asked: hand back, saying which checks are still running.
- Load any skill whose trigger matches the area you're reading, reviewing or changing.
- Run `nvm use` before any npm/node commands (Node >=24). There is no `.nvmrc` at the meta-repo root — each npm submodule has its own, so run it inside the submodule you are working in.
- Never read `.env*`, `compose.override.yml` or secrets files; read config through `convict` or environment variables at runtime.
- When writing any Mermaid diagram, use GitHub-safe syntax: double-quote every node label (`id["text"]`, `id{"text"}`, `id(["text"])`), and never use reserved words as node ids (`call`, `end`, `start`, `graph`, `subgraph`, `click`, `style`, `class`, `default`). Validate with `mermaid.parse` before committing, since GitHub fails the whole block silently.

- Windows: if `.claude/skills` or `.claude/agents` is a small text file instead of a folder (symlinks disabled), run `powershell -File .claude/setup-windows-links.ps1`, then `/reload-skills`.

## Global Behavior Guidelines
- Be direct and concise: no greetings or filler; keep responses to the length the task needs.
- Implement one approach. If there's a real alternative worth knowing about, mention it in a sentence; write alternative implementations or comparisons only when asked.

## Not live yet

The service has no live users or real quotes, so build, review and write specs and stories for the current requirement only. This holds until the team removes this section:

- **Old quotes and users are test data that can be deleted.** Don't backfill them, or make a column nullable or add a fallback or test only to cope with rows saved before it existed. If a migration would fail on old rows, say in the PR that they need deleting first. Reference data (EDPs, base prices, spatial layers) is real, so migrate it properly.
- **Services can be incompatible for a short time while they deploy.** Make a breaking change in one step, with a PR for each service it affects, linked by `Depends-On`. Don't support the old and new contract together, split the change into compatible stages, or plan or ask for a deploy order. Every caller must still be updated: one that no PR updates is a bug.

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
- **Redis** — caching / session store.
- **LocalStack** — emulates AWS S3, SQS, SNS for local dev.

## Submodule pointers

When raising a PR on `nrf-solution`, don't commit submodule pointer updates with feature changes; they're bumped separately once the submodule PRs merge, so the feature diff stays readable.

## Cross-repo PR dependencies & PR descriptions

Before running `gh pr create`, `gh pr edit` or `gh stack`, load the `manage-pull-requests` skill: it covers the title format, keeping descriptions short, no "Test plan" section, the `Depends-On` rules and stacked PRs (use `gh stack`, not `--base`). See [docs/contributing.md](./docs/contributing.md) for the cross-repo `Depends-On` background.

## Symlinks

Create symlinks with relative paths (`ln -s ../relative/path target`); absolute ones break for everyone else and in CI.

## Local dev

- `tilt up` from repo root brings the whole stack up. Hot reload watches `backend/src/`, `frontend/src/`, `impact-assessor/app/`.
- `compose.yml` + `compose/` define the Docker Compose stack.
- Journey tests run locally from the Tilt dashboard (`journey-tests` resource, which runs `run-journey-tests.sh`) against the root `compose.yml` stack.
- `compose.yml` (root, local dev) and `journey-tests/compose.yml` (journey tests, CI) overlap: shared infra services (localstack, redis, postgres, liquibase, cdp-uploader, defra-id-stub) and app env vars (API keys, Defra ID stub, `IMPACT_ASSESSOR_BASE_URL`). When you change one of these in either file, check whether the other needs the same change.
- `check-submodules.sh` reports if any submodule is behind its remote `main`.
- `format.sh` runs formatters for `frontend`, `backend` and `impact-assessor` (not `admin-frontend`).

## Code layout

- Frontend: each route is a Hapi plugin in its own folder under `src/server/`, registered in `src/server/router.js`. Views resolve relative to `src/server/` (`h.view('about/index')` → `src/server/about/index.njk`) and extend `layouts/page.njk`; components are in `src/server/common/components/`. Client JS and SCSS live in `src/client/`, built by Webpack to `.public/`.
- Backend: routes in `src/routes/`, registered in `src/plugins/router.js`; `fetch` is proxy-aware through the global undici agent set in `src/common/helpers/proxy/setup-proxy.js`.
- Both read config through `convict` (`config.get('key.path')`).
