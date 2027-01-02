# AGENTS.md — dsh-novel-forge 开发约定

## 项目定位

DSH（DeepSeek Harness）小说创作插件。设计主线：**代码强制 > 提示词自觉**。
凡是"靠模型自觉"的约束都会失效；一致性、门禁、审计必须是工具层/数据层的硬约束。
推论：**被约束者不能自批**——批准、结清、松动类动作默认只剩人工通道（不变量 8）。

本文只放「改代码前必须知道的规则与判据」；事故叙事与操作手册在
[docs/zh/DEVELOPMENT.md](docs/zh/DEVELOPMENT.md)，数据布局见
[docs/zh/DATA-LAYOUT.md](docs/zh/DATA-LAYOUT.md)，旋钮见
[docs/zh/CONFIG.md](docs/zh/CONFIG.md)。

## 架构不变量（改代码前先读）

### 数据与 IO

1. **所有书稿文件读写必须走 `ctx.fs`**（lib/fsio.js 收口），禁止 `node:fs` 直接碰书稿内容。
   当前获准的 node:fs 例外（新增例外必须先改本条再动代码）：
   - preset 部署与遮蔽探测（`~/.dsh/.agent-presets/`，工作区外基础设施；探测只读不写，
     判定在零 IO 的 `lib/preset-shadow.js`，fs 经注入）；
   - `lib/server-workspace.js` REST 多工作区扫描（读宿主会话存储推导扫描根，不碰书稿）；
   - `lib/skill-registration.js` 读插件自己安装目录的 SKILL.md；
   - `lib/index-store.js` 的 sqlite 派生索引（路径必须经 `io.abs()` → `ctx.fs.resolve`，
     建索引逻辑只有 `indexStore.indexChapters` 一份，禁止各自拼路径或抄第二份 build）；
   - `lib/mcp-standalone.js` / `lib/server-api.js` 非宿主通道（自带同语义 containment 与版本守卫）；
   - `lib/host-config.js` 写回宿主 profile patch：只有 `POST /host-config` 一条写通道，
     旋钮白名单+类型校验在该模块（纯函数，fs 注入）；建模不了的键逐字保留、嵌套形态拒写；
     tmp+rename 原子写、写前备份。禁止把这条口子扩大到书稿/工作区文件。
   ⚠️ 宿主 `FileSystem` **没有 `mkdir`**：五个书目录随首次写入自动出现，`novel_project init`
   只写 `novel.json` 是正确行为，别造 `.gitkeep`、别为建目录破例用 node:fs。
2. **纯逻辑与 io 分离**：判定/计算模块保持纯函数（输入输出皆数据），io 只发生在
   `lib/fsio.js` 与工具层。纯模块名单在 `scripts/pure-modules.json`，
   `npm run audit` 对账——名单内禁止 import `node:fs`（**含 `node:fs/promises` 等子路径**）、
   `lib/fsio.js`、`lib/tools/*`、`lib/*-io.js`（自带 IO 的中间层），且**四种 import 形态**
   （静态 / 副作用 / 动态 `import()` / `require`）都要抓——少抓一种就是留后门
   （`test/audit-pure-modules.test.mjs` 用真绕过样本钉住这几种形态）。
   新增纯模块登记名单，模块变 IO 先移出名单。不算违反：可注入时钟
   （`now = Date.now()` 作默认参数）、固定纪元常量（`new Date(0)` 保导出可复现）。
3. **数据文件**：机器状态一律 JSON，人类/模型文档一律 Markdown，不引入 YAML 依赖。
   渲染副本（战略蓝图 MD 等）手改不回流，改数据走工具。承诺书/全书大纲/逐章细纲的
   live 文件走读时版本守卫（`readTextWithVersion` + `writeTextAtVersion`，冲突响亮失败），
   不许 `writeText(...,'auto')` 落盘（并发改动会被静默覆盖）。
