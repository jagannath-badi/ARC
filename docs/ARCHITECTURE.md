# ARC — System Architecture

ARC is an individually developed engineering portfolio prototype for academic learning, scientific problem-solving, and electronics reasoning. ETC/ECE is the primary domain, with mathematics, physics, and programming used where they support it. ARC covers supported learning and laboratory tasks, with finite deterministic and visual recognition capabilities.

## Current implementation

The current prototype includes account and database removal, image-only attachments, a consolidated backend, and browser voice. Hosted deployment protection remains unverified.

| Area | Current implementation | Target |
| --- | --- | --- |
| Workbench | React, TypeScript, Vite, Tailwind, and Botanical Intelligence (Phase 6.3). Text, images, browser voice, Markdown/KaTeX (with currency escaping), native visuals, and local sessions. | Preserve the interface and core workflows. |
| Inference | `/api/chat` and `/api/analyze` share the ETC orchestrator and modality-aware provider gateway. | Preserve deterministic routing and bounded provider execution. |
| Access and hosting | The account-free workbench enables bounded inference only in loopback Vite development. Serverless handlers and Vite preview block inference. | Use verified deployment-level access before enabling any live hosted demonstration. Keep upstream calls disabled in the public showcase. |
| Files and context | JPG, PNG, WebP, and GIF previews and attachments, pasted text, and bounded conversational context. The backend accepts up to four images per turn. | Preserve image provenance and attachment limits. |
| Persistence | IndexedDB sessions and artifacts with lighter localStorage and volatile-memory fallbacks. Existing unowned sessions remain visible. Previously account-owned records stay in browser storage outside the account-free history. | Browser-local history and image artifacts with no external database, remote Vault, or synchronization. |

## Module responsibilities

| Location | Responsibility |
| --- | --- |
| `frontend/src/` | Workbench, composer, attachment lifecycle, context selection, API client, stream handling, browser voice, and presentation. `utils/sessionStorage.ts` manages browser persistence. |
| `frontend/shared/` | Browser-safe request, response, and visual contracts, plus pure helpers shared across the boundary. |
| `frontend/api/` | Thin TypeScript handlers for validation, access enforcement, cancellation, and HTTP responses. Vite middleware invokes handlers locally. Vercel is the target serverless host. |
| `frontend/api/_lib/orchestration/`, `context/`, `prompts/`, `multimodal/` | Coordinate turns, assemble bounded context, prepare evidence, select capabilities and visuals, and build runtime instructions. |
| `frontend/api/_lib/providers/`, `security/` | Configure and invoke text and vision channels, normalize provider failures, bound requests, and enforce access and usage policy. |
| `frontend/api/_lib/computation/`, `verification/`, `knowledge/` | Execute supported calculations, check claim and input provenance, and retrieve curated academic references. |

## Request flows

- **Text.** The composer sends the prompt and bounded context using `model: 'auto'`. `/api/chat` applies access checks and validates the request before orchestration. The orchestrator can answer supported standalone calculations directly. Other turns can use relevant lexical knowledge retrieval and configured text inference. Text can stream using server-sent events with distinct progress, content, completion, and error events. Cancellation can propagate from the browser or a closed connection to backend work.
- **Images.** An attached image or a relevant follow-up referencing the active image routes to `/api/analyze`. The server validates the image and request, prepares visual evidence, and sends usable image data and relevant context to the configured vision channel. The current handler responds with JSON. The supplied image and actual inspection establish provenance, while ambiguous labels or connections require explicit uncertainty. Pasted text follows the ordinary text path. The browser rejects unsupported attachment types and bounds image transport. The server checks MIME declarations, container bytes, dimensions, provenance references, and aggregate size.
- **Voice.** ARC retains Web Speech for browser recognition and synthesis. Dictation appends finalized speech to the editable composer. S6D-2 requires an explicit Start or Resume action for Live microphone authorization. Live finalizes one transcript, uses the ordinary request pipeline, waits for eligible playback to finish, and then can rearm within that session. Cancellation, reset, loss of visibility, and unclean terminal states can stop or pause the cycle. Typed Auto-Speak, manual read-aloud, and voice previews carry no microphone authority. Only requests submitted by the active Live transcript callback carry the `delivery: 'live'` preference.
- **Speech preparation.** S6D-3 uses `speechText.ts` to prepare the same finalized answer for playback. It preserves supported mathematical notation, scientific units, signs, and qualifiers, and refers the listener to the display for unsupported expressions, tables, and code. The picker uses browser-reported voices and locality. Automatic selection prefers local English voices. ARC can try one compatible local voice after an eligible error before playback starts. Browser and device support vary, and recognition or potentially remote voices may use browser or operating system services. ARC has no speech API route and excludes heavyweight neural speech engines and model-based speech rewriting.

