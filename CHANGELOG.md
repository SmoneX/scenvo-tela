# Changelog

All notable changes to this project are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and
this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **Scenvo-tela fork baseline (0.1.0, based on Scenvo 0.3.1)**: local Node
  Host (`apps/host`), default tela engine supervisor, optional Host-managed
  ComfyUI backend, model catalog, one-click `start.cmd`, and a built-in optional
  MiniMax-H3 ComfyUI workflow preset.
- **Open-source edition deployment aids**: read-only `scripts/preflight.mjs`
  (`--json` for agents; derives required models from the minimal pack, launch
  checkpoint/text encoder overrides and `--lora` extra args, emits
  `requiredPack`/`missingModels`/`compatibilityNote` and `availablePacks`;
  detects stale builds, Host/tela port conflicts, missing or invalid
  safetensors), `--catalog --json` for the full read-only compatibility catalog
  with `sourceUrl`/license/target metadata, and public `AGENTS.md` deployment
  rules that tell agents to point users to model sources instead of downloading.
- LAN clipboard fallback (`execCommand`) so copy buttons work on plain HTTP LAN
  pages; Host startup strips legacy `hfMirror`/`hfToken` config keys.

### Changed

- **Open-source edition is tool-only: model downloading removed everywhere.**
  The Host no longer exposes `/api/models/download*`, no fetch script ships in
  the repository, no mirror/token settings are stored, and no repository code
  contacts model repositories. The "模型" tab is read-only (installed/missing,
  target paths, licenses, repo source links, copy path/dir, plus a "查看来源说明"
  dialog stating the project does not own, authorize, distribute or endorse
  model weights and that the catalog is a compatibility reference only). The
  separate self-use build keeps the in-app downloader.

### Security

- Host validates `Host`/`Origin`/`Sec-Fetch-Site`, requires JSON content-type on
  API mutations, serves only static GET/HEAD without a token, and limits query
  tokens to log SSE streams and `/comfy/ws`.
- ComfyUI is proxied through Host `/comfy/*` (HTTP + WebSocket); the Host no
  longer launches ComfyUI with wildcard `--enable-cors-header`.
- tela API key is redacted from logs and status and omitted from public config;
  Host config stores no HuggingFace mirror/token; config writes use 0600 on POSIX
  and logs are created with 0600.
- Dev server binds `127.0.0.1` by default and proxies `/api`, `/tela`, `/comfy`
  through the Host; added CSP and basic security headers to Host responses.

### Fixed

- The launcher no longer contains a machine-specific Node path.
- Documentation and NOTICE clarify ComfyUI's separate GPL-3.0 status, the
  optional H3 preset provenance, TelaDesktop MIT text, and the exact
  OpenAI-compatible `/v1/*` subset.

## [0.3.1] - 2026-12-10

### Changed

- **The lab no longer writes fixtures into the project library.** Generating a
  fixture keeps it in memory, so the real project list and IndexedDB store are
  untouched.
- **Production builds no longer ship source maps.** `pnpm build` omits `.map`
  files; development source maps are unaffected.

## [0.3.0] - 2026-12-10

### Changed

- **Imported projects cannot load remote media.** `previewUrl` and
  `maskPreviewUrl` are dropped when a `.scv` is opened, and rebuilt only from the
  local asset store. A shared project file can no longer make the app request an
  external URL.
- **Scenvo no longer bundles ComfyUI workflows.** The three API-format graphs
  that shipped with the canvas were community-derived and carried node classes
  and model filenames the project cannot redistribute or support. They are gone.
  The three node kinds keep their class-based contracts — video (MiniMax H3),
  image (Qwen 2.1 Turbo) and audio (IndexTTS 2.5) — and the builders still patch
  only the values a node owns. You now export a workflow from ComfyUI in API
  format and import it once per kind under **Tasks → Workflows**; Scenvo
  validates the required classes and wiring before saving it. Workflow exports
  are ignored by git and rejected by CI, because they may name private models or
  local paths. See `docs/comfyui.md`.
- **The export script no longer writes a tracked file.** `pnpm comfy:api` now
  defaults its output to `./workflow.api.json` instead of a checked-in template.
  Exports are ignored by git and rejected by CI, so they cannot enter the
  repository. Import that file in the app.
- **The npm registry is no longer pinned to a mirror.** The project-level
  `.npmrc` pointed every install at `registry.npmmirror.com`; it now leaves the
  registry to the user's own configuration. A local mirror still works, but it is
  opt-in rather than imposed on everyone who clones the repository.
- **The README no longer names model families.** It describes video, image
  editing and speech workflow contracts instead. Model and node-class names
  remain in `docs/comfyui.md` only as compatibility identifiers, with an explicit
  no-endorsement notice.
- **Voice cloning asks for a one-time rights acknowledgement.** The audio node
  shows a permission reminder and asks for confirmation before a reference is
  chosen or a run is submitted; the answer is remembered per browser. The README
  and ComfyUI guide state that cloning another person's voice requires their
  explicit consent and must not be used for impersonation, fraud or false
  endorsement.

### Added