4. **只认现行线**：回退归档的旧线章与账本行（`archived: <事务id>` 打标、行不删）对
   简报、战略层、导出、检索、驾驶舱、时点推演全部透明。进度口径只有一份：
   `lib/rollback-tx.js` 的 `progressOf` / `liveChapterKeys` / `liveChaptersOf`
   （以归档集为准）；**裸最大章号作「当前写到第几章」用是错的**。重写第 n 章即
   unarchive(n)；cancel 按事务 id 摘标还原，双守卫（快照章键集合 + 回退后新线账）拦还原。
5. **`output.schema` 与 execute 返回值逐字段一致**（additionalProperties:false），
   新增返回字段必须同步 schema，否则真机 INVALID_TOOL_OUTPUT。
6. `@deepseek-ai/*` 一律 peerDependencies，绝不放 dependencies（双闭包 boot 崩溃）。
7. 工具名前缀 `novel_`；配置项在 apply() 里 fail-fast 校验。直传部分配置的通道
   （测试/MCP）给 undefined 时按「关」处置，不误伤；宿主通道由 Config schema 填默认值。

### 门禁与作者主权

8. **人工闸默认开**：`requireHumanApprove` / `requireHumanProject` 默认 **true**——
   细纲批准、阶段重置/force 越级、承诺书覆盖、伏笔回收 force、已批准战略蓝图覆盖与批准，
   模型面拒绝，只剩面板/REST 人工通道。开关在面板设置页「人工闸门」（写回宿主配置，
   不变量 1 的 host-config 通道）；MCP 通道不读宿主默认，靠环境变量 opt-in。
   同族纪律：提案模型只能登记不能应用；hard 质量债只能作者结清（不变量 12）；
   破坏性/还原类动作（backup_restore/trash_purge/rollback 执行与撤销/promise_restore）
   同样只剩人工通道，只读半（列表、rollback dryRun）照旧——**人通道必须真的存在**：
   实现单一来源 `lib/destructive-ops.js`（模型面过闸后调它，REST `lib/server-routes/maintenance.js`
   以 actor='user' 恒可用调同一份），面板「维护操作」卡是作者入口；
   `test/destructive-ops.test.mjs` 钉住「模型面锁住的每个动作都有人通道对应路由」；
   一切 force 放行必须留审计 + 记 hard 债，不许静默放行。模型面跳章写远期章
   默认拒写（章序门禁），force 放行记 hard 债 `chapter-gap-forced`。
9. **战略层**（`大纲/战略蓝图.json` 单一真相，判定 `lib/strategy.js` 纯函数、
   io 编排 `lib/strategy-io.js` 工具/REST 共用一份）：批准挂内容（保存即回草稿），
   不完整的蓝图不许批准。`strategyGate` 默认 `block`：还没写过正文的新书无完整
   已批准蓝图拒写；存量书降级警告 + `strategy-gap` major 债，不卡死中途升级；
   `warn` 只记债、`off` 关闭。题材/平台模板（`lib/strategy-templates.js`）数值是
   连载经验量级，**必须标注启发式、非平台官方规则**，偏离模板只警告不阻断；
   模板套用的数值（节奏参数 / 平台节点）在**数据面**带 `source='template'`，
   MD 副本渲染与简报义务位都标「经验值」——模板数值不许冒充作者决策或平台硬规则；
   骨架生成（backfill）只抽结构、战略字段留空，绝不编造决策、绝不覆盖已有蓝图。
10. **basis 指纹**：简报依据覆盖细纲/场景契约/世界书 + 全书大纲/承诺书/写法规则/
    立意·摘要/战略蓝图，简报与提交链同口径计算（`lib/basis.js`，四处调用点同步改）。
    服务端记录显示依据已漂移 → 模型面提交拒写、重新 briefing 后重交（不计熔断）；
    force 放行记 hard 债 `basis-stale-forced`。没跑过 briefing 不记债，只在回执警告。
11. **MCP 通道纪律**：未注册工具 fail-closed（调用与列表都拒）；书目白名单覆盖
    `book`/`from_book`/`new_book`/`compare_book` 全部书名参数，import/library 路径
    必须落在授权书目录内。幂等键带工作区根隔离；执行前先落 pending 回执，
    崩溃后同键重试停下来核对，不把非幂等操作重跑一遍。
