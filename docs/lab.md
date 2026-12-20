# The Lab — Scenvo's test environment

`lab.html` is a second entry point that runs the real canvas against generated
fixtures instead of your projects.

It exists for two jobs:

1. **Review a change against everything.** Changing a node's layout is easy to
   judge on one node and hard to judge on fifty. The lab generates projects at
   four scales so a visual change can be checked at every size.
2. **Assert the document invariants in the browser.** `packages/core` is unit
   tested, but the lab re-checks the same properties against documents the app
   can actually produce — including serialisation round trips on real fixtures.

Open it at `/lab.html` while the dev server is running.

## Fixtures

All four are seeded, so the same fixture is byte-identical every time. Every
value is invented: no real media, no real names, nothing location-specific.

| Fixture | Nodes | What it covers |
| --- | --- | --- |
| Small chain | 5 | One full chain: prompt → image → video, plus a script feeding audio. Every port kind appears. |
| Medium project | 50 | Three grouped branches, fan-out from one prompt to eight frames, irregular links. |
| Stress test | 200 | Grid of mixed node types with a horizontal chain. For performance work. |
| All node types | 9 | Two of each type — one empty, one populated — plus a group frame. The gallery for UI review. |

Fixtures stay in memory. Generating one does not write to IndexedDB, so the real
project list is untouched; reloading the lab returns to the gallery fixture.

## Self-checks

Fourteen assertions run against four fixtures — 56 checks in total:

- Document format marker and version
- Node ids unique
- Every edge endpoint exists
- Every edge points at a declared port, validated with the same rules the UI uses
- Graph is acyclic and topologically sortable
- No self-connections
- All node sizes positive, all coordinates finite
- Serialisation round trip loses nothing, **including a second pass**
- Two serialisations of the same document are byte-identical
- No `blob:` URLs survive serialisation
- Content hashing is order-independent but parameter-sensitive
- Descendants never include the node itself in an acyclic graph
- Group frames sit behind their children

Failures report the fixture, the check, and a byte-level diff location, so a
regression is diagnosable from the panel alone.

## Known limitation

React Flow only renders nodes inside the viewport, so DOM node counts on the
large fixtures are a lower bound. The lab calls `fitView` after generating so
everything is visible; the smoke test relies on that.

## Running the lab test

```bash
pnpm dev              # terminal 1
pnpm smoke:lab        # terminal 2
```

The script launches its own headless Chromium, generates all four fixtures,
asserts the node counts, runs the self-checks and fails if any check does not
pass or if the console reports an error.
