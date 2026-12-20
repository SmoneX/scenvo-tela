# The `.scv` document format

A Scenvo project is a single UTF-8 JSON file with the extension `.scv`.

The format is designed to be **readable, diffable and durable**: plain JSON with
stable key order, no binary blobs, no absolute paths, and no dependency on Scenvo
to interpret. If this project disappears, the files remain understandable.

## Top level

```json
{
  "format": "scenvo",
  "version": 1,
  "meta": { },
  "viewport": { },
  "nodes": [ ],
  "edges": [ ]
}
```

| Field | Type | Notes |
| --- | --- | --- |
| `format` | `"scenvo"` | Literal marker. A file without it is rejected. |
| `version` | integer | Document schema version. A file with a version higher than the reader supports is refused. |
| `meta` | object | Identity and timestamps. |
| `viewport` | object | Last camera position. |
| `nodes` | array | Node objects, order is not significant. |
| `edges` | array | Connections between node ports. |

### `meta`

```json
{
  "id": "prj_7aTvftk_UV",
  "name": "Rain sequence",
  "description": "Optional free text",
  "createdAt": "2026-10-19T02:53:53.524Z",
  "updatedAt": "2026-10-19T02:53:53.524Z"
}
```

`id` is stable for the life of the project. Importing a file whose `id` collides
with an existing project re-keys the import rather than overwriting.

### `viewport`

```json
{ "x": 0, "y": 0, "zoom": 1 }
```

Restored when the project opens. Navigation is not part of the undo history.

## Nodes

Every node shares this shape:

```json
{
  "id": "text_A1b2C3d4E5",
  "type": "text",
  "position": { "x": 120, "y": 80 },
  "size": { "width": 300, "height": 200 },
  "title": "Optional override",
  "zIndex": 0,
  "collapsed": false,
  "locked": false,
  "data": { }
}
```

| Field | Required | Notes |
| --- | --- | --- |
| `id` | yes | Unique within the document. Duplicates are dropped on import. |
| `type` | yes | One of `text`, `image`, `video`, `audio`, `script`, `group`. |
| `title` | no | Display name. New nodes are named automatically (`图片1`, `图片2` …) by type, and duplicate nodes take the next free number. |
| `position` | yes | Top-left in world coordinates. |
| `size` | yes | Values below 1 are rejected. |
| `title` | no | Overrides the default label. |
| `zIndex` | no | Paint order; groups render behind children. |
| `collapsed` | no | Renders as a header only. |
| `locked` | no | Cannot be moved, resized or deleted by drag. |
| `data` | yes | Shape depends on `type`. |

### `text`

```json
{ "text": "A girl with an umbrella, rain, neon reflections", "note": "optional" }
```

### `image`

```json
{
  "assetId": "9f2a…",
  "fileName": "reference.png",
  "mime": "image/png",
  "width": 1024,
  "height": 1024,
  "fit": "contain",
  "prompt": "optional, when generated",
  "alt": "optional",
  "note": "optional"
}
```

`assetId` is a content hash pointing into the local asset store. **The binary is
not in the file.**

### `video`

```json
{
  "assetId": "…",
  "fileName": "shot-01.mp4",
  "mime": "video/mp4",
  "width": 1920,
  "height": 1080,
  "duration": 5.2,
  "muted": true,
  "loop": true,
  "prompt": "A paper boat drifting down a rain-filled gutter, dusk",
  "params": {
    "modelId": "minimax-h3",
    "mode": "text-to-video",
    "ratio": "16:9",
    "resolution": "1080p",
    "duration": 5,
    "fps": 24,
    "seed": 42,
    "motion": 0.5,
    "negativePrompt": "blurry, watermark"
  },
  "job": {
    "status": "queued",
    "requestedAt": 1760000000000
  }
}
```

`params` is the generation brief, not the result: it records what was asked for
so a shot can be reproduced. Every field is normalised against the model's
declared capabilities on save, which means a hand-edited file cannot request a
10-second clip from a model that only makes 5-second ones — the value is clamped
and the file stays runnable.

