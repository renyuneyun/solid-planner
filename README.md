# SoLiD Planner

[![Vercel](https://img.shields.io/badge/Deployment-Vercel-black?logo=vercel)](https://solid-planner.vercel.app/)
[![GitHub Pages](https://img.shields.io/badge/Deployment-GitHub%20Pages-black?logo=github)](https://renyuneyun.github.io/solid-planner/)
[![GitHub](https://img.shields.io/badge/GitHub-repo-blue?logo=github)](https://github.com/renyuneyun/solid-planner)

SoLiD Planner is a local-first task app for weekly planning. Open **Weekly Planner** to see what to focus on next, or **All Tasks** to manage your full list. You can use it without an account and connect your own [Solid Pod](https://solidproject.org/) to sync across devices.

## Features

- **Focus Now and This Week** organize tasks using start dates, explicit deadlines, and estimated targets. Open **Upcoming** to see scheduled work in the next four weeks.
- **Quick capture** saves a task by title directly from Weekly Planner. Use task details to add dates, notes, and subtasks.
- **Status filtering** in All Tasks shows matching tasks and subtasks. Select **All statuses** to return to the task tree.
- **Postpone and Undo** let you set aside a focus task temporarily or reverse your latest completion or postponement. Find postponed tasks in their own section.
- **Subtasks and carryover** keep parent context visible on focused subtasks and flag work with timing from the preceding week.
- **Local storage and optional Solid sync** keep tasks in IndexedDB on this device. When signed in, the app syncs task data as RDF with your Pod in the background.

> This early-stage project makes extensive use of AI-assisted development.

## Tech Stack

- **Framework:** Vue 3, Vue Router, Pinia — TypeScript throughout
- **UI:** PrimeVue 4, Tailwind CSS 4
- **Data / Solid:** IndexedDB via `idb`, Soukai + soukai-solid (RDF ORM), @inrupt/solid-client
- **Build:** Vite 5
- **Tests:** Vitest

## Getting Started

```sh
npm install
npm run dev       # start dev server with HMR
```

### Building

The default base path is `/solid-planner/` (set in `vite.config.ts` for GitHub Pages). Override it with `VITE_BASE_PATH` when deploying to a root path (e.g. Vercel):

```sh
npm run build                              # production build (GitHub Pages, base = /solid-planner/)
VITE_BASE_PATH=/ npm run build            # production build at root path (Vercel)

# Debug build with source maps, then preview locally at root:
npm run build:debug && VITE_BASE_PATH=/ npm run preview
```

### Testing

```sh
npm run test           # run all tests once
npm run test:watch     # watch mode
npm run test:coverage  # with coverage report
npm run test:ui        # Vitest UI dashboard
```

### Code Quality

```sh
npm run lint           # ESLint with auto-fix
npm run format         # Prettier
npm run type-check     # TypeScript check only (no emit)
```

## Project Docs

- [`Design.md`](Design.md) — architecture, goals, and future plans
- [`TODO.md`](TODO.md) — backlog and roadmap
- [`docs/development.md`](docs/development.md) — development, deployment, and browser checks
- [`docs/architecture.md`](docs/architecture.md) — data model, storage layers, composables, and authentication
- [`docs/api.md`](docs/api.md) — store, graph, and composable reference
- [`docs/priority.md`](docs/priority.md) — weekly relevance and priority rules
- [`docs/sync.md`](docs/sync.md) — local storage and Solid sync
- [`docs/rdf-vocab.md`](docs/rdf-vocab.md) — RDF predicates and Solid Pod storage location
