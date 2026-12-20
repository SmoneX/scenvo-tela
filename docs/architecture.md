# Architecture

This document explains how Scenvo is put together and why. Read it before making
structural changes — several decisions look arbitrary until you know what they
protect against.

## Shape of the repository

```
apps/web            React client. Canvas, nodes, panels, persistence.
packages/core       Document model and algorithms. No DOM, no React.
scripts/smoke.mjs   Browser smoke test, drives a headless Chromium over CDP.
docs/               This directory.
```

`packages/core` is deliberately free of browser APIs. Graph validation,
serialisation and history are the parts most likely to be reused — by a CLI, by
a server-side renderer, by an agent runtime — and they are also the parts where
bugs are most expensive. Keeping them environment-independent makes them testable
without a browser and reusable without a rewrite.

If you need `window`, `document` or `localStorage`, the code belongs in
`apps/web`.

## Data flow

```
 .scv file  ──parse/zod──▶  ScenvoDocument  ◀──immer recipe──  UI action
                                │                                  │
                                │                                  │
                     React Flow adapter                    History command
                                │                                  │
                                ▼                                  ▼
                        nodes / edges array                 undo / redo stack
```

There is exactly one source of truth: the `ScenvoDocument` held by
`useCanvasStore`. React Flow receives a derived view of it. Nothing writes to the
document except through `commit`.

## Decisions worth understanding

### 1. The document owns geometry

Node position and size live in the document, not in React Flow's internal state.
React Flow is allowed to move a node freely during a drag — requiring it to ask
permission on every pointer move would make dragging feel laggy — but the result
is written back once, in `onNodeDragStop`.

`draggingRef` suppresses the document-to-canvas sync while a gesture is in
flight. Without it, the round trip fights itself: React Flow moves the node, the
store pushes the old position, the node snaps back.

Consequence: **writing a position on every pointer move would flood the undo
stack**. If you add drag behaviour, commit at the end.

### 2. History is a command stack, not snapshots

A 200-node canvas with embedded thumbnails is far too heavy to clone per
keystroke. Each entry holds `undo` and `redo` closures, produced by `commit` from
the previous and next document. Immer's structural sharing means an entry costs
only the subtrees that actually changed.

`coalesceKey` merges consecutive edits of the same field inside a short window, so
typing a sentence is one undo step rather than forty. The merged entry keeps the
*older* `undo` (rewind to before the burst) and the *newer* `redo` (land on the
latest state).

`History.isReplaying` prevents a command's own side effects from being recorded as
new commands. Without that flag, undo would recurse.

### 3. Ports are resolved, not assumed

React Flow emits the generic handle ids `in` and `out` when a connection is made
without an explicit handle, and `undefined` when a node has exactly one port.
Treating those as literal ids makes every connection fail — which is exactly what
the first round of tests caught.

`resolvePortId` maps any of these to the node's first declared port. `connect`
stores the *resolved* id, so a persisted edge always names a real port.

When comparing for duplicates, both sides are normalised. Older documents may
carry generic handles; they must still be recognised as duplicates.

### 4. Serialisation is pure

`toScv` does not touch `meta.updatedAt`. Timestamps belong to the save flow, not
the serialiser, so that serialising an unchanged document twice yields identical
bytes. That property is what makes `.scv` files behave in git — a save with no
edits produces an empty diff.

Object URLs are stripped on save. They are bound to the page session that created
them, so persisting one stores a dead link. The asset id persists; the UI
rehydrates a fresh URL on load.

### 5. Imported files are untrusted

Everything crossing the file boundary is validated with zod. Unknown keys are
stripped rather than rejected, so a document written by a newer build still opens
in an older one. Dangling edges are dropped with a warning rather than failing the
whole import.

Version handling is strict in one direction only: a document from a *newer*
format version is refused, because silently dropping fields the user depends on is
worse than asking them to update.

### 6. Media is content-addressed

