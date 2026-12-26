# ARC — Academic Reasoning Workspace

ARC is an individually developed, non-commercial engineering portfolio prototype for **Electronics and Telecommunication Engineering (ETC/ECE)** learning, conceptual reasoning, circuit analysis, and scientific problem-solving. It uses mathematics, physics, and programming where they support ETC/ECE workflows.

## Capabilities

- **Text and multimodal assistance:** Conceptual explanations, worked derivations, circuit schematics, and hardware photographs (`JPG`, `PNG`, `WebP`, `GIF`, up to 4 images per request within body-size limits). Follow-up turns retain bounded conversation context and the active image until ejected or reset.
- **Deterministic computation & verification:** Typed, unit-aware calculations for supported ETC formulas with case-sensitive SI prefixes (`mΩ` vs. `MΩ`), dimensional checks, peak/RMS distinctions, and physical applicability guards. Unsupported claims remain unverified without artificial confidence badges.
- **Curated ETC knowledge pack (v1.3.0):** Bounded lexical retrieval over **43 reviewed entries** across 9 domains (`network_theory`, `digital_electronics`, `electromagnetics`, `electronic_devices`, `analog_electronics`, `signals_and_systems`, `embedded_systems`, `practical_electronics`, `engineering_mathematics`), with fail-closed source-permission enforcement. Two `pending_review` entries remain unindexed with zero sources.
- **Seven native visual categories:** Scientific charts, signal waveforms, circuit diagrams, block diagrams, flowcharts, comparison cards, and interactive engineering calculators rendered natively in React/SVG (no arbitrary executable HTML/JS from model output).
- **Botanical Intelligence workbench:** React, TypeScript, Vite, Tailwind CSS, Markdown with safe KaTeX math and currency escaping, SSE streaming with cancellation, browser Web Speech dictation/Live/read-aloud, and browser-local IndexedDB persistence (`localStorage` and volatile-memory fallbacks).

## Known Limitations

- **Finite deterministic coverage:** Supported formula checks cover a bounded subset of ETC problems. ARC does not perform physical measurements, continuity tests, or SPICE circuit simulation.
- **Pure-lexical retrieval:** Knowledge retrieval uses lexical/symbol matching (`MIN_RELEVANCE_SCORE = 6.0`) with no embeddings. Domain-phrased questions retrieve well (9/9 tested), while indirect conceptual paraphrases without overlapping indexed terms may miss (6/9 tested missed with zero wrong-domain false positives).
- **Unverified live-model accuracy:** Automated tests run deterministically or against mocked/synthetic providers. Live-model conversational quality, latency, and real-world multimodal accuracy (e.g. `docs/S6D-5-CONVERSATIONAL-ACCEPTANCE.md`) have not been run in this release-readiness pass.
- **Browser-local state:** History belongs to the browser profile and origin; clearing site data removes it. No account system, external database, or cloud sync exists.
- **Hosted inference blocked:** Serverless handlers and `vite preview` fail closed (`HTTP 503`, `RATE_LIMIT_UNAVAILABLE`) because distributed rate limiting and live deployment-level authentication are not verified.

## Quick Start (Local Development)

Requires **Node.js 22.12+** and **npm**.

```sh
cp .env.example .env
# Edit .env with your own server-side credentials if you want model-backed replies.
# Leave unset to run supported deterministic calculations with zero provider calls.

cd frontend
npm ci
npm run dev
```

Open the loopback URL Vite prints. Startup requires no account or external database.

### Environment Configuration

Copy [.env.example](.env.example) to `.env` (never commit real `.env` files). Credentials are read strictly server-side — never expose them in `VITE_*` variables or browser code.

| Channel | Canonical server variables |
| --- | --- |
| Text | `ARC_TEXT_API_KEY`, `ARC_TEXT_BASE_URL`, `ARC_TEXT_MODEL` |
| Vision | `ARC_VISION_API_KEY`, `ARC_VISION_BASE_URL`, `ARC_VISION_MODELS` (comma-separated ordered list) |

