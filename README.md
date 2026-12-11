# 织造工坊试织校样台（React + TypeScript + Vite 修订版）

织工在平板上核对试织布样中需要补织的格位：按**批次（A / B，同款号的两次试织）**与**样号（每批 12 张）**开样，**翻面**核对正/反两面（同一片布，从右边翻过时左右换位、表面纱色切换），**点选实际补织格**并**签认**。签认位置带批次、样号、布面与物理坐标，关页重开后可恢复到当时那片布的布面位置。

本仓库是对题目附件中初版校样台的修订交付：源码可维护、`npm ci && npm run build` 可复现构建、`dist/` 为可直接静态托管的发布版，并附带一键 Docker / Compose 配置与按题目条件执行的两轮自动验收脚本及报告。

## 功能与修订要点

| 初版问题 | 本版修订 |
| --- | --- |
| 首开拉取 `A-whole.bin`（3.5 MiB / 3,686,400 B，12 张 concatenate），限速下等待很久 | 只按 `批次-样号` 拉单张 `{A\|B}-{n}.bin`，每张恰好 640×480 = **307,200 B = 300 KiB**，满足第一轮织样资料 ≤ 340 KiB |
| 每格一次 `fillRect` + 切换 `fillStyle`，307,200 次状态调用，4× CPU 降速下翻面慢 | 预计算 256 项 Uint32 颜色查找表，整帧写入 `ImageData` 后单次 `putImageData`；每次翻面仍完整重处理 307,200 格，实测绘制 ≤ 9 ms（4× 降速） |
| 快速换批次时旧请求晚返回会覆盖新画面（“还显示上一片布”），旧画布继续按新状态收点 | 加载代次令牌 + `AbortController` + 提交前校验；切换瞬间令当前帧身份失效；点击只接受 `data-paint` 与当前选择一致的已绘帧；加载遮罩拦截在途点击 |
| 反面点击未做左右还原，物理坐标错误 | 严格按题目规则换算：反面屏幕列 `sx` ↔ 记录经纱 `warp = 639 - sx`；纬纱行不变。标记也按同一映射定位 |
| 签认只存列表、重开回到默认正面 | `localStorage` 持久化签认记录（沿用原键 `weave-marks` 并增量扩展 `face/id/signedAt`，兼容旧数据）与最近会话 `weave-proof:session:v1`（批次/样号/布面/待选点）；刷新与关页重开均恢复 |
| 画面未完整显示也可签认 | 签认按钮仅在“整帧 `putImageData` 完成且画面键等于当前选择且已选格”时可用；处理函数内还有身份二次校验 |
| 无验收度量 | 内置 `window.__WEAVE_PROOF__` 指标单例与页面“校样性能记录”面板；`scripts/acceptance.mjs` 产出 JSON/Markdown 报告与截图 |
| 侧边栏没有校样记录以外的能力 | 新增**走针回放**视图（顶部“校样台 / 走针回放”切换，或直接打开 `/rehearsal/`）：按 180 梭回看综丝抬落与织纹转向、断档处理、故障签认；`scripts/acceptance-replay.mjs` 单独验收 |

界面保留了初版的自动化契约元素 id：`#batch`、`#sample`、`#flip`、`#weave`（canvas，`data-paint="{批次}:{样号}:{正|反}"`）、`#label`、`#cursor`、`#sign`、`#message`、`#history`。

## 走针回放（试织机停机的逐梭复核）

维修师在平板上逐梭回看哪根综丝被抬起、织纹在哪一步换了方向；顶部“**走针回放**”标签或直接打开 `/rehearsal/`（发布版为 `#replay` 视图）即可。

