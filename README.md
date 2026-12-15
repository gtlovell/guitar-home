# Guitar Home

Web-based personal electric guitar practice studio built for intermediate-to-advanced players working on instrumental funk, rock, jazz-fusion, and smooth jazz.

Core practice loop: **pick material -> learn it -> play it -> get measured feedback -> get a plan for the next session**.

## Architecture

| Layer | Location | Responsibility |
| --- | --- | --- |
| **Pure Domain Core** | `src/core/` | Zod schemas (`LessonDocument`, 21 PRD entities), SQLite migrations & repository abstractions, music theory, DSP analysis, playability solver, scoring, and spaced repetition. **Zero React, Next.js, DOM, or Node-only dependencies.** |
| **Web Studio App** | `src/app/`, `src/components/` | Next.js App Router dark-first workspace with six top-level routes (`Today`, `Songs & Lessons`, `Drills`, `Improv`, `Progress`, `Audio & Settings`), persistent transport dock, and global keyboard shortcuts. |
| **Client Runtime** | `src/lib/` | Transport state store synchronized with the audio clock, OPFS binary asset store, and browser audio/worklet helpers. |
| **Local Server Routes** | `src/server/`, `src/app/api/` | Local SQLite persistence, filesystem binary asset store, ML worker health/job bridge, and future server-side AI provider proxy. |

### Cross-Origin Isolation

`next.config.ts` sets `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` on all routes so Chromium enables `SharedArrayBuffer` for `AudioWorklet` ring buffers and SQLite WASM on OPFS.

### Local ML Worker Contract (`ml-worker/`)

Heavy local models (`HT-Demucs htdemucs_6s`, `BS-RoFormer`, `Beat This!`, `Spotify Basic Pitch`) run in an optional local Python/FastAPI sidecar service (default `http://127.0.0.1:8765`, configured via `ML_WORKER_URL`). When the worker is offline, the studio indicates `Offline - Browser fallback` and falls back to browser-side tools where available.

### Strict AI Model Policy

Guitar Home allows **OpenAI, Google Gemini, xAI/Grok, and open/local models only** behind a swappable server-side `AIProvider` interface with structured Zod outputs and `AIUsage` cost tracking.

**Anthropic / Claude packages, models, and APIs are strictly prohibited** and enforced via ESLint (`no-restricted-imports`), the `AIUsage` schema enum, and `npm run check:policy`.

## Getting Started

```bash
cp .env.example .env.local
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

## Quality Gates

```bash
npm run check:policy  # Verify strict AI provider policy
npm run lint          # ESLint + pure-core boundary checks
npm run typecheck     # Strict TypeScript (tsc --noEmit)
npm run test          # Vitest unit & schema/SQLite migration tests
npm run test:e2e      # Playwright E2E navigation, shortcuts & headers tests
npm run build         # Production Next.js build
```