- **Text-to-image is the fifth image workflow.** 文生图 sits beside edit, 扩图,
  移除 and 重绘 and runs the same Qwen 2.1 Turbo chain, minus the reference: the
  prompt drives the encoder's own empty latent, which the workflow already hands
  to the sampler. It needs no picture in the node and no reference wired in —
  both are ignored rather than uploaded — and the result still arrives as a new
  node, so an empty image node becomes a generator in one click. Resolution
  defaults to a one-megapixel square, since there is no source size to keep.
- **Image settings moved one level down.** The image workbench now lists its five
  modes on one row and keeps only the prompt and the mask; 画面比例, 分辨率, 种子
  and the outpaint border live in a 调参 panel that opens as a second column
  beside the workbench — top-aligned and one gap to its right, not off at the
  node's side — with the same type and border sizes as the video node's settings.
  It flips left only when the canvas pane has no room. The panel no longer spends
  a third of itself on settings nobody changes between two prompts.
- **The image prompt references pictures the way the video prompt does.** `@`
  opens the node's own picture as 图片1 and every wired picture after it, each
  token carrying a small thumbnail; the strip under the prompt lists the same
  numbering. The stored prompt keeps the readable `@图片1` token — copy never
  carries the thumbnail — and submission rewrites it to the `<image1>` name the
  workflow's text encoder expects.
- **Text-to-image chooses its frame, at the model's own sizes.** 画面比例 offers
  智能 plus the same eight ratios the video workflow uses, and 1K/2K print the
  exact pixels of the chosen frame: Qwen-Image-2.1 recommends 2048×2048,
  2400×1792, 1792×2400, 2528×1696, 1696×2528, 2752×1536 and 1536×2752 at 2K, with
  the one-megapixel table (1024×1024, 1152×864, …) as the faster tier. 9:16 is
  864×1536 at 1K and 1536×2752 at 2K. The control appears only in 文生图: every
  other mode's frame comes from its picture, and resizing those latents would
  shift the edit. 智能 keeps the encoder's square latent.
- **The video prompt shows what each token points at.** A `@图片1` in the prompt
  now carries a small thumbnail of that picture right after the text. The token
  and its picture behave as one unit — Backspace removes both, the caret cannot
  land inside — while copy, cut and paste move plain text only: the thumbnail is
  never written to the clipboard, and the prompt the model receives is the
  editor's text with no image data in it.
- **The brand mark opens a project menu.** 新建项目, 导入项目 and 导出项目 sit under
  the logo — the same three actions that were only reachable from the file
  cluster — and it closes on an outside click or Escape. The top bar's own file
  buttons are unchanged.
- **A workbench title renames its node.** Image, video and audio panels show the
  node's title in the header; double-click it to edit in place, with Enter or
  blur committing and Escape cancelling. It is the same `title` the caption above
  the card shows, so the two names never disagree.
- **Image nodes carry all four Qwen 2.1 Turbo workflows.** A click on the node
  opens a workflow panel directly beneath it — closing when another node or the
  same node is clicked — with edit, 扩图 (outpaint), 移除 (remove) and 重绘
  (inpaint) as chips, the inspector mirroring them. The node's own picture is
  `@图片1` and wired pictures follow as `@图片2`, `@图片3` …; typing `@` opens
  the list and drops the token at the caret. Outpainting exposes the four border percents and
  shows the resulting canvas size, rounded to the 8px grid the graph uses.
  Remove and inpaint paint directly on the picture with a sizeable brush; the
  strokes are saved as a full-resolution white-on-black mask that follows the
  node through save, reload and undo, and is cleared when the node receives a
  different picture. A run never overwrites the source — the result arrives as a
  new node, connected to the one that asked for it. Resolution defaults to the
  source size, with the workflow's presets beside it, and the seed is editable
  and rerollable.
- **Local storage says whether it is protected.** Scenvo asks the browser for
  persistent storage on boot — retrying once on the first interaction, because
  Chrome only grants it after a site has engagement — and the status bar shows
  the last save time, the footprint, and whether the browser has promised not to
  evict the project. A refusal reads "may be cleared", so a project that can be
  evicted is not mistaken for one that cannot.
- **The tasks tab shows what every client is running.** ComfyUI's queue is
  global, so prompts Scenvo did not submit — another tab, another browser, or a
  run left behind by a closed session — are listed under "其他客户端" with their
  progress and a cancel button. Recent history supplies the finished ones, capped
  so the list does not become a log. Ownership is decided by prompt id, so a run
  started here is never listed twice, and another client's output is shown but
  never imported into this browser's assets.
- **Tabs in one browser stay in step.** A save tells a tab showing the same
  project to reload the copy just written, and job progress is mirrored so both
  task panels agree. A tab with unsaved edits ignores the reload rather than
  losing them, mirrored progress never marks the document dirty, and nothing
  leaves the machine.
- **Audio nodes synthesize speech through IndexTTS 2.5.** Text, five languages,
  speed, eight emotion presets with a strength slider, and a seed, all editable
  from the header panel and the inspector. The voice is cloned from the first
  wired audio clip, falling back to the node's own recording; a node with neither
  says so instead of queueing a run that can only fail. The panel's reference
  picker creates (or reloads) the audio node the voice comes from, so a take can
  be re-synthesised without replacing its own source. The finished track replaces
  the node's audio in place.
