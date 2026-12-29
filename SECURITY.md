# Security Policy

## Reporting a Vulnerability

Please report security issues privately through [GitHub Security Advisories](https://github.com/pranavk429/unmake-ui/security/advisories/new). Do not open a public issue for an undisclosed vulnerability. Include the affected version, impact, and a minimal reproduction.

## Trust Boundary

`unmake-ui` runs locally and treats every external website, recording, DOM tree, stylesheet, shader source, and media file as **untrusted input**. URL capture loads target pages in a local headless Chromium instance where page JavaScript executes normally. Only inspect public pages or assets you own or are authorized to analyze.

## Network & SSRF Protection

`capture-url.mjs` blocks `localhost`, private/reserved IPv4 and IPv6 ranges, and link-local/metadata addresses by default (including after DNS resolution). Pass `--allow-local` only when inspecting your own local dev server.

## Local-Only Execution & Path Containment

- All captures (`.uui/`) and previews stay local. Nothing is uploaded and no external API keys are used.
- `preview.mjs` enforces resolved and `realpath` containment for local asset serving (rejecting path traversal and symlink escapes) and binds to `127.0.0.1`.
- Exported bundles contain zero external hotlinks.

## Responsible Use

`unmake-ui` does not bypass authentication, paywalls, CAPTCHAs, DRM, or access controls, and does not manage credentials or session cookies. Respect applicable terms of service and copyright when inspecting third-party sites.
