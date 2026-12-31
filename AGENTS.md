# AGENTS.md — dsh-novel-forge 开发约定

## 项目定位

DSH（DeepSeek Harness）小说创作插件。设计主线：**代码强制 > 提示词自觉**。
凡是"靠模型自觉"的约束都会失效；一致性、门禁、审计必须是工具层/数据层的硬约束。

## 架构不变量（改代码前先读）

1. **所有书稿文件读写必须走 `ctx.fs`**（lib/fsio.js 收口），禁止 `node:fs` 直接碰书稿内容——
   当前获准的 node:fs 例外（新增例外必须先改本条再动代码）：
   - `lib/preset-deploy.js` 的**预设遮蔽探测**（`probePresetShadow`，0.24.x 起与部署
     共口）：只读 `~/.dsh/.agent-presets/novel-forge/` 的 `.deploy.json` 清单对账 +
     各 profile composition 里的同名 preset 行扫描——**只读不写**，发现只报（boot
     warn + 面板可见），修复动作留给用户。判定逻辑在零 IO 的 `lib/preset-shadow.js`
     （fs 经调用方注入，node:fs 收口在 preset-deploy.js 白名单例外里）；
   - preset 部署（`~/.dsh/.agent-presets/`，工作区之外的基础设施）；
   - `lib/server-workspace.js`（REST 多工作区扫描）：readdirSync/statSync 验证候选根、
     读 `~/.dsh` 下宿主会话存储（projcache / sessions / workspace.json）推导扫描根——
     与 preset/skill 同类：宿主基础设施读取，不碰书稿内容（书目扫描仍走 createServerFsio）；
   - `lib/skill-registration.js` 读**插件自己安装目录**的 `skills/novel/SKILL.md`
     （与 preset 部署同类：工作区之外的基础设施，`import.meta.url` 定位安装目录）；
   - `lib/index-store.js` 的 **sqlite 派生索引**（`书/.novel/index.db` 二进制文件无法走文本
     fs 通道；落盘路径必须经 `io.abs()` → `ctx.fs.resolve` 取得，容器防护不绕过）。
     search 工具、写章提交链的**自动续索引**、`novel_project repair`、REST `/continuity`
     与简报的只读探测共用此收口（建索引逻辑同样只有 `indexStore.indexChapters` 一份），
     禁止各自再拼路径或抄第二份 build——抄出来的那份一定在「标签保留 / 越书路径 /
     全量才清删章块」三条保护上漂移；
   - `lib/mcp-standalone.js` / `lib/server-api.js` 的**非宿主通道**（node:fs 后端 / REST 数据面），
     必须自带与宿主同语义的 containment 与版本守卫。
   - `lib/server-api.js` 经 `lib/host-config.js` **写回宿主 profile patch**
     （`ctx.get('profileContext').patchPath`，`~/.dsh/cordis.patch.yml`，工作区之外——
     ctx.fs 的 sandbox 边界够不到宿主配置，与 preset 部署同类：工作区之外的基础设施）。
     纪律：只有 `POST /host-config` 一条写通道，旋钮白名单 + 类型校验在
     `lib/host-config.js`（纯函数，node:fs 经 `writeHostConfig({ fs })` 注入，模块自身零 IO）；
     建模不了的键（`!!js` 表达式/数组/嵌套块/无引号标量）逐字保留原文行、不重写，
     条目被裹进 `- insert:` 等外层（嵌套形态，宿主序列化形状未知）时**拒写**（fail-loud）；
     tmp + rename 原子写，写前备份 `.bak-<ts>`（保留 5 份）。禁止把这条口子扩大
     到书稿/工作区文件——书稿读写仍只准走 `ctx.fs`。
   ⚠️ **宿主 `FileSystem` 接口没有 `mkdir`**（只有 resolve/stat/lstat/readText/readBytes/
   listDir/writeText/writeFile 等），所以**空目录创建不是公开能力**。五个书目录
   （正文/大纲/人物/设定/账本）**随首次写入自动出现**——local 后端在 `writeText`
   内部走 `mkdir(directory, { recursive: true })` 建父目录。因此 `novel_project init`
   只写 `novel.json` 是**正确行为，不是缺陷**；别去造 `.gitkeep` 占位文件，
   也别为了建目录破例用 node:fs。工具描述已按此改口径（1.0.2）。