- **Audio settings follow the node.** A click (not a drag) on a node holding a
  track opens its settings panel directly beneath it; an empty node's click asks
  for a file instead. Clicking the node again or selecting something else closes
  the panel. The node now has one input (`Text / Audio`) instead
  of separate text and voice ports — a text node supplies the line, an audio node
  the voice — and the line field expands so long scripts can be reviewed without
  scrolling a three-row box.
- **A multi-node selection can be arranged, not only aligned.** The floating bar
  that appears with two or more nodes carries the node count, 堆叠 (a cascading
  deck), a 编组 menu (group / ungroup) and a 布局 menu: 宫格布局 packs the
  selection into a near-square grid, 智能布局 runs the layered graph layout over
  just those nodes, and 水平排列 / 垂直排列 line them up in order. Every action is
  one undo step and leaves the rest of the canvas where it was. The six align
  and two distribute icons that used to end the bar are gone — eight unlabelled
  glyphs made it three times wider than it needed to be — and left-align stays
  on the canvas menu.
- **The status bar reports ComfyUI and the machine.** Online state, the running
  and queued counts, and GPU and RAM fill percentages sit beside the save state;
  hovering them shows the GB figures. The left rail's hardware tab still carries
  the full detail.
- **The selection is painted once and follows the picture.** The brush used to
  appear only in 移除 and 重绘; it now shows in every image mode except 文生图, so
  a region painted while editing a prompt is still there after switching modes.
  A selection belongs to the picture it was painted on: an image node with no
  picture of its own reads the first wired picture's selection and runs on that
  picture, with the workbench naming the source instead of offering a second
  brush, so removing or repainting downstream no longer starts from a blank
  selection. Wired pictures after the first never supply one, and a picture with
  no selection refuses the run instead of editing the whole frame.

### Changed

- **The chrome is black, and the canvas comes first.** The blue is gone: the
  canvas is a black dot grid, nodes are near-black cards with one thin neutral
  border, and selection lifts with a single light edge instead of a coloured
  glow. Category colours are neutral greys, so a node's kind is read from its
  icon and caption rather than a hue. That caption now sits above the card —
  icon, title and lock/collapse affordances on one row — leaving the card a
  clean frame for the picture; ports and resizing are unchanged.
  The library became a floating icon rail over the canvas with a white add
  button and a flyout panel, so opening it never pushes the graph sideways;
  click the active tab to fold the flyout, or the top-bar toggle to hide the
  rail. Its old drag-to-resize width is gone, the rail now sits on the
  vertical middle of the left edge, and its flyout starts folded: the rail is
  always there, but the panel that covers the graph waits for a click on a tab.
- **The top bar floats in pills instead of a docked strip.** Identity and node
  creation sit in a left cluster; history, files, search, view toggles and
  preferences in two right clusters, all using the rail's rounded, blurred
  shell. The canvas starts at the top edge of the window, and the clusters wrap
  when the window narrows.
- **Connection ports lean toward the pointer.** As the cursor comes within a few
  pixels, a port wakes, takes on its accent glow and pulls a couple of pixels
  toward the cursor before it is actually hovered; the existing hover ping and
  the ring's hit area are unchanged.
- **Video settings hang below the card, like the image node's.** The stage is the
  whole card — a player, or a drop target printing the output size — and the
  prompt, reference chips, job strip and generate control live in a panel fixed
  under it. Opening that panel does not resize the node; it floats on the canvas,
  and folding it leaves the card exactly as it was. The 调参 settings keep their
  own panel beside the node, and expanding the prompt raises the box inside the
  panel (up to 320px) instead of growing the node. Selecting another node closes
  the panel, and a click (not a drag) on a filled node toggles it.
- **Every new node starts square.** Text, image, video and audio nodes are all
  created at 280×280, so the empty state is the same card everywhere; script
  nodes are 520×520 and group frames 480×480. An audio node keeps its square
  until a track is actually loaded and then collapses to the 294×78 waveform
  strip. Opening a project moves nodes still sitting at an old default — the
  280×200 card, 520×380 script or 480×360 group — onto the square, growing the
  height and leaving their width alone; empty audio nodes at any stored default
  join them.
- **The image workbench prompt folds.** It starts as a two-line field and grows
  to a paragraph with the same 展开/折起 control the video prompt uses. The node
  and the canvas underneath never move.
- **A picture or a clip is a way into its workbench.** A click on an image opens
  the image workflow; a click on a loaded video's picture opens its shot settings.
  The video's native control bar keeps its own clicks, so play, pause and seeking
  are unchanged.
- **An empty card is one big way into its workbench.** A click anywhere on an
  empty image, video or audio card — face, edge, caption — opens the workbench.
  Uploading moved to a labelled 选择文件 button in the empty state, and only that
  button opens a file dialog. There is no invisible border band to find and
  nothing to aim at, and drag-and-drop still loads a file anywhere on the card.
  The button keeps `nodrag`, so a press on it that turns into a drag moves the
  node instead of starting a file pick.
