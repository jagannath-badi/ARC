# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in ARC (such as credential leakage, CSP/XSS bypass, request-boundary bypass, attachment validation issues, or unsafe hosted-inference exposure), **please do not open a public issue with exploit details or secret material**.

Use **GitHub Security Advisories (Private Vulnerability Reporting)** on this repository to report the issue privately to the maintainer. *(Maintainer setup note: ensure Private Vulnerability Reporting is enabled in repository Settings → Code security before making the repository public.)*

When reporting, include:

- Affected file path(s), route(s), or component(s).
- Minimal reproduction steps using synthetic/mocked data (never include real API keys or personal conversations).
- Expected vs. actual behavior and potential impact.

## Supported Scope

- Active branch: `arc/stabilization` (and `main` once released).
- Covered areas: `frontend/api/`, `frontend/shared/`, `frontend/src/`, `frontend/vercel.json`, and dependency security.
- Out of scope: Third-party upstream AI provider outages or vulnerabilities in external services configured by an operator.

## Key Security Boundaries & Current Status

- **Server-side credentials only:** API keys (`ARC_TEXT_API_KEY`, `ARC_VISION_API_KEY`, and legacy aliases) are read strictly server-side. Never expose credentials in `VITE_*` variables or client bundles.
- **Fail-closed hosted inference:** Serverless runtimes and `vite preview` block inference (`HTTP 503`, `RATE_LIMIT_UNAVAILABLE`) because distributed rate limiting and live deployment-level authentication are not yet configured.
- **Input & attachment validation:** Server handlers enforce JSON content types, body-size ceilings, prototype-pollution sanitization, image MIME/magic-byte/dimension checks, and safe Markdown/KaTeX rendering (`trust: false`, remote images blocked).
- **Security headers & CSP:** `frontend/vercel.json` defines HTTP security headers and a strict script CSP (verified locally in headless Edge CDP; **not yet verified on a live Vercel deployment**).

## Disclosure Expectations

ARC is an individually maintained portfolio prototype. Reports will be triaged on a best-effort basis without formal SLA guarantees; please allow reasonable time for remediation before public disclosure.