Temporary legacy aliases (`OPENAI_*` / `OPENROUTER_*`) are accepted only when all canonical variables for that channel are unset. Optional `ARC_ENABLE_PROVIDER_VISUALS=true` enables non-strict provider-emitted visual blocks (defaults to disabled). Retired variables (`GEMINI_API_KEY`, `GEMINI_MODEL`, `APP_URL`, `DATABASE_URL`) are no longer supported.

## Verification

Run from `frontend/`:

```sh
npm run lint         # Oxlint (0 warnings, 0 errors)
npm run build        # tsc -b && vite build
npm test             # Full TypeScript suite (62 suites, 532 tests)
npm run test:fixes   # Consolidated regression script
npm run test:audit   # Phase 7 audit suite (29 scenarios)
```

Browser regression suites (`tests/browser/reliability-ui.test.mjs`, `session-integrity.test.mjs`, `s6d-2-voice.test.mjs`) run against the built `dist/` bundle with headless Chromium/Edge and synthetic API/speech mocks (see [frontend/README.md](frontend/README.md)).

### Latest Verified Baseline (Local, Mocked / Deterministic)

- `npm audit`: **0 vulnerabilities** (Vite 8.3.8, `parse5` 8.1.1, `katex` override eliminating nested 0.16.x)
- `npm test`: **532 passed, 0 failed, 0 skipped** (62 suites; draft PNG-fixture eval datasets and their 2 dependent test files are excluded locally pending separate ownership records)
- `npm run test:fixes`: **exit code 0**
- `npm run test:audit`: **29 passed, 0 failed**
- `npm run lint`: **0 warnings, 0 errors** (161 files)
- `npm run build`: **passed** (pre-existing >500 kB Vite warning on `index-*.js`, ~611 kB)
- Browser tests (Edge CDP, synthetic APIs/speech): `reliability-ui` + `session-integrity` **13/13 passed**; `s6d-2-voice` **16/16 passed**; local `vercel.json` CSP probe **0 violations**

## Privacy, Security, and Deployment

- Browser requests go only to same-origin `/api/*` handlers. Configured upstream AI providers receive the turn data needed to answer requests; review your provider's retention policies before submitting sensitive material.
- Browser speech recognition or OS voices may use remote browser/vendor services.
- `frontend/vercel.json` defines HTTP security headers including a strict `Content-Security-Policy` (`script-src 'self'`; `'unsafe-inline'` scoped to `style-src` for React inline styles and KaTeX layout), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Cross-Origin-Opener-Policy`, `Permissions-Policy` (allowing `microphone=(self)` for voice), and `Cache-Control: no-store` on `/api/*`.
- **Unverified live deployment:** Header emission on Vercel, custom-domain HSTS, preview/production deployment authentication, and live Google Fonts loading under CSP have **not** been verified on a hosted deployment. Do not enable hosted inference until deployment-level protection and distributed quotas are verified across all routes.

See [SECURITY.md](SECURITY.md) for vulnerability reporting and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for system design.

## Licensing & Attribution

- **ARC software:** [MIT License](LICENSE) — Copyright (c) 2026 Jagannath Badi.
- **Knowledge-pack content (`etc-knowledge-v1.json`, v1.3.0):** **NOT** licensed under MIT. Contains 39 permissive/public-domain occurrences (`CC BY 4.0`, `CC BY 3.0`, `CC BY 1.0`, NIST Public Domain) and **11 ShareAlike occurrences** (`CC BY-SA 4.0` / `CC BY-SA 3.0`) governed separately under [LICENSE-CONTENT.md](frontend/api/_lib/knowledge/data/LICENSE-CONTENT.md).
- **Third-party notices, fonts, dependencies, and excluded files:** See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
- **Contributing:** See [CONTRIBUTING.md](CONTRIBUTING.md).