12. **质量债三档**（`lib/quality-debt.js` 的 `DEBT_CODES` 是单一真相表，
    表里只放真有生产点的债码，死码由 `test/closed-loop.test.mjs` 钉死）：
    hard（force 放行的历史事实）→ 机器/批量通道确定性 block + 人工复核清单置顶，
    只能作者结清（`lib/debt-settle.js` 单一实现，模型面 settle 遇 hard 拒）；
    major（需重规划）→ 进写前简报 warnings，不拦但必须让模型看见；
    minor → 只进写章回执与 `novel_quality view`。级别筛选只有 `pendingDebts` 一份。

### 客户端

13. **源码与产物分离**：浏览器半源码在 `src/client/`，产物 `lib/client.js` 由
    `npm run build` 生成，**禁止手改产物**；dsh 只加载产物，改源码不构建等于没改。
    流程：build → 重启 DSH web → 浏览器硬刷新。构建校验 `PLUGIN_VERSION` 与
    package.json 一致，不一致直接失败。
14. **浏览器半只能向宿主模块表取包**（`react` / `react/jsx-runtime` / `react-dom` /
    `react-dom/client` / `cordis`），统一经 `src/client/react.js` 出口。
    ⚠️ `createRoot` 只在 `react-dom/client` 里；面板由右侧栏 slot 框架渲染，
    不自己 createRoot。新增 external 前先确认它在宿主模块表里。
15. **入口只用右侧栏一条路线**：① `sidebarRightTabs.register` ② `slots.register`
    ③ `sidebarRight.openTab`，缺第③步 tab 永远不出现且不报错；openTab 在 seat
    挂载前抛错，必须延迟+重试。左侧栏 DOM 注入路线已删除，不得两条路线并存。
16. **项目跟会话走**：`novel.json.sessions` 是会话归属集（不是书籍内容，改它不走
    `saveBook` 的 updatedAt 语义），判据走 `lib/store.js` 的
    `bookInSession` / `isUnclaimed` / `addBookSession`。锻炉 tab 无条件常驻，
    会话过滤在面板控制器内部。
17. **UI 失败必须可见**：渲染失败由错误边界就地报错，自动打开失败留
    `console.warn` + guide 页手动通道；禁止静默。`data-action`/`data-id`/`data-tab`
    是视图与控制器唯一接口：改名两边同时改，控制器拿不到参数要报错不许静默。

### 发行与出网

18. **发行面文档隐私铁律**：CHANGELOG、README、guide 页只写技术变更，不写用户内容
    （书名、人物名、模型路由名、用户机器特征）；真机案例用中性指代。历史条目同样受约束。
19. **BYO 直连 HTTP + 检索向量层**：纯函数（`lib/engine-http-core.js`，零 IO）与
    传输层（`lib/engine-http.js`）分开；`export *` 只转出不引入作用域，传输层调用
    纯函数必须显式 import。向量缓存键必须带模型标识（`vecKeyOf` 唯一取法，换模型＝
    缓存整体失效）。写章路径向量回填必须后台（按书串行链 + 吞异常 + 不带 exec.signal），
    三条写路径共用。多路合并采纳判定用集合差，不用长度比较。
20. **出网必须写进文档**：两条链路默认不出网；配了端点后什么离开本机写在
    `docs/zh/CONFIG.md`「出网行为」节。含密钥的旋钮不进 host-config 白名单
    （面板配不了＝安全），文档写清手改 `~/.dsh/cordis.patch.yml` 的改法。

## 数据文件（单一真相与写面）