`ratio` is one of `adaptive`, `21:9`, `16:9`, `4:3`, `1:1`, `3:4`, `9:16`.
`adaptive` follows the source frame, so it is only kept for image-to-video;
text-to-video falls back to `16:9`.
`resolution` is one of `480p`, `720p`, `768p`, `1080p`, `2k` — the tier sets the
short edge, so `2k` at 16:9 is 2560×1440. `duration` is whole seconds and is
clamped to the model's range (`4`–`15` for MiniMax H3, with a documented local
extension to 30).

`seed: null` means "let the model choose", which is a different statement from
`seed: 0`.

`job` is optional and records the last request: `queued`, `running`, `done` or
`failed`. Keeping it in the document is deliberate — reopening a project should
show that a clip was requested and never arrived, rather than presenting an
empty node as if nothing had happened. `previewUrl` is stripped on save and on
import; the parser keeps the `assetId` and drops any URL a shared file supplies.

### `image` crop

An image node may carry a `crop` rectangle, normalised to the source image:

```json
"crop": { "x": 0.12, "y": 0.08, "width": 0.76, "height": 0.84 }
```

It is non-destructive: the asset is untouched and only the visible region
changes. Producing the crop writes a new PNG and creates a new node, so the
original frame is always recoverable.

### `audio`

```json
{
  "assetId": "…",
  "fileName": "vo-01.wav",
  "mime": "audio/wav",
  "duration": 12.4,
  "volume": 1,
  "waveform": [0.12, 0.44, 0.81, "…"],
  "prompt": "optional"
}
```

`waveform` holds normalised peak amplitudes (0–1) so a waveform thumbnail renders
without decoding the audio again.

### `script`

```json
{
  "synopsis": "One sentence about the story.",
  "shots": [
    {
      "id": "shot_Xy12",
      "number": "01",
      "scene": "Riverside, dusk",
      "description": "Wide establishing shot, mist over water",
      "shotSize": "Wide",
      "cameraMove": "Slow push in",
      "dialogue": "",
      "duration": 4,
      "keyframeNodeId": "image_A1b2"
    }
  ]
}
```

`shotSize` and `cameraMove` are free-form strings. The UI offers presets but does
not restrict values, because productions use their own vocabulary.

### `group`

```json
{ "label": "Shot 01–05", "color": "#7C8598" }
```

Groups are visual containers. They have no ports and cannot be connected.

## Edges

```json
{
  "id": "e_Qw3rTy5uIo",
  "source": "text_A1b2C3d4E5",
  "target": "image_Z9y8X7w6V5",
  "sourceHandle": "out",
  "targetHandle": "prompt"
}
```

| Field | Notes |
| --- | --- |
| `source`, `target` | Node ids. An edge whose endpoints are missing is dropped on import, with a warning. |
| `sourceHandle` | Output port id. Defaults to `out`. |
| `targetHandle` | Input port id. Defaults to `in`. |

Port ids refer to the node type's declared ports. See
[`packages/core/src/ports.ts`](../packages/core/src/ports.ts) for the table.

An edge is valid only when the source port's kind can feed the target port's
kind, when it does not duplicate an existing edge, and when it would not create a
cycle. Invalid edges found in a file are not repaired — the file is rejected if
the shape is wrong, and dangling edges are dropped.

## Why media is not embedded

Embedding base64 media would inflate a small project to hundreds of megabytes,
make diffs meaningless, and make the file unreadable in an editor. Projects
reference assets by content hash instead.

The trade-off: **a `.scv` file alone is not enough to reproduce a project.** You
need the assets too. An export mode that bundles everything into a single archive
is planned; it will use a container format rather than inlining blobs into the
JSON.

## Compatibility rules

- A reader **rejects** a file whose `version` is newer than it supports.
- A reader **strips** unknown fields rather than failing.
- A writer **never** emits fields it does not understand, so a round trip through
  an older build loses those fields. Keep documents in mind before downgrading.

## Writing a tool against this format

Minimum viable reader:

1. Parse JSON.
2. Check `format === "scenvo"` and `version <= 1`.
3. Treat `nodes[].type` as a closed set; ignore nodes with unknown types rather
   than failing.
4. Drop edges whose endpoints are not present.
5. Never trust `assetId` to resolve; a document can arrive without its media.
