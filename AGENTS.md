# AGENTS.md

`sova` 仓库的工程与协作唯一真相源（`CLAUDE.md` 指向本文件，所有规则只维护在这里）。

---

## 项目定位

`sova` 是**学生学习与科研的多智能体工作台**。

- 产品愿景见 [README.md](./README.md)
- 架构边界见 [docs/architecture.md](./docs/architecture.md)
- 视觉规范见 [docs/design/design-system.md](./docs/design/design-system.md)
- 当前阶段边界见 [docs/milestones/m0.md](./docs/milestones/m0.md)

原则：**先打穿最小核心闭环（M0），再迭代扩展模块；不靠堆功能凑数，保持极致流畅与克制审美。**

---

## 拟定技术栈（M0 审核确认后锁死）

- **桌面主力端（Windows 优先，兼顾 macOS/Linux）**：Electron + electron-vite (Vite) + React 19 + TypeScript (strict) + Tailwind CSS v4 + shadcn/ui (Base UI) + Motion + Zustand + `react-resizable-panels`
- **智能体运行时**：Pi Agent SDK（`pi-ai` 多模型统一抽象 + `pi-agent-core` 工具循环与会话状态，按需注册 `sova` 专属学习/科研工具），开发与压测期配合 `tools/fake-agent/`
- **文档 / 科研 / 知识核心库**：`pdfjs-dist`（PDF 伴读与选区）、`@tiptap/*` + `katex`（富文本/公式笔记）、`streamdown`（AI 流式 Markdown/公式渲染）、`@xyflow/react`（知识图谱，M1+）
- **跨平台演进**：`src/shared/` 严格保持平台无关（禁止引入 Node / Electron / DOM 专属 API），供未来 Web 与 Android/iOS 伴侣端复用领域模型与同步协议
- **包管理与测试**：`pnpm` + `Vitest`

---

## 工程红线

### 1. 性能（Performance）
- **严禁阻塞主进程**：不在 Electron 主进程执行同步文件 I/O、耗时解析（PDF 索引/全文搜索）或网络请求，重任务一律下沉到独立 Worker / Utility Process。
- **渲染层流畅度**：AI 回答增量流式渲染；长文档列表、长对话线程、知识卡片库使用虚拟列表；Zustand 必须通过细粒度 selector 订阅，禁止整 store 订阅导致全树重渲染。
- **动画性能**：优先只对 `transform` 和 `opacity` 做动画，严禁对触发 layout 的属性做高频动画（折叠展开除外）。
- **按需懒加载**：PDF 引擎、代码高亮、公式渲染、图表引擎等重依赖一律使用动态 `import()` 懒加载，保障冷启动速度。

### 2. 界面与审美（Interface）
完整设计标准见 [docs/design/design-system.md](./docs/design/design-system.md)，以下为不可妥协的红线：
- **克制框架，突出内容**：使用 4 级中性灰表面阶梯区分层级，把彩色留给语义状态与极克制的猫头鹰品牌点缀色。
- **禁止硬编码颜色**：所有颜色、边框、阴影、圆角、字号与动效时长必须引用 `src/renderer/src/styles/tokens.css` 中的语义 Token。`pnpm lint:design` 会拦截任何写在组件里的裸颜色字面量（`#hex` / `rgb()` / `hsl()` / `oklch()`）。
- **一个面最多一条线**：优先使用 `box-shadow` 内嵌发丝环（`inset ring`）代替会引起抖动的 `border`，hover 绝不引发文字或布局位移。
- **全状态完备**：每个界面与组件必须设计 `Loading`（Skeleton）、`Empty`、`Error` 以及 `hover / focus-visible / active / disabled` 状态，并同时检查 **浅色与暗色双主题**。
- **容器自适应**：多栏工作台内部组件优先使用 `@container` 容器查询而非视口媒体查询，确保面板拖拽缩放时布局优雅。
- **中文阅读友好**：正文行高 `1.6`，数字（时间、页码、进度、GPA）使用 `tabular-nums`，遵守 `prefers-reduced-motion`。

### 3. 测试与零成本开发（Mock First）
- 所有核心领域逻辑、状态 reducer、存储与协议解析必须有单元测试。
- UI 开发、性能测试与回归验证优先使用 `tools/fake-agent/` 提供的本地脚本化模拟智能体，避免开发阶段空烧真实大模型额度。

### 4. 代码组织与依赖纪律
- **文件大小上限**：单个源码文件默认不超过 **800 行**（由 `pnpm lint:size` 守卫）。超过阈值前必须按职责拆分子模块，禁止堆积“上帝文件”。
- **禁止循环依赖与跨层偷渡**：`src/shared` 不可反向依赖 `src/main` 或 `src/renderer`；Renderer 不可直接访问文件系统，必须经由类型化的 IPC 契约。
- **新增依赖须先评审**：引入新的第三方包前，必须在 Issue/PR 或 `docs/milestones/` 中写清用途与替代方案，避免把安装包和供应链搞臃肿。
- **开源合规**：参考外部开源项目时严守其许可证；仅借鉴公开理念与架构原则，绝不直接拷贝 AGPL/GPL 项目的源码。

---

## Windows 与中文桌面端避坑清单（Gotchas）

1. **中文输入法 IME 防误发**：所有 Enter 发送/确认输入框**必须**判断 `event.nativeEvent.isComposing || event.keyCode === 229`，防止拼音选词按回车直接发送半截文字。
2. **防启动白屏闪烁**：Electron 窗口 `backgroundColor` 必须严格对应当前主题的 `--bg-sidebar` / `--bg-app` Token。
3. **行尾与路径规范**：仓库统一使用 LF 行尾（见 `.gitattributes`）；Windows 路径比较和持久化必须经 `path.resolve` 规范化，禁止硬编码 `/` 分隔符拼接本地路径。
4. **Windows 滚动条**：在 Windows 上必须定制细窄滚动条样式，避免浏览器默认粗滚动条破坏桌面精致感。
5. **本地数据与隐私安全**：学生的电子书、笔记、简历、API Key 均为敏感个人数据；绝不把任何 Key、token 或本地路径写进仓库代码与日志。

---

## Git 与多人协作规范

- **分支保护**：禁止直接向 `main` 分支 push 或本地合入 `main`。所有改动一律在独立特性分支完成，经 PR + 队友 Review 后以 **Squash and merge** 合入。
- **分支命名**：`<type>/issue-<N>-<kebab-slug>`（例如 `feat/issue-1-pdf-reader-shell`、`fix/issue-7-ime-enter`）。
- **Commit 规范**：遵循 Conventional Commits（`feat` / `fix` / `docs` / `style` / `refactor` / `perf` / `test` / `chore` / `ci`），标题简洁清晰，说明改动意图。
- **推送与合入权归人**：AI Agent 严禁自动执行 `git push` 或自动合并 PR；使用 Kettu worktree 开发时，仅在 worktree 独立分支完成编码与自检，由人类确认后推送并提 PR（正文关联 `Closes #N`）。
- **公共契约优先**：若改动涉及 `src/shared/` 下的公共类型或 IPC 契约，优先拆成独立小 PR 先行合入，再并行开发上下游模块。