- **Empty cards say less.** The empty image, video and audio states are now just
  the kind's icon at twice its old size, centred, with 选择文件 underneath. The
  "drag a file or use the button" lines, the supported-format hints and the
  video's output-size readout are gone — the button already says what to do, and
  the card no longer reads as a paragraph.
- **The node library flyout is half its width.** Palette entries stack in a single
  column inside a 132px sheet instead of a two-column 248px one, so it covers far
  less of the graph while still listing every node type.
- **The inspector starts hidden.** New sessions no longer open the right-hand
  inspector; it is one click away in the top bar.
- **Panel text is white where it matters.** In the image, video and audio panels
  and in the video settings panel, values, labels and chips render in pure white;
  section headings and secondary hints keep their grey.
- **The seed is written to whichever input the sampler actually has.** Stock
  `RandomNoise` calls it `noise_seed`, while `KSampler` and `SelfLiftH3Sampler`
  call it `seed`; writing the wrong key would leave the workflow's own seed in
  place and silently ignore the user's.

### Removed

- **The outline panel is gone.** Its toolbar button was the only way in; the
  panel, its filter and its strings left with the button. Node stepping and the
  status bar's orphan count stay.

### Fixed

- **Painting on an image actually paints.** The mask canvas was mounted only
  after the fit had a size, so a freshly loaded picture got a canvas that was
  still 300×150 and the strokes landed in the wrong place — the brush looked
  dead. The canvas now mounts with the node and is resized to the picture as
  soon as its frame is known, so a stroke follows the pointer at any zoom
  level. The saved mask is also correct for sources larger than the 1600px
  painting overlay: the flattened strokes are mapped into the picture's own
  rectangle instead of being drawn at overlay coordinates on a full-size
  bitmap, and the two axes use their own pixel ratios so a non-square frame no
  longer skews the stroke.
- **The image, audio and video cards open from their border too.** A media card
  fills its whole frame, so the only border left was a single pixel and a press
  on it either missed the node or landed on the video. All three cards now test
  the pointer's position against the frame's band, so a press on the frame
  toggles the panel while a drag that starts there still moves the node — and on
  an empty card the border opens the workbench instead of a file dialog. The
  target no longer decides: pressing an unselected card selects it, which mounts
  the resize line under the cursor, and that used to turn a click on the outer
  edge into a file dialog. The band is no longer a six-pixel secret: an empty
  card's band is 16px and tints with the node's accent under the pointer, so
  the border shows itself before the press; a loaded card keeps it thin for the
  playback controls. The caption is chrome too and opens the workbench, so
  neither gesture asks anyone to aim. The band stays within the node, so a card
  that fits does not report overflow, and resize handles and ports keep the
  pixels they own.
- **A tab closed inside the autosave window keeps its last edit.** The 1.2s
  debounce that keeps dragging cheap was also the only path to disk, so hiding
  the page or closing the tab inside that window dropped the change. Autosave
  now flushes on `visibilitychange` and `pagehide`, and a write that was in
  flight no longer marks the document saved if it changed while the write ran.
- **Masked image runs keep the rest of the picture.** A remove or repaint run on
  the image node returned a flat beige frame with only the painted blob redrawn.
  `TextEncodeQwenImage21` emits an all-zero latent by design, and a noise mask on
  zeros keeps zeros outside the paint, which decode to beige. The graph now
  VAE-encodes the picture at the encoder's working size (`ImageScale` →
  `VAEEncode`), masks that real latent, and composites the original back over the
  decoded result, so everything outside the paint is byte-identical. Outpainting
  uses the same latent and restores the interior through the inverted pad mask;
  its result now has the padded size instead of a blurred copy of the source.
  The removal marker is thresholded to a solid green fill and the sampler's mask
  is grown 12px, which removes the green rim the first fix left along the brush
  edge.
- **A new video node opens as the editor, not the player.** The migration that
  moves nodes saved before the folded strip treated the spec's own 400×520
  default as a legacy footprint, so a node created from the palette arrived
  already folded — a 240-wide player over an empty stage, with the prompt and the
  generate controls hidden behind a click, which is the one thing a node made
  from scratch needs. An empty node now opens at the full 400×520 and keeps that
  size when selection moves elsewhere, because there is no clip to watch folded;
  once a clip lands, folding and the automatic fold-on-deselect behave as before.
  The folded player also gets the floor it needs: 240×150 replaces the editor's
  280×340 minimum, which the resizer was using to pull a folded node back open
  the moment its edge was touched.
- **`SaveVideo` needs a flat `format`.** A `DynamicCombo` takes its container as
  the value and its nested choice as a sibling key — `format: "mp4"` plus
  `codec: {codec: "h264"}`. Passing the nested object passes validation and then
  arrives at `execute()` as nothing, which fails at the very last node after the
  whole render has already run.

- **Image nodes take the picture's shape.** The frame used to be a 320×320 square
  whatever went into it: a 16:9 shot left bars above and below, a portrait one left
  bars either side, and every empty frame reserved the room of the largest picture
  it might ever hold. The frame is now derived from the picture and its crop — a
  4:3 photo gets 277×258, a 9:16 portrait 146×310, a 16:9 frame 300×219, roughly
  40% less area than before — and the picture fills it. Projects saved with the old
  square are re-fitted when opened, unless the node was resized by hand. A crop
  re-fits too, so cutting a landscape photo down to a portrait slice gives a
  portrait node. The header gained a **按画面调整节点** button for a frame that was
  resized by hand.
