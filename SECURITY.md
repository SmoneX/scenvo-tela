# Security Policy

## Reporting a vulnerability

Please **do not** open a public issue for a security problem.

Report it privately through GitHub's private vulnerability reporting on the
repository page (Security → Report a vulnerability). If that is unavailable,
open an issue without exploit details and ask the maintainer to arrange a
private channel. Include:

- What the issue allows an attacker to do
- Steps to reproduce, with a minimal project file if one is needed
- Affected version or commit
- Any suggested fix

You can expect an acknowledgement within a few days. Once a fix is ready, the
advisory is published alongside the release and you are credited unless you ask
otherwise.

## Scope

Scenvo-tela is the Scenvo canvas plus a local Host HTTP service
(`apps/host`) that serves the built UI, supervises local tela and ComfyUI
processes, streams their logs and can expose the workbench to a LAN with an
access token. In the open-source edition neither the Host nor any script
downloads weights or contacts model repositories; the model catalog is read-only
reference metadata. Neither part has user accounts or telemetry. That shapes
what is and is not a vulnerability here.

**In scope**

- Cross-site scripting through project files (`.scv`), file names, or media
  metadata
- Prototype pollution through imported JSON
- Denial of service through a crafted project, e.g. a document that hangs the
  canvas or exhausts memory on import
- Path or filename handling that could read or write outside the intended
  directory, including Host static serving, model deletion and directory picker
  boundaries
- Bypass of the Host request guard (Host allowlist, same-origin Origin check or
  cross-site fetch rejection), including DNS rebinding or CSRF from an arbitrary
  web page against loopback or LAN Host endpoints
- Bypass of the LAN access token on non-loopback requests to `/api/*`, `/tela/*`,
  `/comfy/*` (including `/comfy/ws`) or `/v1/*`
- Leakage of the tela API key through Host config, status, logs or proxy
  responses (the open-source edition stores no HuggingFace token)
- Command or argument injection through Host request handling, beyond the
  executable paths and extra arguments the operator explicitly configures
- Dependency vulnerabilities that are actually reachable from the app

**Out of scope**

- The loopback Host API does not require a token, but it rejects browser
  cross-origin and DNS-rebinding attempts via Host/Origin/Sec-Fetch guards and
  enforces JSON content-type on API mutations. Any local process that can reach
  `127.0.0.1` is still treated as local; local privilege boundaries are outside
  this project's threat model.
- In LAN mode a token gates `/api/*`, `/tela/*`, `/comfy/*` and `/v1/*` (static
  files are public so the browser UI can load and prompt for the token). That
  token is an operator capability: it can start/stop local engines, edit paths
  and launch commands, and it is sent over plain HTTP. Keep it private and do
  not expose the Host, tela or ComfyUI ports to the public internet.
- Anyone with local access reading the IndexedDB contents of their own browser
- Self-XSS, or pasting hostile content into your own console
- Reports produced solely by an automated scanner without a working exploit
- Model providers' and inference engines' own security. If you connect a provider
  or install tela/ComfyUI, its security posture is between you and them.

## Design notes relevant to security

These are deliberate trade-offs, not oversights:

- **Imported documents are treated as untrusted.** Everything from a `.scv` is
  validated with zod before it reaches application state. Unknown keys are
  stripped, schema violations are rejected, and edges referencing missing nodes
  are dropped.
- **No HTML is ever injected.** Node content is rendered as text through React,
  never as raw markup, so a prompt containing script tags stays a string.
- **Media stays local.** Media bytes live in IndexedDB. `previewUrl` and
  `maskPreviewUrl` are page-scoped object URLs: they are dropped on save and on
  import, then rebuilt from the local asset store. A shared project file cannot
  make the app fetch a remote URL.
- **No external network calls by default.** The canvas talks to the local Host
  or the engine you configure; the Host talks to `tela serve` on loopback and,
  when you enable it, to the local ComfyUI on `127.0.0.1:8188`. It contacts no
  other host and collects no telemetry. The open-source edition has no model
  downloader at all: no Host download API, no fetch script, and no mirror or
  HuggingFace token settings. Model weights are obtained independently by the
  user from the rights holders or official repositories. Legacy
  `hfMirror`/`hfToken` keys are removed from the config file on Host start.
- **Host request guard and token capabilities.** The Host validates the `Host`
  header against loopback names (plus LAN IPs only when LAN mode is on),
  requires `Origin` to match `Host` when present, rejects `Sec-Fetch-Site:
  cross-site` requests to API/proxy paths, and requires
  `Content-Type: application/json` for API mutations. Query-string tokens are
  accepted only on log-stream SSE endpoints and `/comfy/ws`. Static GET/HEAD
  assets are public; every API and proxy path is authenticated off-loopback.
  Content-Security-Policy and basic security headers are sent by the Host.
- **Loopback backends stay loopback.** tela and ComfyUI listen on `127.0.0.1`
  only. The browser reaches them through Host same-origin proxies (`/tela/*`
  and `/comfy/*`, including websocket forwarding); the Host does not launch
  ComfyUI with wildcard `--enable-cors-header`. The Host injects the tela API
  key on upstream requests and never returns it to the status API; startup logs
  redact it.
- **The dev server binds loopback by default.** `pnpm dev` proxies `/api`,
  `/tela` and `/comfy` through the Host from loopback, where the token check
  does not apply, so it must stay loopback-only. Set `SCENVO_DEV_HOST`
  explicitly only on a trusted network with Host LAN mode enabled. Never expose
  the Host, tela or ComfyUI ports to the internet; LAN mode uses plain HTTP and
  its token grants engine and configuration control.

## Supported versions

The project is pre-1.0. Security fixes land on the default branch and in the
latest release; older snapshots are not patched.
