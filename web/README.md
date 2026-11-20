# Hesio · UI 原型（Vue 3 + Vite）

Hesio 团队协作平台的**可点击前端原型**，覆盖《Hesio 需求规格说明书 v0.5》中的 12 项核心功能。
全部页面为真实 Vue 组件实现（非静态图），便于后续直接对接后端接口。

## 在线访问

已部署到团队服务器，队员直接打开即可：

- http://47.118.54.204/
- https://47.118.54.204/ （Let's Encrypt IP 证书）

重新部署：`powershell -NoProfile -ExecutionPolicy Bypass -File deploy\deploy.ps1`，细节见 [`deploy/README.md`](../deploy/README.md)。

## 运行

```bash
cd web
pnpm install      # 或 npm install
pnpm dev          # http://127.0.0.1:5175
```

构建与预览：

```bash
pnpm build        # 产物在 web/dist
pnpm preview      # 预览构建产物，http://127.0.0.1:4173
```

入口为 `#/index`：原型索引页，可从任意一屏跳转。

## 12 屏对应关系

| 序号 | 路由 | 对应需求 |
| --- | --- | --- |
| 00 | `/index` | 原型索引（12 屏导航 + 设计说明入口） |
| 01 | `/login` | FR-01 账户与协作空间管理 |
| 02 | `/workbench` | FR-02 项目管理与个人工作台 |
| 03 | `/project/:id/board` | FR-03 统一工作事项管理 / FR-06 多视图 |
| 04 | `/project/:id/timeline` | FR-06 多视图 · 时间轴 |
| 05 | `/project/:id/graph` | FR-07 任务位置与影响分析 |
| 06 | `/item/:itemId` | FR-03 事项详情 · FR-08 执行与验收 · FR-05 资料关联 |
| 07 | `/discussions` | FR-04 团队讨论与事项转化 |
| 08 | `/changes` | FR-09 计划变更处理 |
| 09 | `/contribution` | FR-10 贡献确认与项目复盘 |
| 10 | `/search` | FR-11 搜索与事件通知 |
| 11 | `/audit` | FR-12 操作审计与项目归档 |

## 目录结构

```
web/
├── index.html
├── vite.config.js          # 别名 @ → src，dev server 127.0.0.1:5175
├── src/
│   ├── main.js
│   ├── App.vue             # meta.bare 时无外壳，否则套 AppShell
│   ├── router/index.js     # 12 条路由（hash 模式）
│   ├── layouts/AppShell.vue
│   ├── components/         # Icon / TopBar / Sidebar / StatusPill / PersonAvatar / PanelBox
│   ├── mock/data.js        # 演示数据：项目、事项、讨论、变更、贡献、通知、审计
│   ├── styles/             # tokens.css（深色令牌）/ base.css / ui.css
│   └── views/              # 12 个页面
└── dist/                   # 构建产物
```

## 设计约定

- **深色主题**：页面 `#0e1015`、外壳 `#14171e`、卡片 `#1a1e27`，主色 `#6b8aff`；状态色见 `src/styles/tokens.css`
  （待开始 / 处理中 / 待验收 / 已完成 / 阻塞 / 草稿 / 里程碑 / 决策）。
- **统一外壳**：左侧栏 232px + 顶栏 64px，内容区 1208px，基准画布 1440×900。
- **状态可辨**：状态一律用「色点 + 文案」的 pill 表达，阻塞为独立标记而非状态值（对应全局业务规则）。
- **字体**：中文 Noto Sans SC，数字/编号 Inter（`--font-mono` 走等宽数字，避免跳动）。

## 演示数据

`src/mock/data.js` 里的数据全部为虚构演示数据，围绕项目「Hesio v1.0 内测」展开：
18 个事项（HE-0112 … HE-0160）、24 天迭代窗口（11-08 → 12-01，今天为第 12 天）、
3 个里程碑、2 条进行中讨论、3 条计划变更申请、贡献与审计记录。

对接接口时的建议：把 `src/mock/data.js` 的导出替换为 `src/api/*.js` 的请求函数，
视图层的字段结构已按规格说明书中的实体（工作事项、讨论、变更申请、贡献记录）命名。

## 截图

`docs/design/screenshots/` 下有 12 屏的 1440×900 截图（`00-index.png` … `11-audit.png`）。