- **`@` in a prompt no longer needs a space in front of it.** The trigger was
  `(?:^|\s)@`, which is exactly wrong for Chinese: a space costs an IME switch, so
  `一只猫@` silently opened nothing.
- **The `@` list can no longer be cut off.** It was absolutely positioned inside
  the node, which clips its content — the prompt sits at the bottom of a video
  node, so the lower half of the list fell outside, and expanding the prompt made
  it worse. It is now rendered in a portal, positioned in viewport coordinates,
  flipped above the field when there is no room below, capped to the space that
  exists and laid out in columns instead of one tall stack. It re-measures on
  scroll, resize and wheel, so zooming does not leave it floating.
- **The audio node is 70% of its size**: 294×78 instead of 420×112, with the meta
  footer dropped (the row already shows elapsed and total time) and the waveform
  tightened. Nodes in existing projects that sit at exactly the old default are
  compacted when the project is opened; a node somebody sized by hand is left
  alone, and the compaction does not mark the project dirty.
- **Expanding a video node's prompt grows the prompt, not the video.** The preview
  stage used to be `flex-1`, so it absorbed every spare pixel — expanding the
  prompt enlarged the video and left the prompt at its 168px cap, which is
  precisely backwards. The stage is now sized from the output aspect ratio and
  capped to a share of the node, and the prompt block takes the freed height.
- **Clicking a video node closes its parameter panel.** Drags are excluded by
  comparing the pointer-down position, since a click still fires after a drag that
  starts and ends on the same element.
- **The canvas menu offers 复制** alongside 在此粘贴, disabled with an empty
  selection.
- **Media nodes have one input.** An image node used to declare two — `prompt`
  for a text and `reference` for another image — which put two dots on the same
  edge and asked the user to pick a type the app can infer anyway. Images and
  videos now both expose a single `reference` input, matching what the workflow
  already does with whatever is wired in. Port ids from older `.scv` files
  (`prompt` on an image, `ref` on a video) resolve through an alias table, so
  existing projects keep their wiring.
- **Ports sit on the node's vertical centre line.** They used to stack down from
  the top, which left a tall node looking wired at the shoulder.
- **The audio node is a long rectangle.** 420×112 instead of 320×180, with one
  row: play, waveform, time. The waveform is a single SVG path drawn twice and
  clipped at the playhead instead of one `<span>` per sample — a few hundred
  fewer elements per audio node — and it stretches to any node width.
- **Video nodes report progress as a percentage**, on the job strip and in the
  generate button, and the prompt box gains an expand control that grows the node
  and restores the previous height when collapsed.
- **Both side panels collapse** from the toolbar, and the choice is remembered.

### Added

- 复制 / 复制到下方 / 在此粘贴 on the canvas and node menus, backed by an
  in-memory clipboard and Ctrl+C / Ctrl+V. Duplicating places copies below the
  originals rather than diagonally on top of them.
- **Dragging a row out of the asset library onto the canvas** creates a node where
  it is dropped, typed from the asset's own mime rather than the library's current
  filter.

### Fixed

- **A measured element was only ever measured once.** `useElementSize` attached its
  `ResizeObserver` in a callback ref and disconnected it in an effect cleanup;
  StrictMode runs effect → cleanup → effect on mount, so the simulated cleanup
  killed the observer immediately and nothing re-attached it. The visible symptom
  was an image drawn at the fit it had computed for the *empty* node's box, and it
  is why the picture used to sit letterboxed inside a frame that had just been
  shaped for it. The callback ref now owns the lifecycle, since React calls it with
  `null` on unmount.

- **Clicking an asset created an empty node — again, for a different reason.** The
  panel dispatched a `scenvo:attach-asset` event for the canvas to pick up, but
  `new CustomEvent(...)` defaults to `bubbles: false` while the listener sat on
  `document`, so the event never left the element it was fired on. The placement
  is now a plain function call (`lib/attach.ts`); a data operation does not need
  an event bus, and routing it through one had now produced the same symptom
  twice.
- **A node could not load a file once it had one.** The drop handler lived on the
  empty-state button, which stops rendering as soon as a node holds a picture,
  clip or track. Dropping a replacement on a filled node did nothing at all — no
  error, no change — so the node looked like it refused files. The whole node is
  now the drop target: the border lights up, a "drop to load" badge appears, and
  releasing replaces the media. A file of the wrong kind is refused with a toast
  rather than silently accepted, and a read-only node ignores drops entirely.
- **Replacing media could blank another node.** Releasing the old object URL was
  unconditional, but a duplicate briefly shares its original's URL — and so does a
  project that has just loaded. The URL is now released only when no other node
  still displays it.
- **Right-click → 上传 created an empty node.** The flow created the node, then
  dispatched a `scenvo:drop-file` event at it for the node's drop handler to pick
  up — but nothing ever listened for that event, so the file was discarded. The
  same broken hand-off was behind "place this asset" in the library panel. Both
  import and write the node data directly now.
