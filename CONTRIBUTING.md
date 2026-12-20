# Contributing to Scenvo

Thanks for taking the time to contribute. This document covers what you need to
know to get a change merged.

## Before you start

- **Open an issue first for anything substantial.** A new node type, a design
  change, or a new dependency is worth discussing before you write it.
- **Small fixes can go straight to a pull request.** Typos, documentation, bug
  fixes with an obvious cause.

## The one rule that matters

**Never commit media or model weights.**

This repository is public. Anything you push is public the moment it lands, and
git history keeps it after you delete it. That includes:

- Photos, footage or audio you did not create yourself
- Screenshots containing real people, faces, licence plates, addresses, name
  badges or building signage
- Voice samples cloned from a real person
- Any generated media that reproduces a real location or person
- Model checkpoints, LoRAs, or anything under `models/`
- `.env` files, API keys, internal hostnames or IP addresses

`.gitignore` blocks the common cases, but it is a safety net, not a licence. If
you are unsure whether a file is safe to publish, it is not — ask in an issue
first.

For screenshots in a pull request or documentation, use synthetic content:
generate an abstract scene, or build a purely typographic canvas. It looks just
as good and carries no rights issues.

## Development setup

```bash
pnpm install
pnpm dev          # http://localhost:5600
```

Useful commands:

```bash
pnpm typecheck    # TypeScript across all packages
pnpm test         # unit tests (packages/core)
pnpm build        # production bundle
```

## Project layout

```
apps/web/              React client
  src/components/      Canvas, nodes, panels
  src/store/           Zustand stores: document, projects, UI
  src/lib/             Persistence, media ingestion, file IO
packages/core/         Document model and graph algorithms (no DOM)
  src/__tests__/       Unit tests
docs/                  Design notes
```

`packages/core` must stay free of browser and React imports. If you need a DOM
API there, the logic belongs in `apps/web` instead.

## Coding conventions

- **TypeScript strict** is on, including `noUncheckedIndexedAccess`. Do not
  silence it with `any`; narrow properly.
- **Comments explain why, not what.** A comment that restates the code is noise.
  A comment explaining a non-obvious trade-off is valuable.
- **No new runtime dependencies without discussion.** Every dependency is a
  licence and maintenance cost that the whole project inherits.
- **Keep the document model in `packages/core`.** State that must survive a
  reload belongs there, not in a component.
- **Prefer small, focused functions.** The graph and history modules are the
  foundation; keep them readable.

Formatting follows `.editorconfig` and Prettier defaults. Line endings are LF in
the repository; `.gitattributes` handles Windows checkouts.

## Tests

Business logic in `packages/core` is covered by unit tests. If you change graph
validation, serialisation, hashing or the history stack, add or update tests.

```bash
pnpm test                       # every package
pnpm --filter @scenvo/core test # just the unit tests
```

The UI is checked by scripts that drive a real headless browser over the DevTools
protocol, in `scripts/`. Each one starts its own browser, so they need a dev
server running but nothing else:

```bash
pnpm dev            # terminal 1
pnpm smoke          # the canvas itself
pnpm smoke:ux       # node interactions: drops, ports, copy, mentions, frames
pnpm smoke:link     # connections, the create-palette, the moving light
pnpm smoke:media    # what actually gets decoded and drawn
pnpm smoke:comfy    # the video node's parameter panel
pnpm smoke:generate # one real generation; set SCENVO_VIDEO_WORKFLOW to an API JSON
pnpm smoke:lab      # the Lab page and its 56 self-checks
```

Two rules for these scripts, because both mistakes have already cost a day each:

- **Drive the real UI.** A test that reaches into the store through
  `import('/src/store/…')` gets a *second* module instance and asserts against a
  blank canvas while reporting success. Development builds expose
  `window.__scenvo` for the states that have no UI at all; production builds do
  not.
- **Prefer a stable hook over visible text.** Selectors like `[data-action="…"]`
  exist so an assertion does not break when a label is translated.

## Commit messages

Conventional Commits, with a short imperative subject:

```
feat(canvas): snap nodes to an 8px grid while dragging
fix(core): resolve generic in/out handles to concrete port ids
docs(readme): clarify that media is not embedded in .scv
```

Common types: `feat`, `fix`, `docs`, `refactor`, `test`, `chore`, `perf`.

## Pull requests

A good pull request:

- Does one thing, and says what it is in the title
- Explains the problem, not just the diff
- Notes anything a reviewer should look at twice
- Passes `pnpm typecheck` and `pnpm test`
- Adds a CHANGELOG entry under `Unreleased` for user-visible changes

## Reporting bugs

Include:

- What you did, what happened, what you expected
- Browser and OS version
- Whether it reproduces in a fresh project (export your `.scv` if it only
  happens with your data — but check it for anything sensitive first)

## Third-party products

Designing a tool means using other tools. Learning what a product does is
legitimate; reproducing its expression is not.

- Study behaviour, documentation and public feature lists freely.
- Never copy interface strings, source code (including de-minified code), visual
  design, or shipped assets.
- Write the requirement in your own words first, then implement from that
  requirement. Do not keep another product's bundle open while writing code.
- Do not paste screenshots of another product into an issue as a specification.

If you are unsure, open an issue before writing the code. Removing a component is
much cheaper than removing it from published history.

## Licensing

By contributing you agree that your contribution is licensed under Apache-2.0.
There is no separate CLA to sign; the inbound licence is the outbound licence.
