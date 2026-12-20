# Examples

## `demo.scv`

A worked example of a single scene. Import it with **Import .scv** in the toolbar.

It demonstrates the intended shape of a project:

- A **text** node holding the look-and-feel prompt
- An **image** node receiving that prompt, standing in for a generated keyframe
- A **video** node taking the image as its first frame and the same prompt as direction
- A **script** node with a three-shot list, feeding an **audio** node

The media nodes have no assets attached, because assets are not embedded in
`.scv` files. Drop your own image or audio onto them to see the previews.

Everything in this file is fictional and generated for the example. No real
location, person or production is depicted.

## Writing your own

Any valid `.scv` works. The format is documented in
[`docs/document-format.md`](../docs/document-format.md).

A minimal document:

```json
{
  "format": "scenvo",
  "version": 1,
  "meta": {
    "id": "prj_example001",
    "name": "Minimal",
    "createdAt": "2026-01-01T00:00:00.000Z",
    "updatedAt": "2026-01-01T00:00:00.000Z"
  },
  "viewport": { "x": 0, "y": 0, "zoom": 1 },
  "nodes": [
    {
      "id": "text_one",
      "type": "text",
      "position": { "x": 40, "y": 40 },
      "size": { "width": 300, "height": 200 },
      "data": { "text": "Hello, canvas." }
    }
  ],
  "edges": []
}
```

If you submit an example in a pull request, keep it to invented content. See
`CONTRIBUTING.md`.
