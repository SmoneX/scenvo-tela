# Scenvo-tela

Scenvo-tela 在 [Scenvo](https://github.com/SmoneX/scenvo) 画布前端的基础上加入本地 Host 服务（`apps/host`），用于驱动 [sfumato-ai/tela](https://github.com/sfumato-ai/tela) 推理引擎，并以浏览器工作流的方式在本机与局域网内使用。

![Scenvo-tela 无限画布工作台预览](./docs/assets/canvas-workbench.png)

> **协议**：Apache-2.0（本分支基于上游 Scenvo 0.3.1）。本项目**不包含、不分发** tela 引擎、ComfyUI 与任何模型权重。tela 由 ScrapeGraphAI Inc. 以 Business Source License 1.1 发布（2030-12-07 转为 Apache-2.0），需用户自行安装；ComfyUI 是独立的 GPL-3.0 程序，由 Host 启动用户本机已有的安装并通过同源代理访问；模型权重遵循各自许可。详见 [NOTICE](./NOTICE)。

## 快速开始（Windows）

1. **安装 tela 引擎**（约 480–610 MB）到 `%LOCALAPPDATA%\tela`：
   ```powershell
   irm https://raw.githubusercontent.com/sfumato-ai/tela/main/install.ps1 | iex
   ```
   把 `ffmpeg.exe` 与 `ffprobe.exe` 放到 `%LOCALAPPDATA%\tela\bin\`（与 `tela.exe` 同目录即可被自动发现）。
2. **构建并启动 Host**，浏览器打开 http://127.0.0.1:5610 ：
   - 构建完成后可直接双击根目录 **`start.cmd`**：自动启动 Host、拉起 tela 引擎并打开画布（`start.cmd comfy` 改为拉起 ComfyUI，`start.cmd both` 同时拉起，`start.cmd host` 只启动 Host）。
   ```bash
   pnpm install
   pnpm --filter @scenvo/core build
   pnpm --filter @scenvo/web build
   pnpm host        # node apps/host/server.mjs
   ```
   开发模式需先启动 Host（`pnpm host`），再另开终端跑 `pnpm dev`（Vite 默认只监听 `127.0.0.1:5600`，将 `/api`、`/tela`、`/comfy` 全部代理到 Host，由 Host 统一鉴权与转发）。
3. **打开页面右上角「引擎与目录」**：
   - **目录与启动**：设置引擎目录、模型目录（`TELA_MODELS`）、ffmpeg 目录、输出目录，带目录浏览器；调整 checkpoint / quant / vram-budget 等启动参数。
   - **模型**：开源版**不包含任何模型下载能力**（Host 与仓库内脚本均不下载）。“模型”页是只读清单：展示已安装/缺失、目标路径、许可与仓库来源链接，可复制目标路径或目录，并提供“查看来源说明”。清单只是本项目在特定本地环境验证过可协同工作的外部模型（兼容性参考），不表示本项目拥有、授权、分发或背书这些模型；请自行从模型权利人/官方仓库获取权重并确认许可允许你的用途，再放入对应目标目录。许可标签为尽力整理，仅供参考，以模型仓库为准。
   - **引擎**：启动 / 停止 / 重启 `tela serve` 与 ComfyUI，释放显存，查看两者实时日志（SSE）与 `tela doctor --json` 诊断；切换 Tela / ComfyUI 引擎。ComfyUI 可自动探测外部已启动的进程，也可由 Host 直接拉起（仅监听 `127.0.0.1`，离线环境变量，**不再**强制 `--enable-cors-header`）；其目录、Python、端口与额外参数在「目录与启动 → ComfyUI 后端」配置（默认目录 `~/Videos/ComfyUI-MiniMax-H3`，Python 留空自动用该目录下 `.venv`）。
   - **局域网**：开启后 Host 监听 `0.0.0.0` 并显示访问地址与访问令牌。静态页面可加载，但 `/api/*`、`/tela/*`、`/comfy/*` 与 `/v1/*` 都需要令牌（`Authorization: Bearer <token>` 或 `x-scenvo-token`；日志 SSE 与 `/comfy/ws` 用 `?token=`）。`/tela/*` 与 `/comfy/*` 由 Host 同源代理到仅监听 `127.0.0.1` 的后端；`/v1/*` 是 OpenAI 兼容子集（`/models`、`/videos`、`/images/*`）。
4. **画布**：视频节点走 `POST /v1/videos`（进度轮询 + 自动回填节点，`@图片1` 自动改写为 `<Picture 1>`），图片节点走 `/v1/images/generations` 与 `/v1/images/edits`。音频（TTS）暂仅支持 ComfyUI 引擎。
   - 极简 INT4 包在 RTX 5060 Ti 16GB 上实测：3 秒 73 帧 736×1312 视频约 110 秒，1024×1024 静图约 8 秒，参考图编辑约 14 秒。
   - 不挂 LoRA 跑 6 步可能欠去噪，可在「目录与启动 → 额外参数」加入蒸馏 LoRA（例如 `--lora <file>:1.0:branch`）。
   - **ComfyUI 引擎（兼容）**：右上角「引擎与目录」切到 ComfyUI（默认仍是 Tela）。ComfyUI 始终只监听 `127.0.0.1`，由 Host 的 `/comfy/*` 代理（HTTP + WebSocket `/comfy/ws`）供画布同源访问，**不需要**也不建议给 ComfyUI 开 `--enable-cors-header "*"`；Host 与手动启动都不带该参数。在左侧「任务 → 工作流 → 视频」点 **H3 模板** 可载入内置 MiniMax-H3 Ref2VA 工作流（可选预设，对应 `ComfyUI-MiniMax-H3` 后端的 w6a8 DiT + 4 步 turbo LoRA；模型文件名可在导入前按本机实际文件调整；来源与许可提示见 [NOTICE](./NOTICE)）。
5. **测试**：`pnpm test:host`（Host 单元测试）、`pnpm smoke:host`（引擎面板浏览器冒烟，需要 Host 已启动）。

配置保存在 `~/.scenvo-tela/config.json`（含令牌等敏感字段，POSIX 下写入权限为 0600）；日志与渲染输出在 `%LOCALAPPDATA%\scenvo-tela\output`（启动日志中的 tela API Key 会脱敏）；模型默认在 `~/.tela/models`。开源版 Host 不联网下载模型，也不保存镜像或 HuggingFace Token；从自用版迁移时，Host 启动会自动清除旧配置里的 `hfMirror`/`hfToken` 字段。

### 给 AI 助手的部署说明

仓库根目录的 [AGENTS.md](./AGENTS.md) 是公开的部署规则，供 Codex / Qoder / Claude 等编码智能体读取；豆包等通用网页智能体可直接读取该文件或使用以下流程：

1. 运行只读预检：`node scripts/preflight.mjs --json`，并运行 `node scripts/preflight.mjs --catalog --json` 读取只读兼容性目录、包定义与来源地址（`repo`/`sourceUrl`/`license`/目标路径）。预检会按当前 launch 参数（minimal 包 + launch.checkpoint/textEncoder 覆盖 + extraArgs 中的 `--lora`）输出 `models.requiredPack`、`models.required`、`models.missingModels`、`compatibilityNote` 和可用包 `availablePacks`；同时检查构建是否过期、Host/tela 端口是否被占用、模型是否为完整 safetensors。
2. 若预检提示 `web-build`/`web-build-stale`，运行 `pnpm install && pnpm build`（切换分支或改源码后必须重新构建）；缺少 tela / ffmpeg / 模型或端口冲突时停止自动操作。按包向用户汇总缺失项的 `label`、`license`、`repo`、`sourceUrl`、`expectedPath` 与 `userAction`，说明请用户自行从模型权利人/官方仓库获取并确认许可后放入目标路径。
3. 预检 `ok: true` 后运行 `pnpm host`，验证 `http://127.0.0.1:5610/healthz` 与页面。
4. 智能体**不要**替用户下载模型、不要执行或建议任何下载命令、不要猜下载 URL、不要关闭 Host 安全守卫或开启局域网/CORS。

本项目只是工具：自用版保留应用内模型下载；本开源版不包含任何下载能力（Host 与脚本均无），只保留只读兼容性清单、来源链接与许可说明，模型权重由用户自行从权利人/官方渠道获取。

---

<div align="center">

# Scenvo

**An open, local-first multimodal canvas workbench.**

[中文](./README.zh-CN.md) · [Docs](./docs/) · [Contributing](./CONTRIBUTING.md) · [License](./LICENSE)

</div>

---

Scenvo is an infinite canvas where text, images, video, audio and shot lists live
as connected nodes. It runs entirely in your browser, keeps projects on your own
machine, and talks to an inference backend you control — a local ComfyUI
instance.

Scenvo-tela keeps the Scenvo canvas and adds a local Host that supervises the
tela engine by default, with ComfyUI as an optional compatible backend. It ships
no model weights and sends nothing anywhere by default. This open-source edition
is tool-only: neither the Host nor any repository script downloads weights, and
no mirror/token settings are stored. It keeps a read-only compatibility catalog
of external model sources (repo links, license labels, target paths) so users
and agents can find models; users obtain weights themselves from the rights
holders or official repositories and confirm their licenses.
The only bundled
graph is an optional MiniMax-H3 video preset for ComfyUI; image and audio
workflows are still API-format JSON files you export from ComfyUI and import
yourself. Deployment agents should follow [AGENTS.md](./AGENTS.md) and start
with `node scripts/preflight.mjs --json` and
`node scripts/preflight.mjs --catalog --json`.

## Why another canvas tool

Most node-based AI tools assume the cloud: your assets upload, your project lives
on someone else's server, and you need a connection to open your own work.

Scenvo takes the opposite stance.

- **Local-first.** Projects, media and history live in IndexedDB on your device.
  Pull the network cable and everything still works.
- **A project is a file.** Export to `.scv` — plain UTF-8 JSON with stable key
  order. It diffs cleanly, reviews like code, and survives the tool that made it.
- **One provider, a boundary that holds.** The graph code knows a node's
  parameters and nothing about what runs them. Adding a backend means registering
  an adapter, not editing the canvas.
- **Built for shot-level work.** A first-class script node with a real shot list,
  because that is the artefact every video project actually starts from.

## What it drives

Scenvo-tela does not ship a model or weights. The Host drives tela by default,
and can also drive the ComfyUI you already run — more precisely, the workflows
you already tuned. A video node, an image node and an audio node each follow a
separate workflow contract. You import one API-format graph per kind in the
tasks tab (or load the built-in H3 preset for video), and Scenvo replaces only
the values the node owns — prompt, references, and the handful of settings in
its panel. Everything else in the graph, from LoRAs to third-party nodes, stays
exactly as you built it.

The concrete node classes each contract expects are listed in
[`docs/comfyui.md`](./docs/comfyui.md). Model names in that document are
compatibility identifiers, not recommendations; the licence of a weight file
governs your use of that model, not this repository.

A graph is never rewritten in code, and no graph is bundled here apart from the
optional MiniMax-H3 video preset (`Tasks → Workflows → H3 preset`).
`scripts/extract-comfy-api.mjs` has ComfyUI convert your workflow with its own
`graphToPrompt()` so it can be imported. Re-import after editing it. See
`docs/comfyui.md`.

```bash
pnpm dev            # http://localhost:5600
pnpm comfy:api path/to/workflow.json my-workflow.api.json
```

In development, requests go through Vite's `/comfy` proxy to the Host, and the
Host proxies them to ComfyUI on loopback. ComfyUI sends no CORS headers and is
not started with `--enable-cors-header`; running the Host (`pnpm host`) is
required for the dev server's `/api`, `/tela` and `/comfy` paths.

## Features

**Canvas**

- Infinite canvas with pan, zoom, marquee select, snapping and a minimap
- Five node types — text, image, video, audio, script — plus group frames
- Typed ports: a connection is only allowed when the value kinds line up
- A video node has one input and one output: whatever is wired in is assigned
  the workflow's own reference slot by kind and order, which is what makes
  `@图片1` mean the same asset in the prompt and in the graph
- Settings open on click: the eight official aspect ratios (four landscape, four
  portrait), four resolution tiers, duration presets plus a free slider, steps
  (default 4, matching the turbo LoRA) and a seed
- The prompt field grows with its content; typing `@` opens a thumbnail picker
- Left rail with four tabs — nodes, assets, tasks, hardware — where the tasks tab
  shows live progress and the hardware tab shows VRAM
- Right-click for text, image, video, audio, or upload (which picks the node type
  from the file)
- Connections glow, animate while work flows through them, and reveal a scissors
  that cuts them on click
- Image crop with ratio presets; producing a crop writes a new file and a new,
  already-connected node
- Instruction-based image editing through the image workflow: the node's own
  picture is `<image1>`, wired pictures follow, and the result lands as a new
  linked node so the source is never overwritten
- Audio node with waveform playback and voice cloning through the audio
  workflow — the voice is a wired audio node, or the clip the node already holds,
  with speed and eight emotion presets from the panel
- Nodes are named on creation (`图片1`, `图片2` …) by kind
- Cycle detection, duplicate rejection and live feedback while dragging a link
- Resize, collapse, lock, duplicate, group, z-order
- Node stepping with a counter, and orphan detection
- One-click tidy layout: a deterministic layered arrangement, undoable
- Focus mode, snapping toggle, connection visibility, read-only view
- Alignment guides with magnetic snap; align and distribute for a selection

**Editing**

- Full undo and redo with command coalescing, so a burst of typing is one step
- Inline rename: double-click a node title
- Shot list editor with scene, frame description, shot size, camera move,
  dialogue and duration; drag rows to reorder
- Shot list export to CSV and Markdown
- Audio waveform rendering with scrub-to-seek
- Inline media preview, with non-destructive rotate and flip for images

**Projects**

- Autosave to IndexedDB; reopen the browser and your canvas is where you left it
- Multiple local projects with rename, duplicate and delete
- Import and export `.scv` with validation and forward-compatible parsing
- Content-addressed media store: dropping the same file twice stores it once

**Interface**

- Dark and light themes driven by CSS variables
- Simplified Chinese and English, switchable at runtime
- Keyboard-first: space-drag to pan, `T` for a text node, `Ctrl+Z` to undo

## Quick start

Requires **Node.js 20 or newer** and **pnpm 9**. For the Scenvo-tela Host,
tela engine, ComfyUI backend and `start.cmd`, see the Chinese quick start at the
top of this file. The canvas-only development flow is:

From a clone of this repository:

```bash
pnpm install
pnpm dev
```

Open <http://localhost:5600>.

The dev server binds to `127.0.0.1` only. Its proxies reach the Host over
loopback, where the Host token check does not apply, so exposing the dev server
to the LAN would bypass Host authentication. For multi-machine use, build the
web app and use Host LAN mode (`start.cmd` or `pnpm host`), which gates API,
tela, ComfyUI proxy and `/v1/*` behind the access token. Set `SCENVO_DEV_HOST`
explicitly only on a trusted network, with Host LAN mode enabled, and never
expose port 5600 or 5610 to the internet.

### Build

```bash
pnpm build      # type-check, then bundle to apps/web/dist
pnpm preview    # serve the production build on port 5600
```

The build is a static site. Any static host or reverse proxy will do, or use
`pnpm host` (or `start.cmd`) to serve it with the Host service.

## Using the canvas

| Action | How |
| --- | --- |
| Pan | Hold `Space` and drag, or drag with the middle mouse button |
| Zoom | Scroll, or `Ctrl` + scroll; presets at 50/100/200% in the status bar |
| Select many | Drag on empty canvas |
| New text node | Press `T`, or double-click empty canvas |
| Context menu | Right-click the canvas, a node, or a connection |
| Search nodes | `Ctrl` + `F` |
| Step through nodes | `[` / `]`, or the counter at the bottom left |
| Rename a node | Double-click its title |
| Focus a node | Double-click it; `Esc` to exit |
| Nudge | Arrow keys (1px, `Shift` for 16px) |
| Connect nodes | Drag from a port on the right of one node to a port on the left of another |
| Duplicate | `Ctrl` + `D` |
| Group | `Ctrl` + `G` |
| Delete | `Delete` |
| Undo / redo | `Ctrl` + `Z` / `Ctrl` + `Shift` + `Z` |
| Tidy the layout | Wand icon in the toolbar |
| Fit to view | `Shift` + `1` |
| Save | `Ctrl` + `S` (autosave also runs) |

Dragging a node shows alignment guides and snaps to them; the magnet button turns
snapping off when you want free placement. Selecting two or more nodes brings up
an align-and-distribute bar at the top of the canvas.

The status bar counts orphans: on a large canvas, an unconnected node is one you
will never find by looking.

Dropping a file onto the canvas creates the matching node and loads the media.
Dropping onto an existing node replaces its media.

## Test environment

Alongside the workbench there is a lab at `/lab.html`: it generates projects at
several scales and checks the document invariants.

- **Small chain (5 nodes)** one full path: prompt → image → video, plus a script
  feeding narration
- **Medium project (50 nodes)** three grouped branches, one prompt fanning out to
  eight frames
- **Stress test (200 nodes)** a grid of mixed node types, for performance work
- **All node types (9 nodes)** two of each type, one empty and one filled, for UI
  review

Plus 56 self-checks (14 invariants across 4 fixtures): acyclic graph, declared
ports, byte-stable serialisation round trips, and more — all running in the real
browser.

```bash
pnpm dev          # then open /lab.html
pnpm smoke:lab    # or run it end to end in a headless browser
```

## Project format

A `.scv` file is JSON:

```json
{
  "format": "scenvo",
  "version": 1,
  "meta": { "id": "prj_…", "name": "My project", "createdAt": "…", "updatedAt": "…" },
  "viewport": { "x": 0, "y": 0, "zoom": 1 },
  "nodes": [],
  "edges": []
}
```

Nodes carry `type`, `position`, `size` and a typed `data` payload. Edges carry
`source`, `target` and the port ids they connect. The schema is validated with
zod on import, and unknown fields are stripped rather than rejected, so a project
written by a newer build still opens.

Media is **not** embedded in `.scv`. The file holds asset ids; the binaries live in
the local asset store. This keeps projects small and diffable. An export that
bundles media into a single archive is on the roadmap.

Scenvo asks the browser for persistent storage so projects are not evicted when
disk space runs low, and the status bar reports whether that promise was granted.
Export `.scv` for a copy that lives outside the browser; the file alone does not
carry the media.

## Architecture

```
apps/web          React client: canvas, nodes, panels, persistence
packages/core     Document model, graph algorithms, history — no DOM
```

`packages/core` has no browser dependencies. It is the same code that will run
inside a server or an agent later, which is why graph validation and document
parsing live there rather than in the UI.

**Design notes worth knowing before you change things:**

- **Every mutation goes through `commit`.** It produces the next document with
  immer and pushes a command onto the history stack. Structural sharing means a
  history entry costs only what changed.
- **The document owns node size and position.** React Flow is allowed to move
  nodes during a drag, but the result is written back once, on drag end. Writing
  on every pointer move would flood the undo stack.
- **Port ids are resolved, not assumed.** React Flow emits generic `in`/`out`
  handles when none is given; `resolvePortId` maps those to the node's declared
  ports so stored edges are always concrete.
- **`toScv` is pure.** It never touches timestamps, so serialising an unchanged
  document twice yields identical bytes.

## Status

0.3.1 supports three ComfyUI workflow contracts end to end: you wire a prompt to
a video node, press Generate, watch the percentage, and the finished clip lands
back on the node. The same loop edits pictures through the image contract and
synthesises voice through the audio contract once you import each workflow.

- [x] Infinite canvas, five node types, typed connections
- [x] Undo/redo, grouping, project persistence, `.scv` import/export
- [x] Dark/light themes, Chinese and English
- [x] ComfyUI execution for the video contract — text-to-video and
      reference-to-video, with a user-imported API workflow
- [x] ComfyUI image editing through the image contract — `<imageN>` references
      and non-destructive, connected results
- [x] ComfyUI speech through the audio contract — five languages, speed, eight
      emotion presets, and a cloned voice taken from the graph
- [x] `@图片1` references numbered the way the graph fills its own slots
- [ ] A second provider. Nothing is planned; the boundary is there for whoever
      needs one.
- [ ] Image tools beyond instruction editing: matting, outpainting, upscaling, erase
- [ ] Media-bundling export

The canvas is deliberately narrow. No timeline, no 3D directing stage, no
collaboration — those make a different product, and a local-first tool earns its
keep by doing one thing completely.

## Contributing

Issues and pull requests are welcome. Read [CONTRIBUTING.md](./CONTRIBUTING.md)
first — it covers the commit style, the test expectations, and the one rule that
matters most: **do not commit media or model weights.**

## Usage boundaries

Scenvo is a local-first canvas. It runs no online service, has no accounts and
collects no telemetry; generation comes from a ComfyUI (or compatible) backend
you run yourself.

**What is and is not included**

- This repository contains application code only. It ships no model weights,
  LoRAs, third-party nodes, ComfyUI code or generated media. Apart from the
  optional built-in MiniMax-H3 video preset, it ships no workflow graphs.
- ComfyUI is a separate GPL-3.0 program that is not bundled or linked here; the
  Host only launches and proxies a user-installed copy.
- Model and LoRA licences are set by their respective rights holders and may
  restrict commercial use. Check them before you connect a backend.

**Where it fits**

- Personal or internal offline and air-gapped work, prototyping and teaching.
- Connecting to a self-hosted inference backend on hardware you control.

**Evaluate before use**

- Regulated environments such as classified, defence, medical, financial or
  safety-critical work: the software has not been assessed for them and makes
  no compliance claim.
- Real people's likenesses, minors, other people's voices or works: obtain the
  necessary permissions and follow applicable deepfake-disclosure, copyright
  and personality-rights rules. Voice cloning requires the speaker's explicit
  consent and must not be used to impersonate, defraud or make false
  endorsements.
- Any unlawful use, or use that infringes the rights of others.

**Responsibility**

- You are responsible for prompts, input media and generated output.
- The software is provided "as is", without warranties of any kind and without
  any promise of support, availability or security.
- This section is usage guidance, not an additional restriction on the
  Apache-2.0 licence.

**Name and endorsement**

- Apache-2.0 grants no right to the "Scenvo" name or marks. Do not imply that
  the author or this project endorses your product or deployment.
- Third-party model names may appear in the technical documentation for
  compatibility only. They belong to their respective owners; naming a model
  implies neither that its owner endorses Scenvo nor that Scenvo endorses it.
- Scenvo is a personal project and does not represent anyone else's position.

## License

Apache-2.0. See [LICENSE](./LICENSE) and [NOTICE](./NOTICE). Authorship is
recorded in [AUTHORS](./AUTHORS); if you cite the project, use
[CITATION.cff](./CITATION.cff).

The web build includes the full texts of its third-party dependencies in
[THIRD_PARTY_LICENSES.txt](./apps/web/public/THIRD_PARTY_LICENSES.txt).

Scenvo does not ship model weights. If you connect it to a model provider, that
provider's licence governs your use of the model — some permit commercial use,
some do not. Check before you rely on it.
