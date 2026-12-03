# Development Workflow

Use [`Design.md`](../Design.md) for project goals and constraints. For backlog items, consult
[`TODO.md`](../TODO.md) and defer to the code and design when the backlog is stale.

## Technical references

- [Architecture](architecture.md) for data models, storage, composables, and authentication.
- [API](api.md) for store, graph, and composable usage.
- [Sync](sync.md) for local storage and Solid Pod synchronization.
- [Priority](priority.md) for weekly filtering and priority scoring.
- [RDF vocabulary](rdf-vocab.md) for predicates and Solid Pod storage locations.

## Worktrees

Keep feature work in a separate worktree. Use the primary checkout on `master` for reading,
quick checks, and repo-wide documentation changes.

```sh
# from the repo root
git worktree add .worktrees/<name> -b <branch>
cd .worktrees/<name>
npm install
```

- Worktrees live under `.worktrees/`, which is excluded from git via `.git/info/exclude`. Don't
  commit them and don't add them to `.gitignore`.
- Name the directory after the branch for clarity.
- When done and merged, remove it: `git worktree remove .worktrees/<name>`; list them with
  `git worktree list`.
- If you drive an OpenCode session, move it into the worktree so edits land there.

## Git conventions

- `master` is the integration branch. Do topic-branch work (`feat/...`, `fix/...`, etc.) in a
  worktree, then merge to `master`. Pushing the `deploy` branch triggers the GitHub Pages
  workflow.
- Commit messages: `type: subject` in the repo's existing style — `feat`, `fix`, `docs`, `chore`,
  `refactor`, `style`, `test` (scoped forms like `fix(feat): ...` exist too). Imperative,
  concise subject.
- One logical change per commit. Squash WIP/fixup commits before merging; don't commit every
  planning or exploration step.
- Keep generated build output (`dist/`) out of commits.

## Build and deploy

Scripts (from `package.json`):

| Command | Purpose |
| --- | --- |
| `npm run dev` | Vite dev server with HMR |
| `npm run build` | Production build (type-check + `build-only`) |
| `npm run build:debug` | Root-path build with source maps |
| `npm run build:ghpages` | GitHub Pages build (generates ClientID, base `/solid-planner/`) |
| `npm run build:vercel` | Vercel build (generates ClientID, root base `/`) |
| `npm run preview` | Serve a built `dist/` locally |
| `npm run build-only` | `vite build` without type-check |

- Base path: GitHub Pages uses `/solid-planner/`; root deployments (Vercel) set
  `VITE_BASE_PATH=/`.
- Keep the app deployable as static pages. For changes that could affect deployment, verify a
  static build locally and confirm in the preview that routing and assets work with the chosen
  base path.

  ```sh
  npm run build:debug && VITE_BASE_PATH=/ npm run preview
  ```

- Deployment: [`.github/workflows/deploy.yml`](../.github/workflows/deploy.yml) runs
  `build:ghpages` and publishes `dist/` to Pages on push to `deploy`. Vercel uses
  `build:vercel`.

## Tests and code quality

- [Vitest](https://vitest.dev/). Tests live under `tests/unit/`, mirroring `src/` paths; mocks
  under `tests/mocks/`; helpers under `tests/helpers/`.
- Add or update Vitest tests when appropriate for the change.
- `npm run test` (once), `npm run test:watch`, `npm run test:coverage`, `npm run test:ui`.
  `vitest.config.ts` excludes `**/.worktrees/**`, so running from the primary checkout does not
  pick up the tests of the worktrees kept underneath it.
- `npm run type-check` (vue-tsc), `npm run lint` (ESLint, auto-fix), `npm run format` (Prettier).
- Composition API only; no comments unless the *why* is non-obvious.

## Browser checks

Use the **playwright** / **playwright-proxy** MCP servers when you need a browser. Point them at
the dev server (`npm run dev`, typically `http://localhost:5173/solid-planner/`) or a `preview`
build. Do not install or launch a browser, Playwright, or CDP yourself. When using Playwright
MCP over HTTP, retain the session ID and close the browser and session when the checks end,
including after failures. An abandoned session can keep the browser profile locked.

For significant UI work, inspect the existing screen before choosing a direction, check
substantial layout or interaction changes as you go, and verify the final affected flows at
relevant viewport sizes. Use judgment for minor edits. If MCP is unavailable, report which
visual checks you could not perform.

## Data and documentation

SoLiD Planner is already used in production. Larger changes are welcome when they serve the
task. Preserve or safely migrate existing data and ask for approval before changes that risk
data loss or a difficult migration.

When a change affects architecture, the data model, storage, sync, priority, or RDF vocabulary,
update the corresponding [technical references](#technical-references) in the same change.
Record new agent conventions and gotchas here. A reference can appear here and in the README
when both audiences need it.

## Environment

- Node 20 (CI uses 20), npm.
- TypeScript type-checking via `vue-tsc` (see `tsconfig.*.json`).