- **记录形态**：A、B 两批各 **180 梭**，梭号自 0 起。每批第 0 梭是完整初始状态，**复位梭（A 第 97 / B 第 98 梭）** 是完整复位状态；其余梭只记相对上一梭的变化（变化行 40–76 行、落纱色号 1–3）。
- **缺记录（断档）**：试织机在故障时停机，**A 第 82 梭 / B 第 83 梭** 缺记录。从缺失处停止推演，第 83–96（B 84–97）梭不可回放，直到复位记录重新提供状态；**绝不沿用断档前的图**去定位故障。
- **操作**：进一梭 / 退一梭 / 倒放（到第 0 梭或遇断档自动停） / 停止 / 下拉跳梭 / 输入梭号直达 / 切换试织记录。切换批次从该批第 0 梭重新开始，梭号在本批内独立。
- **画面**：`#cloth` 为 320×200 织机状态放大 2 倍（640×400），单块画布整帧 `putImageData`；下方窄条画本梭抬综的 320 根综丝分布。点击画面选“探针”（经纱列 / 纬行），显示该格实际色号。
- **推演与快照**：顺序前进每梭只落 **1 条记录**；后退/跨段跳转从最近的完整状态锚点（初始梭 / 复位梭）**正向重演**，绝不反推；只保留这两个完整状态作为锚点快照。页面“走针回放记录”面板与 `window.__REPLAY__` 实时给出每次操作的**重新推演记录条数**与**额外保留的完整织机状态数**。
- **故障签认**：点“标记故障”把当前探针（批次、梭号、经纱、纬行、实际色号、该梭抬综号）写入 `localStorage` 键 `weave-rehearsal`（兼容旧条目 `{batch,sequence,dot}`）。签认后条目**固定批次与梭号**，移动游标或切换批次都不会改动；点记录可回到同批同梭并核对该故障点。最近回放位置 `weave-replay:session:v1` 也会在重开页面时恢复。

### 走针回放验收（题目条件）

```bash
npm run build
npm run acceptance:replay   # 800×680、4× CPU 降速、4 MiB/s、100ms RTT、空缓存
# 产物：reports/replay-acceptance.json / reports/replay-acceptance.md 与 replay-*.png
```

脚本重点核对（对照题目）：

1. **冷开直跳第 137 梭**：380 ms 内正确出画，梭号显示 137，画面逐像素等于独立复算；记录该帧重新推演记录条数与额外保留完整状态数（实测 A 批 40 条 / 2 份）。
2. **逐梭来回第 120–128 梭后再查第 137 梭**：25 次进退均出画，回查 137 在 380 ms 内正确出画（实测重演 9 条 / 2 份）。
3. **倒放**：连续有效画面间隔 p95 ≤150 ms（最近一次实测 59.4 ms）；从复位梭倒放，**经过断档前一梭（第 96 梭）即停止**，画布切为断档提示并显示原因，不沿用断档前的图。
4. **断档与复位**：第 82–96 梭不可推演且显示原因，标记按钮禁用；第 97 梭复位后可继续正确推演；B 批对应第 83 / 98 梭。
5. **故障点**：签认后固定批次与梭号，移动游标不变；重开后从记录回到 A 批第 137 梭并核对探针色号与画面。

## 数据与坐标规则

- 每个 `public/weave/{A,B}-{1..12}.bin` 是一张 640×480 织样的逐格记录，每格 1 字节：**低四位为正面色号、高四位为反面色号**，16 色板与附件一致。
- 记录坐标从左上角 `(0,0)` 起：`warp` 为正面从左到右的经纱编号 0..639，`weft` 为纬纱行 0..479。
- 正面视图：屏幕坐标 = 记录坐标。从右边翻布后，正面第 0 根经纱移到视图最右侧：反面屏幕 `x = 639 - warp`，颜色取高四位。两面使用同一份物理格记录。
- 附件中的 `*-whole.bin`（12 张拼接）与 `*-group*.bin`（无映射清单的 200 字节行块重组文件）本应用不使用，故未随发布版携带。

## 环境要求

- Node.js 22（题目容器预装 `/opt/node-22/bin/node`，npm 10）；或任意带 Docker / Docker Compose 的环境。
- 纯静态前端，**无后端、无数据库、无登录**；浏览器需支持 Canvas 2D 与 ES2022（验收使用 Chromium 1255 / Chrome for Testing 159 内核的 headless shell）。

## 本地启动（开发）

