> 本文从 [主 README](../../README.md) 拆出。

## 开发与测试

```bash
npm run setup-dev   # 把 DSH checkout 的宿主 SDK 真包 symlink 进本地 node_modules
npm run build       # src/client/ → lib/client.js（改客户端源码后必须跑；npm test 会自动跑）
npm run audit       # 静态自检：① 调用了但没导入/声明 ② 孤儿 dataset.X 读取（npm test 前置也跑）
npm run preview     # 生成可交互 UI 预览 preview/forge-ui.html（内联真产物 + 宿主真 token，离线可开）
npm test            # node --test 全量用例（纯逻辑单测 + 假 fs 全链路冒烟 + REST 行为测试 + 真校验器输出契约 + headless 行为测试；条数见顶部 tests 徽章）
node scripts/demo.mjs   # 端到端演示：init→细纲→写章→账本→扫描→提案 全流程
npm run verify-release  # 发布验收：版本四落点/产物/清单/CHANGELOG/静态审计/隐私扫描/样例库（加 -- --tests 附跑全量测试）
npm run migrate-legacy -- <工作区根>           # 旧数据迁移 dry-run（加 -- --apply 才落盘；每本先备份到 .novel/legacy-backup-*.json）
```

合成样例库在 `samples/`（详见 `samples/README.md`）：`test/samples-library.test.mjs` 用真实工具链
加载样例并跑一致性/简报/机审/质量体检，防止样例与门禁口径漂移。

开发约定（纯逻辑与 io 分离、output.schema 逐字段一致、peerDependencies、客户端源码/产物分离、
面板入口三步契约等）见 [AGENTS.md](../../AGENTS.md)。

## 测试教训（为什么有上面那些规矩）

以下叙事原在 AGENTS.md，2026-12 梳理时移入本文；规则本身留在 AGENTS.md「开发与测试」。

**客户端行为测试要真跑，不要 grep 源码**：`test/client.test.mjs` + `test/helpers/dom.mjs`
提供 headless 装载体 —— 真跑 `apply()`，断言**实际注册了什么契约（三步）、实际打了哪些请求**
（会话过滤）、以及 `openTab` 的时序。字符串断言（`code.includes('xxx')`）守不住真 bug ——
0.4.0 的入口消失 bug 就是一路绿灯过去的。
（同理也别拿文本断言当防线：注释里提到某个旧写法会被误判成"代码里还有它"。
例外：`test/client.test.mjs` 末尾那条「左侧栏痕迹必须退场」的反向断言是有意为之的架构护栏。）

**面板组件渲染不出来（node 里没有 React），就测控制器**：`src/client/panel.js` 的
`createForgeController` 是纯闭包，通过 `lib/client.js` 的 `exports.__internals` 暴露给测试 ——
会话过滤、创建带戳、认领 body、事件代理全都能直测。新增面板逻辑时保持这条出口可用。

**替身必须镜像宿主真机，不是镜像我们自己的实现**（这条付过两次学费）：
`test/helpers/dom.mjs` 的模块表故意**不给** `react.createRoot`（真机就没有），
`cordis` 的 `ctx.effect` 按官方语义复刻（回调**立刻执行**、返回值登记为清理函数）。
替身一旦比真机宽松，就会把假前提固化成绿灯：0.4.2 前 `host.home` 被当成工作区根、
0.4.3 前 `react` 被塞了 `createRoot` —— 都是 80/80 全绿、真机 100% 失败的同一类事故。
**改替身前先问：真机上这里到底是什么行为？**

**样式用的 token 名同样属于「真机前提」，必须核实**（同上一类的第二次学费）：
宿主里**没有** `--dsw-alias-accent-strong` / `accent-soft` / `label-danger` / `bg-primary`
这类名字（0.13.0 前 `styles.js` 一直在用，`var()` 全落到写死的深色回退值，**跟随主题从未生效**，
浅色主题下整块面板是深色糊字）。真实可用的是 `link` / `state-error|warn|success-primary` /
`bg-layer-1|2|3` / `border-l1..l4` / `button-primary-fill` + `label-primary-foreground` 等。
**加/改任何 `--dsw-alias-*` 前，先核宿主 `dsh-client-ui-theme` 的导出表**；拿不准就用
`color-mix(in srgb, <语义色> N%, transparent)` 配中调回退值，别写死深色。
视图**不要自己拼 style 对象**——走 `src/client/ui.js` 的原语与 `styles.js` 的组件工厂；
本地看真样子跑 `npm run preview`（跑真产物 + 真 token，不漂移）。