- **Duplicated nodes lost their picture.** `cloneNode` strips `previewUrl` to keep
  session-scoped object URLs out of saved files, which also made a copy render as
  an empty frame until the project was reloaded. Copies keep the URL and are then
  given their own, so replacing the media on one cannot revoke the URL the other
  is still using.
- **A style warning on every edge.** The glow paths set the `animation` shorthand
  and `animationDelay` in the same style object; depending on write order the
  shorthand can reset the per-edge delay that staggers the wires. Written as
  longhands now.
- **Importing photographs no longer makes the canvas heavy.** Two photos were
  enough to make the whole interface lag; the cost was invisible in the DOM,
  which is why it took measuring rather than looking.
  - Images are drawn from a 1600px derivative instead of the original, and the
    asset library from a 160px one. A 5000×3750 photo now holds 7 MB of decoded
    pixels in the node instead of 72 MB; a 12000×9000 one holds 7 MB instead of
    432 MB. The original stays stored byte-for-byte for cropping and for uploads
    to a model.
  - Importing a file hashes the bytes directly instead of building a latin-1
    string per 64 KiB chunk: 20 MB went from 782 ms of blocked main thread to
    120 ms. The digest is bit-identical, so existing assets keep their ids.
  - Both display copies come from a single decode. The import used to decode the
    file once to read its dimensions and again to build a preview.
  - The asset library lists 160px thumbnails, so refreshing it no longer decodes
    every original in the project into a 28px box.
  - `useElementSize` reads the ResizeObserver's own `contentRect` rather than
    calling `getBoundingClientRect()` inside the callback, which forced a
    synchronous reflow per measurement. It also reports layout pixels, so an
    image's fit no longer depends on the zoom level it was mounted at.
- Replacing a node's media releases the previous object URL.
- Reopening a project restores its media. A node stores an `assetId` and an
  object URL, and an object URL only lives as long as the tab that made it, so
  after a reload every image frame came back empty even though the bytes were in
  IndexedDB. On load the URLs are now rebuilt from the stored asset — the
  derivative where one exists, which is also how older projects pick up the new
  display copies without being re-imported. This is applied outside the command
  stack: reconnecting media is not an edit, so it does not fill the undo history
  or mark the project dirty.

### Changed

- The edge glow is stacked strokes rather than a blurred, drop-shadowed path.
  Filtering an always-running dash animation re-rasterises it every frame; on a
  machine without hardware acceleration that is a permanently busy CPU. Same
  look, no per-frame filtering.

- The canvas menu is five bare nouns — 文本 / 图片 / 视频 / 音频 / 上传 — instead
  of five "新建…节点" sentences. Script nodes are created from the top palette,
  where they belong: one per project, not dropped mid-canvas.
- Connection ports are now a 20px ring with a plus, floating 8px outside the
  node border, coloured by the node's accent. Hovering the node brings them up;
  touching one scales it, glows it and pings a halo outward.
- Edges carry a moving light: a short streak travelling along a dim rail, with a
  bloom under it. Each wire is phase-offset from its id so the graph does not
  pulse in lockstep, and the streak speeds up while the source node is running.

### Added

- Dragging a connection onto empty canvas opens a create palette listing the
  node types that can actually receive what the source produces — an image
  offers image and video, a video offers video. Picking one creates the node
  already wired, in one undoable step, from the exact port the drag left.

## [0.2.0] — 2026-10-21

Scenvo now runs. Until this release the canvas could describe a shot; from here
it can produce one, by driving a local ComfyUI through the user's own MiniMax H3
workflow.

### Added

**ComfyUI execution**

- `providers/comfy`: a client for upload, queue, websocket progress, cancel,
  history and result download, plus the runtime that ties a node to a job.
- The H3 graph is not rebuilt in TypeScript. `scripts/extract-comfy-api.mjs`
  asks a running ComfyUI to convert the user's own workflow into API format with
  its own `graphToPrompt()`, so whatever they tuned — LoRAs, attention patches,
  the SelfLift upscaler — is exactly what runs. Re-run the script after editing
  the workflow and Scenvo follows.
- Values Scenvo owns are resolved by node class, not by id: prompt, aspect
  ratio, megapixels, duration, steps and seed. A re-exported workflow keeps
  working without touching code.
- References wired into the node are uploaded, then assigned to the workflow's
  own slots by kind and order — images to `ref_image_N`, clips to
  `ref_video_N`, audio to `ref_audio_N` — which is what makes `@图片1` mean the
  same thing in the prompt and in the graph.
- Unreachable nodes are pruned before submission. A removed reference otherwise
  leaves a `LoadImage` pointing at a file that is no longer uploaded, and
  ComfyUI validates every node it is given.
- A finished clip is downloaded into the content-addressed asset store and
  attached to the node, so a project keeps its renders without a folder of
  orphans.

**Left rail**

- Four tabs: nodes, assets, tasks, hardware.
- Assets lists everything in IndexedDB with thumbnails and filters; clicking one
  places it in the canvas through the same import path as a drop.
- Tasks shows the live queue, per-job progress and a cancel button.
- Hardware reports VRAM and RAM from `/system_stats`, because a stuck render is
  usually an out-of-memory render.