Text and vision use separate server-side OpenAI-compatible configurations. Canonical `ARC_TEXT_*` and `ARC_VISION_*` settings take precedence over their respective `OPENAI_*` and `OPENROUTER_*` aliases without mixing credentials or endpoints. Vision candidates are ordered. Preserve validation, provider deadlines, request and output budgets, and bounded fallback among compatible configured candidates before content is emitted. Report completed, truncated, interrupted, and unavailable outcomes accurately.

**Health.** `/api/health` reports the runtime access policy, rate-limit status, and configuration counts for text and vision. It returns HTTP 503 when inference is blocked, including on Vite preview and serverless. Channel metadata describes configuration and requires no provider calls.

## Adaptive conversation

S6D-4 keeps the ETC/ECE specialization and permits ordinary conversation. A local classifier guides responses to greetings, acknowledgments, casual exchanges, technical questions, follow-ups, and rechecks. Pure social turns skip the calculation router and academic retrieval. Short follow-ups and corrections use relevant recent turns. Explicit topic changes clear prior history for that request and form a boundary for later turns. Inferred topic changes retain a short recent window. The browser excludes failed and incomplete answers from inference history and uses the server's existing bounds of 12 messages and 16,000 characters, with 8,000 characters per message. Prior assistant answers are conversational context. Current user inputs, curated references, and calculated evidence retain their own provenance. Social turns preserve active-image focus for image-dependent follow-ups.

The existing style, depth, and presentation preferences guide the shared text and vision prompt. Explicit brevity and detail requests take precedence over defaults. Simple questions call for direct answers. Conceptual replies emphasize cause and effect. Troubleshooting distinguishes observations, possible causes, and targeted diagnostics. Plain-text requests suppress native visuals, while applicable visual requests can use validated native blocks. The prompt discourages unrequested ASCII schematics and invented labels or connections. Academic works and locators are available for attribution, with internal record identifiers kept on the server. Provider metadata remains available in response records, and the workbench displays ordinary progress and completion information.

The validated Live delivery hint changes answer formatting and depth only. Live defaults to concise, speakable prose and supports explicit requests for longer explanations. Typed, dictated, and read-aloud workflows use ordinary written guidance. Supported standalone calculations use the existing deterministic route and may use a compact rendering for Live or a short-answer request. The established calculation checks and provider fallback policy continue to apply. No classification, refinement, or speech generation call is added.

## Deterministic computation, knowledge, and native visuals

The calculation engine interprets supported tasks from original user quantities, normalizes compatible units, and applies formula-domain and physical applicability checks before producing results. S6D-1 preserves complete scientific expressions across typed and transcribed inputs, including case-sensitive prefixes, signs, and original source spans. Ambiguous values, compound resistor descriptions, and unsupported representations request clarification where applicable. Verification checks supported claims against trusted inputs, calculations, or identified evidence. Numerical agreement, physical applicability, and grounding are distinct checks. Unsupported claims remain unverified. Express uncertainty in ordinary language without confidence badges.

The versioned ETC pack (`v1.3.0`, 45 entries: 43 `reviewed` and indexed, 2 `pending_review` unindexed with zero sources) supplies bounded lexical context enforced by fail-closed permission filtering (`frontend/api/_lib/knowledge/provenance.ts`). Keep personal inputs and conversation history outside the shared pack. Preserve per-record attribution and locators. The current pack holds **50 source occurrences** across 12 unique works: **37** `documentation_open_license` (`CC BY 4.0`, `CC BY 3.0`, `CC BY 1.0`), **1** `dataset_open_license` (`QUDT.org`, `CC BY 4.0`), **1** `public_domain_government` (`NIST SP 330`), and **11** `documentation_sharealike` (`CC BY-SA 4.0` from Ellingson *Electromagnetics* Vols. 1–2 and *Mastering the FreeRTOS Real Time Kernel*; `CC BY-SA 3.0` from *Free Range VHDL*). ShareAlike prose is licensed separately from ARC's MIT software license; no `CC BY-NC`, `CC BY-NC-SA`, or unverified sources are allowed into runtime indexing or prompt ingestion. [Source records](../frontend/api/_lib/knowledge/data/etc-knowledge-v1.json) · [Content license](../frontend/api/_lib/knowledge/data/LICENSE-CONTENT.md) · [Third-party notices](../THIRD_PARTY_NOTICES.md)

