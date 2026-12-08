# Token Analytics (v0.3.0)

Antigravity 本地全量历史用量、费用与速率分析插件（Sidecar 面板：`Extensions -> Token Analytics`）。

## 功能特性

- **全量历史扫描与 Antigravity CLI (`agy`) 兼容（只读）**：同时扫描 `<appData>/conversations/*.db`（Desktop）与 `~/.gemini/antigravity-cli` / `agy*` 目录及 `trajectory_source` 标识（Antigravity CLI），支持「全部 / Desktop / CLI」来源切换；同步读取 `conversation_summaries.db` 获取官方会话标题与工作区归属。
- **跨库分叉去重与 Proto3 还原**：
  - 按 `requestId` / `botId` 自动识别分叉会话与 Swarm 复制历史，消除重复统计。
  - 修复 `genIdx = 0` 因 Proto3 省略默认值导致的 `model#xxxx` 退化问题，结合跨库枚举映射补全模型与思考等级、TTFT 及流式速率。
- **美金 / 人民币费用换算与公开价表同步**：
  - 内置各模型家族基础价与 `>200k` 长上下文阶梯价，自动计算参考 API 消耗与**缓存已省金额**。
  - 支持 `$ USD` / `¥ CNY` 切换、汇率调节、一键从 LiteLLM 公开价表联网同步（`POST /api/pricing/sync`），并持久化保存至 Sidecar 数据目录 `pricing.json`。
- **交互式月历时间选择器与可折叠明细**：
  - 10 组快捷时间胶囊 + 可视化月历区间点选 + 时刻选择 +「设为此刻」。
  - 可折叠汇总（按模型 / 按项目 / 按会话）与可折叠「每步消耗与速率明细」（按项目分组 / 按会话懒加载展开 / 平铺每步）。
- **Beatframe 磨砂玻璃与动效**：鼠标追踪光斑与发光边框、按钮扫光与弹簧按压、液态滑块分段切换、KPI 数值滚动过渡及 CSS Grid 手风琴折叠。
- **内置在线更新与回滚（v0.3.0）**：
  - 每 24 小时自动静默检查 `abosstt/antigravity-token-analytics` GitHub Releases 并在顶栏显示提示点，支持**「不更新本次」**（跳过该版本）、**「永久不更新（不再提示）」**（仍可手动检查更新或重新开启）、自动备份上一版、一键热更新与回滚（绝不覆盖 `pricing.json`）。
- **宽屏查看与导出**：支持一键在系统浏览器打开宽屏表格（`POST /api/open-browser`）与带 UTF-8 BOM 的 CSV 明细导出（`GET /api/export.csv`）。

## 安全边界

- 所有 SQLite 数据库仅使用 `{ readOnly: true }` 只读打开。
- `POST /api/open-browser` 严格校验 Target Origin 仅限当前 Sidecar 实例的 `127.0.0.1:<port>`（核验 `boot` 标识）并剥离敏感参数。
- 在线更新严格限制 HTTPS + 官方 GitHub 仓库与 Release CDN 域名白名单，内置 Zip-Slip 路径防护与 10MB/20MB 体积上限。