**Video node**

- One input, one output. The workflow exposes twenty reference slots; the node
  exposes the one decision a person actually makes.
- Parameters moved into a panel that opens on click, with the workflow's eight
  official aspect ratios (four landscape, four portrait), four resolution tiers,
  duration presets plus a free slider, steps and seed.
- The prompt field grows with its content, up to nine lines.
- A determinate progress bar runs along the node header while it renders.

**Canvas**

- Right-click offers text, image, video, audio and upload; the upload picks the
  node type from the file.
- Connections glow, widen their hit area to 20px, animate while work flows
  through them, and reveal a scissors at the midpoint that cuts them on click.

### Changed

- Scenvo targets MiniMax H3 only. The other model entries are gone: a catalogue
  of models nothing can run is a promise the project cannot keep.

### Fixed

- ComfyUI refuses requests whose `Host` and `Origin` disagree on loopback, so
  the dev proxy must pass the original Host through. With `changeOrigin: true`
  every submit returned 403 with no explanation.
- Sampling below the workflow's `transition_step` failed with "transition_step 6
  out of range for 4 steps". The handover is now pulled back to the last
  possible step.

## [0.1.3] — 2026-10-19

### Added

**Video references**

- A video node now takes image, video and audio inputs, and exposes the
  synchronised audio track models like MiniMax H3 produce. Before this, an audio
  node could not be wired into a video at all.
- References are numbered from the graph in connection order, so an image wired
  in second is `图片2` and stays `图片2` when a third is added.

**`@` completion in the prompt**

- Typing `@` lists the connected references with thumbnails; picking one inserts
  `@图片1`, `@视频2`, `@音频1`. The token is plain text, so it survives a save
  and can be edited by hand.
- A strip under the prompt shows every reference as a thumbnail chip, and warns
  when there are more of a kind than the model accepts.

**MiniMax H3 parameters**

- Resolutions are now 768P and 2K (short edge 768 / 1440), which is what H3
  actually offers. 2K at 16:9 resolves to 2560×1440.
- Ratios gained `adaptive` (image-to-video only — text-to-video has no source
  frame to follow), 21:9, 4:3 and 3:4 alongside 16:9, 1:1 and 9:16.
- Durations are whole seconds with presets from 4s to 30s plus a free slider.
  H3 documents 4–15s; the local build's 30s ceiling is allowed but marked in red,
  because past 15s coherence drifts.
- Frame rate is fixed at 24 for H3, which is what the model runs at.

**Automatic node names**

- New nodes are named `图片1`, `图片2`, `音频1` … by type. Duplicates get the
  next free number, and deleting a node never renumbers the ones that remain.

**Image crop**

- Crop dialog with a draggable region, corner handles, thirds guides and ratio
  presets (free, 1:1, 16:9, 9:16, 4:3, 3:4, 21:9).
- Applying keeps the crop non-destructively on the node: the asset is untouched
  and the framing is stored as a normalised rect.
- Producing writes the crop to a new PNG at source resolution and creates a new
  image node beside the original, already connected to it.

### Fixed

- The image node laid its picture out against the node's declared size rather
  than the measured content box, so a resized or rotated node could clip or
  stretch. Layout is now computed from real pixels.

## [0.1.2] — 2026-10-19

### Added

**Video generation settings**

- A video node is now a brief, not just a drop target. It carries a prompt and
  selects for model, aspect ratio, resolution and duration; the inspector adds
  frame rate, seed, motion strength and a negative prompt.
- Stage preview: the placeholder takes the shape of the requested frame and
  prints the exact pixel size, so 16:9 and 9:16 are visibly different before
  anything renders.
- Six models in the catalogue (`packages/core/src/generation.ts`), four local
  and two hosted, each declaring the ratios, resolutions, durations and frame
  rates it supports. Adding a model is a data entry, not a code path.
- Output size is derived from the short edge, so 1080p keeps 16:9 at 1920×1080
  and 9:16 at 1080×1920. Both dimensions are aligned to 8px, which is what video
  models accept.
- Parameters are clamped to the model's capabilities on every edit *and* on
  save, so a hand-edited project cannot request a shape the model cannot make.
- Requests are queued onto the node with a status (`queued`, `running`, `done`,
  `failed`). Until a provider adapter registers itself the strip says so in
  plain words instead of spinning forever.
- The prompt can come from a connected text node, so a wired graph does not need
  the same sentence typed twice.

**Canvas interaction**

- Outline panel: every node listed by kind, with a filter, an orphan count and
  click-to-frame. Double-clicking a row zooms all the way in.
- Node navigator with a counter and `[` / `]` stepping, in reading order
  (top-to-bottom, then left-to-right).
- Tidy layout: a deterministic layered arrangement. Nodes are placed in columns
  by dependency depth and stacked within a column; group frames are wrapped
  around whatever ended up inside them. Undoable, and it reports "already tidy"
  rather than claiming work it did not do.
- Orphan detection: nodes with no connections are counted in the status bar and
  listed in the outline, because nothing leads the eye to them on a large canvas.
- Inline rename: double-click a node title to edit it in place. Renaming stops
  event propagation so the canvas does not also treat the double click as
  "focus this node".
