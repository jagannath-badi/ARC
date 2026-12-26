# ARC Frontend and Local Development

The React/TypeScript workbench owns the **Botanical Intelligence (Phase 6.3)** interface, composer and image interactions, Markdown/KaTeX rendering (with literal currency escaping), native scientific visuals, browser voice, and browser-local sessions. TypeScript handlers in `api/` own inference, deterministic routing, knowledge permission enforcement, and server-side access policy. Browser-safe contracts and pure helpers live in `shared/`.

## Run Locally

Requires **Node.js 22.12+** and **npm**. Copy `../.env.example` to `../.env` for model-backed replies, then from this directory run:

```sh
npm ci
npm run dev
```

Open the loopback URL printed by Vite. Its development middleware serves the frontend and runs the local API handlers without an account or external database. Supported deterministic calculations work on loopback even when both provider channels are unconfigured.

| Channel | Server variables |
| --- | --- |
| Text | `ARC_TEXT_API_KEY`, `ARC_TEXT_BASE_URL`, `ARC_TEXT_MODEL` |
| Vision | `ARC_VISION_API_KEY`, `ARC_VISION_BASE_URL`, `ARC_VISION_MODELS` (comma-separated ordered list) |

Corresponding `OPENAI_*` and `OPENROUTER_*` aliases are accepted only when all canonical settings for that channel are absent. Optional `ARC_ENABLE_PROVIDER_VISUALS=true` enables non-strict provider-emitted visual blocks (defaults to disabled). Keep credentials strictly server-side; never expose them via `VITE_*` variables or browser code.

## Verify Changes

| Command | Purpose |
| --- | --- |
| `npm run lint` | Run Oxlint across 161 files. |
| `npm run build` | Type-check (`tsc -b`) and build the production bundle (`vite build`). |
| `npm run preview` | Preview the built frontend (blocks inference by design). Use `npm run dev` for local inference. |
| `npm test` | Run all 62 TypeScript regression suites (`node --import ./tests/ts-resolve.mjs --test "tests/*.test.ts"`). |
| `npm run test:fixes` | Run the consolidated verification script (`scripts/verify-fixes.mjs`). |
| `npm run test:audit` | Run the 29-scenario Phase 7 audit suite (`scripts/phase7-audit-suite.mjs`). |
| `node --test tests/browser/reliability-ui.test.mjs tests/browser/session-integrity.test.mjs` | Run UI reliability and session-integrity browser tests against `dist/` with headless Edge CDP and synthetic APIs (build first; override executable via `ARC_BROWSER_PATH`). |
| `node --test tests/browser/s6d-2-voice.test.mjs` | Run the 16-scenario voice lifecycle suite against `dist/` with synthetic speech and mock APIs. Set `ARC_NATIVE_SPEECH=1` for an optional local-voice probe or `ARC_NATIVE_SPEECH=only` to run that probe alone. |

Use mocked providers for automated checks. Live provider testing requires explicit authorization and bounded quota.

## Voice & Storage Notes

- Push-to-Talk appends finalized speech to the editable composer. Live starts from an empty draft with no draft attachments, alternating between listening and speaking and pausing for review when a turn cannot finish cleanly. Browser/OS speech services may process audio remotely.
- Up to four `JPG`/`PNG`/`WebP`/`GIF` images are accepted per turn within request-body budgets. Archived document attachments remain untouched in browser storage and appear as unavailable when referenced.
- Default response style is `'natural'` (with `'academic'`, `'guided'`, `'concise'`, and `'engineer'` available in Settings).
- Serverless handlers and `vite preview` block inference (`HTTP 503`, `RATE_LIMIT_UNAVAILABLE`). Do not enable hosted inference until deployment-level access control and distributed quotas are verified across all routes.

See [Architecture & Security](../docs/ARCHITECTURE.md), [Licensing](../THIRD_PARTY_NOTICES.md), and [Contributing](../CONTRIBUTING.md).