```bash
# 已配置 npmmirror  registry（题目容器内默认即是）；如在别处可先：
# npm config set registry https://registry.npmmirror.com
npm ci
npm run dev
# 打开 http://127.0.0.1:5173
```

## 可复现构建与静态托管发布版

```bash
npm ci
npm run build        # tsc --noEmit 类型检查 + vite build，产物在 dist/
```

`vite.config.ts` 使用 `base: './'`，`dist/` 可托管在根路径或任意子目录。三种本地托管方式任选：

```bash
# 方式一：仓库自带零依赖静态服务器（127.0.0.1:8765）
npm run serve:dist

# 方式二：Python 内置静态服务器
python3 -m http.server 8765 --bind 127.0.0.1 --directory dist

# 方式三：Vite 预览
npm run preview      # http://127.0.0.1:4173
```

打开 **http://127.0.0.1:8765/** 即可使用。发布版 `dist/` 已随仓库提供且与当前源码构建哈希一致。

## Docker 一键启动

```bash
docker compose up --build        # 构建并前台启动；或加 -d 后台
# 访问 http://127.0.0.1:8765
docker compose down              # 停止并移除容器
```

- `Dockerfile` 为多阶段构建：`node:22-alpine` 中 `npm ci && npm run build`，运行阶段仅 `nginx:1.27-alpine` 托管 `dist/`（配置见 `docker/nginx.conf`，含哈希资源长缓存、`/weave/` 二进制不压缩、HTML 不缓存）。
- Compose 默认把端口绑定到 `127.0.0.1:8765`；如需平板等局域网设备访问，把 `docker-compose.yml` 端口改为 `"8765:80"`。
- 构建默认使用 npmmirror，可用 `docker compose build --build-arg NPM_REGISTRY=https://registry.npmjs.org` 覆盖。
- 本仓库交付环境未提供 Docker 守护进程，因此镜像未在本容器内实际构建；容器内执行的构建步骤（`npm ci` 与 `npm run build`）已在本机用相同 Node 版本验证通过。

## 测试账号

本项目为**纯静态前端，不设登录与测试账号**，打开页面即为校样台。内置全部合成试织数据：批次 `A`、`B`，样号 `1..12`；默认进入 **A 批 · 1 号 · 正面**。签认数据保存在浏览器本地，可在浏览器开发者工具中清除 `weave-marks` 与 `weave-proof:session:v1` 后回到初始状态。

## 本题验证方式（两轮验收）

仓库自带 Playwright 验收脚本，按题目规定的条件自动执行两轮：800×680 视口、空缓存（每轮全新 BrowserContext + `Network.clearBrowserCache`）、CPU 4 倍降速、下载 4 MiB/s、往返延迟 100 ms。

```bash
npm ci                      # 已包含 playwright@1.65.1（浏览器使用本机已缓存的 Chromium 1255）
PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm ci   # 若浏览器已预装缓存，可跳过浏览器下载
npm run acceptance
# 产物：
#   reports/acceptance.json   完整结构化结果（时序/字节/像素/指标/全部检查明细）
#   reports/acceptance.md     可读报告
#   reports/round1-*.png、reports/round2-*.png、reports/round2-race-b1.png 截图
```

脚本自动发现 `/home/node/.cache/ms-playwright/chromium_headless_shell-1255/...` 的 headless shell，也可用环境变量 `WEAVE_CHROME_EXE=/path/to/chrome` 指定浏览器；可用 `PORT=xxxx npm run acceptance` 改端口。硬指标失败时脚本以非零码退出。

也可以按以下人工步骤核对：

