# 系统架构设计（Architecture）

> 状态：草案（待审核） · 目标：Windows 桌面主力端优先，预留 macOS / Android / iOS 跨端扩展。

---

## 一、设计目标与核心原则

1. **统一底座驱动多模块**：个人知识库、专业课程资料、科研文献、考证生词、教务日程与简历生涯规划共享同一份「学生数字画像 + 知识图谱 + 统一事件/DDL 时间轴」，拒绝做彼此割裂的静态子页面。
2. **UI 与重计算解耦**：渲染进程只负责轻量交互与流式展示；文件索引、PDF 文本抽取、本地持久化、多智能体调度与模型网络调用全部下沉到后台主机层（`agent-host` / `main`），避免阻塞界面。
3. **跨平台靠契约共享，不靠一套 UI 硬塞手机**：
   - `src/shared/` 定义全部领域实体、流式事件与同步契约（零 Node / Electron / DOM 依赖）；
   - Windows / macOS 共用桌面三栏工作台；
   - 后续 Android / iOS 移动伴侣端聚焦碎片捕获（拍板书/错题、语音闪念、课表小组件、通勤背划线生词/闪卡），通过同一套同步契约接入。
4. **Local-First（本地优先）**：电子书、PDF、课程 PPT 与个人笔记优先保存在本地磁盘，断网可读可批注；云同步仅同步结构化元数据、批注、知识卡片与日程索引（大体积 PDF 由用户自选 WebDAV / S3 / 局域网同步）。

---

## 二、总体分层架构

```mermaid
flowchart TB
    subgraph Renderer["Renderer 渲染层 (React 19 + Tailwind v4 + Zustand)"]
        Shell["三栏工作台外壳 (Sidebar / Reader-Editor / Multi-Agent Pane)"]
        Reader["资料伴读器 (PDF / Markdown / 划词选区引擎)"]
        AgentUI["多智能体协作面板 (流式回答 / 引用跳转 / 卡片沉淀)"]
    end

    subgraph Shared["src/shared (纯 TypeScript 平台无关契约层)"]
        Domain["领域模型 (Document / Highlight / KnowledgeCard / StudentProfile)"]
        Proto["IPC 与流式协议 (AgentEvent / Command / StorageContract)"]
    end

    subgraph Host["后台主机层 (Electron Main + Utility Process)"]
        Orch["多智能体编排器 (Pi Agent SDK: Role Registry / Custom Tools / Context)"]
        Adapters["模型适配层 (pi-ai 40+ Providers / Local Ollama / FakeAgent)"]
        Vault["本地知识库与存储 (SQLite 元数据 + 本地文件库 + 向量/全文检索)"]
    end

    Renderer <-->|"Typed IPC / Event Stream"| Shared
    Shared <--> Host
    Orch --> Adapters
    Orch --> Vault
```

---

## 三、核心子系统职责边界

### 1. `src/shared/`（唯一跨端契约层）
- 存放所有实体类型、状态补丁（Patch）、智能体事件流协议与错误码。
- **硬规则**：不允许导入 `fs`、`path`、`electron`、`window`、`document` 等宿主 API。

### 2. 文档与资料伴读引擎（`src/renderer/src/features/reader/`）
- M0 先打通 **PDF 伴读**（`pdfjs-dist`）：支持目录大纲、缩放、页码定位、文本划词选区、持久高亮锚点（页码 + 文本偏移 + 摘录上下文双保险，防止轻微排版变化导致锚点错位）。
- 划词后弹出轻量悬浮操作条（**解释 / 推导公式 / 举例子 / 收入知识卡片 / 记入生词本**），将选中文本 + 前后文段落 + 文档元信息封装成结构化上下文发给多智能体编排器。

### 3. 多智能体编排层（`src/agent-host/`）
- **角色注册表（Role Registry）**：每个智能体具备明确人设、工具权限、推荐模型档位与提示词边界。
  - M0 内置基础角色：
    - `tutor`（学科伴读教练：拆解概念、公式推导、费曼反问）
    - `researcher`（科研阅读助手：提炼动机/方法/局限、结构化总结）
    - `curator`（知识整理员：将对话与划线提炼为带溯源的原子知识卡片）
  - M1/M2 逐步扩展：`planner`（教务/DDL 管家）、`english`（语境生词与四六级教练）、`career`（简历与模拟面试官）、`roundtable`（圆桌多视角决策）。
- **基于 Pi Agent SDK 的嵌入式运行时**：不依赖用户额外安装外部 CLI，直接以 `pi-agent-core` + `pi-ai` 作为内嵌 TypeScript Agent 引擎，把 `sova` 的学习/科研能力注册为最小化 Custom Tools（如 `read_document_context`、`create_knowledge_card`、`search_knowledge`、`query_schedule_ddls`），按角色按需挂载以控制 Token 消耗；外层仍封装在统一的 `AgentProvider` 接口后，开发测试期直接挂 `FakeAgentProvider` 零成本跑通全部流式交互。

### 4. 本地知识库与统一学生画像（`src/main/storage/`）
- **原文层**：管理用户导入或链接的本地 PDF / 教材 / 论文（保留原路径或托管到 Vault 目录，记录 SHA-256 去重）。
- **结构化层**：SQLite 存储文档索引、划线批注、知识卡片、双向链接、对话记录与学生画像标签。
- **检索层**：M0 采用轻量本地全文检索（FTS5），M1 按需叠加本地/云端向量语义检索，所有 AI 回答强制附带来源定位（`documentId + page + snippet`）。

---

## 四、目录规划

```text
sova/
├── docs/                     # 架构、设计系统、里程碑文档
├── src/
│   ├── shared/               # 平台无关的领域模型、流式事件与 IPC 契约
│   ├── main/                 # Electron 主进程（窗口、菜单、文件、SQLite）
│   ├── preload/              # 安全上下文桥接 API
│   ├── agent-host/           # 多智能体编排、上下文装配与模型适配
│   └── renderer/             # React 桌面工作台界面
│       └── src/
│           ├── styles/       # tokens.css（唯一颜色字面量出处）与全局样式
│           ├── components/   # 基础 UI 组件（shadcn/ui + 通用交互）
│           ├── features/     # 按业务域拆分的模块（library / reader / agents / cards）
│           └── stores/       # Zustand 细粒度状态库
└── tools/
    ├── lint/                 # 视觉 Token 与文件规模守卫脚本
    └── fake-agent/           # 本地脚本化模拟智能体（零 Token 开发与压测）
```