| 文件 | 真相归属 | 写面/纪律 |
|---|---|---|
| `novel.json` | 书状态（章索引/阶段/批准/质量债/sessions） | 提交链与工具层；sessions 见不变量 16 |
| `账本/*.json`（facts/伏笔/cognition/relations/arcs/pledges/ladders） | 按章账本行 | 旧线行打标不删（不变量 4）；同章改值按章序判定 |
| `账本/canon-locks.json` | 作者钉死的 canon | 写章链确定性比对，新值≠锁定值拒稿，force→审计+hard 债 |
| `账本/outline-log.json` | 细纲留痕（append-only，行内存全文基线） | save 走 outline-tool、approve 走 outline-approve，三通道共用 |
| `.novel/rollback-journal.json` | 回退事务日志（行内 novel.json 快照+FNV hash） | 非破坏性回退/cancel 还原源，完整性 fail-loud |
| `账本/waivers.json` | 门禁豁免台账 | 只豁免 warning，blocking 永不进此通道；有界（单维度 ≤8、全书 ≤40） |
| `.novel/reader-promises.json` | 承诺书的**投影**（真相是承诺书 Markdown） | 从清单段派生，手工承诺书照样派生、不清空 |
| `大纲/战略蓝图.json` | 长线战略层（卷表/弧线终点/节奏/节点/复盘点） | MD 是渲染副本；见不变量 9 |
| `.novel/consistency-metrics.json` | 人设一致性复核记录（append-only） | 没真审过的章没有行 |
| `书/.novel/index.db` | sqlite 派生索引（可重建） | 见不变量 1 的 index-store 例外 |
| `.novel/commit-journal.json` | 提交意图（账本增量 pending，写章/提案应用/面板保存共用） | 落 novel.json 前写、账本落盘后清；下次提交先恢复重放（提案意图带 minVersion）；意图带写入者 pid——恢复只作废「写入者已死」的意图，在飞的那笔响亮拦下（不许静默丢弃）；读不出来响亮失败；重放冲突转 hard 债 + 人工核对（不锁死全书） |

## 开发与测试

```bash
npm run setup-dev   # 宿主 SDK 真包 symlink 进本地 node_modules（仅本地开发，不提交）
npm run build       # src/client/ → lib/client.js（pretest 自动跑）
npm run audit       # 静态自检：未导入调用/孤儿 dataset/预设对账/TOOLS 文档覆盖/纯模块名单
npm run preview     # 可交互 UI 预览（真产物+真 token，离线可开；按钮扫射查死按钮）
npm test            # node --test 全量
npm run bench       # 性能基线（--longform 合成长篇）；不写死耗时阈值断言，防 CI flaky
```

- **客户端行为测试要真跑，不要 grep 源码**：headless 装载体真跑 `apply()`，
  断言实际注册的契约与实际打出的请求。文本断言守不住真 bug（唯一例外：
  「左侧栏痕迹退场」反向断言是有意的架构护栏）。
- **面板组件测控制器**：`createForgeController` 纯闭包经 `exports.__internals`
  暴露给测试，新增面板逻辑保持这条出口可用。
- **替身必须镜像宿主真机，不是镜像我们自己的实现**：改替身前先问真机行为；
  替身比真机宽松就会把假前提固化成绿灯。样式 token 名同理，先核宿主
  `dsh-client-ui-theme` 导出表；视图走 `ui.js` 原语与 `styles.js` 工厂，不自拼 style。
- **内联样式压不过 `:hover`/`:active`**：交互态走 `src/client/css.js`，
  外观走样式表、布局走内联；token 名存在 ≠ 用对了语义角色。
- 事件用例用真机渲染出来的属性，别照实现手编 `dataset`。
- 以上每条的事故叙事见 [docs/zh/DEVELOPMENT.md](docs/zh/DEVELOPMENT.md)「测试教训」。

## 发版流程（五步，固定顺序）

```bash
# 1. bump：npm run version:set -- x.y.z（同步四落点，build 闸校验一致）
# 2. npm run build && npm test && npm run audit（硬故障 0）
# 3. git add -A（先核暂存区：书稿/tmp/监控日志必须在 .gitignore）→ commit → tag → push
# 4. gh release create vX.Y.Z --title "X.Y.Z" --notes-file <CHANGELOG 对应段>
# 5. npm publish
```

release 标题只用版本号，notes 遵守不变量 18。五步之前先跑文案与隐私四组扫描
（叙事词表/全历史 commit/隐私词表/分级词），命中清零才发版——扫描命令与
历史清洗程序见 [docs/zh/DEVELOPMENT.md](docs/zh/DEVELOPMENT.md)「发版文案与隐私检查」。
