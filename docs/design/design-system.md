# 设计系统（Design System）

> 状态：草案（待审核） · Token 落地文件：[src/renderer/src/styles/tokens.css](../../src/renderer/src/styles/tokens.css) · 自动校验：`pnpm lint:design`

本文件定义 `sova` 的视觉宪法：表面层级、色彩、边框、密度、中文排版与动效。**组件禁止写死任何颜色、魔法数字或私自造风格；缺少 Token 必须先回到这里和 `tokens.css` 补齐。**

---

## 一、核心设计原则

1. **克制框架，突出内容（Quiet chrome, loud content）**：`sova` 是供学生每天连续阅读、推演和写笔记数小时的工具。工具栏与侧边栏保持安静的中性灰阶，把最高对比度留给书页文字、公式与思考结论。
2. **一个面最多一条线（One line per surface）**：优先用极微妙的明度阶梯区分层级，而非到处画黑边框；需要边界时使用 `box-shadow` 内嵌发丝环（`inset ring`），不占布局像素、hover 不抖动。
3. **语义用色，单一品牌点缀**：整个界面保持纯粹的中性灰底色，仅使用极克制的 **猫头鹰靛蓝（Owl Indigo）** 作为聚焦与主操作点缀，其余彩色全部留给语义状态（DDL 提醒琥珀、完成绿、危险红、教材高亮笔色）。
4. **桌面级紧凑密度 + 中文长阅读呼吸感**：控件与列表行紧凑高效，但正文与学术阅读区专门给足行高（`1.6`）和清晰字重层级。
5. **微交互走合成层**：Hover、按压、聚焦走纯 CSS（`transform` / `opacity`），退场、弹簧和拖拽才交给 Motion，始终尊重 `prefers-reduced-motion`。

---

## 二、色彩与表面层级

### 1. 四级中性表面阶梯
通过明度阶梯而非粗边框区分工作台层次（浅色/暗色严格一一对应）：

| 层级 | 用途 | Token | 浅色基准 | 暗色基准 |
| :--- | :--- | :--- | :--- | :--- |
| Step 0 | 侧边栏与窗口底层底板（防启动白屏） | `--bg-sidebar` | `#f7f7f8` | `#161618` |
| Step 1 | 主阅读 / 对话画布 | `--bg-app` | `#ffffff` | `#1c1c1f` |
| Step 2 | 内容卡片（知识卡、引用块、代码块、PDF 工具条） | `--bg-surface` | `#ffffff` | `#232327` |
| Step 3 | 浮层抬升（输入框、划词悬浮菜单、弹窗、下拉菜单） | `--bg-popover` | `#ffffff` | `#2a2a30` |

### 2. 发丝线条（半透明，自适应任意表面）
- `--border-subtle`：浅色 `rgb(0 0 0 / 6%)` / 暗色 `rgb(255 255 255 / 7%)`（分割线与弱边界）
- `--border-default`：浅色 `rgb(0 0 0 / 10%)` / 暗色 `rgb(255 255 255 / 11%)`（默认卡片发丝环）
- `--border-strong`：浅色 `rgb(0 0 0 / 18%)` / 暗色 `rgb(255 255 255 / 20%)`（悬停与聚焦边界）
- `--hairline`：1x 屏 `1px`，高分屏（`resolution >= 2dppx`）自动收细为 `0.5px`。

### 3. 语义色与划线荧光笔色
- **品牌点缀 `--accent`**：Owl Indigo（克制靛蓝），仅用于主按钮、激活态指示、运行中呼吸点、当前选中焦点。
- **状态色**：`--attention`（暖琥珀：DDL 临近/待确认）、`--success`（完成/测试通过）、`--danger`（删除/冲突/告警）。
- **教材/论文划线专用色（低饱和半透明，绝不刺眼盖字）**：
  - `--hl-yellow`（重点概念）
  - `--hl-indigo`（待 AI 解释/存疑）
  - `--hl-green`（方法/结论/公式推导）
  - `--hl-rose`（错题/易错点/审稿批评）

---

## 三、边框、阴影与密度

### 1. 边框与阴影约定
- **无框元素**：侧边栏列表项、AI 正文回复、侧边栏内部按钮不画闭合外框。
- **有框元素**：输入框、知识卡片、划词浮条、菜单、弹窗使用 `box-shadow: 0 0 0 var(--hairline) var(--border-default)` + 分级阴影（`--shadow-sm` / `--shadow-md` / `--shadow-lg`）。
- **暗色模式细节**：暗色阴影透明度提高，且浮层顶部叠加 `inset 0 1px 0 rgb(255 255 255 / 6%)` 顶部微高光，模拟真实桌面质感。

### 2. 紧凑桌面尺寸（M0 默认）

| Token | 用途 | 数值 |
| :--- | :--- | :--- |
| `--radius-control` | 按钮、输入框、菜单行、列表项 | `6px` |
| `--radius-card` | 知识卡片、引用块、侧面板容器 | `10px` |
| `--radius-composer` | AI 对话输入框、划词悬浮工具条 | `12px` |
| `--radius-dialog` | 模态对话框 | `16px` |
| `--control-height` | 工具栏与输入框内控件高度 | `26px` |
| `--row-height` | 侧边栏行、文件树行、菜单行 | `28px` |
| `--icon-size` | 标准界面图标 | `16px` |

---

## 四、中文与学术排版（Typography）

- **界面与中文阅读字体**：`'Inter Variable', 'PingFang SC', 'Microsoft YaHei UI', 'Noto Sans SC', system-ui, sans-serif`
- **代码与公式等宽字体**：`'JetBrains Mono Variable', 'Cascadia Code', Consolas, ui-monospace, monospace`
- **字号与行高**：
  - 侧边栏与控件：`13px`（行高 `1.4`）
  - 对话正文与知识卡片：`14px`，**行高 `1.6`**（专门为中文与中英混排学术文本留足呼吸感）
  - 代码与引用标注：`12.5px`
  - 辅助标签与元信息：`12px`
- **暗色字重补偿**：在暗色模式下正文与标题字重微降（`400 → 380`、`500 → 470`，若字体支持可变字重），避免白字在暗底上发糊。
- **数字与换行**：页码、计时器、GPA、倒计时、字数统计统一 `font-variant-numeric: tabular-nums`；长路径与 URL 使用 `overflow-wrap: anywhere` 防止撑破三栏。

---

## 五、动效与响应式布局

### 1. 动效时长与曲线
- `--duration-instant`：`60ms`（按压缩放 `scale(0.975)`）
- `--duration-fast`：`120ms`（hover 过渡、颜色切换）
- `--duration-base`：`200ms`（展开折叠、划词工具条出现、释放回弹）
- `--duration-slow`：`300ms`（新消息淡入上浮 `4px`、面板显隐）
- 默认缓动：`--ease-out-quart: cubic-bezier(0.165, 0.84, 0.44, 1)`

### 2. 分栏与交互细节
- **列表滑动高亮**：侧边栏、文档列表与下拉菜单尽量共享平滑滑动 hover 层，不生硬跳变。
- **容器查询优先**：三栏工作台各面板声明 `container-type: inline-size`，内部卡片和工具栏用 `@container` 自适应，避免拖窄单栏时按钮挤成一团。
- **Windows 细窄滚动条**：默认 `6px` 透明轨道 + 悬停才显隐的圆角滑块。
- **减弱动态效果**：统一响应 `prefers-reduced-motion: reduce`，停掉位移与循环闪烁，仅保留克制的透明度过渡。