Files are hashed on import and stored once. Dropping the same image on ten nodes
costs one copy. Hashing is synchronous FNV-1a over the bytes rather than
`SubtleCrypto`, because the result is needed for an interactive import and a
cache key does not need cryptographic strength.

### 7. Layout is layered, not simulated

`computeLayout` places nodes in columns by their longest path from a source, then
stacks them within a column. A force simulation would produce a prettier picture
but scrambles reading order and moves every node on every run, which is
unacceptable when the command is called "tidy up".

Two details matter:

- **Longest path, not shortest.** With the shortest path a node can land in the
  same column as its own input and the edge runs backwards.
- **Groups wrap, they do not move members.** Group membership is judged by the
  members' *old* positions — that is the spatial intent the user expressed — and
  then the frame is resized around wherever the layout put them. Shifting members
  to fit the frame would destroy the layering for the sake of the frame.

The result is deterministic: the same graph always produces the same layout.

### 8. Double-click is overloaded, deliberately

A double click on a node header renames it; a double click on the node body
focuses it. The header handler calls `stopPropagation`, otherwise the canvas
handler also fires and you get a rename field inside a zoomed view.

### 9. A port floats outside the node, and dropping a wire creates

Ports are drawn as a 20px ring whose centre sits 8px outside the node border,
not as a dot on the edge. The reason is practical: a dot straddling the border
is half inside a node with `overflow` rules and rounded corners, and the
reachable area ends up a sliver. Moving the whole ring outside removes that
class of bug at the source, and gives a target big enough to hit at 60% zoom.

Vertically they sit on the node's centre line. Two ports spread symmetrically
around it; one sits on it. The offset is applied with `marginTop` rather than
`translateY(-50%)` because `transform` already carries the hover scale, and
mixing the two makes the ring jump to a different anchor the moment it is
pointed at.

The ring is drawn from one custom property (`--port-color`, set per node from
its accent) so the stroke, the plus and the hover glow cannot drift apart, and
a link's colour is predictable before it is drawn.

Aiming starts before the pointer arrives. The canvas tracks the pointer and any
port within 34 screen pixels wakes, takes on the accent glow and leans a few
pixels toward the cursor. The lean is a `translate` custom property rather than
part of `transform`, so it composes with the hover scale instead of replacing
it; the state clears on pointer leave and on window blur, and the work is
throttled to roughly thirty updates a second.

**Media nodes expose exactly one input.** Not one per accepted kind: an image
used to declare `prompt` (text) and `reference` (image), which put two dots on
the same edge and asked the user to pick a type the app can infer. Anything
wired in is sorted by its own type and given the next slot of that kind in the
workflow — which is also what fixes `@图片1` numbering. Old documents keep
working through an alias table in `resolvePortId`, because collapsing the ports
would otherwise leave every existing edge pointing at a handle that no longer
exists.

Dragging a wire onto empty canvas opens a create palette instead of doing
nothing. The palette is filtered by `kindsCompatible` — the same table the
connect validator uses — so an image output offers image and video, a video
output offers video, and the menu can never suggest a node that would then
refuse the edge. Picking one goes through `addLinkedNode`, which creates the
node, fills it and wires it as a single undo step, and honours the specific
output port the drag started from.

### 10. A node's whole surface is a drop target

Loading a file is not an "empty state" concern. Putting the `onDrop` handler on
the empty-state button — the obvious place, since that is the element that says
"drop a file here" — means the handler stops existing the moment the node holds
anything. Dropping a replacement on a filled node then does nothing: no error, no
visual change, so the node appears to refuse files.

So the outer node element owns the drag handlers (`NodeShell`), and every media
node passes an `onFileDrop`. Three details make it behave:

- **`dragenter`/`dragleave` are counted, not toggled.** `dragleave` fires when the
  pointer crosses into a child, so a boolean flickers as the cursor passes over
  the node's own text and images.
- **Only file drags activate it.** The check reads `dataTransfer.types` rather than
  `files.length`, because the browser withholds the file list until the drop but
  reports the types throughout the drag. Without it, dragging a node across the
  canvas would light up every drop target it passed over.
