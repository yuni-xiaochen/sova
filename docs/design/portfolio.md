# 个人成果库走查

对应 [#19](https://github.com/yuni-xiaochen/sova/issues/19)。以下示例使用虚构的校园夜行路线调研、测试用 PDF 和知识卡片。

## 把一次建模比赛整理成成果

1. 打开[成长时间线](./growth-timeline.md)，选中比赛记录，点[收为成果](./assets/portfolio/editor.png)。原记录的标题、日期、方向和空间会带入表单，原文保留在记录里。也可以从[空成果库](./assets/portfolio/empty.png)点「新建成果」，先起个名字存为草稿。
2. 分别写下小组做了什么、自己负责的部分、结果和下次想改进的地方。没有奖项也可以保存。点「添加材料」，选中已导入的建模报告，指定第 2 页，再关联访谈提纲。留空页码表示引用整份文档。
3. 保存后，在[详情](./assets/portfolio/detail.png)对照右栏核对材料。点报告可跳到第 2 页，再用「后退」返回。再次从同一条原记录点「收为成果」会打开已有成果。在[列表](./assets/portfolio/library.png)按学期、方向、类型和空间组合筛选。学期按发生日匹配，列表按更新时间排序。
4. 用[复制预览](./assets/portfolio/copy.png)选择要引用的内容。默认勾选标题、工作、个人贡献和结果。复盘和材料需要手动选择。材料只复制标题、可选页码或链接，失效的材料不会出现在选项里。选中右栏作品链接可单独预览该链接。
5. [窄窗口](./assets/portfolio/narrow.png)中可以[继续编辑](./assets/portfolio/narrow-editor.png)。收起右栏时，材料移到正文下方。删除原记录或文档前会提示受影响的成果。若已删除，点[失效材料](./assets/portfolio/missing.png)，在编辑器里选「已失效 · 重新关联」，选中替代项后确认替换并保存。取消关联或删除成果都会保留原件。

## 数据与隐私

- 成果在本机数据库中单独保存，普通伴读和知识卡片检索无法读取成果正文。已有材料沿用各自的访问范围。每个成果有独立 ID 和修订号，保存时一起更新正文和引用，过期修订会提示冲突。
- 同一份材料可以关联多项成果。本机材料按类型、资源 ID 和可选页码引用，保留标题供断链时识别。作品链接仅保存 HTTP 或 HTTPS 文本，应用不会下载内容。
- 预览与复制使用同一份文本。疑似设备路径、密钥和带凭据链接所在行会被过滤。规则可能误判或遗漏，分享前仍需核对预览。

## 复现

在装好项目依赖的 Windows 环境中运行以下命令。本次使用 Node.js 22.20。

```powershell
pnpm test src/main/storage/portfolio.test.ts src/renderer/src/features/portfolio
pnpm build
node --experimental-strip-types tools/qa/portfolio.mjs
```

[存储测试](../../src/main/storage/portfolio.test.ts)覆盖旧库迁移、重启存储 Worker、重复收录、断链和检索隔离。[界面测试](../../src/renderer/src/features/portfolio/Portfolio.test.tsx)覆盖加载、失败重试、空状态、键盘焦点、草稿保存、筛选与复制预览。

[Electron 走查脚本](../../tools/qa/portfolio.mjs)创建临时资料库并启动生产构建，拦截外网请求和剪贴板写入，完成后清理临时资料库。脚本检查复制文本，不改动系统剪贴板。截图写入 `.kettu/portfolio-review/`。浅色窗口为 1360 × 880，深色窗口为 900 × 560，后者同时使用大字号和减弱动效。