1. **第一轮**：打开页面（默认 A-1 正面），确认 2 秒内画面可点；DevTools Network 中织样资料只有 `weave/A-1.bin`（300 KiB，≤ 340 KiB）；点一个格位，`#cursor` 显示记录坐标；不翻面、不签认，关闭页面。
2. **第二轮**：重新打开（冷）A-1，连续点 12 次“翻面”（六次正反往返），每次画面即时切换且坐标规则正确；在反面点选并确认坐标已按左右镜像还原；点“签认补织”；刷新/重开页面确认恢复 A 批 1 号、正面与签认位置；切到 B 批 1 号确认画面为 B 的纹样且旧 A 图不收点；快速来回切批次确认最终稳定在所选批次。
3. **走针回放**：点顶部“走针回放”（或打开 `/rehearsal/`），输入 137 直达，确认梭号与画面；在“走针回放记录”面板核对“本帧重新推演记录 / 额外保留完整状态”；逐梭进出第 120–128 梭后再查 137；从第 97 梭倒放，确认在第 96 梭（断档前一梭）停住并显示原因；点画面格 → 标记故障，移动游标后确认记录仍是原批次与梭号，刷新后点记录回到同一梭并核对色号。

### 最近一次实际执行结果（2026-12-11，本容器内 headless Chromium 1255 + 上述限速，经 `npm run acceptance` 复跑）

结果 **42/42 项检查全部通过（退出码 0）**，完整明细以仓库内 `reports/acceptance.md` / `reports/acceptance.json` 为准（每次运行都会重新生成）。该次关键实测：

- 第一轮 A-1 正面：首次正确画面可点 **722 ms**（Node 墙钟含导航；页面时钟 351 ms，限值 2000 ms）；织样资料 **307,200 B = 300.00 KiB**（限值 340 KiB），仅请求 `A-1.bin`；与 bin 复算逐像素比对 **0 不一致**；正面点 (123,234) 坐标映射正确。
- 第二轮 A-1 冷开首帧 **626 ms**；12 次翻面端到端观测 **61–171 ms**（最大 171 ms，限值 400 ms），页面内整帧绘制 **3.9–7.8 ms**（4× CPU 降速下），每次重处理 **307,200 格**，12 次校验和全部与独立复算一致；反面点击屏幕列 539/行 200 正确还原物理坐标 `warp=100, weft=200`。
- 签认 `A/1/front (320,240)` 写入 `weave-marks`；刷新后与关页新开页面后均恢复 A-1 正面、`(320,240)` 光标与历史条目。
- 切 B-1 正确可点（B-1 逐像素 0 不一致），点 (400,120) 归属 B；快速 A→B 连切最终稳定 B-1。
- 冷缓存竞态：切 B 后 **94 ms**（B 请求受 100 ms RTT + 4 MiB/s 限速在途）立即点击画布中心，点击被加载遮罩/帧身份闸拦截，光标保持“请点补织格”、无新增签认；B 切换用时 **340 ms**，之后点击映射正确。
- 全程无未捕获页面错误或 `console.error`。

> 时序数字随机器负载与浏览器版本波动（此前复跑：首轮 707–1128 ms、翻面最大 204–334 ms、切 B 285–521 ms），但硬性阈值始终有充足余量；以 `reports/acceptance.md` / `reports/acceptance.json` 中最近一次运行为准，脚本可随时重跑复现。

题目要求记录的三项容量/处理量（同时由页面 `window.__WEAVE_PROOF__` 与报告给出）：

| 指标 | 数值 |
| --- | --- |
| 首次可点前准备的纹样格数 | **307,200**（640×480 整帧一次准备） |
| 翻面时重新处理的格数 | **307,200 格/次**（本轮 12 次翻面合计 3,686,400 格） |
| 浏览器同时保留的已绘像素数 | **307,200**（仅 `#weave` 一块 640×480 图案画布；格位标记为 DOM 覆盖层，不另占画布像素） |

### 最近一次走针回放验收结果（2026-12-11，本容器内 headless Chromium 1255 + 上述限速，经 `npm run acceptance:replay`）

结果 **24/24 项检查全部通过（退出码 0）**，完整明细以 `reports/replay-acceptance.md` / `reports/replay-acceptance.json` 为准：