- **The drop stops propagation.** The canvas also listens for drops and creates a
  node from the file; without stopping here, dropping onto a node would do both.

The same reasoning applies to clicking. On a card whose media fills the frame,
the visible border is one pixel, and a press on it lands on the picture or the
video element rather than the node — which reads as "the border does nothing".
The first answer was an invisible band along the inside of the edge, then a
wider one that lit up under the pointer; both still asked a person to aim at a
narrow strip for the most common gesture on the card. The band is gone.

An empty card is now a single large target: a click anywhere on it — face, edge
or caption — opens its workbench. That click used to be how a file was chosen,
which is why the empty state was a button; the upload moved to one labelled
`选择文件` button and nothing else opens a file dialog. Drag-and-drop still
loads a file anywhere on the card, empty or filled. The button carries `nodrag`,
so a press on it that turns into a drag moves the node rather than starting a
file pick, and each node's click handler ignores clicks whose target is a
control (`button`, `a`, `input`, `textarea`, `select`, `[role="slider"]`, a
media panel).

On a loaded video the picture itself is also a way in: the video's own click
handler opens the panel and calls `preventDefault`, which keeps the same click
from toggling playback; the native control bar along the bottom edge is left to
play, pause and seek. The drag-versus-click check is unchanged — a press that
travels more than 4px moves the node instead of opening anything. The resize
lines are non-interactive (`pointerEvents: 'none'`, no border) so an edge press
still reaches the node's own handler after selecting the card; corner handles
keep resizing, and ports sit outside the card, so neither loses a pixel.

### 11. A data operation is a function call, not an event

Putting an asset into a node — one asset id, one node id — went through a
`CustomEvent` between the library panel and the canvas, and produced the same bug
twice:

1. the canvas dispatched `scenvo:drop-file` with nothing listening for it;
2. after a listener was added, the panel dispatched `scenvo:attach-asset` with the
   listener on `document`, but `new CustomEvent(...)` defaults to
   `bubbles: false`, so the event never left the element it was fired on.

Both times the node appeared and stayed empty, with nothing in the console. The
mistake was not forgetting `bubbles` — it was reaching for an event bus to express
"write this record into that node". `lib/attach.ts` now exposes
`fillNodeFromAsset` and `placeAssetAsNode`, and the library, the canvas drop
handler and anything added later call them directly. Events are for things whose
subscribers are genuinely unknown, not for a call with two known arguments.

### 12. Copying a node has to copy its media, not just its shape

`cloneNode` strips `previewUrl`, because an object URL is scoped to the page
that created it and must never be written into a saved project. Copying is the
one case where that is wrong: the copy lives in the *same* session, so the URL
is still valid and stripping it produces an empty frame that only fills in after
a reload — indistinguishable from the copy having failed.

So the copy helper puts the URL back, and then gives each copy its own. Sharing
one URL between two nodes is safe right up until one of them replaces its media,
at which point releasing the old URL blanks the other node. `hydrateMediaPreviews`
takes an optional list of node ids for exactly this: re-derive URLs for these
nodes only.

### 13. The canvas never draws an original

A camera JPEG is 4000–12000px wide. Decoded, that is 48–550 MB of pixels, and
the node showing it is about 320px across. Handing that file to an `<img>` means
the browser decodes a billboard to paint a postage stamp, holds every byte of it
for as long as the node exists, and re-samples it on every pan — which is felt as
the whole canvas becoming heavy the moment two photographs are dropped in.

So an imported image is stored once and drawn from derivative copies:

| copy      | longest edge | used by                                   |
| --------- | ------------ | ----------------------------------------- |
| `blob`    | original     | crop output, model upload                 |
| `preview` | 1600px       | the node, the crop dialog                 |
| `thumb`   | 160px        | the asset library                         |

The originals are what make cropping and generation correct; the derivatives are
what make the canvas cheap. Both live in the same content-addressed record, so
they can never disagree about which asset they belong to, and a record written
before derivatives existed is upgraded the next time that file is imported.

