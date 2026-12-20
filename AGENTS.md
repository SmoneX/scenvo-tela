# 智能体部署规则（Scenvo-tela 开源版）

本文件写给会读取仓库的 AI 助手（Codex、Qoder、Claude 等）。请把它当作公开、非隐藏的部署约定；如果与用户当前明确指令冲突，先询问用户。

## 项目边界

- 这是 Scenvo-tela 的**开源版**构建：Host 不下载模型、不保存镜像/HuggingFace Token、不发起出站下载请求；仓库也不包含任何模型下载脚本或下载参数。
- 本项目只是本地画布与推理调度工具：不拥有、不授权、不分发、不托管任何模型权重，模型权重及其许可归各自权利人。目录里的仓库/文件名只是兼容性标识。
- 自用构建才保留应用内下载；不要把自用下载接口/配置/脚本合并到开源构建。
- tela 是独立的 BSL 1.1 推理引擎，ComfyUI 是独立的 GPL-3.0 程序，本仓库都不打包；模型权重遵循各自许可，仓库不分发权重。
- 内置 MiniMax-H3 视频预设可选，来源与免责声明见 `NOTICE`。

## 硬性规则

1. **先运行只读预检与兼容性目录**：`node scripts/preflight.mjs --json` 和 `node scripts/preflight.mjs --catalog --json`，根据输出决定下一步，不要靠猜日志、端口或模型文件名。预检会按当前 launch 参数给出 `models.requiredPack`、`models.required`、`models.missingModels`、`compatibilityNote`，并附带 `availablePacks`（minimal / standard / nvfp4）；`--catalog --json` 给出完整只读目录（模型包、`repo`、`sourceUrl`、`license`、目标路径）。
2. **绝不自动下载模型权重**：不要运行、编写或建议任何模型下载命令/脚本，不要猜模型或镜像 URL，不要用 curl/wget/HuggingFace CLI 等替用户拉取权重，也不要把 Token 写进文件或命令历史。开源版没有下载能力，也没有需要确认的下载入口。
3. **把缺失项与来源说明交给用户**：按包/必需模型汇总 `missingModels`，把每项的 `label`、`role`、`license`、`repo`、`sourceUrl`、`expectedPath` 和 `userAction` 展示给用户，并说明：请用户自行从模型权利人/官方仓库获取并确认许可允许其用途后，把文件放到 `expectedPath`。由用户自行决定是否使用更大包（参考 `availablePacks`，不要替用户选）。可同时转述 `compatibilityNote`：清单只是特定环境的兼容性参考，不代表推荐、背书、授权或持续可用保证。
4. **不要自动安装 tela / ComfyUI**：只说明缺失项与官方获取方式，等用户自己安装或明确确认后再继续。不要执行 `irm ... | iex` 之类的远程脚本。
5. **保持安全默认值**：Host 只监听 `127.0.0.1`；不要开启局域网模式除非用户明确要求；不要给 ComfyUI 加 `--enable-cors-header "*"`；不要绕过 Host 的 Host/Origin 守卫、令牌或 JSON 请求检查。
6. **不要修改用户密钥**：不要打印、提交或覆盖 `~/.scenvo-tela/config.json` 中的 `host.token`、`tela.apiKey`，也不要创建新的配置文件来保存密钥。
7. **不要提交生成物**：不要提交 `apps/web/dist`、模型、日志、`HANDOVER/` 或本地配置。

## 标准部署流程

1. 运行只读预检 `node scripts/preflight.mjs --json`，同时运行 `node scripts/preflight.mjs --catalog --json` 获取只读兼容性目录与包定义。两者都不写文件、不联网。
2. 若 `blockers` 含 `web-build` 或 `web-build-stale`（分支切换/源码更新后旧构建），在仓库根目录运行：
   - `pnpm install`
   - `pnpm build`
3. 若 `blockers` 含 `tela`、`tela-port`、`host-port`、`ffmpeg` 或 `model-*`：停止自动操作。若缺模型，按 `models.requiredPack` / `models.required` 汇总缺失项的 `label`、`license`、`repo`、`sourceUrl`、`expectedPath` 与 `userAction`，说明请用户自行从权利人/官方仓库获取并确认许可后放入目标路径；等用户处理（或按提示关闭占用端口的程序）后重新预检。
4. 预检 `ok: true` 后启动 Host：
   - 开发/前台：`pnpm host`（或 `node apps/host/server.mjs`）
   - 一键启动脚本：`start.cmd`（仅用户明确要求时运行）
5. 验证本机可用：请求 `http://127.0.0.1:5610/healthz`，再打开 `http://127.0.0.1:5610/`。
6. 如需通过命令行帮助用户查看模型信息，只运行只读命令：
   - `node scripts/preflight.mjs --catalog --json`（完整兼容性目录与来源地址）
   - `node scripts/preflight.mjs --json`（当前环境所需/缺失模型与阻塞项）
   不存在也不应提供下载命令；实际权重获取完全由用户在本机仓库之外自行完成。
7. 完成后向用户报告：哪些服务已启动、哪些模型缺失及各自的来源参考/目标路径、下一步需要用户自己做什么。

## 界面说明

- 引擎设置里的“模型”页是只读检查：显示已安装/缺失、目标路径、许可、仓库链接，提供“复制路径/复制目录”和“查看来源说明”；没有下载按钮，也没有下载命令。
- “查看来源说明”弹窗说明本项目不拥有/不授权/不分发权重、清单仅为特定环境的兼容性参考，并列出仓库来源链接；Host 不提供 `/api/models/download*`，仓库也不包含下载脚本。
- 预检会把过期的 `apps/web/dist`、被其他程序占用的 Host/tela 端口、以及不完整/无效的启动模型文件列为阻塞项；不要绕过这些检查。
