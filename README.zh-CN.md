# Token Analytics for Antigravity（中文说明）

[English](README.md) | [简体中文](README.zh-CN.md)

零外部依赖的 Antigravity Sidecar 插件（`Extensions -> Token Analytics`），用于精准分析 **Antigravity Desktop** 与 **Antigravity CLI (`agy`)** 全量历史会话的每步 Token 消耗、USD / CNY 费用估算、缓存节省、TTFT 首字延迟、流式速率（`tok/s`）以及按模型 / 项目 / 会话维度的对比统计。

## 界面预览

| 宽屏总览与核心指标 | 侧边栏吸顶筛选与自定义下拉框 |
| :---: | :---: |
| ![Token Analytics 宽屏总览](docs/images/analytics-overview.png) | ![Token Analytics 侧边栏](docs/images/analytics-narrow.png) |

## 核心特性

- **只读扫描 Desktop 与 Antigravity CLI (`agy`) 全量历史**：
  - 以严格只读模式（`{ readOnly: true }`）扫描 Desktop (`~/.gemini/antigravity/conversations/*.db`) 与 CLI (`~/.gemini/antigravity-cli` / `agy*`) SQLite 库，支持「全部 / Desktop / CLI」切换。
  - 联动读取 `conversation_summaries.db` 获取官方会话标题、所属项目工作区与子代理层级。
- **高准确度统计与去重**：
  - **跨库分叉全局去重**：按官方 `requestId` / `botId` 自动识别分叉会话与 Swarm 成员复制历史，优先保留主会话与最早库记录，彻底消除重复累计。
  - **Proto3 缺省值恢复**：修复首步 `genIdx = 0` 因 Proto3 省略默认值导致的 `model#xxxx` 丢失问题，完整还原模型名、思考等级、TTFT 与流式速率。
- **USD / CNY 费率配置与公开价表同步**：
  - 内置模型家族费率与 `>200k` 长上下文阶梯价开关，支持 `$ USD` / `¥ CNY` 切换、自定义汇率与自动计算**缓存已省金额**。
  - 支持从 LiteLLM 公开模型价表一键联网同步最新单价（`POST /api/pricing/sync`），个人配置独立持久化于 Antigravity `sidecar_data` 中的 `pricing.json`。
- **磨砂玻璃动效与交互式月历筛选**：
  - 鼠标追踪光斑、发光边框、液态滑块分段切换、彩色缓存命中率徽章（绿 / 青 / 琥珀 / 红）与可折叠多维排行。
  - 可视化月历区间选择器 + 快捷时间预设（今天 / 昨天 / 近 7 天 / 近 30 天 / 全部等）+ 关键词即时检索、带 UTF-8 BOM 的 CSV 导出与系统浏览器宽屏视图。
- **内置在线更新、跳过与回滚（v0.3.0）**：
  - 每 24 小时自动静默检查 `abosstt/antigravity-token-analytics` GitHub Releases 并在顶栏展示红点提示。
  - 支持用户自主控制：**「不更新本次」**（仅跳过当前检测版本，下个新版本出现时继续提示）或**「永久不更新（不再提示）」**（停止自动检查与红点提醒，但仍随时可手动检查/更新或重新开启自动检查）。
  - 内置纯 Node ZIP 解析器、官方 HTTPS 白名单、Zip-Slip 防护、更新前自动备份上一版本（最多保留 3 份）与一键回滚，**绝不覆盖用户本地 `pricing.json`**。

## 环境要求

- **Antigravity**（Desktop 与/或 `agy` CLI）
- **Node.js >= 22**（仅依赖 Node 内置 `node:sqlite`、`node:zlib`、`node:test` 与原生 `fetch`，无需 `npm install`）

## 安装方法

### 方式一：终端单行命令一键安装（推荐）

无需手动克隆或解压，直接在终端执行一行命令即可安装或更新到最新 Release，且完整保留本地 `pricing.json` 与更新偏好：

- **Windows（PowerShell）**：
  ```powershell
  irm https://raw.githubusercontent.com/abosstt/antigravity-token-analytics/main/install.ps1 | iex
  ```
- **macOS / Linux**：
  ```bash
  curl -fsSL https://raw.githubusercontent.com/abosstt/antigravity-token-analytics/main/install.sh | bash
  ```

### 方式二：本地脚本安装

- **Windows**：
  下载仓库或 Release 压缩包并解压，双击运行根目录的 `install-windows.bat`（或运行 `./install.ps1`）。
- **macOS / Linux**：
  ```bash
  chmod +x install.sh
  ./install.sh
  ```

### 方式二：手动安装

将 `plugin/` 目录复制到 Antigravity 插件目录并命名为 `token-analytics`：
- Windows：`%USERPROFILE%\.gemini\config\plugins\token-analytics`
- macOS / Linux：`~/.gemini/config/plugins/token-analytics`

安装完成后，重启 Antigravity 或在 **Plugins Manager** 中关闭再重新开启 **Token Analytics** 即可使用。

## 安全与隐私说明

- **本地只读扫描**：所有对话数据库均仅以 `{ readOnly: true }` 打开，不上传任何本地对话与用量数据。
- **本地宽屏防越权**：`/api/open-browser` 严格校验来源仅限当前 Sidecar 实例的 `127.0.0.1:<port>` 与本次启动的 `SERVER_BOOT` 校验码。
- **在线更新安全隔离**：仅允许从 `abosstt/antigravity-token-analytics` 关联的官方 GitHub / CDN HTTPS 地址下载更新包，并对重定向目标二次校验、校验包体积上限与路径合法性，写入异常时自动回滚备份。

## 开源协议

[MIT License](LICENSE)
