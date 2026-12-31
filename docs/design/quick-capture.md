# 快速记录走查

对应 [#16](https://github.com/yuni-xiaochen/sova/issues/16)。用一次社团主持经历验证空白资料库的首次保存、找回和后续编辑。无需课程、文档、学校信息或模型配置。

## 体验路径

1. 在「今天」选择「记一件事」，或按 Ctrl + N（macOS 用 ⌘ + N）。[标题框已聚焦](./assets/capture/capture.png)，输入「第一次做社团主持」即可保存。中文输入法选词时的 Enter 不应提交。
2. 在标题框按 Enter，或点一次「保存」。[新增记录会短暂高亮](./assets/capture/saved.png)，保存提示显示发生日和归属。选择「查看记录」跳到当天并聚焦对应行。
3. 快速记录默认为今天。从日历的「当天内容」点「写记录」会预填所选日期。也可以点编辑器顶部的日期，补录过去的经历并标记里程碑。保存时保留当前筛选，点提示中的「查看记录」才切换日期。进入个人空间写记录时默认沿用该空间，可展开「分类与空间」更改或取消归属。
4. 展开[写作提示](./assets/capture/prompts.png)，选「我试了什么」或「下次想做什么」。提示会追加到正文，原有文字仍可编辑。正文内 Enter 换行，Ctrl 或 ⌘ 配合 Enter 保存。关闭有修改的记录时可[继续编辑或放弃](./assets/capture/discard.png)。
5. 重启后用 Ctrl + K 或 ⌘ + K 搜索「社团主持」，打开记录、补充正文、保存并重新打开，最后确认删除。私人记录留在本地的[成长时间线](./growth-timeline.md)中，知识库和助手的卡片检索都应排除它。

## 复现与实测

```powershell
pnpm build
node tools/qa/capture.mjs
```

[脚本](../../tools/qa/capture.mjs)使用临时资料库启动两次 Electron，拦截外部网络请求，退出后清理测试资料。截图写到仓库忽略的 `.kettu/capture-review/`。浅色窗口为 1360 × 880，深色窗口为 900 × 560，后者启用特大字号与减弱动效。

2026-12-31 在 Windows 生产构建实测，从点击入口、自动插入整句标题、保存到首页出现新增行和提示共 **1.127 秒**。这是一次自动化流程计时，未计入冷启动、构思和人工打字时间。

[工作台回归](../../src/renderer/src/features/shell/WorkbenchShell.test.tsx)覆盖输入法、空标题、重复保存、加载失败、失败后修改重试、放弃编辑、历史日期与示例隔离。[空间回归](../../src/renderer/src/features/spaces/SpacePage.test.tsx)检查空间归属。[助手工具测试](../../src/agent-host/tools.test.ts)检查私人记录不出现在检索正文和详情中。