Two related rules follow from the same reasoning:

- **Derivatives are made in one decode.** The dimensions, the preview and the
  thumbnail all come from a single `ImageBitmap`, which is closed immediately.
  Decoding to *read the width* and then decoding again to make a thumbnail is how
  importing one photograph ends up costing two full decodes.
- **Hashing a file is byte-level, not string-level.** The asset id is an
  FNV-1a-64 over 64 KiB chunks. Building a latin-1 string per chunk and hashing
  its UTF-8 bytes is the obvious reading of the format and cost 780 ms of blocked
  main thread for a 20 MB file; the byte-level version produces bit-identical
  digests in 120 ms. `packages/core/src/__tests__/hash.test.ts` pins that
  equality, because a different digest would orphan every existing asset.

Also worth stating plainly: nothing animated on this canvas may use an SVG
`filter`. A blurred or drop-shadowed stroke has to be re-rasterised whenever the
dash offset moves, so a permanently running animation of one becomes permanently
busy CPU — invisible on a fast GPU, obvious on a machine without hardware
acceleration. The edge glow is therefore stacked strokes at different widths and
opacities, not a blur.

### 14. An image node takes the picture's shape

Every image node used to be a 320×320 square, whatever went into it. A 16:9 frame
then left bars of empty canvas above and below, a portrait one left bars either
side, and a row of shots read as a row of identical grey boxes that each reserved
the space of the largest picture they might ever hold. On top of that the square
was simply too big: a shot occupies about 40% more area than it needs.

So the frame is derived from the picture, in `packages/core/src/fit.ts`:

| step | rule |
| ---- | ---- |
| fit into the box | the picture is scaled to fit 300×260 |
| cap the area | at most 240², so a square does not outweigh a wide shot |
| clamp the extremes | shortest side ≥ 140×80, so a panorama still has a header |
| add the chrome | 30px header + 18px footer + 2px border |

The result is one size per shape — a 4:3 photo gets 277×258, a 9:16 portrait
146×310, a 16:9 frame 300×219 — and the picture fills it instead of floating in
the middle of it.

An empty image node is 280×280, the same square every other card starts at; the
picture's shape takes over only once a file lands. Size is stored in the
document, so projects written when cards were 280×200 keep that box until
something resizes them: `squareLegacyNodes` in `apps/web/src/lib/hydrate.ts`
grows the height of an empty node still sitting at exactly an old default when
the project opens. Filled pictures are left alone — a 1.4:1 picture can sit at
280×200 legitimately — and the change is not an edit, so it stays out of the
undo stack and does not mark the document dirty.

Two consequences worth knowing:

- **The size is written with the media, in one commit.** `applyMedia` does data
  and frame together, because splitting them would let one Ctrl+Z leave a node the
  size of the previous picture. Calling it with an empty patch re-fits an existing
  picture, which is what the header button and the load-time migration use.
- **A crop re-fits too.** Crops are stored normalised, so the frame follows the
  visible slice: cutting a landscape photo down to a portrait slice gives a
  portrait node rather than a portrait picture inside a wide box.

### 15. Other tabs are told, not synchronised

Two tabs of Scenvo share one IndexedDB but receive no change events from it, and
ComfyUI's queue is global while each tab's task list is not. Both gaps are closed
with advisory messages over a `BroadcastChannel` (`scenvo:tabs`), not a server:

- `doc-saved` carries a project id. A tab showing that project reloads it only
  when it is clean; a dirty tab keeps its edits, so last-write-wins never costs
  someone their work.
- `tasks` mirrors the task list so both panels agree while a run is live. The
  receiving tab applies progress with `quiet: true`, so mirrored progress does
  not mark the document dirty.

The channel never delivers to its sender, and nothing here is required for
correctness: without `BroadcastChannel` the app loses only the cross-tab view.
Task discovery runs the other way — `refreshQueue` reads the server's queue and
recent history, and prompts not owned by this document, this session, or the
local task list are shown as external. Another client's finished output is
displayed but never imported here.