2. **纯逻辑与 io 分离**：`lib/{noai,noai-cross,ledger,pacing,gate,versioning,audit,contextpack,contextpack-group,basis,quality-debt,tag-cache,cognition,ledger-core,relations,arcs,paragraphs,paragraph-merge,quotes,json-syntax,outline-overlap,retention,retention-runtime,annotations,extraction,preferences,reader-promises,impact,context-adaptive,library-semantic,voice,continuity,pledges,samples,derive-guard,style-whitelist,quality-trend,outline-continuity,related-chapters,writing-rules,emotion-beat,world-rules,ladders,outline-align,promise-terms,anchor-diff,ledger-flavor,guardrail-seed,xray,goldfinger,rewrite-guard,promise-revisions,rollback-advice,logline-align,recall-eval,preset-shadow,preset-reconcile,canon-locks,consistency-metrics,consistency-review,outline-log,book-check,rollback-tx,waivers,discipline,repair-scan,pov,promise-state,zip-write,engine-http-core,strategy}.js` 必须保持
   纯函数（输入输出皆数据），便于 `node --test` 直测；io 只发生在 `lib/fsio.js` 与工具层。
   两种**不算违反**的写法（别当违规去「修」）：**可注入时钟**——`now = Date.now()`
   写成默认参数，调用方传入即纯（`lib/retention-runtime.js`）；**固定纪元常量**——
   `new Date(0)` 造确定性时间戳，导出产物要可复现（`lib/zip-write.js`）。
3. **`output.schema` 与 execute 返回值逐字段一致**（additionalProperties:false），
   新增返回字段必须同步 schema，否则 INVALID_TOOL_OUTPUT。
