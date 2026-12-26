# ARC — Development Guidelines

ARC is an individually developed engineering portfolio prototype for academic learning and ETC/ECE problem-solving. Prioritize scientific correctness, useful answers, simplicity, maintainability, reliable execution, and free-first operation. Read [the architecture](docs/ARCHITECTURE.md) for the current implementation and the intended destination.

## Scope and workflow

- Treat executable source as evidence of current behavior. Historical docs and test reports describe earlier baselines. Implement architectural changes only in explicitly authorized stages.
- Keep the React/TypeScript/Vite frontend and TypeScript serverless backend. Keep server-only code under `frontend/api/` and browser-safe contracts and pure helpers under `frontend/shared/`. Reuse existing modules, keep changes small, and remove legacy paths only after checking callers, rewrites, dependencies, and affected tests.
- Keep mathematics, physics, and programming relevant to ETC/ECE. Adapt explanations to the learner and state limitations naturally. Include relevant electrical safety precautions for mains and high-voltage troubleshooting.
- Avoid speculative scaffolding, unnecessary abstraction, additional model calls, and new infrastructure without a demonstrated need. Paid dependencies and new external services require explicit approval. The target has no custom account system, external database, or remote synchronization.
- Inspect only the affected files, callers, and contracts. Preserve existing behavior outside the authorized scope. Never implicitly load development instructions or agent skills into runtime prompts.

## Intelligence contract

- ARC is a dynamically reasoning ETC/ECE AI assistant, not an FAQ chatbot. Generate contextual solutions from actual user inputs at request time, prioritizing scientific accuracy, mathematical precision, natural conversation, generalization, and low latency.
- Never implement predefined questions, canned answers, or question-specific production logic to pass regression tests; treat regression examples as test fixtures only.
- Avoid exhaustive regex-based conversational classifiers, accumulating prompt patches, and redundant processing; prefer coherent architecture.
- Application logic owns context, routing, computation, retrieval, validation, and presentation; the AI model owns flexible language understanding and conceptual reasoning.
- When intent is uncertain, prefer bounded relevant context over premature context removal.
- Use deterministic computation for supported mathematical problems, communicate uncertainty honestly without implying unsupported scientific verification, and distinguish dynamic solution generation from access to live external information.
- Preserve the zero-budget objective and avoid unnecessary inference calls.

## Scientific integrity

- Ground supported computation in original inputs and explicit assumptions. Use typed functions or bounded arithmetic, preserve case-sensitive SI prefixes such as `mΩ` and `MΩ`, and keep dimensions and representations distinct, including peak/RMS, absolute/delta temperature, and logarithmic/linear values. Validate formula domains and physical applicability. Distinguish unsupported, ambiguous, invalid, and successful calculations.
- Verify supported claims internally using original inputs, trusted computations, and identified evidence. Keep streamed content provisional until applicable checks finish. Treat unsupported checks as unverified. Describe uncertainty naturally and remove artificial confidence markers and their associated logic when an authorized change touches that path. Preserve truthful operational status. Claim OCR, measurements, continuity tests, or simulation only when performed.
- Keep curated knowledge separate from conversations and attachments. Preserve source attribution, locators, and applicability. Verify rights for the specific intended use before adding or reusing external material. A populated license field or source link does not establish permission.

## Security and reliability

- Preserve `model: 'auto'` and modality-aware routing. Use server-configured endpoints, models, and credentials, with isolated text and vision configuration. Allow only bounded fallback to compatible configured candidates before content is emitted. Avoid redundant calls when deterministic results suffice.
- Keep credentials server-side. Never inspect or log `.env*` files, tokens, credentials, private input, or full conversation histories. Validate request shape, history, body, image content and size, and resource budgets at the server boundary. Treat input and model output as untrusted. Render safely and prohibit arbitrary code execution or URL fetching from submitted content.
- Preserve deadlines, cancellation, and honest completion states for successful, truncated, interrupted, and unavailable responses. Keep existing inference guards and disabled remote Vault behavior effective during removal work.
- Make the public showcase incapable of upstream provider calls. Enable live hosted inference only behind verified deployment-level protection covering all direct API routes and reachable URLs. Fail closed when the access policy or mode is unverified. Keep bounded usage and disclose external processing and retention limits accurately.

## Workbench

- Use Phase 6.3 Botanical Intelligence (`#060C09` canvas, `#141915` secondary background, `#18251C` surface, `#647C64` liddy green, `#A2B79C` sage, `#B9DF83` lime, `#72CFD0` muted cyan, `#00CFFF` electric cyan, `#E5EAE1` primary text; `Space Grotesk`, `Geist`, `JetBrains Mono`, and `STIX Two Text`) as ARC's immutable visual reference. Preserve reduced-motion behavior, ARC branding, scrollable KaTeX display math, Markdown rendering, and seven native visual categories. The existing top bar remains temporarily during Phase 7B.1 and will be migrated into the floating sidebar in Phase 7B.2 alongside the session rail (`Ctrl/Cmd+B`), command palette (`Ctrl/Cmd+K`), and composer (`Enter` to send, `Shift+Enter` for a newline, normalized multiline paste, and image paste/drop/attach).
- Clear draft attachments on send. Keep the active image available for relevant follow-ups until ejected or reset. Reset clears the workbench and unmounts artifacts. Revoke owned object URLs on replacement, ejection, reset, and unmount. Preserve browser-local save, restore, and delete behavior and report storage fallback limits honestly.

## Verification and reporting

- For application changes, run `npm run lint` and `npm run build` from `frontend/`. Lint must finish with zero errors and warnings. Run affected regression checks using production functions and actual HTTP handlers. Add focused coverage when existing tests miss a specific regression.
- Use mocks for provider calls, failure, and streaming checks. Exercise affected browser flows for persistence, images, input, and rendering. Test units and provenance for scientific changes. Run live provider smoke tests only with explicit authorization and bounded quota.
- Review Git status and diffs and report observed results and skipped checks. Never commit, push, reset, or discard changes without explicit user authorization.
