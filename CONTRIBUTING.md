# Contributing to ARC

Thank you for your interest in contributing to ARC. Please follow these guidelines to keep the codebase scientifically accurate, legally clean, and maintainable.

## Principles

- **ETC/ECE scientific accuracy:** Keep units, case-sensitive SI prefixes (`mΩ` vs. `MΩ`), assumptions, applicability limits, and peak/RMS or dB/linear distinctions explicit. Never fabricate measurements, citations, or verification statuses.
- **Dynamic reasoning, no canned logic:** Do not add question-specific hardcoded answers, exhaustive regex classifiers, or benchmark-specific shortcuts to production code.
- **Zero-budget & minimal surface:** Reuse existing modules under `frontend/src/`, `frontend/shared/`, and `frontend/api/`. Avoid unnecessary dependencies, new infrastructure, or extra inference calls.
- **Licensing & attribution:** Only submit code you have the right to contribute under the [MIT License](LICENSE). For knowledge-pack entries, **do not** copy restricted, `all rights reserved`, `CC BY-NC`, or `CC BY-NC-SA` textbook text. Cite verifiable open-license sources accurately and keep ShareAlike entries documented in [LICENSE-CONTENT.md](frontend/api/_lib/knowledge/data/LICENSE-CONTENT.md) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
- **Secrets & privacy:** Never commit `.env` files, API keys, tokens, personal filesystem paths, private conversations, or live evaluation reports (`frontend/evals/reports/`). Use [.env.example](.env.example) as the template.

## Local Setup & Verification

Requires **Node.js 22.12+** and **npm**. Run from `frontend/`:

```sh
npm ci
npm run lint
npm run build
npm test
npm run test:fixes
npm run test:audit
```

Use mocked providers for automated tests; do not require live API keys in tests or CI. If your change affects UI, streaming, storage, attachments, rendering, or voice, also run the relevant browser tests against `dist/`:

```sh
node --test tests/browser/reliability-ui.test.mjs tests/browser/session-integrity.test.mjs
node --test tests/browser/s6d-2-voice.test.mjs
```

## Pull Request Checklist

- `npm run lint` finishes with 0 errors and 0 warnings.
- `npm run build`, `npm test`, `npm run test:fixes`, and `npm run test:audit` pass.
- Any new knowledge-pack source includes verified license metadata, URL, locator, and attribution.
- Changes preserve existing fail-closed security, privacy, and hosted-inference guards.
- Clearly note what was verified locally with mocks vs. what remains unverified on live providers or hosted deployments.