4. `@deepseek-ai/*` 一律 peerDependencies，绝不放 dependencies（双闭包 boot 崩溃）。
5. 工具名前缀 `novel_`；配置项在 apply() 里 fail-fast 校验。
6. 数据文件：机器状态一律 JSON（novel.json / facts.json / 伏笔.json / canon-locks.json /
   consistency-metrics.json / .novel/*）；人类/模型文档一律 Markdown。不引入 YAML 依赖。
   - `账本/canon-locks.json`：作者钉死的 canon（lib/canon-locks.js，写章提交链确定性比对，
     新值≠锁定值拒稿，force→审计+hard 债 canon-lock-forced）；
   - `.novel/consistency-metrics.json`：人设一致性复核的机器记录面（append-only 行日志，
     reviewed 口径——没真审过的章没有行，lib/consistency-metrics.js 算每万字 CED）。
   - `账本/outline-log.json`：细纲留痕台账（append-only 行日志，lib/outline-log.js）——
     save_chapter 文本变化落 save 行（行内存全文基线，逐章细纲从此有旧全文可查）；
     approve 落事实行（存 drift 结论：批准文本 vs 台账基线不一致 =「save 之后手改过细纲」
     的机器留痕，行内带增删行清单）。写面单一：save 走 tools/outline-tool.js、approve 走
     lib/outline-approve.js（工具/REST/MCP 三通道共用），读面 novel_outline outline_log。
   - `.novel/rollback-journal.json`：回退事务日志（append-only 行日志，lib/rollback-tx.js）——
     非破坏性回退（novel_project rollback/rollback_cancel）：回退 = to+1..M 章归档旧线
     （novel.archivedChapters + rollbackPoint，正文多版本文件与账本行**全保留不删**）；
     行内带执行前 novel.json 全文快照 + FNV hash（cancel 的还原源，完整性校验 fail-loud）。
     **旧线账本行打标**（2026-12 收口）：执行时给六本按章账本（facts/foreshadows/cognition/
     relations/arcs/pledges）里章号落在归档区间的行盖 `archived: <事务id>`（行不删），时点
     推演/冲突判定/简报摘要跳过它们——新线重写同章、记新值都对旧线行透明；cancel 按事务
     id 摘标还原。**进度口径**：progressOf 以归档集为准（第一个未重写归档章之前），提交链
     / 面板保存 / 提案应用重写第 n 章即 unarchive(n)（归档清空连 rollbackPoint 一起撤）；
     裸最大章号作「当前写到第几章」用是错的（回退后导出/检索/驾驶舱都只认现行线）。
     cancel 双守卫：快照章键集合 + 「回退后有新线账（chapter > to 未打标行）」拦还原。
   - `账本/waivers.json`：门禁豁免台账（lib/waivers.js，canon-locks 同形态）——作者显式
     登记的「这条 warning 我知道、别再报」（行 {code,fingerprint,reason}）。**只豁免
     warning 类**：blocking 永不进此通道（拦项放行走既有 force + 审计 + hard 债）；写章链
     在 cgate.warnings 组装处按 applyWaivers 过滤（指纹分档：stale-state=实体·键、
     debt-unanswered=伏笔id 全命中、其它=message 归一 60 字），被豁免的信号在回执
     contentGate.waived/waivedItems 可见留痕。有界：单维度 ≤8 条、全书 ≤40 条（超了进
     errors 拒登——豁免不是垃圾桶，反复豁免 = 判据有病，该修判据）。登记通道
     novel_ledger waiver_add/waiver_remove/waiver_list。
   - `大纲/战略蓝图.json`：长线战略层单一真相（卷表/弧线终点/节奏参数/复盘检查点；
     `大纲/战略蓝图.md` 是渲染副本，手改不回流）。判定走 `lib/strategy.js` 纯函数，
     io 编排走 `lib/strategy-io.js`（工具/REST 共用一份）；批准挂内容（保存即回草稿），
     已批准蓝图的覆盖与批准在 requireHumanProject 开着时只剩人工通道。
   - **质量债三档的自动消费面**（`lib/quality-debt.js` 的 `DEBT_CODES` 是单一真相表）：
     hard 档（被 force 放行的历史事实）→ 机器/批量通道确定性 block
     （`lib/hard-debt-gate.js`）+ 人工通道复核清单置顶；**major 档（需重规划）→ 进写前
     简报 warnings 位**（`lib/briefing.js`，`pendingDebts(novel,'major')`）——不拦但
     必须让模型看见，否则这档债停在 novel.json 里没人看（自觉档，与「代码强制 >
     提示词自觉」相悖）；minor 档只进写章回执与 `novel_quality view`，不进简报。
     **结清权分通道**（`lib/debt-settle.js` 单一实现，2026-12 收口）：hard 债只能由作者
     核对后结清（面板「已核对，结清」/ REST POST /projects/:id/quality/settle，
     actor=user）；模型工具面 `novel_quality settle` 遇 hard 拒（HardDebtSettleDenied）
     ——被硬债拦住的机器通道自己 settle 解锁 = 结算关形同虚设。
     级别筛选只有一份实现（`pendingDebts`，hard-debt-gate 复用它）。表里只放**真有
     生产点**的债码——死码（有码无产出）由 `test/closed-loop.test.mjs` 钉死。
   - **承诺书与结构化承诺清单**（`.novel/reader-promises.json`）：清单是承诺书 Markdown
     的**投影**，唯一真相是承诺书（`lib/reader-promises.js#promiseItemsFromMarkdown` 从
     「## 读者承诺清单」段派生，缺则从「## 可核验条款」段兜底）。手工写承诺书照样
     派生、**不再清空清单**——否则手工承诺书与 `novel_project promise_review` 永久
     互斥（复核读清单、清单空了；唯一能重建的 `promise_template` 又会覆盖手工承诺书
     本身）。承诺书与全书大纲/逐章细纲的 live 文件走**读时版本守卫**
     （`readTextWithVersion` + `writeTextAtVersion`，冲突响亮失败），不许用
     `writeText(...,'auto')` 落盘（stat 完立刻写，守卫窗口毫秒级，并发改动会被静默覆盖）。
7. **客户端源码与产物分离**：浏览器半源码在 `src/client/`（ESM），**产物** `lib/client.js`
   由 `npm run build`（esbuild）生成 —— **禁止手改产物**（下次构建即覆盖；产物头部有 generated
   标记，测试会检查它）。dsh **只加载产物**，改源码不构建等于没改。
   流程：`npm run build` → 重启 DSH web（bundle 在进程启动时快照）→ 浏览器硬刷新。
   构建脚本会校验源码 `PLUGIN_VERSION` 与 package.json 一致，不一致直接失败（防发行漂移）。
8. **浏览器半只能向宿主模块表取包**（`react` / `react/jsx-runtime` / `react-dom` /
   `react-dom/client` / `cordis`），统一经 `src/client/react.js` 出口。
   ⚠️ **`createRoot` 只在 `react-dom/client` 里，`react` 核心包没有** —— 0.4.x 自建 root 时
   写 `react.createRoot(...)` 真机必 TypeError，症状是「点一次没反应、再点一次整屏空白」。
   0.5.0 起面板交给右侧栏 slot 框架渲染（**不自己 createRoot**），这条坑从根上消失；
   但若哪天又要自建 root，先把 `react.js` 的历史注释读完。
   新增 external 依赖前先确认它在宿主模块表里（否则 bundle 一加载就炸）。
9. **入口只用右侧栏一条路线**（0.5.0 定）：走官方三步契约 ——
   ① `ctx.sidebarRightTabs.register(definition)`、② `ctx.slots.register({ name: 'sidebar.right.pane.tab', key: <id>, inject })`、
   ③ `ctx.sidebarRight.openTab(<kind>)`。**缺第③步 tab 永远不出现且不报错**。
   左侧栏 DOM 注入路线已删除，不得两条路线并存（`data-dsh-novel-forge-entry` /
   `sidebarCol` / `MutationObserver` 在产物里出现即为回归，测试有反向断言）。
   `openTab` 在 seat 挂载前会抛错 ⇒ 必须延迟 + 重试（见 `src/client/forge-tab.js`）。
10. **项目跟会话走**：`novel.json.sessions` 是「拥有这本书的会话」集合，判据一律走
   `lib/store.js` 的 `bookInSession` / `isUnclaimed` / `addBookSession`（服务端与面板共用）。
   创建类工具（init / import / clone）写创建会话；`requireBook` 负责补录当前会话
   （`rememberSession`，静默失败不阻断写作）。**锻炉 tab 自 0.13.x 起无条件常驻**——
   「本会话有项目才显示内容」的过滤在面板控制器内部，不再走 tab 门控；
   `src/client/session-watch.js` 已退出线上入口，仅保留为「将来收回按会话门控」的
   现成通道（会话 id 只从 `ctx.sessions.list` 读、不猜 URL / 不抠 DOM 的纪律仍属它）。
11. **UI 失败必须可见**：面板在右侧栏里，渲染失败由错误边界（`ForgeBoundary`）就地给出报错文案，
   自动打开失败必须留 `console.warn` + guide 页手动通道；**禁止静默**。

12. **发行面文档隐私铁律（用户钦定）**：`CHANGELOG.md`、README、guide 页等**随插件发行**
    的文档里**只写技术变更，不写用户内容**——书名、人物名、模型路由名（provider/model）、
    用户机器特征一律不得出现；真机案例用中性指代（「某完结本」「某连载本」「真机监控日志」）。
    历史条目同样受此约束（1.0.0 已全量清洗）。书名只允许出现在仓库内不入发行面的
    监控/工作日志（tmp/ 等 gitignore 面）。

13. **两条新链路的硬纪律（BYO 直连 HTTP + 检索向量层）**：
    - **纯函数与传输分层**：`lib/engine-http-core.js`（端点规范化/请求体/响应解析/状态码
      映射/env 解析，零 IO，可 `node --test` 直测）与 `lib/engine-http.js`（传输层 +
      `export *` 转出纯函数）分开。⚠️ `export *` **只转出不引入作用域**——传输层要直接
      调用纯函数，必须**显式 import**，否则运行时 ReferenceError。
    - **向量缓存键必须带模型标识**（`lib/retrieval.js` 的 `vecKey`/`vecKeyOf`：键 =
      「嵌入模型哈希:内容指纹」）。嵌入向量活在**模型自己的坐标系**里，换模型后旧向量
      与新查询向量算余弦＝噪声；维度恰好相同时新旧向量还会混在一张表里算 →
      **静默的错检索**（无任何提示）。因此换模型＝缓存整体失效＝重新嵌入，旧行（裸指纹
      无前缀）自然查不到、按陈旧处理。`chunks.fp` 列存内容指纹（省掉 kNN 逐块重算
      sha256），键的取法**只有 `vecKeyOf` 一处**——回填侧与查询侧各写一份必然漂移。
    - **写章路径的向量回填必须后台**（`lib/index-store.js` 的 `fireVecBackfill`，与
      `fireLedgerExtract` 同款纪律：按书串行 promise 链 + 每环吞异常 + 链尾兜底 catch）。
      嵌入是网络调用（批 16 / 60s 超时 / 重试 2 → 最坏一轮 180s），放在同步路径上等于
      让成稿等三分钟。同步部分只建词法索引（`indexChapters` 的 `embed: null`），后台
      **不带 exec.signal**（写章落盘即 abort 的信号会把回填一起掐掉＝永远做不成）。
      三条写路径（写章 / 面板保存 / 提案应用）都走这一条后台旁路，向量层不许只跟上手动 build。
    - **多路合并的采纳判定用集合差**（`mergeAdoption`），不是「合并比词法长」：合并结果
      同样被 limit 截断，词法路填满时长度相等 → 长度判据恒假 → 向量/扩写召回被整体丢弃
      （那正是它们唯一的存在理由）。判据 =「某路带来了词法没有**且进了合并结果**的块」。
    - **出网必须写进文档**：两条链路默认**不出网**（宿主路由优先）；配了端点后什么会离开
      本机写在 `docs/zh/CONFIG.md`「出网行为」节（含 MCP 环境变量形态）。含密钥的旋钮
      **不进 `lib/host-config.js` 的 `HOST_KNOB_KEYS` 白名单**（面板配不了＝安全），代价是
      作者要手改 `~/.dsh/cordis.patch.yml`——文档里写清改法。

## 开发与测试

```bash
npm run setup-dev   # 把宿主 checkout 的 @deepseek-ai/* 真包 symlink 进本地 node_modules（仅本地开发）
npm run build       # src/client/ → lib/client.js（改客户端源码后必须跑；npm test 的 pretest 会自动跑）
npm run audit       # 静态自检：① 调用了但没导入/声明（硬故障，退出码 1）② 孤儿 dataset.X 读取 ③ 预设
                    # 引用的 novel_* 工具/动作与源码真值对账（scripts/audit-preset.mjs，判定逻辑单一
                    # 实现在 lib/preset-reconcile.js，test/preset-deploy.test.mjs 共用同一份——防两处正则漂移）
                    # + 中英 docs/*/TOOLS.md 逐工具覆盖与标题计数对账（工具增删漏写文档即失败）
