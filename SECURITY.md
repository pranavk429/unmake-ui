# Security Policy

## Reporting a Vulnerability

Please report security issues privately through [GitHub Security Advisories](https://github.com/pranavk429/unmake-ui/security/advisories/new). Do not open a public issue for an undisclosed vulnerability. Include affected version, impact, and a minimal reproduction. This is a volunteer-maintained project; reports are handled on a best-effort basis, and there is no bug-bounty program.

## Trust Boundary

`unmake-ui` runs locally and treats every external website, recording, DOM, stylesheet, shader source, keyframe, and media file as **untrusted input**. Capture pipelines execute target pages in a local headless Chromium instance, so page JavaScript runs with normal browser capabilities. Use only URLs and assets you own or are authorized to inspect, and prefer an isolated browser profile or OS-level sandbox for hostile sites.

## Network & SSRF Guard

`capture-url.mjs` blocks `localhost`, private/reserved IPv4 and IPv6 ranges, and private hostnames by default, including after DNS resolution. Passing `--allow-local` explicitly opts in to local/private targets for local development; only use it with targets you trust.

## Local-Only Artifacts

Captures, extracted shaders, references, and generated previews are written to local directories such as `.uui/` (ignored by git). The tool does not upload captures, call external APIs, or require API keys. Do not commit `.uui/` outputs or share captures containing private content.

## Output Safety

Generated code is derived from untrusted measurements and is not a general-purpose sanitizer; review emitted components before production use. Mitigations include:

- HTML escaping via `escapeHtml`.
- CSS value sanitization via `sanitizeCssValue`, stripping `javascript:` / `vbscript:` schemes and unsafe `url(...)` values.
- Safe inline serialization via `safeJsonForScript` to prevent script-closing breakout.
- Generated previews contain no external hotlinks and are served only locally.

## Path Containment

The local preview/static server enforces path containment with `isPathContained`, validating both resolved paths and `realpath` targets so traversal and symlink escapes are rejected; it serves `GET`/`HEAD` only. The shader loader in `emit.mjs` similarly confines shader references to the IR directory using resolved and realpath containment checks.

## Capture Safety

Use `--passive` or `--no-interact` to skip active hover/focus/press/sweep/drag probing and collect only passive animation data. Passive mode still loads the page in Chromium, so page JavaScript executes; it reduces interaction side effects, not page execution.

## Authorization & No Bypass

`unmake-ui` does not bypass authentication, paywalls, CAPTCHAs, DRM, or access controls, and does not manage credentials or session cookies. Do not use it to access content without authorization. Respect applicable terms of service, robots directives, and copyright.
