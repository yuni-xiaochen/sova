# sova

**学生学习与科研的多智能体工作台。**

`sova`（源自斯拉夫语「猫头鹰」）是一个面向学生全生命周期的跨平台多智能体协作工作台，打通**个人知识库、专业课程资料伴读、科研全链路、语言考证、校内教务节律、求职与生涯规划**，优先打磨 **Windows 桌面端**，并从底层架构预留 **macOS、Android、iOS** 扩展能力。

---

## 核心理念

1. **统一底座，而不是功能拼盘**：所有模块共享同一套「个人知识库 + 学生能力画像 + 日程/DDL 雷达」，让课程划线、科研笔记、语言生词与求职简历自然联动。
2. **多智能体真协作**：学习教练、科研导师、教务管家、求职顾问等角色共享上下文且各司其职，按场景分流模型与职责。
3. **本地优先（Local-First）与克制美学**：PDF/教材/笔记本地离线可读，界面遵循「克制框架，突出内容」的桌面设计语言，为长时间中文阅读与研究而打磨。

## 路线与文档

- 工程规范与 AI 协作准则：[AGENTS.md](./AGENTS.md)
- 系统架构设计：[docs/architecture.md](./docs/architecture.md)
- 视觉与交互设计系统：[docs/design/design-system.md](./docs/design/design-system.md)
- 首个里程碑计划（M0）：[docs/milestones/m0.md](./docs/milestones/m0.md)

## 当前阶段

项目正处于 **M0 前置准备与骨架审查阶段**。请先审阅上述设计文档与 `src/shared/` 领域契约，确认技术栈与 M0 边界后再安装完整桌面依赖并拆解 GitHub Issues。

## 常用检查命令

```bash
# 运行设计系统与文件规模守卫检查（零依赖，当前即可直接运行）
pnpm lint:design
pnpm lint:size
pnpm lint:all
```