npm run preview     # 生成可交互 UI 预览 preview/forge-ui.html（内联真产物 + 宿主真 token，离线可开；preview/ 已 gitignore）
npm test            # node --test test/（纯逻辑单测 + 假 fs 冒烟 + headless 行为测试）
npm run bench       # 性能基线（scripts/benchmark.mjs，纯本地零模型调用）：文风六维 / 写章门禁编排 /
                    # 检索建索引三段的中位数耗时，`--json` 出机器可读。纪律：**不写死耗时阈值断言**
                    # （CI runner 差异大，写死只会 flaky）——要回归对比就存档 --json 自己比，别进 CI 硬判。
                    # 接口漂移导致某段「未覆盖」时只报告不判失败（测不了 ≠ 坏了）。
```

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

## 发版流程（五步，固定顺序）

```bash
# 1. bump：npm run version:set -- x.y.z（一条命令同步 package.json / PLUGIN_VERSION / server.json 四落点；build 闸校验全部一致，漏改直接失败）
# 2. npm run build && npm test && npm run audit（硬故障 0）
# 3. git add -A（先核对暂存区：书稿/tmp/监控日志必须在 .gitignore）→ commit → tag → push
# 4. gh release create vX.Y.Z --title "X.Y.Z" --notes-file <CHANGELOG 对应段>
# 5. npm publish
```

**release 标题只用版本号**（用户钦定，不要长文标题）；notes 取 CHANGELOG 对应段（遵守不变量 12 隐私铁律）。发布前安全审计：暂存区逐条核对无书稿/工作面文件，发现未忽略的样书目录先补 .gitignore 再 add。

### 发版前文案与隐私检查（2026-11-21 用户钦定「下次版本前要检查」）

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


## 数据落盘（一本书 = 一个目录，位于会话工作区）

见 README.md「数据布局」。机器可读状态只有 novel.json / facts.json / 伏笔.json /
.novel/{audit.jsonl,proposals/}；其余是 Markdown 文档。

`novel.json.sessions` 是**会话归属集**（哪些会话拥有这本书）—— 面板按它过滤项目列表，
工具层创建时写入、`requireBook` 补录。它不是书籍内容，改它不需要走 `saveBook` 的 updatedAt 语义。