**内联样式压不过 `:hover` / `:active`（第四次学费，0.13.1）**：内联优先级高于一切伪类规则，
纯内联 UI 的按钮**天然没有**悬停/按下反馈——不是忘了写，是机制上不可能。
交互态一律走 `src/client/css.js`（`buildCss()` 生成、`ensureStyles()` 幂等注入，
作用域锁在面板根属性内）；`Btn` 只输出 `data-nf-btn` + `data-variant` + `data-size`，
可点区域标 `data-nf-tap`。分工：**外观（底/描边/字色/按下位移）走样式表，布局（尺寸/间距）走内联**。
改按钮外观改 css.js，别往 style 对象里塞 `background`。
另：**token 名存在 ≠ 用对了**（同版教训）——`label-dimmed` 不是文字色（浅色下近白）、
`bg-overlay` 深色下是中亮灰；用语义角色前先解析浅/深两块的真实色值看一眼。

**`data-action` / `data-id` / `data-tab` 是视图与控制器的唯一接口，字段名对不上不会报错，只会「点了没反应」**
（这是「替身 vs 真机」的第三次学费，但失效方式是静默的，比前两次更隐蔽）：
0.13.0 的整列「▶ 播放」和顶部「从第 N 章开始听」全是死的 —— 视图写
`Btn({ action: 'play-from', id: c.no })`（`Btn` 渲染成 `data-id`），控制器却读 `dataset.no`，
而**全项目从未写过 `data-no`** → `NaN` 进播放器 → 状态转一圈**回到原样**（看着像没执行）。
两条硬规矩：

- 改动作名或参数名，**视图与控制器必须同时改**；控制器拿不到参数**要报错，不许静默**。
- 写事件相关用例时，**用真机渲染出来的属性**，别照着实现手编 `dataset`
  （老用例写的是 `{ dataset: { no: '2' } }` —— 照实现编的，所以实现读错字段也全绿）。
- 排查「按钮点了没反应」先跑预览页的**按钮扫射**（`[data-do="sweep"]`）：
  逐视图点击所有 `data-action`，区分「没送达事件代理」与「送达了但界面无变化」。
  它也有过假阳性（面板选择器少写 `dsh-` 前缀 → 恒判无变化）——已改成拿不到面板根就报错。

宿主 SDK 路径来自本机 DSH checkout（scripts/setup-dev-links.mjs 内含路径），不要提交 node_modules。

## 发版文案与隐私检查（操作手册）

五步之前先跑四组扫描，命中即清、复扫归零后才发版：

```bash
# a) 叙事词表：扫 CHANGELOG + 全部 release notes（标题须纯版本号）
grep -nE "真机|实录|复盘|补刀|证伪|学费|踩坑|事故|实锤|借鉴|竞品" CHANGELOG.md
# 对标书（novel_library 功能语义）豁免；真机作为「宿主实机 vs 测试替身」的技术术语豁免
gh release list --limit 50 --json tagName -q '.[].tagName' | while read t; do gh release view "$t" --json body -q .body | grep -nE "真机|实录|复盘|借鉴|竞品|事故" && echo "  ↑ $t"; done
# b) 全历史 commit message（subject 与 body 都算）
git log --branches --tags --format=%B | grep -nE "真机|实录|复盘|补刀|证伪|学费|踩坑|事故|实锤|借鉴|竞品"
# c) 隐私词表：书名/人名/第三方产品名/docs 文件引用（CHANGELOG、commit、fixture、README）
# d) 分级词：P0/P1/P2 前缀
```

清法（已验证）：CHANGELOG 用 python 锚点替换；commit message 用 `git filter-repo --message-callback`（映射表 JSON：old_message 全文→new_message。注意新版 filter-repo 的 callback 是**单函数体**且**只收 message 不收 commit 对象**——拿不到 sha 就按 message 全文匹配；key 双端 rstrip 尾换行；tag 链残留需「跑→复扫→再跑」多轮收敛到 0。filter-branch 在沙箱下 msg-filter 子进程读不到 /tmp 预写文件，弃用）。**bundle 备份先行**（../dsh-novel-forge-backup/），清完 force push main+tags，并核对各 release 未因 tag 更新转 draft（若删 tag 重打则必转，须 `gh release edit --draft=false`）。

---

[← 返回主 README](../../README.md)