Structured visual blocks are validated against shared contracts before native React/SVG rendering. The seven categories are scientific charts, signal waveforms, circuit diagrams, block diagrams, flowcharts, comparison cards, and engineering calculators. Interactive calculators evaluate registered formulas locally using validated fields. Keep arbitrary expressions, HTML, and executable markup outside the visual payload contract.

## Browser-local persistence

The browser owns session history and stored artifacts. Preserve save, restore, and delete with clear fallback durability. Draft attachments clear on send, while an active image remains available for relevant follow-ups until ejected or reset. Revoke object URLs on replacement, ejection, reset, and unmount. The workspace reads the existing IndexedDB stores and localStorage key in place. Existing document records stay in storage on restore and save. The workbench skips their contents and reports old document references as unavailable. It lists, restores, updates, and deletes unowned archives. Previously account-owned archives and their artifacts remain in storage and outside the workspace, with no account-data import in S2. The browser profile and origin determine the available history. A localStorage save keeps a limited snapshot. Volatile saves last for the current page.

## Target deployment security

The target is Vercel Hobby with a **₹0 infrastructure cost goal**, subject to hosting and provider quotas. It uses the existing frontend, TypeScript serverless backend and configured providers, with no external database, custom authentication, or sync.

| Mode | Required behavior |
| --- | --- |
| Public showcase | Serve the portfolio workbench, local tools, or clearly labeled examples. Deny upstream provider use at the server boundary on every path, including direct API calls and alternate routes. Keep provider credentials out of the showcase deployment. |
| Protected demonstration | Allow inference only after verifying deployment-level protection for the specific deployment, including its pages, direct API endpoints, alternate URLs/aliases, and any exceptions. Verify anonymous denial and authorized access before enabling provider credentials. Fail closed if protection or configuration is uncertain. |