- Double-click a node to focus it: the rest of the canvas dims, `Esc` exits.
- Snapping toggle, connection visibility toggle and read-only mode.
- Zoom presets at 50 / 100 / 200% from the status bar.
- Resizable side panels; double-click a divider to reset it.
- Drag to reorder shots in a script node, with folio numbers renumbering to the
  new order.

**Visual**

- Nodes gained a type stripe down the left edge, an "empty" badge in the header
  and a metadata footer (characters, dimensions, duration, shot count).
- Ports show their name on hover.
- Selection now gets a ring in the node's own colour plus a deeper shadow, so it
  reads at low zoom.
- Top bar regrouped into identity / create / history / files / view / preferences.
- Status bar reports node, connection and orphan counts, plus zoom presets.

### Fixed

- **Connection ports could not be grabbed.** The 12px dot straddled the node
  border and the node wrapper clipped with `overflow: hidden`, so only about a
  pixel of each port was reachable; a press anywhere on the dot landed on the
  node body and no connection line ever started. Content is now clipped
  separately from the ports, and each port carries an invisible 24px grab ring.
- Double-clicking a node title both renamed it and zoomed into it, because the
  canvas handler also received the event.

## [0.1.1] — 2026-10-19

Interaction and test-environment release. The canvas stopped being a blank
surface with five node types and became something you can work in.

### Added

**Canvas interaction**

- Context menu for the canvas, nodes and edges, with keyboard navigation
- Alignment guides while dragging, with magnetic snap at 6 screen pixels
- Connections coloured by the kind of value they carry
- Node search (`Ctrl+F`) across titles, prompts, text content and shot lists
- Arrow keys nudge the selection by 1px, `Shift` by 16px, coalesced into one
  undo step

**Arrangement**

- Floating arrange bar with six alignment targets and two distribute modes,
  shown only when a multi-selection makes them meaningful
- Non-destructive image rotation and flipping; the asset is never rewritten

**Export**

- Shot list export to CSV (UTF-8 with BOM, formula-injection guarded) and
  Markdown

**Test environment**

- `lab.html` — a second entry point with seeded fixture generators at four
  scales (5 / 50 / 200 / 9 nodes) and a 56-check self-test panel
- `scripts/smoke-lab.mjs` — drives the lab end to end in a headless browser

### Fixed

- **Serialisation was not byte-stable across a save → open → save cycle.** zod
  rebuilds objects in schema order, so the second save reordered every node's
  keys and dirtied the diff even with no edits. `toScv` now writes a canonical
  key order, with a regression test. This is the property the format
  documentation claimed and did not have.
- An example fixture wired a `keyframes` output from the wrong end, producing an
  edge React Flow could not route.

## [0.1.0] — 2026-10-19

The canvas release. The editing surface is complete and usable on its own;
running a graph against real models comes next.

### Added

**Canvas**

- Infinite canvas with pan, zoom, marquee selection, snap-to-grid and a minimap
- Five node types: text, image, video, audio and script, plus group frames
- Typed ports with compatibility rules, cycle detection and duplicate rejection
- Live connection feedback: invalid targets are refused while the link is being
  dragged, with the reason reported to the user
- Node resize, collapse, lock, duplicate, group, ungroup and z-order control

**Editing**

- Undo and redo over a command stack, with coalescing so a burst of typing
  collapses into a single history step
- Shot list editor: shot number, scene, frame description, shot size, camera
  move, dialogue and duration, with a running total
- Audio waveform rendering with click-to-seek and keyboard scrubbing
- Inline image and video preview, including fit/fill switching for images

**Projects**

- Autosave to IndexedDB with debouncing
- Multiple local projects: create, rename, duplicate, delete
- `.scv` import and export — plain JSON with stable key order, validated on read
- Content-addressed media store, so the same file imported twice is stored once
- Orphaned asset collection after a project is deleted

**Interface**

- Dark and light themes driven by CSS variables
- Simplified Chinese and English with runtime switching
- Keyboard shortcuts: space-drag pan, `T` for a text node, `Ctrl+Z`, `Ctrl+D`,
  `Ctrl+G`, `Shift+1` to fit, `Delete` to remove
- Drag and drop from the desktop onto the canvas, creating the matching node

**Core package**

- `@scenvo/core` with no DOM dependencies: document model, graph algorithms,
  port resolution, content hashing, history and `.scv` serialisation
- 49 unit tests covering connection rules, traversal, topological order,
  serialisation round trips and the history stack

### Notes

- Media is not embedded in `.scv`. Projects reference assets by id; the binaries
  live in the local asset store.
- No model weights are bundled and no network requests are made by the canvas.

[Unreleased]: https://github.com/SmoneX/scenvo/compare/v0.3.1...HEAD
[0.3.1]: https://github.com/SmoneX/scenvo/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/SmoneX/scenvo/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/SmoneX/scenvo/compare/v0.1.3...v0.2.0
[0.1.3]: https://github.com/SmoneX/scenvo/compare/v0.1.2...v0.1.3
[0.1.2]: https://github.com/SmoneX/scenvo/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/SmoneX/scenvo/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/SmoneX/scenvo/releases/tag/v0.1.0