- 冷开直跳第 137 梭：页面内“操作→出画” **13.7 ms**（限值 380 ms；含 Playwright 协议开销的 Node 墙钟 27 ms；此前复跑约 58/95 ms），梭号显示 137，逐像素与独立复算 **0 不一致**；该帧**重新推演 40 条记录**、**额外保留 2 份完整织机状态**（初始 + 复位锚点）。
- 逐梭来回第 120–128 梭（前进/后退/再前进共 25 次）均出画（单次约 5–9 ms），再查第 137 梭 **7.7 ms** 内正确出画；因当前基点已靠近目标，该帧只**重新推演 9 条记录**、额外保留状态仍为 **2 份**。
- 倒放连续有效画面间隔 **p95 59.4 ms**（28 帧，限值 150 ms）；从第 97 梭复位状态倒放，在**第 96 梭（断档前一梭）停止**，画布切为断档提示并显示原因 `第 82 梭起断档：第 82–96 梭无法推演，须待第 97 梭复位记录重新提供状态`。
- 断档区段 82–96 不可推演、标记按钮禁用；复位梭 97 逐像素正确；复位后第 120 梭可继续正确推演；B 批第 83 梭断档、第 98 梭复位、第 137 梭正确。
- 故障标记签认于 A 批第 137 梭、探针 (210,64) 色号 3；移动游标到 150 后记录仍固定 137；刷新后点记录回到 A 批第 137 梭，画面与故障点一致。
- 页面内置的推演引擎用例 16 项全通过（A/B 断档、复位、顺序前进只落 1 条、来回后重演正确）。
- 原有校样台两轮验收（`npm run acceptance`）同环境复跑仍 **42/42 通过**，未受本次改动影响。

## 目录结构

```
.
├── Dockerfile                  # 多阶段构建 + nginx 托管
├── docker-compose.yml          # 一键启动（127.0.0.1:8765）
├── docker/nginx.conf           # 静态托管/缓存/压缩配置
├── index.html
├── package.json                # React 19 / Vite 6 / TS / Playwright(验收)
├── package-lock.json           # 可复现依赖锁定
├── tsconfig.json
├── vite.config.ts              # base: './'
├── public/weave/               # 24 张单样 bin：A-1..12、B-1..12（各 300 KiB）
├── public/rehearsal/           # /rehearsal/ 入口（重定向到 #replay 视图）
├── src/
│   ├── main.tsx
│   ├── App.tsx                 # 顶层视图切换：校样台 / 走针回放
│   ├── styles.css
│   ├── components/             # ProofDesk(原校样台) / ReplayDesk(走针回放)
│   │                           # Toolbar / WeaveStage / HistoryList / PerfPanel
│   ├── weave/                 # types / palette(LUT) / geometry(镜像换算)
│   │                           # data(单样加载+缓存) / render(ImageData 快绘)
│   │                           # storage(localStorage) / metrics(验收指标)
│   └── rehearsal/             # records(180 梭记录/断档) / engine(推演+锚点)
│                               # render(2× 绘制+抬综条) / storage / metrics
├── scripts/
│   ├── serve-dist.mjs          # 零依赖静态服务器（npm run serve:dist）
│   ├── acceptance.mjs          # 两轮 Playwright 验收 + 报告生成（npm run acceptance）
│   └── acceptance-replay.mjs   # 走针回放验收 + 报告（npm run acceptance:replay）
└── reports/                    # 验收报告 JSON/MD 与截图（实际执行产物）
```

## 浏览器内调试入口

页面加载后可在控制台使用：

```js
window.__WEAVE_PROOF__.getState()        // 当前批次/样号/布面/画面键/可点状态/计数
window.__WEAVE_PROOF__.flips             // 每次翻面的格数与绘制耗时
window.__WEAVE_PROOF__.paints           // 每帧绘制记录（initial/switch/flip）
window.__WEAVE_PROOF__.loads             // 加载请求与 commit/stale/abort 结果
window.__WEAVE_PROOF__.signs            // 签认记录
```

走针回放视图（`#replay` / `/rehearsal/`）：

```js
window.__REPLAY__.getSnapshot()          // frames（每帧动作/梭号/重演条数/保留状态/间隔/哈希）
                                         // reverseRuns（倒放轮次与 p95）、blocked（断档拦截）、live
```

自动化脚本以 `#weave` 的 `dataset.paint` 作为“正确画面已完整上屏”的判据；该属性只在整帧 `putImageData` 之后写入。