### 16. The prompt is text, and its thumbnails are decoration

A textarea cannot show a picture inline, and a transparent overlay cannot keep a
caret aligned with a line that contains images. The video prompt is therefore a
`contenteditable` editor whose tokens are atomic spans — `contentEditable=false`,
the token text plus a small `<img>`. The caret and Backspace treat the pair as
one character; nothing can land between the token and its picture.

What matters is that the picture never becomes input:

- **Serialisation is `textContent`**, which ignores images by construction. The
  value handed to the store and to generation is exactly the prompt text.
- **Copy and cut are intercepted.** The clipboard gets `text/plain` (and an
  escaped `text/html`) from the range's text, so the thumbnail is never written
  out, even when the whole prompt is copied.
- **Paste is plain-text only**, and Enter inserts a `\n` text node instead of the
  `<div>`/`<br>` the browser would otherwise add, because `textContent` would
  silently drop those line breaks.
- **The editor is uncontrolled while typing.** A render from props replaces the
  DOM, so it runs only for external edits (undo, reload, a mention insertion) or
  a changed reference set, never on the echo of the user's own keystrokes.

Tokens for references that no longer exist render as plain text; the prompt is
not rewritten behind the user's back.

## React Flow integration

The adapter (`Canvas.tsx`) converts between the document and React Flow's node
array:

- `zIndex` is negative for group frames so they paint behind their children.
- `connectable` is false for groups; they are containers, not participants.
- `nodeTypes` is defined at module scope. Defining it inside the component
  remounts every node on each render.

Selection is mirrored into the store from an effect, not from inside the
`setNodes` updater. Updating another component during render triggers a React
warning and makes state ordering hard to reason about.

## Testing strategy

- **`packages/core`** — unit tested with Vitest. Graph rules, serialisation round
  trips, hashing stability and history semantics are all covered. This is where
  logic bugs hide, and where they are cheapest to catch.
- **Browser** — `scripts/smoke.mjs` launches a headless Chromium, drives the real
  UI over the DevTools protocol, and asserts on observable behaviour: nodes
  appear, undo works, a typed value survives a reload, no console errors. UI bugs
  that unit tests cannot see — a link that will not attach, a node that vanishes
  — show up here.

Run it against a live dev server:

```bash
pnpm dev                  # terminal 1
node scripts/smoke.mjs    # terminal 2
```

### Driving states that have no UI

Anything a person can do, the tests do through the real interface. Some states
have no interface at all — a generation that is 42% through, an import mid-flight
— and asserting on how they render means putting the store into that state
directly.

Development builds expose `window.__scenvo` (canvas / project / ui stores plus
`NODE_SPECS`) for this. It is the *only* handle on the store the app renders:
calling `import('/src/store/canvasStore.ts')` from inside the page gets a second
module instance, so the test mutates a store nothing is subscribed to and every
assertion quietly passes against a blank canvas. `scripts/check-node-ux.mjs` says
so at the top, because that mistake costs an hour to notice.

The hook is behind `import.meta.env.DEV` and does not exist in a production
build.

One measurement lesson is worth recording because it cost real time: a callback
ref is the *whole* lifecycle of an observer. `useElementSize` used to create its
`ResizeObserver` in a callback ref and disconnect it in
`useEffect(() => () => observer.disconnect(), [])`; StrictMode runs effect →
cleanup → effect on mount, so the simulated cleanup tore down the observer that
had just been attached, and nothing re-attached it. The element was measured once,
at mount, forever. That is why an image could keep fitting itself to the frame it
had *before* the frame resized — and why the tests assert the picture fills its
frame rather than only that the frame is the right size.

## What is intentionally missing

- **No server.** The canvas release is a static client. Persistence is IndexedDB.
- **No collaboration.** CRDTs would double the complexity for a feature most
  users of a local tool do not need yet.
- **No bundled model runtime.** The canvas runs no model. Execution is delegated
  to a ComfyUI backend through provider adapters; models, custom nodes and
  workflow graphs stay on that backend.