Vercel announced support for **All Deployments** with Vercel Authentication on every plan, including production. Confirm actual protection on the chosen project and URLs before relying on it. [Vercel deployment protection announcement](https://vercel.com/changelog/protect-production-deployments-for-free-on-every-plan)

`frontend/vercel.json` defines HTTP security headers including a `Content-Security-Policy` (`default-src 'self'`; `script-src 'self'`; `'unsafe-inline'` scoped to `style-src` for React inline styles and KaTeX layout; `fonts.googleapis.com` / `fonts.gstatic.com`; `img-src 'self' data: blob:`; `connect-src 'self'`; `frame-ancestors 'none'`), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Cross-Origin-Opener-Policy: same-origin`, `Permissions-Policy` (allowing `microphone=(self)` for voice), and `Cache-Control: no-store` on `/api/(.*)`. These headers were verified locally against `dist/` in headless Edge CDP (0 CSP violations), **not** on a live Vercel deployment.

Keep credentials server-only and endpoints operator-controlled. Validate request shape, content and image sizes, history depth, and output budgets. Enforce timeouts, cancellation, bounded concurrency and fallback, and deployment/provider quota controls. Preserve safe rendering, sanitized errors, and data-minimized logs. Process-local counters do not provide distributed rate limiting. Disclose which data leaves the browser for inference or speech and avoid unsupported security, retention, or licensing claims.

## Migration and verification evidence

S2 removes the ARC accounts, tokens, Neon integration, and remote Vault routes. S3 removes PDF.js and its worker, document extraction and retrieval, and the retired `/api/learn` stub. Typed and pasted text, Markdown responses, curated ETC knowledge, and browser-local archives remain available. S4 removes the backend rollback switch and adapters, the native Gemini SDK, the unused model catalog, and the stub speech routes. S4 also removes the Phase 1.2 development-only live smoke script. Hosted access verification remains a separate stage.

### S3 regression changes

- Retired 13 TypeScript cases for document retrieval, page selection, document citations, and document-only envelope wiring. These were in the Phase 4 artifact and multimodal suites and the Phase 6A, 6B, 6D, and 6G suites. Mixed cases in those suites and the Phase 2B, 2D, 3, 4 practical/vision, and 6H–J suites now exercise uploaded-image provenance, pasted excerpts, storage, recovery, accessibility, and scientific applicability.
- Retired the document-only checks in `test:fixes` with IDs 19–30, 34, 41, 44, 46–50, 52, and 103–106. Its remaining checks exercise the supported image and text workflows. The audit suite retired P7-REG-01 and P7-REG-06–09 for extraction and page routing, and P7-DOC-01–03 for document citations.
- Added handler checks for unsupported attachment types and legacy-shaped requests, distinct images with provenance, and workbench lifecycle checks for unsupported drafts, archived references, and image-dependent follow-ups. Extended the IndexedDB save test to verify that resaving a session preserves its old document row.

### S4 regression changes

- Retired the Phase 6F backend-mode switch test and Phase 6G B4 rollback adapter test. Adapted the Phase 6C, 6F, and 6G handler checks to the sole gateway. These still exercise health, direct and production inference denial, request validation, privacy, and resource limits. Multi-image routing remains covered by the Phase 6C handler test.
- Retired historical fix 9 for native Gemini and OpenAI Vault prompt parity. Adapted fixes 6, 10–13, 15–16, 39, and 51 to the active configuration, gateway, prompt builder, evidence assembly, and sanitizer. Fix 18 retains its routing checks. Ordered fallback, stream interruption and cancellation remain covered by the TypeScript provider suites.
- Markdown and KaTeX JavaScript loads when the first assistant response renders. Vite still flags the main chunk at its default 500 kB threshold.

### S6A integration acceptance

S6A verified the loopback workbench with production handlers, mocked text and vision providers, and desktop and mobile viewport checks in Edge. The run covered streaming, cancellation, failure recovery, image provenance and ejection, IndexedDB save and restore, browser speech integration with mocked speech APIs, Markdown and KaTeX, and all seven native visual categories. An explicit reference to “that image” now routes to vision while the image is active, with an unavailable-image response after ejection.

The final run passed 200 regression tests, 93 historical fix checks, and 55 audit checks. Lint reported zero errors and warnings. The production build passed with its main-chunk size warning. Strict TypeScript checking passed for production backend and shared modules. The retained tests produced 11 pre-existing type diagnostics. Production preview served the workbench and returned HTTP 503 on health, chat, chat streaming, and analysis with both mock provider channels configured. The mock received zero requests.

Live browser speech behavior depends on the device and browser. Hosted deployment protection still needs verification for the specific deployment and its reachable URLs before hosted inference can be considered. Live provider checks require explicit authorization and bounded quota.

The November 25, 2026 static source reviews recorded earlier issues in unit conversion, model-derived inputs, citation verification, and document and persistence behavior. Those findings and the recorded 184-check baseline remain historical regression evidence and require reproduction against the current checkout. The legacy documents describe earlier design assumptions and do not determine current behavior. No application tests or deployment checks were run for S0. [Architecture archive](ARCHITECTURE-LEGACY.md) · [Agent guidelines archive](AGENTS-LEGACY.md) · [Phase 7 suite](../frontend/scripts/phase7-audit-suite.mjs)

### S6D software acceptance and verification

S6D-1 scientific input integrity, S6D-2 Live authorization and lifecycle, and S6D-3 speech preparation and voice selection entered S6D-4 with independent software acceptance. Their regression suites remain in the checkout.

S6D-4 passed 324 TypeScript regression tests, including eight new cases exercising production context selection, orchestration, chat and analysis handlers, native visuals, trust boundaries, completion states, and provider-call budgets with mocks. The 93 historical fix checks and 55 audit checks passed. Strict TypeScript checking passed for production frontend, backend, and shared code and the new suite. Lint passed with zero errors and warnings. The production build passed with the existing main-chunk size warning. [S6D-4 regressions](../frontend/tests/s6d-4-conversation.test.ts)

The built workbench passed 15 scenarios in Edge with synthetic browser speech and API responses. The run covered Live versus typed and dictated requests, manual playback, cancellation and incomplete replies, image continuity through an acknowledgment and ejection, local archive restore, and KaTeX rendering. [Browser regression suite](../frontend/tests/browser/s6d-2-voice.test.mjs)

Live model fluency, spoken scientific explanations on real devices, microphone behavior under real acoustic conditions, and hosted access protection remain separate acceptance work. S6D-4 used no live inference. The S6D-5 script is prepared and unrun. [Conversational acceptance script](S6D-5-CONVERSATIONAL-ACCEPTANCE.md)

### C1 verification consolidation

- Retired the legacy client-side `frontend/src/verification/` module (`verifyCandidateResponse()`, `safeEvaluateMath`, multi-discipline `FORMULA_REGISTRY`, and `unitUtils`), its `src/api.ts` re-export, its invocation in `requestLifecycle.ts`, and the confidence-badge / telemetry drawer UI in `DiagnosticFeed.tsx` and `ArcCommandPalette.tsx` copy.
- Established `frontend/api/_lib/verification/` as the sole authoritative verification pipeline: supported deterministic and AI-assisted ETC calculations emit `correction` notices on discrepancies while unsupported conceptual claims and uploaded images remain unverified without artificial confidence badges.
- Preserved backward compatibility in `sessionStorage.ts` and `DiagnosticFeed.tsx` (`DisplayMessage.metadata` index signature) so archived sessions containing legacy `metadata.verification` remain readable, restorable, and deletable without rendering obsolete badges.
- Migrated `phase7-audit-suite.mjs` and `verify-fixes.mjs` verification/unit/formula checks to `api/_lib/verification/verifier.ts`, `api/_lib/computation/units.ts`, `api/_lib/computation/formulas.ts`, `api/_lib/computation/router.ts`, and `api/_lib/computation/engine.ts`, retiring the obsolete client JS AST evaluator (`P7-MATH-*`, `TEST 83, 85–90, 113–117`), non-ETC multi-discipline checks (`P7-VERIF-05`, `P7-ACAD-01–02, 06–14`, `TEST 94, 98–102`), client telemetry checks `TEST 109` and `110`, and the legacy image-badge check `TEST 119`.

### C2 conversational intelligence and response integration

- Updated default response style from `'academic'` to `'natural'` across `App.tsx`, `AiCoreSettingsModal.tsx`, and `validation.ts`, while preserving all saved valid preferences and all five `ArcResponseStyle` options.
- Separated plain-language register (`requestsPlainLanguage()` in `shared/conversation.ts`) from response length (`requestedResponseDepth()`), so `"Make it simpler."`, `"Simplify this."`, `"Explain in simple words."`, `"In simpler terms."`, and `"Explain like a beginner."` adapt language without blocking explicit detailed requests such as `"Explain in detail, but use simple language."`.
- Refined `etcPrompts.ts` and `etc-knowledge-v1.json` (`ana_rc_cutoff_frequency`) with flexible conversational length expectations (50–100 words for basic definitions, 30–80 words for short causal follow-ups, 20–50 words for ordinary simplification), anti-restart/anti-template guidance, and explicit RC loading direction (`R_L` vs. `R_s`), `|X_C| = R` vs. `Z_C = R`, and asymptotic-vs-corner distinctions.

### Open-source readiness baseline (Stages 1–5)

- **Stage 1 (Dependencies):** Patched Vite to `~8.3.8`, aligned `parse5` via `hast-util-from-html`, and added `"overrides": { "katex": "$katex" }` eliminating nested `katex@0.16.x`. `npm audit` reports **0 vulnerabilities**.
- **Stage 2–2.2 (Knowledge compliance & expansion):** Implemented fail-closed permission enforcement (`provenance.ts`), removed NC-SA references, restored full core coverage, and expanded to `v1.3.0` (45 entries: 43 reviewed + 2 `pending_review`; 50 source occurrences across 9 domains with separate `documentation_sharealike` handling).
- **Stage 3 (Verification integrity):** Added `npm test`, replaced vacuous Phase 7 checks and inline `verify-fixes.mjs` mocks with production-module tests, fixed literal currency parsing + GFM table pipe ordering + escaped-dollar math-segment splitting in `mathNormalizer.ts`, and documented the pure-lexical retrieval recall gap honestly.
- **Stage 4 (Hygiene & deployment security):** Updated `.gitignore` (keeping `.env` ignored while un-ignoring `!.env.example`), sanitized `.env.example`, aligned `.devcontainer/devcontainer.json` with Node 22 / TypeScript, neutralized personal Windows paths in test fixtures, added `setSecurityHeaders` to `/api/health`, and configured `frontend/vercel.json` security headers and CSP (verified locally in Edge CDP with 0 violations; live Vercel verification pending).
- **Stage 5 (Licensing & docs):** Added root MIT `LICENSE` for ARC-owned software, `"license": "MIT"` in `frontend/package.json`, `LICENSE-CONTENT.md`, `THIRD_PARTY_NOTICES.md`, `CONTRIBUTING.md`, `SECURITY.md`, credential-free `.github/workflows/ci.yml`, and updated README/ARCHITECTURE documentation.
