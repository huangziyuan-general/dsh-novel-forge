# Changelog

## v1.18.1 (2027-01-02)

- 修复（十章节实测审查项）：上下文包硬约束块不再按固定小上限截断（装不下先牺牲弹性块，再按剩余预算裁剪并告警）；`annotate` / `expand` / `ledger` 通道默认输出上限改为继承宿主模型校准（不再写死 512 tok）；自动打标单次额度 4→12 且当前章优先补旧章未标块，写章/批量/面板路径等待本次打标；质量债模型面 `settle` 只允许 minor（major/hard 须作者在面板/REST 通道结清，简报与各债消息同步）；只读通道 `novel_project check fullscan` 跳过审计写入；直写守卫修正自然语与带空格目录提示、引号 heredoc 提示词正文、只读 git 子命令的误拒（仍拦 heredoc 重定向写书稿与 `git --output` 等写操作）。
- 可靠性收尾二：简报硬约束完整性随 basis 落盘，写章记债（细纲整块被挤掉 `briefing-outline-dropped` hard，其余硬块截断/挤掉 `briefing-hard-truncated` major）；提案应用接入提交事务日志（minVersion 守卫，新版本未落索引账本不先行）；检索索引落章内容哈希，查询前自动续建正文已改的过期章。
- 可靠性收尾：写章提交事务日志（`.novel/commit-journal.json`，崩溃在 novel.json 后、账本前可幂等恢复账本增量）；模型面跳章默认拒写（章序门禁，force 记 hard 债 `chapter-gap-forced`）；破坏性/还原类动作（backup_restore/trash_purge/rollback 执行与撤销/promise_restore）在 requireHumanProject 开着时只剩人工通道；细纲批准指纹在落盘重放内复验（TOCTOU）。
- 修复（破坏性动作人通道）：模型面锁住的五个破坏性/还原动作（backup_restore / trash_purge / rollback 执行与撤销 / promise_restore）此前只有守卫没有人工通道，等于动作不可达；实现抽到 `lib/destructive-ops.js` 作单一来源，REST `lib/server-routes/maintenance.js` 以 actor='user' 恒可用调同一份，面板书详情新增「维护操作」卡（两段确认）为作者入口；新增 `test/destructive-ops.test.mjs` 钉住「模型面锁住的动作必须有人通道对应路由」。
- 修复（提交事务日志并发）：提交意图带写入进程 pid，恢复判定改为重读盘上 novel.json（不再信调用方快照）；同进程在飞意图走模块级登记表、跨进程走 pid 存活判定——在飞意图不再被误作废，真崩溃才作废并审计。
- 修复（意图日志读不出）：提交意图日志损坏或为空时改为响亮失败并审计，不再静默吞成「无意图」继续写入。
- 修复（恢复冲突锁死全书）：恢复期冲突不再锁死全书——记 `commit-journal-conflict` hard 债 + 审计 + 清日志，作者结清后可继续写。
- 修复（清意图失败误报成功）：清意图失败降级为可见 warning + 审计，已落盘的成功不再被报成失败。
- 修复（提案路径证据闸顺序）：提案路径把事实证据校验与 grounded 构造提到写提交意图之前，恢复重放不再绕过证据闸。
- 完善（面板存章接事务日志）：面板存章路径接入提交事务日志（存章前恢复、落盘后清意图），与工具面同一套语义。
- 完善（纯模块审计）：静态自检识别 node:fs 前缀（含 node:fs/promises）、fsio.js / tools / *-io.js 路径与静态 / 副作用 / 动态 import / require 四种导入形态；纯模块名单补登记 10 个判定型模块（72 → 82）。
- 完善（模板来源标记）：题材/平台模板套用的数值在数据面带 `source='template'`，MD 渲染副本与简报义务位标「经验值」——模板数值不冒充作者决策或平台硬规则。
- 修复（索引过期快路径）：索引快路径改为 version 与 size 都一致才跳过，仓外改写可检出（同长度改写的边界已写入代码注释）。
- 修复（面板样式）：保存条恢复 `flexWrap`，复制成功气泡改用主题色（surface3 / text / border2）。
- 文档：DATA-LAYOUT（中英）登记 `.novel/commit-journal.json`；PANEL（中英）加「维护操作」行；CONFIG（中英）补破坏性动作与人通道说明；AGENTS 补人通道存在性与模板来源标记纪律。

## v1.18.0 (2026-12-31)

- 新增（长线战略层）：`lib/strategy.js` + `lib/strategy-io.js` 引入 `大纲/战略蓝图.json`（单一真相，`大纲/战略蓝图.md` 为渲染副本），管卷表/弧线终点/节奏参数/检查点；`novel_outline` 增 `strategy_save` / `strategy_check` / `strategy_approve` / `strategy_review` / `strategy_backfill` 五动作（`backfill` 从全书大纲卷头与弧线台账抽旧书骨架，已有蓝图不覆盖）；保存即草稿、批准挂内容，`requireHumanProject` 开时批准与覆盖只剩面板/REST 人工通道；面板书详情与 REST `POST /projects/:id/strategy/approve|backfill` 接入。
- 新增（战略门禁与简报战略位）：写章提交链按 `strategyGate` 判定（默认 `block`：还没写过正文的新书缺完整已批准蓝图拒写，存量书降级为警告并记 `strategy-gap` major 债；`warn` 只警告记债；`off` 关闭并隐藏简报战略段）；写前简报新增「战略位置」段（当前卷/余章/近期义务/节奏统计）；新增 `climax-gap` / `volume-overrun` / `strategy-review-overdue` 等质量债码，force 放行留 `strategy-forced` hard 债；MCP 新增 `NOVEL_FORGE_STRATEGY_GATE`（缺省 `off`，保持旧客户端行为）。
- 变更（人工闸门默认收紧）：`requireHumanApprove` / `requireHumanProject` 默认值改为 `true`（细纲批准、项目面阶段重置/force 越级/承诺书模板覆盖/伏笔回收豁免/已批准战略蓝图覆盖与批准默认只剩面板/REST 人工通道；面板设置页「人工闸门」可关；MCP 通道仍按环境变量缺省关）；`phase` / `set_stage` 带 force 时审计记录真实 `actor` 与 `forced`。
- 完善（写前依据指纹）：`computeBasis` 支持上游依据入指纹（全书大纲 / 承诺书 / 写法规则 / 立意摘要 / 战略蓝图），简报生成后改动任一项，写章按「简报已过期」拒收并要求重取简报；旧依据记录缺新来源类型不算漂移（向后兼容），`SOURCE_LABELS` 同步。
- 完善（批量起草）：并发起草时后续章节的简报支持带入已生成的前文章节文本（`predecessor` 注入）；账本自动抽取改为等前一章抽取完成后再进入下一章；并发提示文案与历史章节范围只认现行线。
- 完善（账本自动抽取）：落账前核对当前正文，排队期间章节被重写的旧稿抽取作废（提示按新稿补录）；部分落账（拒行 / 冲突 / 超限丢弃）回执标 `partial` 并说明残余盲区；失败按通道补记或保留 `ledger-extract-failed` / `batch-no-ledger` major 债，引擎不可用不新记债，`ledger-pending` 债去重；面板/提案路径失败不再静默。
- 完善（幂等回执抢占）：执行前先落 `pending` 占位（create/replace），并发或上次中断的同键请求返回 409 `IDEMPOTENCY_IN_PROGRESS` 不自动重跑；明确失败或未缓存时释放 nonce 允许重试；回执目录写不进时只警告一次并在回执透出 `receiptStored:false`。
- 完善（快照与回收站）：`backup_restore` 先读齐全部快照文件再写回（缺一份整批中止，不做半恢复），pre-restore 快照失败即中止；快照/回收站清理改为基于最新索引 CAS 过滤（不吞并发新增条目，删失败保留索引）；回收站三类恢复走 `updateJson` CAS，冲突重试后不再误报、已有同 id 不重复写入。
- 完善（引擎 HTTP 响应上限）：聊天与嵌入响应分别限 8MiB / 32MiB；先看 `content-length`，流式累计超限即取消并归一 `RESPONSE_TOO_LARGE`（不重试）；非 2xx 错误体同样有界读取，超限时不读整包。
- 完善（酒馆导入隔离）：导入的角色卡 `system_prompt` 与预设段落用动态长度代码围栏包裹并标注「数据非指令」，防止外部文本冒充系统指令或提前闭合围栏。
- 完善（创作辅助）：`related-chapters` 推荐排除已归档旧线章节；写章支持申报 `beat`（推进/高潮/过渡）并落章索引供节奏统计；资产库导入增加体积/字符/章节上限校验。
- 修复（回退旧线污染）：跨章重复检测历史、相关章节推荐、战略层统计/门禁/简报/检查点统一只认现行线（`liveChapterKeys` / `progressOf`），回退后不再把已归档旧线章节算作已写进度或前文历史。
- 完善（审查项）：战略门禁/检查点/骨架只认现行线，卷名清理不留悬空「第」、开区间末卷说明与进度一致；非 2xx 错误体有界读取；`benchmark.mjs` 缺值参数回落默认（不再 NaN）并新增 `--longform` 合成书简报/建索引基线；回收站恢复 CAS 重试不误报。
- 文档：CONFIG / TOOLS / LIMITATIONS / HARD-RULES / INSTALL-MCP（中英）、AGENTS 与 SKILL 同步战略层、人工闸门默认值、MCP 环境变量与基准说明。
- 测试与护栏：新增 `test/strategy.test.mjs`，扩充 audit-fixes / basis-stale / batch5 / engine-http / knobs / ledger-extract / require-human-* / server-api / smoke 等用例；全套 1833 用例，启动验证脚本 126 项检查。

## v1.17.2 (2026-12-31)

- 修复（账本补录顺序）：事实账本同章冲突与幂等判定此前按数组尾行取「最新」，补录早章行后改晚章同键值会绕过同章改值闸、补录早章同值会被未来的行误判幂等而丢账；现按章序判同章行与「本章及以前」的最新行，同章改值/改状态仍拒，补录早章同值正常落账（`lib/ledger.js`）。
- 修复（孤儿版本文件卡死保存）：目标版本文件已存在但未入索引时写章创建版本冲突直接失败；现自动跳到下一个空闲版本号并保留孤儿文件（最多 50 次），回执警告与审计记 `chapter/orphan-version-skipped`（`lib/chapter-commit.js`）。
- 修复（阶段门禁强制留痕）：细纲未批准却 force 放行落盘时此前不记警告与债；现在回执写警告并记 `stage-gate-forced` hard 质量债（人工保存不经阶段门禁时不误记）（`lib/chapter-commit.js`、`lib/quality-debt.js`）。
- 修复（细纲批准前复核）：批准前复验契约段与自引禁项——strict 书缺「本章必写场景」或禁项落在必写场景内直接拒批且不污染批准表；warn 档缺段补提示并记审计（`lib/outline-approve.js`）。
- 修复（回退撤销误撤/撞号）：回退与恢复行 id 加随机后缀；`rollback_cancel` 改为找最后一条尚未被撤销的回退，恢复行记录 `restores`（兼容旧日志 `note: 撤销 <id>`）（`lib/rollback-tx.js`、`lib/tools/project-tool.js`）。
- 修复（MCP 权限边界）：未登记模块的工具按 fail-closed 拒绝（ro 列表也不列出）；作品白名单覆盖 `from_book` / `new_book` / `compare_book` 及 `novel_import.file` / `novel_library.path` 路径参数，拒绝绝对路径、`..` 与越界首段（`lib/mcp-policy.js`、`lib/mcp-standalone.js`）。
- 修复（幂等键跨工作区）：多工作区根下同名书的并发请求共用去重键导致互相抑制 → 幂等键加入 `io.cwd`，不同根互不干扰（`lib/request-idempotency.js`）。
- 修复（配置 schema 漂移）：`requireHumanApprove` / `requireHumanProject` 未进 Config schema，宿主加载时可能被剥离导致人工审批闸静默失效 → 补入 schema（默认 false），静态自检把 schema 字段与默认配置全量对账（`lib/index.js`、`lib/knobs.js`）。
- 文档：MCP 前置 Node 版本与 `engines` 对齐（^22.19 || >=24）；硬约束全表更新为 23 条；COMPATIBILITY 增 1.16–1.17 兼容行。
- 测试与护栏：新增 `test/audit-fixes.test.mjs`（账本补录序、孤儿版本跳号、阶段门禁强制债、MCP fail-closed 与全参书范围、多根幂等、批准复核），扩充 outline-log / knobs / mcp / smoke 用例；MCP 用例缺 SDK 时显式 skip 不再静默通过；全套 1805 用例。

## v1.17.1 (2026-12-31)

- 新增（数据安全）：书稿状态快照与回收站。写章提交、提案应用、面板保存前自动快照（`novel.json` + 大纲/人物/设定/账本，保留最近 5 份；正文版本化永不覆盖故不备份）；`novel_project` 增 `backup` / `backups` / `backup_restore`（恢复前自动再拍一份 pre-restore）；世界书条目、场景契约、术语删除与整书软删的 `novel.json` 写入 `.novel/trash/` 并可恢复（`trash` / `trash_restore` / `trash_purge`）。
- 新增（MCP 协作层）：外部 stdio 通道按模块三级权限（`NOVEL_FORGE_MODULES`：`project,planning,settings,ledger,chapters,search,quality,library`，`rw/ro/none`；只读工具列表与读写判定同源）、作品范围白名单（`NOVEL_FORGE_BOOKS`）、调用审计 JSONL（`NOVEL_FORGE_AUDIT_LOG`，参数脱敏只记名与字数）、返回字符预算（`NOVEL_FORGE_MAX_RESULT_CHARS`）；非法配置启动即失败退出。
- 新增（酒馆只读导入）：`novel_worldbook action=import_tavern` 自动识别酒馆世界书 / 预设 / 角色卡（V1/V2/V3），默认预览、`apply:true` 才落盘；预设转 Markdown 时宏按字面保留、脚本不执行并告警；角色卡落人物卡并登记 cast；目标文件已存在则拒绝覆盖。
- 新增（注入预览）：REST `GET /projects/:id/injection?chapter=N` 与面板「AI 写前简报（注入预览）」——与 `novel_briefing` 同一组装实现，返回分段字数、核心包/追加段预算、丢弃块、截断/冲突/告警、token 粗估与注入全文；只读、零写盘、零模型调用。
- 新增（更新检测与旧数据迁移）：设置页「检测更新」走 REST `GET /update-check?current=x.y.z`，只读 npm registry latest 版本号并展示升级命令（不自动安装；离线/上游失败给可读原因）；`scripts/migrate-legacy.mjs`（`npm run migrate-legacy`）对工作区全部书 dry-run 或 `--apply` 迁移（复用 `migrateNovel` 单一实现；每本先备份到 `.novel/legacy-backup-*.json` 并写审计行；超前版本/坏 JSON 不碰）。
- 新增（合成样例库与发布验收）：`samples/灯下归客/` 合成样例书 + 说明；`npm run verify-release` 检查版本四落点、客户端产物版本与时效、`files` 清单、CHANGELOG 段头、静态审计三件套、发行面隐私扫描与样例库结构完整性（`--tests` 附跑全量测试）。
- 完善（审查项）：更新检测的超时覆盖响应体读取（响应头已到、JSON 读取卡住时同样按超时返回），预发布标识按 semver 规则比较（纯数字标识按数值比、数字标识小于非数字标识、短标识更小）；`/injection` 默认章改用现行进度 `progressOf`（回退后的归档章不算已写）；MCP 只读授权把会写盘的 `novel_export`（写 `导出/`）与 `novel_library action=semantic`（写拆书报告）按写处理（ro 下不列出/调用拒绝）；快照与回收站清理在删除失败时保留索引条目并如实计数（下次重试，不再造成索引与磁盘不一致）；酒馆角色卡的 `creator_notes` 渲染为「作者备注」并纳入宏告警。
- 测试与护栏：补 2 个用例（响应体超时、清理失败索引保留）并扩充 semver、MCP 只读策略、注入回退默认章、角色卡渲染断言，全套 1793 用例。
- 文档：同步 TOOLS / DATA-LAYOUT / PANEL / CONFIG / DEVELOPMENT / INSTALL-MCP（新动作、新环境变量、出网行为：设置页「检测更新」仅在你点击时访问 `registry.npmjs.org`）。

## v1.16.0 (2026-12-30)

- 修复（审查项·工程词误伤）：工程词正则里的「钩子落」会拦下普通叙述（如「铁钩子落在地上」）→ 内容门禁误报 blocking `engineering-term-leak`、审计面同步误报；现移除该词，保留「卷末/章末/章首/情节钩子」「埋下钩子」等明确工程词。
- 修复（审查项·数值口径漏报）：数量短语正则过窄（「半个时辰」「三十余里」「十来天」「三日之内」都识别不了）→ 账本数值口径漂移会漏报；现在覆盖常见数量前缀、约数、双字量词与后缀形态，同时仍锚定整值、不误伤含数词的事件短句。
- 修复（审查项·承诺清单混写）：承诺书「读者承诺清单」段里结构化条目（`id｜label：承诺`）与自然行文条目混写时，自然条目此前被静默丢弃 → 现在两类条目都保留（自然条目补 `term-N` 编号，避让已有 id），纯自然条目与条款兜底口径不变。
- 修复（审查项·细纲预检与护栏派生）：事实归属预检跳过无主体事实行（避免把引文误归给无实体事实）；细纲阶梯的卷头区间改为「先整段剥离、后截断」，避免长标题先截断留下半截章号区间。

- 修复（审查项·承诺期限）：期限正则要求尾部带「之内/以内/内/前」，注释声称支持的「前 N 章」写不出期限 → 逾期永远不判；中文数字也不认「百/千」。现在「前 3 章」「一百章之内」都能解析出期限章号（`lib/promise-state.js`）。
- 修复（审查项·叙述越权误报）：否定判据只查动词前一字符 → 「他不会知道…」「她并没有意识到…」被误报为叙述越权；同句多个内心动词按词表顺序而非句中位置取，主语可能取错；契约只给 `pov` 没给 `povMode` 时 `source` 被推断步骤清空。现在否定判据看前 3 字、取句中最早动词、`source` 不再丢（`lib/pov.js`）。
- 修复（审查项·嵌入传输）：`runEmbeddings` 声称「不抛」但坏 baseUrl 会裸抛；空串输入被 `filter` 掉导致后续向量下标前移（静默错配向量与文本）。现在坏地址返回结构化 BAD_BASE_URL，空串保留 null 占位（`lib/engine-http.js`）。
- 优化（审查项·向量检索开销）：`knnChunks` 每次查询把当前模型全部向量 + 全表 chunks 载入内存 → 改为按 `chunks.fp` JOIN 只取被当前块引用的向量行（老库缺 fp 列时回退原路径）；`writeVecRows` 逐行 auto-commit 改为单事务落盘。
- 文档与护栏（审查项·工具数漂移）：新增 `novel_chars` 后实际 25 个工具，但 README / TOOLS（中英）/ INSTALL / INSTALL-MCP / server.json / package.json 仍写 24，TOOLS 也缺条目。现全部对齐，并给 `scripts/audit-preset.mjs` 加「中英 TOOLS.md 逐工具覆盖 + 标题计数」硬故障检查。
- 维护（审查项）：发行面源码注释中的真实人物名与情节措辞改为中性占位；CI 矩阵补 `0.4.0-rc.1`（COMPATIBILITY 声明的兼容线）并加测 Node 24。

- 修复（字数口径·模型自查）：此前模型提交前想确认「字数够不够」**没有工具可问**，只能把整章正文塞进 bash + python 数字数——实际运行一章就 1.1 万字符输入；口径还不一致（shell 只能去空白，门禁还要先剥 markdown 强调标记）→ 模型老以为「还差一点」→ 整章重生成四遍，正文成本直接翻倍。现在新增 `novel_chars` 工具（纯本地计算、零模型调用、不落盘）：给 book + text 直接回「N 字 / 段数 / 本书字数区间 / 达标与否」；字数口径收口到 `lib/audit.js` 的 `countChars`（剥强调标记 → 去空白），与写章门禁同源；写章工具描述改为指向它，并明说「别把整章塞进 shell 去数」。
- 修复（写章回执措辞）：「已过下限但未达目标 N 字」这条提醒会被模型读成「本章不够、赶紧重写」——实际运行第 1 章 v1 已过下限，模型仍整章重生成落新版本（正文成本翻倍）。现在明说「本章已落盘，不要重写本章」，并点明目标字数是软目标、差额在下一章补。
- 修复（回执带路径）：工具回执此前不报书稿路径 → 模型靠 `glob`/`find` 猜（实际运行：glob 两次才定位到细纲、bash find 列出整棵目录树才读齐设定）。现在 `novel_briefing` 回执带本章细纲 / 上一章正文 / 本章正文路径，`novel_project status` 回执带书稿根目录与各目录路径（工作区相对）。
- 修复（回执渲染）：`novel_outline` 的 align / outline_revisions / outline_restore 三个动作此前一律走「已保存：`undefined`」兜底分支（实际运行两次复现：回执首行就是「已保存：undefined」）。现在按动作分流：只有 save_book / save_chapter 出「已保存：<路径>」，其余动作出各自的首行说明。
- 修复（章节文件名）：模型给的标题常自带章号（「第 2 章 · ……」，而文件名里已经有「第N章-」前缀）→ 落盘成「第2章-第-2-章-…-v1.md」。现在标题清洗会剥掉**开头**的章号写法（中文数字与阿拉伯数字皆认），标题中间的「第2章」是内容不动；剥空则退回原文，不丢信息。
- 修复（首稿口径标签）：面板与写章回执一律写「首稿＝门禁驳回前的初稿，不是成稿字数」——本章一次过时首稿**就是**成稿，这句话自相矛盾。现在首稿统计带「该章首稿是否被门禁驳回过」的标记，按事实分流：被驳过 → 说「不是成稿」并给出章数；一次过 → 说「首稿即成稿」。
- 修复（单一意象判据）：意象判据只剔对话行与功能字，**不排除人物名** → 人名在叙述段出现几次就被报成「单一意象，建议换一个意象」（实际运行：某角色名出现 5 次被当意象）。现在单一意象扫描排除本章出场人物（词面包含人名、或人名包含该词面，都排除）。
- 修复（进度阶梯字段换位）：模型常把**级别格**与**章号格**写反（「线名|第3章前应到|3|验证法」），插件报「『第 N 章前应到』必须是正整数」——被点名的其实是级别格，指错了字段，模型照着改还是错。现在识别该形态后**自动对调并留痕**（回执出「已自动纠正」）；确实是格式错时，报错文案点名第几格并给出标准顺序。
- 新增（承诺书状态机）：承诺书此前只有「整段硬注入」一种状态——故事收束了，承诺条目仍每章硬注入，与新剧情互相矛盾；插件只有 promise_review（要有人主动调），没有状态机。现在新增 `lib/promise-state.js`（纯函数），承诺条目三态：**已兑现**（作者在条目上打 `[x]` 或标「（已兑现）」→ 从写前简报的硬注入里撤下，完成的承诺不再约束新章）、**逾期未兑现**（条目带期限如「N 章之内」且期限已过又没打勾 → 写前简报点名：要么补标记，要么它就是欠账）、**待兑现**（照旧注入）。兑现与否归作者判定（与 canon-locks 同纪律：作者主权），机器只判期限这类硬事实。
- 修复（启动噪声）：插件每次启动都往 stderr 刷一行 Star 提示（插件这轮压根没用上也在刷）。现在挪到**第一次真正落盘一章**时打一次（进程内只打一次）。
- 文档：README 中英两版补「脚本化 / 无人值守跑（`dsh headless`）必须加 `--permission-mode workspace-write`」——默认只读沙箱会把插件的写盘全拒；AGENTS.md 纯函数清单补 `promise-state`。
- 测试与护栏：新增 `test/ux-cost.test.mjs`（12 个用例，逐条钉住本组成本 / 体验 / 噪声修复的回归口径）。
- 修复（写章依据指纹）：简报只把依据指纹渲染成前 12 位，而模型把回执里的指纹原样带回来时往往更短——落盘按全长等值比对 → 模型带回来的「短形式指纹」一律被判成「简报已过期」，写章被无端打回。现在简报渲染**完整**指纹，比对改为前缀相容（≥8 位才算同一份依据，`lib/basis.js` 的 `sameBasisDigest`），工具描述里写明「别截短」。
- 修复（语言基因卡·禁忌词）：禁忌词出现在**别人的台词**里也被记到该角色头上（某角色的卡里的禁忌词被另一角色的对白触发，照样报「他说错了」）。现在按说话人归属判定（`lib/voice.js` 的 `speechTextOf`）：能归到本人→点名；归到别人→不报；判不出来→只报词不点名并提示人工核对。**检出范围不变**（本人台词里的禁忌词照拦）。
- 修复（要素覆盖率）：第一人称稿里叙述者本名不出现是正常的，但要素表仍要求「本名逐字出现」→ 每章必报一条假缺失。现在按视角人称豁免叙述者本名（第三人称不豁免）。
- 修复（里程碑台账）：细纲是照着全书大纲写的，台账却按「大纲措辞」逐字回正文找 → 已写过的章节被反复点名成欠账。现在台账认细纲佐证（细纲点过名的节点不算欠账），措辞按区间分流：写过但措辞没对齐的说「措辞未对齐（该区间已写过…请人工判断）」，真欠账仍叫「仍未安排」。
- 修复（契约世界书白名单）：契约声明的设定是硬承诺，但此前与其它世界书条目同档（弹性块、封顶在弹性上限、排在人物卡之后）→ 预算一紧，契约要的设定先被裁掉（简报写着「世界书白名单 2 条」，回执却是「因预算丢弃：世界书·W1」），而模型不会去补读。现在契约条目有**独立保留额**（从弹性层扣）、按总预算判定并优先装；真装不下时由简报点名报**契约违约**（fail-loud，不静默）。
- 修复（认知账本）：后章已经「知道」的事，前章的「不知道」行仍留在视图里 → 简报同时注入互相矛盾的状态。现在同话题的负向行（不知道）被更晚章节的正向行（知道）结算掉（话题判定：共同子串 ≥4 字，或共同二字组 ≥3）；正向行永不因负向行消失（不误删「知道账上多了一笔」这类不同命题），话题不相关的不结算。
- 新增（内容门禁第⑮维·叙述越权）：第三人称稿里把别的角色的内心写进叙述（正文里的「他以为…」被算成叙述者的越权描写）此前无处可报。现在新增 `lib/pov.js`（视角判定纯函数）：视角优先取场景契约的 pov / povMode 字段，其次契约 notes 的人称声明，再次全书主角，最后按正文推断；越权判定只判叙述、只在能确定视角时判、句中有「我」不报、否定式不报，等级 warning（不拦稿）。场景契约新增 pov / povMode 两个字段（老书不填不报漂移）。
- 修复（检索向量层·召回采纳）：多路合并的「生效」判定此前是「合并结果比词法结果长」——合并结果同样被 limit 截断，词法路填满时长度与词法路相等 → 判定恒假 → **向量/扩写召回的块被整段丢弃**（而那正是它们唯一的存在理由：补词法捞不到的同义段）。现在改为集合差判据（`lib/retrieval.js` 的 `mergeAdoption`）：某一路带来了词法没有**且进了合并结果**的块即采纳；被 limit 挤掉的块不算带来（不邀功）；同名多路（一次扩写给多路候选）按并集计。查询路与检索评测脚本（`scripts/recall-eval.mjs`）同口径。
- 修复（检索向量层·模型串味）：向量缓存键此前只有内容指纹 → 换嵌入模型后旧向量被当成命中复用，且与新模型的向量混在一张表里算余弦（维度恰好相同时是**静默的错检索**，无任何提示）。现在键 = 「嵌入模型标识 + 内容指纹」（`vecKey` / `vecKeyOf`，取法只有一处实现，回填侧与查询侧共用），换模型＝缓存整体失效＝重新嵌入，旧行（裸指纹无前缀）自然查不到、按陈旧处理；kNN 只取当前模型的向量行；`chunks` 表新增 `fp` 列（内容指纹，老库打开即迁移），kNN 不再逐块重算哈希。
- 修复（检索向量层·写入路径）：向量回填此前只跟手动 build（写章 / 面板保存 / 提案应用三条路径不回填 → kNN 通道一直落后于正文），且写章路径**同步**做嵌入（网络调用：批 16 段、60s 超时、最多重试 2 次 → 最坏一轮 180s 阻塞成稿）。现在三条写路径统一走后台旁路 `fireVecBackfill`（按书串行 promise 链、每环吞异常、链尾兜底 catch，与账本抽取旁路同款纪律），同步部分只建词法索引；后台任务**不挂调用方取消信号**（写章落盘即 abort 的信号会把回填一起掐掉＝永远做不成）。
- 修复（向量缓存读侧与计数）：只读库 / 未建表时建表 DDL 会抛（向量路整体消失或读操作炸出），现在读侧一律降级为「未命中」不抛；回填计数口径由「块数」改为「唯一文本数」（同一段文字在书里出现多次只嵌一次，报块数是虚报），块数另带；失败提示改为「按『内容指纹+嵌入模型』重试」。
- 重构（传输层分层）：BYO 直连 HTTP 的纯函数区（端点规范化 / 请求体 / 响应解析 / 状态码映射 / env 解析）拆到 `lib/engine-http-core.js`（零 IO，可 `node --test` 直测），`lib/engine-http.js` 保留传输层并 re-export 纯函数——**现有 import 零改动**。
- 完善（BYO 直连 HTTP 传输）：`runHttpChat` 支持可选 `onDelta` 回调（HTTP 非流式路径在完整文本返回后补发一次 `{type:'text-delta',text}`，块形状与 llm 直连一致；回调自身抛错只告警，不吞掉已成功返回的模型结果）；`runEmbeddings` 的 `attempts` 改为真实请求次数（含重试）；配置了 `search.embedding.dims>0` 时按响应长度预校验维度（不匹配 `DIM_MISMATCH`、不重试、不接收该批向量），启用嵌入且 `dims` 未填（0）时 `apply()` 发一条告警提醒不预校验维度（换过模型建议清索引重 build 或填正数 dims）。
- 文档：新增 `engine.http`（BYO 直连）与 `search.embedding`（检索向量层）两组旋钮的配置说明；新增「出网行为」专节（默认不出网；配了端点之后哪两类内容会离开本机、什么时候发、怎么关）；MCP 安装教程补 BYO 引擎与嵌入端点的环境变量形态；AGENTS.md 补这两条链路的不变量（纯函数分层、缓存键必须带模型标识、写章路径的向量回填必须后台化、合并采纳用集合差、出网行为必须写进文档）。
- 测试与护栏：新增向量层与传输层的回归用例（换嵌入模型即失效、满额时向量召回不被丢弃、写章不被慢嵌入阻塞、合并采纳的集合差判定、onDelta 块形状与回调抛错、dims 预校验与 attempts 计数）；新增 `test/false-enforcement.test.mjs`（21 个用例，逐条钉住本组七条假强制的回归口径）。全套 1763 用例。

## v1.15.19 (2026-12-28)

- 修复（旁路引擎路由读取，DSH 0.4 兼容）：`agentDefaultModel` 由 Service 类提供（DSH 0.4.0-rc.1），没有 `.provider/.model` 属性，旧实现读取恒落空 → 润色/校对直连路径报 `NO_ROUTE`。现优先取当前会话 agent 的 `model.current()`，其次调用 `agentDefaultModel.currentSelection()`（兼容旧宿主/测试替身的 plain 对象），并透传 `reasoningEffort`；面板与报错文案提示「先在 dsh 里选定模型（正常对话一次）」，仍可显式配 `engine.channels.<通道>.provider/model`；engine-diag 服务探测加入 `agentDefaultModel`。
- 文档与文案：CONFIG 中英两版 `engine.channels.*` 的默认值说明改为「继承当前选中的模型」并写明解析顺序；面板润色/校对 `NO_ROUTE` 报错指路 dsh 模型选择。
- 测试与护栏：新增 2 个回归用例（DSH 0.4 默认模型 Service 形状与 `reasoningEffort` 透传、会话模型选择优先/默认回落/通道覆写），全套 1676 用例。

## v1.15.18 (2026-12-25)

- 修复（检索打标闭环）：自动打标失败/部分失败必须落审计——此前 `fireAutoAnnotate` 只对成功打标写 `search/auto-annotate` 审计行（异常仅 `console.warn`，全部失败与部分失败在审计里都无痕，与落盘回执「自动打标已排队」对不上）；现在排队后的任何失败（引擎异常、全部失败、部分失败）都写审计行并带 `ok:false`、失败条数与明细（`failures`），部分失败同时保留成功块计数。`annotateChunks` 里同文本代表块打标失败时，复用它的重复块也进 `failures`（此前静默跳过，回执的失败数比真实未标块少）；`autoAnnotateChapter` 的 `failures` 字段在所有返回路径齐平。
- 修复（检索扩写成本）：空索引（尚未 `build`，`chunks=0`）上的弱查询不再触发查询扩写模型调用——此前先烧一次扩写调用再返回空结果；现在跳过扩写并照旧在 notes 指路先 `build`。
- 文档与品牌：README 中英头图换成 `assets/brand/` 下新版矢量组合（light/dark 两版，宽度 420→360），删除旧 `assets/logo-*.svg`；新增 `assets/brand/` 品牌资产（标志/组合 SVG·PNG、透明版、源位图与重建脚本，脚本全部走相对路径）。安装指引 ②③ 步改为一句式提示词（安装与建书交给 Agent），MCP 段保留手动配置 JSON。
- 测试与护栏：`test/semantic-search.test.mjs` 新增 4 个回归用例（空索引不触发扩写、自动打标失败落审计行、代表块失败时 dupes 进 failures、部分失败审计带明细），全套 1674 用例。

## v1.15.17 (2026-12-25)

本节为安全与闭环审计（五路深审 + 逐条复现）后的集中收口；条目按影响面分组。

- 修复（回退事务）：**回退后续写闭环**——`progressOf` 此前永久卡死在回退点（归档章永远留在章节索引里，「回退点 < 最大章号」恒真），简报账本摘要与 `novel_quality check` 的时点基准停死；账本「同章改值冲突」会拒绝新线对同一章号的重写；旧线账本行继续参与新线时点推演（旧值被当现值、新值反被判 stale）。现在：回退执行时给六本按章账本（facts/伏笔/认知/关系/弧线/契约）的旧线行按事务 id 打 `archived` 标（行**不删**，timeline 传 includeArchived 仍可查旧线），时点推演/冲突判定/简报摘要跳过它们；提交链/面板保存/提案应用重写第 n 章即移出归档、进度跟着前移，归档集清空回退自动解除；`progressOf` 以归档集为准（无归档集的旧书回退 rollbackPoint 口径兜底）；导出/检索索引/召回/驾驶舱只带现行线章；`rollback_cancel` 增加「回退后已产生新线账」守卫，撤销归档按事务 id 摘标（嵌套回退互不误伤）。
- 修复（作者主权）：**hard 质量债的结清权收归作者**——`novel_quality settle` 此前注册在模型工具面且无人工闸，机器通道被硬债拦下后模型自己调一次就解锁。现在：新增 `lib/debt-settle.js` 单一实现，模型工具面 `settle` 遇未结 hard 债拒绝（`HardDebtSettleDenied`）；新增 REST `POST /projects/:id/quality/settle`（actor=user）与锻炉面板「已核对，结清」按钮（驾驶舱新增质量债清单：按章列硬债/需重规划/局部瑕疵）；拦截文案改为指路作者通道。
- 修复（细纲批准）：**批准挂内容指纹**——`approvals.outline[n]` 只按章号存布尔，人批 A 纲后 `save_chapter` 换成 B 纲（或面板直改文件）照样放行写章。现在：批准时写入的 sha1 指纹在写章门禁与**当前细纲文件**比对，不符即拒（须重批）；`save_chapter` 落入与已批准指纹不同的文本时清掉该章批准位（指纹保留作熔断解除的「上次批准」基线；原样重存不动批准）；`novel_import backfill` 的批准同步写指纹。缺省（requireHumanApprove=false）批准仍可由模型完成，文档已写明默认口径。
- 修复（误伤三类，均有出路且不再自相矛盾）：① 死亡人物闪回——写章门禁接入与体检同一份 `FLASHBACK_RE` 判据（细纲或正文开头 400 字内有回忆/梦境/倒叙标记 → 降级 warning，驳回文案不再指一条无消费点的死指令）；② 破折号悬念收尾（「门开了——」）不再被判「截断稿」拒写（与钩子检测、`dashEndingNote` 同口径）；③ 「未知补齐」判据跳过对比修辞与否定句（「真正的境界是心境，而不是修为」不再整章拒稿），真编值照拦。
- 修复（直写守卫）：`lib/derive-guard.js` 补齐宿主写工具面——`apply_patch`（宿主 dsh-tool-fs 在 Web preset 默认提供、引导优先使用的补丁工具）、`str_replace_editor`（path）、Windows `pwsh`（写指示符清单 + 引号外重定向判定）全部纳管；bash 判据补 `sed` 任意含 `i` 的 flag 簇（`sed -Ei` / `-ni` / `--in-place`）、`awk -i inplace` / `--include`、`find -exec/-execdir/-ok/-fprint…`（引号掩码后按 token 扫描，`grep -i`、`sed -n '40,110p'` 等只读样例零回归）；文件头写明「非字面寻址（通配符/patch 文件/变量拼接）需要宿主执行层真实路径」的能力边界。**2026-12-25 全量审计再收口**：目录提示匹配补 `& ; |` 后边界（`cd 书/人物&&rm …` 等命令链粘连不再漏判）；PowerShell 别名补 `rm`/`cp`/`mv`；`uniq` 输出文件按 shell token 识别（引号路径不再漏判）；`sed` 脚本后继续扫描 `-e`/`--expression`（GNU sed 选项排列）、`awk` 支持多 `-e`/`--source` 程序段与 `@load`；隐式写能力补 `sort --compress-program`/`-T`、`rg --pre`、`less -o/-O/--log-file`/`+!`；脚本写检测补 `writeSync`/`writevSync`/`writeTextFile`/`Bun.write`/`os.symlink` 等；heredoc 只读识别支持 `cat 文件 <<'EOF'`（不再把引号定界符正文当命令替换）；进程替换 `<(...)`/`>(...)` 与单 `&` 分段纳入命令提取；引号内 `->` 不再误判重定向。
- 修复（MCP 通道）：新增 `NOVEL_FORGE_REQUIRE_HUMAN_APPROVE=1` / `NOVEL_FORGE_REQUIRE_HUMAN_PROJECT=1`——此前的固定装配让 MCP 客户端里的模型永远能自批细纲、force 松动闸门；并修只读模式（`NOVEL_FORGE_READONLY=1`）下 `novel_search build` 仍把检索索引落盘、报错却在写之后的自相矛盾（fs 后端带 readonly 标记，索引库只读打开、不建不写）。
- 修复（改稿与索引）：面板保存与提案应用此前不续建检索索引，且简报的索引新鲜度只比章号集合——改稿后检索一直召回被修订掉的旧文且零告警；现在两条路径落盘后按 `indexChapters({only:[n]})` 续建（失败降级为回执提示，不阻断）。
- 修复（导出）：docx/epub 的 `xmlEscape` 先剥 XML 1.0 非法控制字符（0x00–0x08/0x0B/0x0C/0x0E–0x1F，导入旧 txt 的换页符常见）再转义实体——此前 Word/阅读器会把导出文件判损坏。
- 修复（检索回执）：`novel_search annotate` 的打标失败原因此前被返回值的新内联数组整体吞掉，回执永远写「再跑一次可继续」——失败明细并入回执，失败时不再诱导盲目重试。
- 修复（其它）：承诺书 live 文件两处 `writeText(…,'auto')` 改读时版本守卫（不变量 6）；简报读上一章 `prev.path` 走 `chapterRelPath` 收口；豁免台账 `debt-unanswered` 多伏笔一行登记自动拆行（此前静默失效）；`novel_ledger cognition` 与写章通道同款 onDropped 剔除告警（只给「读者|不知道」行时不再误报「需要 updates」）；批量起草非 resume 请求增加进程内按书互斥（双开面板不再各落一版）；`isHeadingLine` 不再把「第二章的事他记得很清楚。」当标题剔除。
- 修复（外部复审收口，2026-12-24）：① 检索索引路径解析吞掉沙箱拒绝 + cwd 直拼回退不追符号链接（`书/.novel` 被软链出工作区时可在区外建库）——沙箱错显形降级、回退分支补 realpath containment；② 提案三路自动合并的 base 版本文件读取补 `containedBookPath` 收口、删掉指向不存在字段的死回退；③ 人设一致性 major 债不再被体检提示封顶（max:3）截断（此前既不进回执也不落债）；④ 回退归档章的质量债退出判定面与视图（旧线 hard 债不再永久拦新线，撤销归档后随归档恢复）；⑤ 世界书面板条目 id 补 URL 编码、加载失败挂可见错误横幅（不再伪装成空世界书）；⑥ `GET /projects/:id/chapters` 的版本号字段名修正（此前恒为 0）；⑦ `POST /host-config` 的 413/400 按原状态码分流；⑧ `POST /projects/:id/foreshadows/:fid/payoff` 的 fid 补 URL 解码；⑨ 人物卡保存的名字合法性校验前移（消除盘上读取存在性探测）；⑩ appendLine 串行键优先绝对路径（多根同名书不再互抢锁）；⑪ 账本抽取换债时刷新 `updatedAt`。
- 修复（写入阶段并发收口）：`commitChapter` 的版本号此前从判定段**快照**推导、正文在 `updateJson` 重放之外落盘——并发窗口里别人占住同名 vN 时整章白失败并留下孤儿文件，失败重试又从同一快照算出同一个 vN 再撞。现在版本号推导、正文落盘、章节索引、驳回计数增量、节奏、质量债、阶段推进、熔断清零、回退收敛全部进**同一份 updateJson 重放**（与面板保存同构）；账本（facts/认知）挪到 novel.json 之后落盘，并发冲突降级为显形警告 + 审计留痕（不再在正文已落盘时谎报「账本冲突，未保存」；判定段的事前账本冲突闸语义不变）。
- 修复（润色与导入收口）：`novel_polish submit` 补 `expectedBaseVersion` CAS 复核（此前漏传，陈旧基线静默走三路自动合并）、正文文件缺失时拒提交（空原文会让保守编辑守卫失明）、引文违规照注释承诺计熔断（此前只报不计数）；`novel_import backfill` 的顺带批准收敛到 `approveOutline` 单一实现（补齐 outlineVia / outline-log approve 行 / 熔断解除判定 / divergence·continuity·align 预检——strict 档书籍粗纲缺对齐行的章保持未批准并在回执点名）。
- 修复（检索单字盲区）：单字/无二元组查询此前在 bigram 索引上恒 0 命中、还会触发弱查询扩写白烧一次模型调用——现在直接退回确定性子串匹配；bigram 切分剔除中文标点（跨标点伪 gram 不再进索引与查询，消除 hitRatio 失真；旧索引的标点 gram 变成永不命中的噪声块，重跑 build 即清）。
- 测试与护栏：`test/smoke.test.mjs` 的 MUST_COVER 扩到全部 16 个带 action 枚举的工具（此前 19 个 action 的输出契约无人守护）；新增回退续写闭环、硬债结清分通道、换纲废批准、结清 REST 端点与面板按钮的行为用例；`test/derive-guard.test.mjs` 增补 8 个直写守卫回归 test（命令链分隔符/引号内重定向/pwsh 别名/sed·awk 精确识别/uniq·sort·find/heredoc·env 前缀/sed·awk 多程序段·uniq 引号输出·隐式写）；CI 宿主矩阵扩为 0.2.2-rc.1 + 0.3.0-rc.4 双版本；COMPATIBILITY「当前」行更新到 1.15.17 / 0.3.0-rc.4；AGENTS 不变量 1 白名单补 `lib/server-workspace.js`，不变量 6 补回退打标与结清分通道口径。

## v1.15.16 (2026-12-23)

- 修复：**派生面守卫把只读命令误判成写命令**（`lib/derive-guard.js`）——只读白名单此前按 `&&`/`|`/`;`/换行拆段后要求每段首 token 在白名单内，命令里只要出现 `f=$(ls … | head -1)`、反引号或 `for … in …; do … done` 这类 shell 结构就整条被拒，即便后面只是 `sed -n '40,110p' "$f"`、`grep -n` 之类的纯读操作；现在识别命令替换（`$(…)`、反引号、`$((…))`，单引号字面量跳过、双引号内照常解析，未闭合 fail-closed，嵌套递归限深）、段首变量赋值（右值仅允许占位/安全字面量，`PATH`/`IFS`/`LD_PRELOAD`/`HOME` 等环境变量与含路径的赋值拒认）与 `for … in … do … done` 骨架（循环体逐段校验）；放行/拒绝用例同步补齐。
- 修复：**`novel_ledger` 必填章号缺说明**（`lib/tools/ledger-tool.js`）——`foreshadow_setup` / `foreshadow_payoff` / `update` / `cognition` 追加 / `pledge_setup` / `beat_set` / `ladder_reach` 在工具描述与 `chapter` 参数说明里逐一点名「必填 chapter=正在写第几章就传几，正整数≥1」及各自含义；缺参/0/负数的报错补可操作指引（如 `foreshadow_setup 需要正整数 chapter（伏笔埋设章号：正在写第几章就传几，例如 chapter: 20）`），校验统一补 `chapter < 1` 拒绝。

## v1.15.15 (2026-12-21)

- 修复：**写章主链路的四处闭环断链**（`lib/briefing.js`、`lib/quality-debt.js`、`lib/hard-debt-gate.js`、`lib/chapter-commit.js`、`lib/gate.js`、`lib/tools/writing-tools.js`、`lib/tools/project-tool.js`、`lib/tools/outline-tool.js`、`lib/reader-promises.js`）——① 「需重规划」档（major）质量债此前既不拦、也不进任何上下文，模型写下一章时看不见上一章欠的结构账，这档债实际停在 novel.json 里没人看：现在与 hard 档同构进写前简报 warnings 位（不拦但必须看见），级别筛选收口到 `pendingDebts`（hard 闸复用同一份遍历）；② 驳回文案一律写「确要强行写入用 force:true」，但模型工具面没有 force 入参（放行硬门禁是作者主权动作，走面板/REST），模型照着提示只会撞参数校验：文案按通道分岔（`forceHint`），模型面改指作者面板的放行口（`lib/content-gate.js` 的死亡复活/截断两条 blocking 文案同批改为通道中性措辞，不再把 force:true 写给模型）；③ 手工写承诺书会把结构化承诺清单清空，而兑现复核依赖清单、唯一能重建清单的 `promise_template` 又会覆盖手工承诺书本身，两条承诺书路径互斥：清单改为承诺书 Markdown 的投影（从「## 读者承诺清单」段派生，缺则从「## 可核验条款」段兜底），手工承诺书不再清空、复核不再被挡死；④ 承诺书与全书大纲/逐章细纲的 live 文件此前用 `writeText(...,'auto')` 落盘（stat 完立刻写，守卫窗口毫秒级），读-改-写窗口内的并发改动会被静默覆盖：改走读时版本守卫（`readTextWithVersion` + `writeTextAtVersion`，冲突响亮失败）。
- 修复：**`novel_project repair` 整份快照回写**（`lib/tools/project-tool.js`）——对账此前拿 `requireBook` 的旧快照整份回写 novel.json，并发期间别人登记的新章记录会被旧快照整表盖掉（正文文件仍在盘上，退化成孤儿）：对账搬进 `updateJson` 的 mutator、以**最新**文档为基底，且只重算 repair 真正动过的三个面（chapters / approvals.outline / id），其余字段不写回。
- 完善：**债码注册表去死码**（`lib/quality-debt.js`）——`noai`、`platform-review`（有意不进债表：前者落盘后才有结论且无累积语义，后者是 report-only 建议）与 `machine-audit-forced`（机审不可 force、这条放行路径不存在）此前挂在单一真相表里却永远产不出：移除，并加护栏用例钉死「表里每个码都要有真实生产点」。
- 文档：AGENTS.md 补两处口径——纯函数清单的两种合法例外（可注入时钟 / 固定纪元常量），以及质量债三档的自动消费面与承诺书/结构化清单的投影关系；体检清单同步「4MB 超限不销毁连接」的有意设计。

## v1.15.14 (2026-12-21)

- 文档：README 中英的 Star 引导改成「正文纯链接 + HTML `<a><img>` 徽章」——嵌套 Markdown 徽章在部分 README 渲染器（npm 页面）里会丢链接；现在文案本身可点，徽章用 HTML 锚点包裹，GitHub / npm 两端都能进仓库。其余安装、文档与界面链接不变。

## v1.15.13 (2026-12-21)

- 修复：**细纲留痕假漂移**（`lib/outline-log.js`、`lib/outline-approve.js`）——同章只有 approve 历史、没有 save 基线时，此前拿空串当 diff 对向，第二次批准同一份细纲也恒报 drift 并产出「全量新增」清单；现在只认带全文的 save 行作基线，approve-only 历史回 `noBaseline`，无基线行不再写 added/removed 清单，批准提示同步说明「先 save_chapter 留痕再对照」。
- 修复：**危机密集章被算进张力塌陷**（`lib/pacing.js`）——`estimateTension` 的危机词此前只进 signals 不进计分，围城/告急类章节会判 1–2 分，被塌陷检测当平淡章；现在危机词与冲突词同一计分池，signals 仍保留命中词供复核。
- 修复：**pruned 台账溢出静默**（`lib/store.js`、`lib/repair-scan.js`、`lib/chapter-commit.js`、`lib/tools/project-tool.js`）——单章历史版本超 files(100)+pruned(200) 时最老条目被逐出台账却无痕；现在累计进 `rec.prunedEvicted`，写章提交链落 `chapter/pruned-evicted` 审计，`repair` 单独点名 `evictedHistory`（与 `prunedOnDisk` 分开，不混算）。
- 修复：**canon 锁台账损坏连累兄弟动作**（`lib/tools/ledger-tool.js`）——`canon-locks.json` 损坏时 `waiver_*` 也会被一起抛；锁台账读取收进 `canon_*` 分支。同时 `canon_lock`/`canon_unlock` 的回执与审计改按 `updateJson` 重放后的落盘结果（并发登记不再按首读虚报）。
- 完善：**导出防御**（`lib/export.js`、`lib/tools/asset-tools.js`）——docx 章号非整数时不再造「第0章」（有题名只出题名，题名也空则跳过标题）；`split_volumes=true` 但全书大纲解析不出卷结构时，显式提示本次已回落为整本导出。
- 文档：README 中英 Star 引导改为「点徽章进仓库按右上角 Star」并收敛文档链接；AGENTS 纯逻辑清单补 `discipline` / `repair-scan` / `zip-write`。

## v1.15.12 (2026-12-18)

- 修复：**作者主权与回退事务六处对齐**（`lib/tools/writing-tools.js`、`lib/proposals.js`、`lib/chapter-commit.js`、`lib/waivers.js`、`lib/tools/project-tool.js`、`lib/book-check.js`）——① 豁免命中时写章回执带 `contentGate.waived/waivedItems` 但 output.schema 未声明，宿主侧 INVALID_TOOL_OUTPUT（补声明 + 端到端用例）；② 提案应用路径缺 canon 比对，1.15.11 的「四条路径」声明三真一假（`applyProposal` 写盘前补同一份确定性比对 + 拒稿审计）；③ `canon-locks.json` 读失败被吞成「无锁」（读路径 fail-loud，文件损坏即中止写入）；④ `rollback_cancel` 整份快照回写会冲掉回退后新增的人物/简介等改动（改为只回滚归档标记两字段，其余字段保留现状）；⑤ 豁免上限只报不拦（改有界合并，超限行拒登不落盘，满额后新增整批拒绝）；⑥ 体检一致性段早返回吞掉「静态体检通过」兜底文案（两路 return 共用一行）。
- 修复：**canon 锁覆盖后台账本抽取 / 豁免回执如实**（`lib/ledger-extract.js`、`lib/waivers.js`、`lib/tools/ledger-tool.js`）——① 后台账本抽取此前直接 `applyFactUpdates` 落 pending 行，绕过 canon 锁（抽取是第五条写事实账的入口）：现在与写章提交链同一份 `canonLocksStrict` 读取（文件损坏即中止，不吞成「无锁」）+ `canonLockConflicts` 比对，命中键拒落并在回执 `rejected` 点名，同批未命中行照落；② `waiver_add`/`waiver_remove` 的回执与审计改用 `updateJson` 重放后的落盘结果（并发登记不再按首读虚报 added）；③ `reconcileWaivers` 的 `removed` 只数盘上真存在的键（删不存在的行不再虚报 1 条）。

## v1.15.11 (2026-12-18)

- 新增：**作者主权两件套**（新增 `lib/canon-locks.js`、`lib/waivers.js`；`novel_ledger` 增 `canon_lock`/`canon_unlock`/`canon_list`、`waiver_add`/`waiver_remove`/`waiver_list`）——① canon 锁：作者钉死 (实体,键) 的值，写章提交链、提案应用、面板保存、批量起草四条路径确定性比对，新值≠锁定值拒稿（同值幂等不拦），确要改先解锁；② 门禁豁免：只豁免 warning 类（code + fingerprint），拦项仍走 force + 审计 + hard 债；单维度 ≤8 条、全书 ≤40 条，超限拒登；被豁免信号在写章回执 `contentGate.waived/waivedItems` 可见。
- 新增：**细纲留痕与回退事务**（新增 `lib/outline-log.js`、`lib/rollback-tx.js`）——`novel_outline outline_log` 记录 save 与 approve：save 行在台账内存全文基线，approve 行比对基线并给出 drift 与增删行清单（「save 之后手改过细纲」的机器证据）；`novel_project rollback` / `rollback_cancel` 非破坏性回退：to+1..M 章归档旧线（正文版本文件与账本行**全保留不删**，当前值上界随回退点收束），执行前双快照 + FNV hash 写入 `.novel/rollback-journal.json`，cancel 从快照还原并校验完整性。
- 新增：**全书静态体检与一致性复核**——`novel_quality check` 零模型纯函数体检（伏笔超期 / 契约到期 / 弧线停走 / 台账脏行 / 一致性 CED / noai 水位，只读不落债）；新增 `lib/consistency-metrics.js` 记人设一致性复核行日志（append-only，按每万字算 CED）；`novel_arc diagnose` 增全书弧线停走诊断（≥15 章未推进 = stalled；全书 ≥20 章只推进过一次 = no-move）。
- 新增：**文风场景分带与张力曲线**（`lib/style.js`、`lib/pacing.js`）——六维基线按「对话文戏 / 动作冲突 / 叙事过渡」三带各算一条（同带样本 <3 章自动回退全书基线），`novel_style check` 回 `sceneBand` / `bandSource` / `sceneBandNote`；新增 `estimateTension` 张力曲线（每 10 章聚合：硬约束 / 爽点 / 转折 / 钩子分档），门禁增张力塌陷与连续低谷 warning；新增引导词表 `lib/data/style-lexicon.json`。
- 新增：**预设部署自检**（新增 `lib/preset-shadow.js`、`lib/preset-reconcile.js`、`scripts/audit-preset.mjs`）——boot 时只读探测 `~/.dsh/.agent-presets/novel-forge/` 的 `.deploy.json` 清单与各 profile composition 里的同名 preset 行，遮蔽只报不修（boot warn + 面板可见）；`npm run audit` 新增第三段：预设引用的 `novel_*` 工具/动作与源码真值对账（24 工具 × 2 份 yml，判定逻辑单一实现）。
- 新增：**导出补齐 docx / epub / 分卷**（`lib/export.js` + 新增 `lib/zip-write.js` + `lib/fsio.js#writeBytes`）——`novel_export` 的 format 扩到 `md|txt|docx|epub`，新增 `split_volumes`（卷区间读全书大纲，与阶段门禁同一份 `gate.volumeRange` 解析；区间外归「未分卷」，不静默丢章）；docx 含 `styles.xml` 并与 `lib/docx.js` 导入器闭环，epub 为 EPUB 3 最小包；二进制走宿主 `FileSystem.writeFile`，不支持时响亮报错；REST 导出回 `files[].base64`（面板解回 Blob 下载），旧 `format` 缺省仍是 txt + `value.content`。
- 新增：**提案 / 面板账本入口**（新增 `src/client/views/ledger-fields.js`；`lib/proposals.js` 等）——写作台与提案「应用 / 应用合并稿」共用「账本变更（可选）」三段折叠区（`facts_updates` / `facts_evidence` / `cognition_updates`，留空则一个字段都不发，失败保留输入，按提案 id 分桶）；提案支持 `patches`（逐字定位、区间不重叠、≤35%，JSON 语法校验）；陈旧提案可自动三方合并（strict 档拒、custom 档放行或驳回），证据校验按**合并稿**做。
- 新增：**后台账本抽取默认开启**——`ledgerExtract.enabled` 默认开（批量起草 / 面板保存 / 提案 apply 统一后台抽取；显式 `false` 回到只记 `batch-no-ledger` 债的 lite 档）。
- 新增：**性能基线**（`scripts/benchmark.mjs`，零模型调用）——文风六维 / 写章门禁编排 / 检索建索引三段的中位耗时，`--json` 出机器可读；不写死耗时阈值进 CI。
- 完善：**风格检查与张力口径的已知边界**——scene band 的对话检测补 `“”` 弯引号（此前只认 `「」『』`，中文稿件会被整章判成叙事）；六维基线缺维时用 `null` 回退而不是 `mu:0`（旧基线不再把整章判成 100% 偏离）；`estimateTension` 文档与实现对齐（4 分 = 冲突 ≥6 / 爽点 ≥3 / 冲突 ≥3 且有转折，钩子只在未满分时 +1）。
- 完善：**一致性复核解析收紧**——评审输出拒收「4 段式但类型用了 ASCII token」的行（如 `rule_violation` 会被误解析成 3 段，把类型当矛盾描述），提示词末行改为「人物|类别|矛盾描述|证据原句」；CED 行日志修正 `changed` 口径（此前对已有章永远 false）。
- 完善：**版本保留与 repair 对账**——单章保留版本 20 → 100，被裁条目记入 `rec.pruned`（带版本号与路径，封顶 200）；`novel_project repair` 的孤儿判据收口到 `lib/repair-scan.js#scanChapterFiles`（`files[]` / `rec.path` / `rec.pruned[]` 都算在用，真孤儿照报，另报「已归档历史版本 N 个」）。
- 修复：**审计日志并发追加撞版本守卫，整章保存 500**（`lib/fsio.js` 的 `appendLine`）——同一次面板存章可能同时有后台账本抽取（`ledger/extract`）与 REST 存章（`rest/chapter_save`）两条审计写，`stat→守卫写` 窗口撞 `FS_STALE_VERSION`，HTTP 回 `500 IO_FAILURE`。现在按解析后的目标路径做进程内追加串行化，跨进程窗口用版本冲突重试（6 次退避）；日志行彼此独立、追加幂等，重试不丢行。

## v1.15.10 (2026-12-16)

- 修复：**`novel_relation` 只查全书（不带 a/b）时报 `Cannot read properties of null (reading '0')`**——工具层此时传 `pair: null`，`lib/relations.js` 的 `relationsAt` 用 `pair !== undefined` 判定「是否限定某一对」，`null !== undefined` 成立后执行 `null[0]` 直接抛错。现改为缺省与显式 `null` 都视为「不限对」，指定 a/b 时仍按对过滤；补回归用例（pair:null 返回全书、pair 指定仍过滤）。

## v1.15.9 (2026-12-16)

- 修复：**派生面只读守卫误拦 `ls | sort -V | tail` 这类纯读命令**（`lib/derive-guard.js`）——只读 bash 白名单缺 `sort` 等常见文本工具，`2>/dev/null` / `2>&1` 的 stderr 重定向又被全局写特征判成写；命令里再带书数据面目录提示词，整条只读命令就被按直写派生面拒掉。现在白名单补齐 `sort`/`uniq`/`cut`/`tr`/`diff`/`jq`/校验和等纯读工具，无害 stderr 重定向先掩掉再判写，`sort -o` 与 `sed --in-place` 仍按写拦截；回归用例直接用真实误拦命令做放行钉。

## v1.15.8 (2026-12-15)

五项结构性修复，来自一次代码评审的四部分结论（预算两本账 / 版本保留 / 三条写入路径的账本盲区 / 提示词三处重复 / 导出缺口）。

- 修复：**上下文预算是两本账**（`lib/briefing.js`）——核心包受 `contextBudgetChars` 约束，但推在包之后的二十来段追加内容既不裁剪也不计数，模型实收常达默认值的 1.5–2 倍。现在追加段有独立硬预算（核心包的一半、下限 1200 字）：必需段（本章字数目标 / 全书方向 / 认知边界 / 待批提案）永远装，其余超预算即丢且**点名进 `dropped` 与 warnings**；`buildBriefing` 返回 `budget`（核心包/追加段/合计），简报快照新增「预算报账」行，`totalChars` 仍是真实注入量（口径不改）。
- 修复：**版本保留策略把自己的历史当孤儿**（`lib/store.js` + 新增 `lib/repair-scan.js`）——`files` 只留 20 条，第 21 次修订后 v1 仍在盘上却掉出索引，`novel_project repair` 于是报「未被索引引用的正文文件」。现在上限抬到 100（`DEFAULT_VERSION_KEEP`），被裁条目记进 `rec.pruned`（带版本号与路径，`pruned` 自身封顶 200 条）；孤儿判据收口成纯函数 `scanChapterFiles`（`files[]` / `rec.path` / `rec.pruned[]` 都算在用，真孤儿照报），repair 另报「已归档历史版本 N 个」。
- 修复：**改稿与批量路径切断记忆链**（`lib/proposals.js` + `lib/server-routes/{chapters,proposals}.js` + `lib/batch-draft.js`）——提案 apply 与面板保存都只写正文、账本不动，把「某人死了」改成「没死」后账本仍是死的（下一章门禁按旧世界线拦人，且无法自愈）；批量起草的自动抽取又默认关。现在：① 提案应用与面板保存都接受与写章链同形的 `facts_updates` / `facts_evidence` / `cognition_updates`（解析收口到 `lib/ledger.js`，与工具面共用一份），证据逐字校验、冲突拒绝、证据随行落账；② 不带账本入参时回执明确提示「账本可能停在旧世界线」，并在 `ledgerExtract.enabled`（现默认**开**）下后台排一次抽取（批量/面板/提案同一实现）；③ 批量起草默认开抽取（显式 `enabled:false` 才回到只记 `batch-no-ledger` 债的 lite 档）。
- 维护：**纪律正文收敛到单一来源**（新增 `lib/discipline.js`；`lib/index.js` / `skills/novel/SKILL.md` / `lib/preset/novel-forge/agent.cordis.yml`）——同一条纪律此前写在三处（措辞各不相同），改一处忘两处必然漂移。现在正文只在 `lib/discipline.js`，常驻 systemPrompt 由它渲染，技能与 persona 只留指针 + 各自独有的内容（工作流步骤 / 创作方法论）。其中为**补偿宿主缺陷**而写的条目（present 交付退化、回合输出预算被前置说明吃掉）标为 `compensation` 并**默认不下发**，需要时用 `includeHostCompensation: true` 一键开回（原文保留，不丢知识）。
- 新增：**导出补齐 docx / epub / 分卷**（`lib/export.js` + 新增 `lib/zip-write.js` + `lib/fsio.js#writeBytes`）——`novel_export` 的 `format` 扩到 `md|txt|docx|epub`，新增 `split_volumes`（卷区间读全书大纲，与阶段门禁同一份 `gate.volumeRange` 解析；区间外的章归「未分卷」，不静默丢章）。docx 是 Word/WPS 可开的最小 OOXML 包（含 `styles.xml`，标题不靠悬空样式引用），与 `lib/docx.js` 的导入器闭环（写出去的字节能被读回章名与正文）；epub 是 EPUB 3 最小包（`mimetype` 首条不压缩）。二进制落盘走宿主 `FileSystem.writeFile`（守卫语义与 `writeText` 同构），宿主不支持时响亮报错而不是退回文本通道。
- 新增：**面板两块补齐**（`src/client/*` + `lib/server-routes/*`）——① 写作台加「账本变更（可选）」输入区（`facts_updates` / `facts_evidence` / `cognition_updates`，格式与写章链同形），随「保存」一起提交：证据逐字校验、同章改值冲突拒绝、坏格式 400；**留空 = 一个字段都不发**（沿用后台抽取，旧行为不回归）；成功回执写「账本 +N 条事实」或服务端给的冲突原因；成功落账后输入区随回执清空（非受控 textarea 用 key 重挂载，避免「界面还显示旧行、实际不再提交」），落账失败时保留输入不误清。② 导出按钮加格式选择（TXT / Markdown / Word / EPUB）与「按卷拆分」：REST `POST /projects/:id/export` 与 `novel_export` 共用同一条渲染路径（`export.exportOne`），二进制回 `files[].base64`（面板解回 Blob 逐个下载），旧 `format` 缺省仍是 txt + `value.content`（旧面板/脚本不受影响），下载名剔除路径分隔符。
- 新增：**提案面板补上同一套账本入口**（新增 `src/client/views/ledger-fields.js`；`src/client/views/project-detail.js`、`controllers/{events,proposals}.js`、`state.js`）——「应用」与「应用合并稿」两条路径共用写作台那份「账本变更（可选）」组件（三段折叠、默认收起），随本次应用一起提交；**留空则请求体一个账本字段都不带**，服务端沿用后台抽取。草稿按提案 id 分桶（给第 3 章提案敲的行不会粘到第 5 章），回执报落账条数（`账本 +N 条事实 / +M 条认知`）；证据不符或同章改值冲突时**输入原样保留**，并把服务端原因与账本旧值拼进回执（正文已应用，账本可由用户照提示修正后重试）。陈旧/文件缺失提案不渲染该输入区（它们没有可用的提交入口）。新增 5 条客户端行为用例：apply/merge 的 body 形状、留空不发、失败保留输入、视图分桶与 data-pid 契约。

## v1.15.7 (2026-12-14)

- 修复：**DSH 0.3.0-rc.1 桌面与 Web 面板 REST 全部 403（`FORBIDDEN_BY_HOST`）**（`lib/server-api.js`，1.14.1 起）——插件在路由内二次调用 `connection.admit()` 重建宿主准入判定；0.3.0-rc.1 起路由 handler 的第三参 `peer` 就是宿主 `authorize` 的产物，桌面 `dsh-app` 通道下二次判定所见的请求事实与宿主不一致，于是宿主放行的请求被插件自己拒掉。现在 `peer` 存在即视为宿主已认证、不再二次准入，`peer` 缺失（0.2.x 老宿主）仍走原准入门；自家 Host/Origin 白名单与 fence header 检查仍前置。带回归钉：有 peer 时准入服务不被调用、有 peer 也过不了自家 Host 与 fence 检查。

## v1.15.6 (2026-12-12)

- 修复：**派生面直写守卫把「cd 进目录 + 只读命令」误判为写**（`lib/derive-guard.js`，0.13.x 起）——旧实现只看整条命令的第一个 token，`cd 某书/大纲/细纲 && ls | tail -5` 因首 token 是 `cd`、命令串又含书数据面目录名而被拒。现按命令链（`&&` / `||` / `;` / 换行 / `|`）拆段，**每段**首 token 都必须是只读工具才放行，`cd` 本身不算写（`cd 目录 && rm x` 照拒）。同时引号内的 `|` 不再被当管道切分（`grep -E "第|章" 某书/正文/第1章.md` 是只读检索），`|| true` 这类无副作用兜底也放行；重定向与写工具（`tee` / `cp` / `rm` / `sed -i` / `python` / `node -e` 等）仍在原文层面统一拦截，掩码只影响切段不放松写拦截。带回归钉：cd 链式只读放行、cd 后写仍拒、引号内管道、`|| true`。

## v1.15.5 (2026-12-12)

- 维护：**发行面去书稿化补全（第三批）**——`novel_relation` 工具描述里的示例人名改为合成示例；配合 1.15.3/1.15.4 的夹具与注释清洗，随包发行的现行文本不再含私有稿子的书名、人物名与机器路径。

## v1.15.4 (2026-12-12)

- 维护：**发行面文案去书稿化补全**——CHANGELOG 历史条目与 `lib/hook.js` / `lib/content-gate.js` 注释里引用的书稿样例句子改为中性措辞（只保留检测模式，不留原句）；配合 1.15.3 的夹具替换，仓库现行版本与 npm 包内不再含书稿片段。

## v1.15.3 (2026-12-11)

- 新增：**召回质量评测 `npm run recall-eval`（`lib/recall-eval.js` + `scripts/recall-eval.mjs`，纯本地零 token）**——检索调参此前只能靠手感，现按「问题 + 期望引文」出题：题集自检（凭印象写的假引文、归一化后不足 5 字、缺字段，一律在跑分前报出）→ 按 `upto` 分组模拟「写到第 N 章当日」的语料上限 → 检索 → **块全文**判分（不用 120 字 snippet：引文落在块后半段会被误判成未命中）。报告给逐题 pass 率与逐引文命中率双口径、按 category 分桶、跨章复现清单，失败题另报 bestRank 与「期望章是否被召回」——用来区分召回缺口与排序缺口。`--json` 落盘报告便于改参前后对比；缺省纯报告模式（跑通即 0），`--fail-under` 才做 CI 门禁。判分逐块进行：引文跨两个块的边界不算命中（旧实现把召回块拼接后 `includes`，会把来自不同章的两半拼成假命中）。仓库内只带 6 章合成样本与 13 题冒烟题集；真实书稿的题集用 `--suite` / `--corpus-dir` 指向仓库外——评测不需要也不应该把稿件搬进公开仓库。
- 维护：测试夹具与代码注释里的书稿片段、人物名全部替换为合成素材——测试样例不得取自作者私有稿子（仓库公开可见），历史入库的残留一并清掉。

## v1.15.2 (2026-12-08)

- 修复：**旁路引擎消息用了会话格式 v3 的 `source` wrapper，进 v4 会话即被拒**（`lib/engine-core.js`，发布线长期存在）——`buildUserMessage()` 还在产出 `{ kind: 'plugin', plugin: 'dsh-novel-forge' }`。DSH 会话格式 v4 起 `source.kind` 必须是「产出方自有 kind」，该形状会被宿主持久化层硬拒（`format v4 message requires a producer-owned source kind`，`dsh-session-format-v3-to-v4` 的 `source()` 与 `assertV4RowAdmission`）。现改为 `{ kind: `plugin:<插件名>` }`，与宿主 v3→v4 迁移函数 `producerKind()` 的口径一致（`plugin` 字段随迁移丢弃）。当前只在开启「会话归属」（`engine.attachSession` 带 sessionId 写会话日志）时会触发，属潜伏缺陷，但宿主一收紧 `messages` 准入就是硬失败，故先改。新增 `test/engine-source-v4.test.mjs`：直接拿宿主真实准入函数验产物，并用退役形状做反向对照（宿主包缺失时用例自动 skip）。

## v1.15.1 (2026-12-08)

- 修复：**护栏派生把阶梯台账写脏的根因**（`lib/guardrail-seed.js` / `lib/tools/guardrail.js`，v1.12.0 起）——① 卷头章号区间括注剥不干净：正则不认「第」字，只剥掉「1–80章）」，残留「某卷（第」再与相邻节点 join 成碎句，现整段剥除（含未闭合的半开括号）；② 同批派生多条新线时 id 全部撞车：`map` 里 `nextSuffixedId` 读的是原数组，新行此刻尚未回填 id，于是每条都算出同一个序号，改顺序逐条写回、前一条的 id 对后一条可见；③ 非数值弧线误抽卷内设定 bullet：命中关键词但没有「从X到Y」结构的行此前走 `slice(0,40)` 兜底，派生出带 `-`/`＝` 前缀的截断垃圾线，现无结构即跳过。三条均带回归钉（卷头括注 / 设定行不误抽 / 阶梯 id 唯一）。存量已写脏的台账不会自愈（派生只补缺不覆盖）：删掉垃圾线后再跑一次 `novel_project guardrail_seed`。

- 修复：**MCP Registry 发布工作流与 npm 发布竞态**（`.github/workflows/registry-publish.yml`）——tag 推送先于 `npm publish`，registry 校验包时版本尚未在 npm 可见即 404 失败。发布前先有界轮询 npm 版本（≤10 分钟），发布侧再退避重试 5 次。

## v1.15.0 (2026-12-07)

- 新增：**可控旋钮家底表 `lib/knobs.js`（纯函数，单一事实源）**——可控项此前「没人知道存在、知道也不知道何时该改」，现把 host/书两层旋钮的「作用域 + 人话名 + 何时该动 + 在哪改」收成 `KNOB_CATALOG`，`readKnobs()` 统一算「当前值 / 是否缺省 / 有没有值」，三处消费同一份不再抄第二份：`GET /panel-config` 下发 `hostKnobs` + `platformOptions`（设置页渲染宿主级可调项）、`novel_project status` 回执带 `knobs`（查设置的第一站；preferences 从台账读条数、读不出标 unknown 不当 0）、字数类机审文案挂 `CHAR_PIN`（卡线/超限时指路到字数区间旋钮）。host 缺省值表 `HOST_DEFAULTS` 与 `lib/index.js` 的 zod 默认由测试逐项对钉（`requireHuman*` 两键不在 schema，按豁免名单核「schema 侧 undefined + 家底表 false」）。

- 改进：**设置页数据驱动重做**——宿主旋钮改读 `/panel-config` 下发的家底表读数，按 group 分节（人工闸门 / 检测口径 / 可选引擎，未知组归「其他」防新增旋钮静默消失）、单列三行（名称+值 / 何时该动 / 在哪改）；全局页不再摆书级设置——每章字数 / 投放平台 / 本书偏好属于单本书，改给一句去向指引，当前值在书详情页与 `status` 回执里看；设置页与自动打开闸共用同一份 `/panel-config` 请求（`fetchPanelConfig` 单飞：成功缓存、失败清缓存由各自降级，互不拖挂），预览页同源取数。

- 文档：README 通病全表中英同步为各 22 条（补对白机械度 / 书级写法规则进提交链 / 无效重写 / 硬债结算等条目，声明行数与实数一致）；配置表补 `requireHumanApprove` / `requireHumanProject` 两行；边界说明补「写法规则 / 对白机械度是确定性词面匹配，不是语义判读」。

- 新增：**一句话立意放大链（雪花法第 1-2 层）**——`lib/logline-align.js`（纯函数，advisory 不进门禁）从 logline / 五句摘要抽字面锚点，两种输入形态都认：「主角：…/目标：…」键值行与散文动词族，两路取并集（此前键值行过散文解析恒抽空，规范摘要整层空转）。对照**已批准细纲**报零字面落点，三处消费同一实现（logline+synopsis 并集锚点）：`novel_outline approve` 的 note 单章提示、`novel_project logline_update / synopsis_update` 改立意后回执点名零落点的章（未 approve 的细纲不扫）、`check --fullscan` 回执带 `loglineAlignment` 全书覆盖读数（status 不带——全书逐章读细纲是重操作，只挂 check）。synopsis 随 `init` 落盘（参数描述此前承诺支持但落盘时被静默丢弃，现补传）；写前简报新增「全书方向」段（logline + synopsis，双空整段省略，旧书零回归，推在预算裁剪之外）；更新回执文案对两条通道统一为中性「立意已更新」。

- 新增：**场景三要素与角色弧（雪花法第 3-4 层）**——`novel_scene save` 支持 `goal / conflict / outcome`（进简报「场景契约」段当本场骨架；缺项 warn 提示不拒稿，渲染过隐藏人物擦除；纳入契约指纹——改三要素才算「真改了」可解熔断）；`novel_character save` 新增 `arc` 参数，一句话「目标→变化→结局」自动登记 arcs 台账（dimension=角色弧；基线章号取本书当前已写最大章——存量书登记一条弧就触发假停滞债的口子堵掉）；`novel_write_chapter` 场景元注「拍:」与「beat:」双写法同认。能力边界：这两层是**登记+注入级**（进简报/台账，缺项有 warn），尚无「正文是否落实三要素 / 弧是否兑现」的判定——语义判定误报高，留给 advisory 与人。

- 新增：**熔断定向回退建议（`lib/rollback-advice.js`，纯函数）**——修复轮烧完仍被拒时，把拒因码分类落到「改哪份文档、哪一段、按什么顺序」，按大纲卷段列出受影响章节（同卷已写章 + 后续章衔接依赖），随批量起草的失败回执给出。只出建议：不改任何东西、不自动放行；未知拒因落通用建议，不静默消失。

- 修复：**雪花法放大链评审圆桌（2026-12-07）收敛项**——① `novel_outline approve` 的单章 logline advisory 此前只解析 logline 不吃 synopsis（与 check/update 两条消费路的并集口径不一致）：「logline 短、摘要规范」的书在批准关口整层静默空转，现 `loglineOutlineCheck` 接受 `synopsis` 走 `loglineAnchors` 并集，synopsis 为空时行为逐字不变；② 锚点停用词表扩充高频功能词 gram（「时候/之间/却被/然而」等）——噪声锚点在「命中任一即在轨」的 OR 判据下系统性压低 drift 检出率，报告恒「在轨」；③ `logline_update` 回执在本书已写 synopsis 时点名「摘要还是旧立意的放大，请同步改写」，防简报里新旧立意并存；④ `rollbackAdvice` 的 hidden 泄底路由提到泛化 audit 兜底之前（防御未来聚合拒因码被吞，当前内容门禁 code 不含 audit 字样，非在修 bug）；⑤ `loglineOutlineCheck` 不可适用路径补 `ok:false`（形状统一，消费方守卫不依赖它）。

- 新增：**宿主旋钮面板直改（`POST /host-config`）**——`lib/host-config.js` 按行定位 profile patch 里本插件条目、只替换它的 config 块，`!!js` 表达式 / 数组 / 嵌套块 / 注释逐字保留（不做整文件 YAML 往返，防洗掉用户手写资产）；条目被裹进 `- insert:` 等嵌套形态时拒写点名（fail-loud），不赌宿主序列化形状；tmp + rename 原子写、写前备份保留 5 份；旋钮白名单 + 类型校验在纯函数层，IO 注入。`/panel-config` 下发 `hostConfigWritable`（宿主 profileContext 缺席 → false，设置页隐藏保存按钮，不显示点了才报错的旋钮）。写回目标是宿主 profile patch（工作区之外的基础设施，AGENTS.md 不变量 1 登记的 node:fs 例外）。

- 修复：**面板 REST 接入宿主准入闸（`connection.requestRejection`，0.2.3+ 为 `connection.admit`）**——fence 头写死在面板 JS、不是秘密，本机任意进程带该头即可调用写书稿 / 改宿主配置的端点（插件自有 Host/Origin 白名单只挡跨站）。现每个请求在自家检查之后交由宿主判定浏览器会话：缺会话 → 401 `UNAUTHORIZED`；宿主不认 Host → 403 `FORBIDDEN_BY_HOST`；宿主未提供 `connection` 服务（dsh < 0.2.2）→ 503 `ADMISSION_UNAVAILABLE`（fail-closed，不裸奔）。自家 Host/Origin/fence 检查保留为纵深防御（错误文案与顺序不变）；经自有域名访问需同时配置 `allowedHosts` 与宿主 `--trusted-host`（README 中英同步）。

## v1.14.0 (2026-12-05)

- 修复：**提案应用回执补传写法规则台账**（`lib/proposals.js` 的 content-gate 调用此前漏传 `writingRules`，forbidden 命中在「应用」回执里静默——现与写章门禁同源；坏台账按空台账降级，不因台账异常丢掉整个 notice）；**init 写法规则种子严格化为「只补空书」**（文件缺失 / 空文件（软删残留）/ 空数组残留才落种，损坏或非数组的既有台账不再被种子覆盖——此前 catch 兜底会把手编现场抹掉）。同步清掉三处过时口径（`writing-rules.js` 头注释与 `RULE_TYPES` 注释、`novel_style` 回执里的「命中只报不拦 / report-only」——⑭维已进提交链拒稿）、摘掉种子里永远匹配不上的字面省略号词形、清洗源码注释里的书名（发行面隐私，同 1.0.0 清洗标准）。

- 新增：**书级写法规则进提交链（内容门禁第⑭维）**——此前写法规则（`novel_style rules_add` 台账）只进写章简报与手动 noai 扫描（report-only），模型写完病句照样落盘。现接进 content-gate（与 ⑫⑬ 同档同接线形状，判定单一实现在 `lib/writing-rules.js` 新增的 `writingRulesGateHits`，门禁只消费不抄判据）：**forbidden 词面命中 ≥1 → blocking 拒稿**（确定性词面错误——近义词误用/金句腔病句——错了就是错，拒绝理由带规则名+修正方向，模型据此改写；force 可放行→审计+`write-rule-forced` hard 债）；**risk 成片 ≥2 → warning**（风格信号不判死刑，近 3 章 ≥2 章落 `write-rule-risk` minor 批次债，同 ⑫/⑬ 窗口纪律）；**encourage 不进门禁**（不罚缺失，只走简报推荐位）。台账空/未传整维静默，旧书零回归；`write-rule-risk`/`write-rule-forced` 登记进 DEBT_CODES 单一真相。
- 新增：**写法规则全局默认（init 种子 + 随包 persona 双落点）**——落实「同类语病之后所有书都别犯」：`lib/writing-rules.js` 新增 `defaultWritingRulesSeed()`（纯函数单一实现，6 条：同义反复/格言宣告 forbidden + 近义词错配/AI 腔套话/说教腔 risk + 对白毛边 encourage），`novel_project init` 对**空书**自动落这份台账（有台账的书绝不覆盖，回执 `seededRules:true`）——新书 ⑭ 维即生效，不用逐书手工登记；词表宁精勿广（forbidden 只钉 100% 病句原串——常用成语与有合法语境的词面一律降 risk 或不入种子防全局误伤；「不在此列」由 persona 会话禁例与 ⑬ 维对白格言信号承接，种子不拦），种子可 `rules_remove` 删改。随包 preset persona 写作自查清单同步加两条（对白落地禁格言腔、低级语病禁同义反复/近义词混用/播音腔）——preset 部署是插件版本感知的，随本版本自动刷到 `~/.dsh/.agent-presets/`，**老书也覆盖**（persona 是会话级纪律，种子是书级台账，两个落点互补）。
- 新增：**对白机械度检测（内容门禁第⑬维，与记账体⑫同档）**——`lib/dialogue-texture.js`（纯函数，零 token）：量「对白像交接任务/说明书」的代理指标——对白量 ≥40 字才生效（对白少的章静默；**不看对白占比**——真书校准：某书第 1 章对白 572 字、占比 24%，占比守卫会把这本书整个静默），对白内**语气词密度 <8‰**（零摩擦）且**格言/规矩话 ≥1‰**（强行升华）三条件同立才判「对白机械」。单章只出 ⑬ 维 warning（report-only 不拦，处方跟着量：加口语毛边 / 把规则播报换具体质疑）；近 3 章 ≥2 章对白机械落 `dialogue-stiff` minor 批次债（同 ⑫ 记账体窗口纪律，DEBT_CODES 登记在册）。词表启发式宁漏勿误报——用改前 AI 版 / 改后人版对白两段实样校准阈值（AI 版必命中、人版必不中，`test/dialogue-texture.test.mjs` 锁死），并真章级复核：改前章节 stiff=true、定稿章节 stiff=false。补的是「对白机械抓不住」的盲区：八维 noai 管词库/节奏，⑫ 记账体管「没人说话」，⑬ 管「说话像交接任务」（说明书式拒绝 / 无波澜陈述 / 对白里念规则升华）。

## v1.13.1 (2026-12-04)

- 新增：**细纲批准闸门（闸门收紧 B）**——「细纲须人批准」从提示词自觉落成工具层事实。`lib/outline-approve.js` 把 approve 的单一实现（指纹/熔断清零/对齐/一致性预检/审计）抽成中立 io 编排模块，三条通道共用一份：模型工具面（`via:'tool'`）、REST 人通道（`POST /projects/:id/chapters/:no/approve`，`via:'panel'`）、面板「批准细纲」按钮。新增配置 `requireHumanApprove`（默认关）：打开后模型面 `novel_outline approve` 与 `novel_import backfill approve` 直接拒绝——细纲批准只剩人工通道；默认档不动现有行为（不砍写章主流程的推进钥匙，自动连载/批量起草不受影响）。`novel.json.approvals.outlineVia` 由此真能区分「人批(panel) / 自批(tool)」，看板「自批占比」数据源落地（此前只能靠审计行手数）。顺手修一处既有：warn 档对齐行缺失的提示此前算了没用上（用户看不见），现并入 approve 回执。
- 新增：**项目面松动闸门一族收口（闸门收紧 C）**——`lib/project-gates.js` 把四类模型可自设的松动入口抽成中立共享实现（模型面/REST 单一实现，actor 留痕），与 B（细纲 approve）同一病根：被约束者自己松闸门。总开关配置 `requireHumanProject`（默认关，不砍主流程）：① `novel_project set_stage`（阶段重置/纠正口）、② `novel_project phase` 的 force 半（绕过九阶段入场条件）、③ `novel_project promise_template` 的覆盖半（force 覆盖已有承诺书——承诺书是题材条款/xray 词表判据源）、④ `novel_ledger foreshadow_payoff` 的 force 半（豁免回收证据校验；章号闸不受开关影响）。开关开时模型面四项拒绝、四个 REST 人通道（`/stage`、`/phase`、`/promise/template`、`/foreshadows/:id/payoff`，`actor:'user'`）恒可用——不留「锁死无出口」；开关关时模型面照旧。
- 新增：**写章 force 收口到用户通道（闸门收紧 A）**——`novel_write_chapter` 的模型工具面不再暴露 `force` 参数：放行硬门禁（细纲未批准 / 内容门禁 / 细纲禁项 / 反向刹车）是用户主权动作（面板「仍要保存」REST `body.force`、批量起草，`committedBy:'user'`），不是模型可自填的开关。`commitChapter` 的 `force` 形参保留（REST/批量通道走它），模型路径恒 `force:false`；`defineTool` 未知字段守卫使模型误传 `force` 硬拒（无效参数），不再是静默忽略。熔断本就不认 force（不受影响）。


## v1.13.0 (2026-12-03)

- 新增：**门禁管线声明层**（`lib/gate-pipeline.js`）——写章链 13 项判据（机审/账本证据/账本冲突/内容门禁/细纲禁项/反向刹车/节奏冷却/简报陈旧/跨章体检/语言基因与文风/必写场景/漏账嫌疑/弧线与批次债）声明成有序数组，依赖序与档位单调（blocking < warn < debt）在模块加载时断言——编排顺序从注释约定变成机器校验；判据 run 按 code 注入、缺项装配响亮失败；`GATE_CODES` 是审计 kind 与驳回 code 的单一事实源。行为逐字等价（纯重排）。
- 新增：**账本写入 mutator 化**——人物卡 cast、场景契约、驳回记录合入（`saveBookMerged`）改在账本最新表上重算（与账本工具重放同型的并发安全收口）；`shingles`/`jaccard` 收敛为 audit.js 单一实现。
- 修复：写章链语言基因体检的审计行 warnings 统计与回执判据不一致（缺卡 1 张时审计行漏计）。
- 修复：派生面直写守卫的 bash 只读判据漏 `find -delete`/`xargs`/`truncate`/`shred`/`unlink` 删除形态（可绕过守卫删台账文件）。

## v1.12.0 (2026-12-03)

- 新增：**大纲修订历史**——`novel_outline save_book` 覆盖已有大纲时旧全文自动快照进修订台账（与承诺书修订历史同一机制，restore 走追加语义、历史只增长）；新增 `outline_revisions`（紧凑视图：版本号/时间/字数/来源）与 `outline_restore v=<n>`（写回旧全文，回退前先快照当前版，回退本身可再撤销；v 不存在响亮失败并列出可用版本）。锚点改写（v1.11.0 的方向性变更提醒）从此有真回退通道。
- 新增：**护栏自动派生**（`lib/guardrail-seed.js` + `lib/tools/guardrail.js`）——开书后首次写章（前 3 章）或 `novel_project guardrail_seed` 时，从大纲卷节点、世界书常驻设定词、人物卡实力行**派生可删改的默认护栏**：进度阶梯「主线/设定·id」线、承诺书「## 可核验条款」段、人物弧线开书基线、大纲「从X到Y」非数值主弧线（`seedNonNumericLadder`，级章号取所属卷末、不猜章号）。全部**只补缺不覆盖**（作者删改即权威），重跑回执列已有线名；词表 100% 来自本书自己的源文件（不套通用题材词表，写商战的书不会被套修仙词）。补的是「规划式护栏默认全关、长书装不上」的缺口——埋点统计里 150 章长书全零护栏的不罕见、漂移恰是长度的函数。
- 新增：**承诺书修订历史**（`lib/promise-revisions.js`）——`novel_project promise` 每次覆写前旧全文快照进 `.novel/promise-revisions.json`（机器状态，live 文件仍是单一真相）；`promise_revisions` 看历史、`promise_restore v=<n>` 回退（回退本身再落一行，可再撤销，永远能回到任何版）。补的是「章节有 v1…vN 版本链、承诺书单文件原地覆写、改错不可逆」的缺口。
- 新增：**承诺条款上限**（`lib/promise-terms.js` maxHits）——可核验条款行式扩到「要素|词|min|max」：`maxHits` 表达「禁 X / 别写成 Y / 某词别太多」型承诺（温水漂移恰恰是「某东西太多」，minHits 表达不了）；`minHits=0` 合法（上限型条款）；内容门禁第⑩维新增 `promise-term-over` warning + 批次债（近 3 章 ≥2 章超限落 minor），简报段显示「⚠ 超限/上限 N」。旧两段式行零回归（maxHits=null）。
- 新增：**横向体检 xray**（`lib/xray.js`）——全书切 20 章一段量题材词密度，与**前段基线**比、偏离 ≥2× 双向点名（向上漂移须后段多数命中才报，防「后段才开打」的合法书被冤枉）；最近 10 章段密度跌破前段基线 50% 落 `xray-density-collapsed` minor 债（写章链批界）；写前简报带「横向体检」段（无词表整段省略）。词表单一真相：默认取承诺书可核验条款关键词并集（可用 `xrayKeywords` 覆盖）——量的是「偏离本书自己题材基线」，不是「某题材词变多」。`novel_project check --fullscan` 的 `fullscan.xray`。
- 新增：**招牌动作密度曲线**（`lib/xray.js` signatureActionCurve + `lib/promise-terms.js`「## 招牌动作」段）——承诺书声明「动作名|词表|密度下限‰」，20 章段量密度，衰减到基线 1/20 以下点名「招牌动作停了」（`check --fullscan` 的 `fullscan.signatureAction` + 驾驶舱 `driftReadout`）；10 章批界衰减落 `signature-action-declining` major 债（债面只认最近一段，同一信号不重复落）、低于作者声明下限落 minor；驾驶舱 `driftReadout` 同词表透传（`xrayKeywords` 可覆盖，读数进 dashboard）。补的是「核心动作密度衰减曲线没人测」（词没换、心死了，通用题材词表抓不到）的盲区。
- 新增：**金手指形态诊断**（`lib/goldfinger.js`）——承诺书/大纲里「升级触发词 × 可计数/可举证机制词」**共现**（且阶梯无非数值线）即红灯：「变强全靠再核一次/再举一次证 → 正文自动收敛成记账」的开书问诊（规则怪谈/账目流不驱动变强，不误伤）。挂 `novel_project promise` 写入点（承诺书刚写完=诊断源刚齐）与 `guardrail_seed` 回执，只报信号不拦写作（改金手指是创作主权），红灯带处方。
- 新增：**无效重写守卫**（`lib/rewrite-guard.js` + `lib/proposals.js`）——提案 apply 时两条独立判据：①事后句差（新稿 vs 被替换旧稿实质句零增零删 → `rewriteGuard` 警示 + `propose/ineffective-rewrite` 审计）；②**事前 basis 指纹**（正文要变、但细纲/场景契约/世界书自落盘后没动 → 回执顶层 `basisUnchanged` + `propose/basis-unchanged` 审计，面板 apply 完成提示同步亮灯）。补的是「重写不改输入=同条件分布重采样、期望值不变」的可见化——全量重写的「换版本号但没换稿」从此当场显形，不再攒到 150 章才发现。两条都 report-only 不拦（重写是用户主权）。
- 新增：**面板全局提案横幅**——`GET /projects` 列表每书带 `pendingProposals`，列表顶部「您有 N 个提案待批准（M 本书）」横幅 + 书卡「待批提案 N」徽标 + 「去处理」一键跳进该书提案 tab（`goto-proposals`，走既有 `data-action`/`data-id` 纪律）。补的是「提案要点进某本的面板才看得见待批」的入口缺口。
- 新增：**质量趋势两条新旗标**（`lib/quality-trend.js` + `novel_quality` 趋势面）——① `chars-below-target-recent`：近 5 章**每章**都没写足目标字数的 80%（字数达成率由 `quality-tool` 用与写章链同口径的 `chapterCharTarget` 现算，不读 `gate.targetRatio` 的历史留痕——旧版 propose 漏传 target 曾把达成率按默认 3000 算错落盘）；② `dialogue-falling`：对话占比区间内持续下滑（相对降 ≥20% 才判，按百分比量纲算——0–1 原值会被 mean 的 1 位小数压平）。数据面：`write_chapter/saved` 审计行新增 `dialogueRatio` 字段（与 `noaiScore` 同行同一次解析），`savedNoaiSeries` 解析出 `chars`/`dialogueRatio` 两键（历史行缺字段则键省略，纪律同 `gateCoverage` 拒 null）；`quality-trend` series 相应新增三个可选键（`chars`/`targetRatio`/`dialogueRatio`），`novel_quality` schema 逐字段同步。两条都是单章判据看不见的病（平台审查 15–45% 仍过、单章贴线是常态），只亮灯不阻断。
- 新增：**人设一致性复核**（`lib/consistency-review.js` + 写章链 ⑤.9，配置 `consistencyReview.enabled` 默认**关**）——写章判定段对「人物设定卡 vs 本章行为」调一次模型找矛盾，补 `voice.js` 词表级判据的语义盲区：行为规则（「不与人争辩第二句」）是语义约束，`includes` 永远命中不了。命中进 warning 点名「人物|矛盾|证据原句」+ `character-inconsistency` major 债（改正文或修卡后 settle 结清）+ `write_chapter/consistency_review` 审计行；**永不进 problems**（engine 判定只进 warning/债，机审阻断必须确定性），engine 不可用/调用失败/输出解析不出一律静默跳过，没有可判定的卡不调（没依据不猜）。新 `consistency` 引擎通道（2048 tok / 120s），`CHANNEL_NAMES/DEFAULTS/LABELS` 与 config schema `engine.channels` 同步（顺带补上 `ledger` 注册时漏进 schema 的键），提示词只报三类矛盾（违反行为规则/说了绝不说的词/有依据的性格反转）、证据必须逐字摘自正文、最多 5 行——「没写=允许」（设定卡是白名单，卡外行为不判，否则等于要求模型替作者补人设）。
- 修复：`novel_project clone` 的 session 参数漏校验——claim/create 在 v1.10.1 补了 `validSessionId` 形状校验，clone 写路径一直没守卫（超长/异形 session 可经克隆落进新归属集）；补齐同款 400 判据。
- 修复：监控轮 `sceneMatched` 细纲描述全为短词时的兜底判据在单 token 输入下退化成「正文任意处出现该词」——通用词随处命中即静默吞掉「漏场景」警告；单 token 不再启用兜底（两条短词须同时在正文互证）。

## v1.11.1 (2026-11-27)

- 新增：**记账体检测 + 人感处方**——`lib/ledger-flavor.js`（纯函数）：量一章的账感/人感三指标（对话占比、结算话术密度、活人反应密度），三条件同时成立才判「记账体」（面板词多是题材属性不是病，病=词多+没人说话+数值没人接）；判定同时给出**处方**（缺哪层人感开哪张改写指令：把面板念账改对话 / 数值落点后接活人反应 / 结算连弹合并）。`novel_write_chapter` 内容门禁新增第⑫维 warning（report-only 不拦）；近 3 章 ≥2 章记账体落 `ledger-flavor` minor 债。补的是「正文像食杂店流水账、数值砸下来没活人接」这一视角，且能反向点出可核验条款里逼模型每章念账的必达词。

## v1.11.0 (2026-11-26)

- 修复：**世界书面板把缺省启用的条目误显示为已停用**（`src/client/views/lorebook.js`）——条目的启用值缺省为真（`enabled` 缺席），视图却按真值过滤，缺省启用的条目被渲染成已停用态；改按 `enabled !== false` 判定，与工具层缺省语义一致。

- 新增：**细纲对齐行强制**——`lib/outline-align.js`（纯函数）+ `novel_outline` 的 save_chapter / approve 关口。细纲须含「对齐：卷X · …」行并命中本章所在卷（卷序词或卷标题词任一），缺行/写错卷在 strict（新建书默认）档直接驳回、warn（存量书缺省）档留痕不拒。识别器认**行式**（对齐/对齐说明/对齐大纲/本卷对齐/对齐声明 等常见写法族，列表符/序号/加粗前缀、关键词后括注、长行均同认）与**段标题式**（`## 本章定位 / ## 全书大纲对齐 / ## 卷段对齐`，取节内正文作对齐文本）两形态；全书大纲无可解析卷结构时静默跳过（无基准可比，旧书零回归）。
- 新增：**题材承诺可机判条款**——`lib/promise-terms.js`（纯函数）。承诺书支持「## 可核验条款」结构化段落（行式「要素\|关键词\|每章最低命中」），`novel_write_chapter` 内容门禁新增第⑩维：本章词频脱靶出 `promise-term-below` warning（报信号不判死刑，裁决留给人）；近 3 章 ≥2 章脱靶落 minor 债。写前简报补「承诺条款状态」段，会话接力方无需自己记得看。
- 新增：**批次漂移检测**——`promiseDriftSeries`（纯函数）按 10 章批拉条款覆盖率时间线，「起步强、收尾塌」在 10 章批界落 `promise-drift` major 债；`novel_project check fullscan` 出 `promiseDrift` 读数（只读不落债）。漂移/脱靶信号并进质量趋势旗标（`promise-drift-recent` / `promise-term-below-recent`，复用既有 riskFlags 通道，会话接力盲区补丁）。
- 新增：**词汇禁区**——`lib/world-rules.js` 台账新增「域\|禁止\|词1,词2」行式（`kind:forbiddenWords`），`forbiddenWordsScan`（纯函数）逐字计数异域词，`novel_worldbook rules_check` 双扫（史实域 + 词汇禁区），`novel_write_chapter` 内容门禁新增第⑪维 warning（与史实域扫描对称的另一半，补「玄幻向防异域词汇」约束面）。
- 辅助：**伏笔 plan 交叉核对**——`novel_ledger foreshadow_setup` 的 plan 若早于全书大纲把该伏笔排在的卷段，出 `planWarn`（report-only 不拦：伏笔回收是硬门禁，plan 前置会每章把叙事往回收线拽）。
- 重构：**逐字计数器收口为单一实现**——`lib/noai.js` 导出 `countAll`（非重叠精确子串计数），`promise-terms` / `world-rules` / `style` 各处的同语义计数并入共享口径，不再各自抄第二份。
- 新增：**锚点改写留痕（只留痕不拦截）**——`lib/anchor-diff.js`（纯函数）：`novel_outline save_book` 与 `novel_project promise` 覆盖**已有**锚点时，先对旧/新两版做结构 diff（卷段 kept/removed/added、故事词群 lost/gained、字数变化率、方向性自申报词引入），命中强信号时回执带 `anchorDiff` 点名、audit 行带 `anchorMajor`/`anchorNote`（不止记字数，还记改了什么）——「门禁参照物被谁在何时换掉」从此可追溯；首写与正常小改全静默，方向性改写本身不拦（拦=替作者裁决）。

## v1.10.1 (2026-11-24)

- 修复：**claim / create 端点的 `body.session` 未过形状校验**（`lib/server-routes/projects.js`）——同层全部端点（session/chapters/insights）都有 `validSessionId` 收口，唯独这两处写路径直接把请求体里的 session 写进归属集文件与 audit 行（`store.addBookSession` 收口也只查非空），4MB 请求体上界下一条超长字符串会原样持久化进每本未归属书。两处入口补同款 400 收口（claim 全拦；create 空串放行保持不带会话的调试路径，非空全拦）；归属收口 `addBookSession` 判据不变（供工具链共用）。
- 修复：**polish / proofread 的章节号入口守卫**（`lib/server-routes/chapters.js` `runChapterRevision`）——此前章节号合法性依赖「先查章节记录（查不到先 400 `NO_CHAPTER`）、后拼路径」的执行顺序兜底，五处同款端点里唯独这一路没做入口校验。入口补同款 `BAD_CHAPTER` 400（NaN/小数/0/负数在形状层拦下，不再依赖执行顺序），合法章号照常穿过（守卫不误杀，错误码区分守卫自身与兜底）。

## v1.10.0 (2026-11-23)

- 完善：**面板视觉系统重做**（新增 `src/client/icons.js`，接线 8 个视图）——功能图标从彩色 emoji 换为 15px 单色线性 SVG（`currentColor` 随文字色、深浅主题自动适配、1.7 描边、`aria-hidden` 装饰性语义、未知名回落不抛错），字形跨系统一致、零外部图标库零网络请求；章节视图三个带测试锁定的行为图标保持原样。选中标签改为底部 2px 品牌金细线标位（`data-nf-seg::after`），替代整块色块强调；标题/副标题字距与行高微调（`styles.js`），`Section` 图标参数从 emoji 字符串改为图标节点。
- 文档：README 截图随新视觉重制（`assets/mockups/png/` 深浅两套 14 张，`shoot-real.cjs` 真实渲染复现），仓库根 `screenshots.json` 顺序同步。

## v1.9.3 (2026-11-23)

- 完善：**面板详情页重排为六个标签**（`src/client/views/project-detail.js` + `state.js`）——原「基本信息 | 章节听书」两标签把 9 个功能卡全堆在首屏，写章编辑排第 8 位，用户要滚过驾驶舱/体检/诊断才够得到正文。新布局按「资料 → 写作 → 体检 → 提案 → 批量 → 章节」分栏，每栏 1–4 张卡：**资料**（档案/大纲/角色卡/设定/账本时间线/伏笔——写作时查阅的物料，默认首屏）与**体检**（驾驶舱/全书体检/三章诊断——核对结果）分开，名实各归其位；**写作**紧邻资料直接可达；批量起草独占标签直接平铺，省掉「展开」一步。
- 文档：**README 截图按新面板重制**（`assets/mockups/png/` 深色套 7 张，`shoot-real.cjs` 真实渲染复现；浅色套同步更新），新增仓库根 `screenshots.json` 截图自声明（7 张按展示顺序，插件市场日构建按此收录条目页截图）。

## v1.9.2 (2026-11-22)

- 新增：**面板只读露出补齐**（`lib/dashboard.js` + REST `elements` / `dashboard` 端点 + 面板总览/驾驶舱视图，纯只读零 token）——此前工具链已支持的多本台账在右侧栏面板里看不见（登记了却无处核对）。① 总览「时间线 · 账本」补齐**关系/弧线/叙事契约/认知/进度阶梯**五本（`elements` 端点与 facts/伏笔 同姿势读出、缺失读坏按空，各账本有数据才给区块不掺噪声，阶梯逐级标「✓ 达标/未达标」）；② 驾驶舱加**进度阶梯读数**（`ladders` 段：按已写最大章时点用 `ladderStatusAt` 现算逾期/停滞线数与点名，进「下一步动作」当 warn 档 report-only——不改变 readiness，拦的语义仍归门禁；`dashboard` 端点读 `账本/阶梯.json` 喂纯函数）。面板仍是只读供给面，写操作仍走会话工具链（保持「会话登记 + 面板查看」的分工，不在 REST 复制一套带版本守卫的写面）。
- 新增：**进度阶梯台账**（`lib/ladders.js` + `novel_ledger` 新增 `ladder_add` / `ladder_reach` / `ladder_check` / `ladder_remove` / `ladder_list` 五动作，落 `账本/阶梯.json`）——既有两面都查不出的结构性缺口：`arcs` 是反应式账本（写了才登记，没规划过的线查不出「该走没走」），`milestone` 查的是概念词欠账，唯独没有**规划式**的书级进度线。台账行式 `线名|级别|第N章前应到|验证法`（章号格兼容「第N章前应到」「第 N 章」与裸数字三种写法；力量/爽点/支线各排 4–10 级，改计划整线覆盖、幸存同章号级保留实绩），`ladder_reach` 登记实绩（必须落在已写章节上，未写章拒收不留绕过路径）；判定**以计划线为钟**：逾期（计划窗口已过而未登记）与停滞（前一级已达标、下一级也逾期）各归其位——「刚达标、下一格还在计划窗口内」不误报，「从未登记实绩」不算停滞（拿没有证据当有反证是误报源，逾期判据独立报）。两面消费：写前简报追加「进度阶梯（该走没走）」段（不吃 pack 预算、封顶 8 线，空台账整段省略——旧书零回归）；`ladder_check` 核第 n 章时点各线状态（report-only，拦的语义仍归门禁）。

## v1.9.1 (2026-11-21)

- 新增：**情感节拍卡**（`lib/emotion-beat.js` + `novel_ledger` 新增 `beat_set` / `beat_list` 两动作，落 `设定/情感节拍.json`）——细纲定「写什么」、pacing 验「节奏快慢」，写前规划「这一章读者该感受什么、谁该发生什么变化」没有一等落点。一章一张卡（同章覆盖、不并影子卡）：整体弧线 + 若干拍「场景目标|情感基调|读者感受|角色变化」（行式四段可省、坏行进 errors），`beat_set` 是写前规划位（章不必已写）；写前简报追加「本章情感弧线」段（不吃 pack 预算、自封顶 8 拍×30 字/格，无卡整段省略——旧书零回归）。
- 新增：**世界规则台账**（`lib/world-rules.js` + `novel_worldbook` 新增 `rules` / `rules_add` / `rules_remove` / `rules_check` 四动作，落 `设定/世界规则.json`）——架空/历史书里最阴的一致性走样：「这条设定算史实还是架空、冲突时哪边算数」没有落点，正文跑偏门禁查不出来（门禁管死人复活/泄底/欠账，不管设定域口径）。行式 `域|子类|史实锚点|架空改造|冲突优先级`（优先级 史实优先/架空优先/均衡，缺省均衡），按「域·子类」upsert、remove 给「域」删整域给「域·子类」删单行。两面消费：写前简报追加「世界设定纪律」段（注入口径，写前预防）；`rules_check` 对某章正文确定性扫描（史实优先域的架空改造成语 4 字滑窗命中 → report-only 点名「核对边界」，均衡/架空优先域写进架空不报——宁漏勿刷屏，拦不拦由作者定）。

## v1.9.0 (2026-11-21)

- 新增：写前简报**相关历史章节推荐**（`lib/related-chapters.js`，纯函数零 token）——按四个台账维度确定性反查「本章牵动哪些历史章、为什么该回头读」：伏笔维（计划本章回收/已超期未回收 → 埋设章）、出场维（本章出场人物最近一次更早登场章，扫场景契约 participants）、状态维（本章出场实体/人物最近一次 facts/arcs 改动章）、关系维（本章同台两人对最近一次关系推进章）。每条带推荐理由（不给裸章号）；跨维去重、最近 3 章不推（还在上下文里）、封顶 5 条、只推历史章；无任何台账时整段省略（旧书零回归）。接进写前简报当追加段「相关历史章节（按需回读）」——300+ 章书里「该回头读哪几章」不再靠模型自己想到去现查（想不起来就写崩设定），数据全读现成台账 + 场景契约，零新落盘。
- 新增：**写作技法参考语料**（`skills/novel/references/` 六篇，随包发行）——章开头（十种强力开头 + 无效开头自查）、章末钩子（十三式 + 伏笔台账配法）、内容扩充（五条防注水红线 + 场景肌理充实）、对话（潜台词/节奏/与 voice 卡配合）、情节结构（三幕骨架 + 弧线停走对台账）、人物塑造（矛盾驱动 + 侧面揭示三法）。检测层（noai 八维/句式判据/audit）报「哪里不对」，语料供「怎么改」——检测仍是代码硬约束，语料不进门禁、不产生自动改写。SKILL.md 加「技法参考」触发映射（出哪类证据面症状翻哪一篇，一次最多一篇），宿主 skill 注册带 `resourceBase`（目录型）让模型能按相对路径真读到语料。
- 新增：批量起草**有界修复回环**（配置 `draftRepair`，默认**关**，保持「被拒章留候选、手动 resume」的既有用户主权行为）——提交被**正文级**门禁拒（机审/内容门禁/细纲禁项）时，把驳回原因喂回 draft 通道整章重写再交门禁，最多 `rounds` 轮（默认 2，上限 3——与同章连续驳回 3 次熔断天然互锁，回环永不无界）；**结构级**拒稿（阶段门禁/细纲缺失/熔断/账本）重写救不了，直落终态。预算耗尽仍拒的章落 `needs-attention` 检查点终态（区别于默认 `failed`）：记录带 repairRounds 与「改细纲/场景契约后 resume」指引，stats 新增 `needsAttention` 计数，批次收尾警示点名。关环时零额外引擎调用、检查点语义零回归。
- 新增：世界书**双键激活门槛**（`novel_worldbook` 新增 `selective` + `secondaryKeywords` 参数，`lib/store.js` `normalizeWorldEntry` 与 `lib/contextpack.js` 激活面同步）——大设定条目常带整串泛词（觉醒/神兵/灵弹…），「任一关键词命中即注入」会让正文冒出任意一个泛词就把整条设定塞进上下文；双键门槛要求主键**与**次级键同时在场才激活，压掉单词误激活的噪声。selective 缺次级键在入口即拒（永不激活的条目没有保留值），import 面认 SillyTavern 的 selective/次级键形态可 round-trip。顺带收口激活面两个既有静默失效：面板停用开关（`enabled:false`）与面板常驻键名（`always_active`）此前不参与注入判定，现同档认——「开关点了没反应」类缺陷。
- 新增：写作样稿**按章号确定性轮转**（`lib/samples.js` `samplePool` 加 `offset` 种子，写章简报与润色分析按章号传入）——此前每章注入恒为池内前 N 段，连写 200 章等于把同两段的腔调焊进全书（风格过拟合）。轮转后每章取不同校准位；只接受整数种子做模运算、**不引入随机源**——同章重跑同组、换章换段，可复现可审计（与门禁/证据链同一档确定性纪律）；池不超窗口时不轮转，旧行为零回归。
- 新增：**未定稿章节细纲一致性预检**（`lib/outline-continuity.js`，接进 `novel_outline approve`）——死亡名册（复用 continuity 的 deathTimeline + 闪回豁免）与关系线时点推演（复用 relations 的 stale 判据）提前反查**未定稿**的细纲：点名已死实体、仍在用过期关系值都在批准关口报 warning（指认死亡章/给改法，同 divergence 重合度警告的口径——关口提醒不拦，拦截语义仍归写章内容门禁）；台账读不到不阻断批准。
- 新增：**书级写法规则台账**（`lib/writing-rules.js` + `novel_style` 新增 `rules` / `rules_add` / `rules_remove` 三动作，落 `设定/写法规则.json`）——八维判据词库是全局静态的，作者没法给「自己的书」定写法规矩（「本书绝不用某写法」「鼓励短句节奏」没有落点）。规则行式 `名称|类型|严重度|检测词|修正方向`，三态（forbidden 命中即报 / risk 成片≥2 才报 / encourage 只计数与注入不罚缺），坏行逐行进回执 errors 不炸整批。两面消费：`novel_noai_scan` 的 book 路径确定性计数（report-only 段 `bookRules`，不进八维分，空台账省略该键）；写前简报追加「写法规则（本书纪律）」注入段。按书隔离、逐字匹配、只报不拦（拦的语义归内容门禁，与文风白名单同一档纪律）。

## v1.8.0 (2026-11-20)

- 新增：许可证由 MIT 变更为 Apache-2.0（仓库根 LICENSE / NOTICE 同步更新；已发布版本的 npm tarball 按 MIT 许可继续有效，新版本起按 Apache-2.0）。
- 新增：去 AI 味**句式腔调判据**（`novel_noai_scan` 输出新增 `phrases` 段，report-only 不进八维分）——微动作补语成片（「了下/了一下/松了半圈」电报体指纹，≥5 处报）、音量反差腔（「声音/语气不大…却…」，≥3 处报）、否定排比（「没有X也没有Y / 不A也不B」，≥3 处报）、预告式收尾（章末「他不知道的是 / 才刚刚开始」，命中即报）。只在叙述行判（对话行豁免）、保守阈值宁漏勿刷屏；写章链回执与 `novel_noai_scan` 同口径可见。
- 新增：**本书文风白名单**（`novel_style` 新增 `whitelist` / `whitelist_add` / `whitelist_remove` 三动作，`lib/style-whitelist.js` 等长掩码）——作者手登记「这是我，别拦」的字面串，去 AI 味扫描前全部维度（八维 + 句式腔调判据）都不再数它们，解决「改到没有 AI 味就改成不是我」的矛盾。逐字匹配、按书隔离（不跨书继承）；只影响 AI 味证据面，不影响字数/重复/内容门禁。
- 新增：**派生面漂移对账**（`novel_project check` 输出新增 `drift` 段，纯本地零 token）——三处对不上就报：① 已写章未进检索索引（`indexMissing`，novel_search 召不回这些章）；② 风格基线落后已写章数（`baselineLag`，对照带在漂移该重建）；③ 各台账脏行（缺章号/非对象，被时间线守卫静默排除的账本行点名 `ledgerIssues`）。只报不修：修走 repair / build / novel_style build。
- 新增：**质量趋势**（`novel_quality view` 输出新增 `trend` 段，零 token 现算）——把逐章 noai 分（审计行 `noaiScore`）、细纲覆盖率（章节索引 `gate.coverage`）、债档（`quality.debts`）拉成时间线，出方向判读（noai 分/覆盖率走高走低）与风险旗标（近 5 章有 hard 债未结 / 近 3 章覆盖率 <80 / noai 走高）；样本 <4 章不判方向（只报现状，统计噪声不硬判）。回答「这本书在变好还是变差」，与 `view` 的「现在欠多少债」互补。
- 新增：**派生面直写守卫**（宿主工具执行管线的前置拒认层，`lib/derive-guard.js` + 宿主 tools 服务 guard 通道）——宿主写工具（`bash` 命令行 / `write` / `edit` 的 `file_path`）写入书数据面（`.novel/`、`账本/` 目录或 `novel.json` / `facts.json` / `伏笔.json`）时直接拒收，文案指回工具链（`novel_search build` / `novel_ledger` / `novel_project check·repair`）；`novel_*` 工具全豁免（工具链内部才带版本守卫/台账一致性/审计）。拒认是**单调**的（只有拒、没有放行结果，其他监听翻不回许可）；disposer 经 `ctx.effect` 登记为清理，插件卸载自动注销不留悬挂守卫；宿主无 guard 通道（MCP/旧宿主）时跳过注册、降级为 `check drift` 的事后显形，不牵连 mount。与派生面漂移对账（事前拦 + 事后验）合成闭环。

## v1.7.5 (2026-11-20)

- 新增：`npm run version:set -- x.y.z` 发版版本号单一入口——一条命令同步 package.json / PLUGIN_VERSION / server.json 四落点，任何锚点缺失响亮失败不写盘；build 闸扩展为校验全部落点一致（此前 server.json 漏改导致 v1.7.4 的 MCP Registry 发布被拒）。
- 新增：批量起草账本自动抽取（强方案，`lib/ledger-extract.js` + `ledger` 引擎通道，默认关）——批量提交的章没有账本通道（正文落盘了、状态变化没进事实账本），每章成功落盘后 fire-and-forget 抽一次：模型把「正文里确实发生的状态变化」抽成 `实体|键|值|正文原句` 行，经**证据双校验**（值⊂原句 且 原句逐字⊂正文，复用 `validateFactEvidence` 同一份算式）落 `status=pending` 事实行（不进内容门禁硬判，`novel_ledger` 可见可改 confirmed）；行数封顶（`ledgerExtract.maxLines`，默认 8）、同书串行排队（不漏章、不并发打限流）、同章同键改值冲突显形不覆盖。落盘后把各章 `batch-no-ledger`（major，盲区债）**自动换成** `ledger-pending`（minor，待复核）；抽取失败/未开则 major 债原样保留——强方案是升级、lite 是降级底，两套叠起来闭环。配置 `ledgerExtract: { enabled: false, maxLines: 8 }`。
- 修复：大纲方向闸判据注释漂移（`lib/gate.js` 注释写 0.12、调用方与回归测试恒为 0.02——git 考古确认 0.12 从未进过代码，0.02 才是 0.19.1 压误报的实值；同线细纲 termHitRate 实测 ~0.04，按 0.12 判会全误报）。注释对齐为 0.02 并注明「改阈值需同步 outline-tool 两处 + test E1」。
- 修复：批量路径账本盲区可见性（默认开、零模型成本）——每章成功落盘记 `batch-no-ledger` major 债 + 批次收尾总警示，`novel_quality view` 可见、`settle` 可结清；走 `commitChapter` 新增的 `extraDebts` 通道（与门禁债同表同一次 `saveBookMerged` 落盘，不新增并发写盘面）。
- 修复：实体名归一缺口检测（`lib/continuity.js` `detectEntityFragments`，挂进 `fullscan` 深扫）——同人被拆成「全名 + 派生称呼（老/小/大/阿+姓、去姓短称，复用 audit.js 单一实现）」两条账本线时，死人名录/未知补齐按名匹配会漏检；判据取精确形态（全名与派生称呼**都**各自成账本实体才报，非 cast 的人名不锚定）。
- 修复：单字隐藏人物名（`content-gate`）——`text.includes(name)` 对「云」会命中「白云/云朵」整章误拦；多字名维持硬拦（泄底判据不变），单字名降级为人工复核 warning。
- 修复：内容门禁「欠账未还禁开新钩」的绕过面显形——本章没开钩子时欠账不阻断（只走 warning）是有意取舍（钩子检测是启发式），补注释钉死业务规则，免被误读成「每章都拦欠账」。
- 修复：发行面文档维度数漂移——`package.json` 描述「六维去AI味」→八维（noai 八维是测试红线）；README/README.en 内容门禁「六维/四维」→按实际判据列举（维度数不稳定，不再写死 N）。

## v1.7.4 (2026-11-18)

- 新增：引擎自诊断端点 `GET /api/novel-forge/engine-diag`——输出模型服务面探测细节（llm/subagents/agents 等的存在性与方法名集合，不含属性值）与引擎实时可用状态，用于定位宿主发行面漂移。
- 修复：desktop profile 下面板旁路引擎恒 503「宿主未提供模型服务」（issue #10）——两处服务解析缺陷：
  - `readService` 单 try 包双路（属性访问 + `ctx.get`）：cordis 在「服务已注册但未列入本 fiber inject」时属性访问**抛错**，旧写法抛错即短路，`ctx.get` 兜底分支永不执行 → llm 服务在 desktop profile 上整体探测成缺失；拆成两个独立 try，direct 抛错后仍走 get。
  - subagents 备用通道特征 `typeof s.start === 'function'` 在 0.2.x 服务面上恒 false（公开面是 `startActivation`）：特征改为 `start || startActivation` 双认；调用面仍要求 `start`，`startActivation`-only 且 llm 缺席时返回点名 0.2.x 服务面的可读错误而非「两个都不可用」的误导文案。

## v1.7.3 (2026-11-17)

- 新增：MCP Registry 元数据（server.json + package.json mcpName）与 tag 触发的自动发布工作流
- 新增：Smithery 与 Open Plugins 目录检测配置（smithery.yaml / .mcp.json）

## v1.7.2 (2026-11-17)

### 新增

- **MCP 落地文档** `docs/INSTALL-MCP.md`：无需 DSH 的宿主外使用指南——npx 直跑 / 全局安装 / 源码路径三种形态，Claude Code / Claude Desktop / Cursor / Codex 逐步接入，`NOVEL_FORGE_ROOT` 说明与能力边界；README 双语 MCP 段精简并指向该页。

### 修复

- **MCP 通道（宿主外 / `npx` 直跑）启动崩溃**：Config 构造壳缺 `array` 支持（v1.6.0 的 `allowedHosts` 引入），宿主 peer 包缺席时模块求值即抛 `z.array is not a function`；补壳并新增「壳支持面 = z 调用全集」静态守卫测试。


## v1.7.1 (2026-11-14)

### 新增

- **叙事契约账本**：新增 `lib/pledges.js` 纯函数账本（`账本/pledges.json`，append-only，与 facts/relations/arcs 同构）。
  · 三类契约：`pledge`（承诺）/ `deadline`（带期限事件）/ `secret`（秘密，到期前不能露馅），`deadlineChapter` 为到期章号（deadline/secret 必填）；
  · `novel_ledger` 新增四个动作：`pledge_setup` / `pledge_replan`（改期，上限 3 次并记 `replans` 计数）/ `pledge_resolve`（终态只收 `kept/broken/revealed`，`expired` 是代码派生态不可手工登记）/ `pledge_list`（全量 + 代码判定的「已到期未结」条数），输出 schema 同步 `pledges` / `pledgeChanged` / `pledgeIssues`；
  · 到期判定用 `max(maxWritten, chapter)`——写第 n 章时到期章正好是 n 的契约当章即点名，不晚一章；
  · 内容门禁第⑨维：到期未兑现 → warning（每次写章点名）；`broken` 契约同时存在到期未还伏笔 → error 阻断；
  · `validateContinuity` 并入契约账本审计，issue 带 `nodeIds` / `chapters` 定位字段；
  · 写章简报带「叙事契约（本章到期与在途）」段（`briefing` 读 `账本/pledges.json`，到期全列、在途取最近 4 条）；
  · REST `/continuity` 与 `novel_project check` 自动带上契约维度。

- **伏笔回收证据硬校验**：`novel_ledger foreshadow_payoff` 要求回收章为已写章节，且正文命中该伏笔关键词（≥3 字关键词，或 ≥2 个不同 2 字关键词），零命中拒绝登记；正文缺失/清空需 `force:true` 豁免（记审计）。判据单一实现：`STOP_CHARS` / `setupKeywords` 下沉 `lib/ledger.js` 导出，content-gate 与回收校验共用；纯函数 `foreshadowPayoffVerified` 落 `lib/ledger.js`。

- **写作样稿库**：新增 `lib/samples.js` 纯函数台账（`账本/样稿.json`，与 facts 同构）——`novel_ledger` 新增 `sample_add` / `sample_allow` / `sample_revoke` / `sample_remove` / `sample_list` / `sample_prompt` 六个动作，输出 schema 同步 `samples` / `samplePrompt` / `samplePoolCount`。候选池唯一入口（`samplePool` 只认 `approved + allowedForModelInput`）；注入分 prose（写新正文）/ revise（修订）两套边界纪律；写章简报与 `novel_polish analyze` 注入封顶 2 段 × 220 字。

- **语义拆书特色词库**：`novel_library semantic` 报告新增「特色词库」区块（`vocabulary`）——模型在技巧 items 之外另输出一组「特色词 + 出处引文」，逐字 grounding（词 1–24 字、必须出现在所选章节原文里、且是引文子串），超限/伪造/重复整批拒绝。报告渲染与输出 schema 同步。

### 修复

- **提案应用绕过一致性闸**：面板/工具的「应用提案」路径（`applyProposal`）此前不跑内容门禁的关系与弧线维度——关系倒挂、弧线停走的提案应用时静默通过。现补齐 `relations`/`arcs`/`pledges` 三维。
- **`foreshadowSetup` 传 `plan=0/负数` 会把已有 plan 静默清空**：改为非正整数直接抛错；`plan` 省略或 `null` 才表示沿用旧值。
- **`clone` 丢账本**：克隆清单只复制 facts/伏笔/术语表等 9 项，`cognition`/`relations`/`arcs`/`pledges`/`样稿` 全被漏掉。改为按 `账本/` 目录实列整体复制（`pathsFor` 新增 `ledgerDir`），新增账本类型不必再改清单。
- **版本号漂移**：`package.json` / `PLUGIN_VERSION` / `package-lock.json` 三处统一对齐到 1.7.1（`package-lock` 此前停在 0.4.1）。

### 测试

- `smoke` 的全工具 × 全 action 矩阵补齐 v1.7.1 的 10 个新动作 + `foreshadow_payoff` + `novel_character.voice_repair`（此前 76 个动作里 12 个在测试文本里从不出现），并新增「`novel_ledger` / `novel_character` 的 action 枚举必须 100% 进矩阵」的断言。
- 新增行为级用例：回收章未写被拒 / 正文缺失要 `force` / 无关正文被拒；契约改期上限、`expired` 不可手工登记、到期提醒不晚一章；`briefing` 与 `polish analyze` 真的带上契约与样稿；`clone` 复制全部账本文件。

## v1.7.0 (2026-11-11)

### 新增

- **正文缺陷四连门禁**：`content-gate` 新增四条 critical 判据——截断（可见 ≥80 字且末字非句末标点）、AI 自述/拒答、强工程词泄漏（细纲/情节点/prompt 等）、章内逐字复读（相邻同段 ≥8 字或同句 ≥12 字 ×3）；判定前统一剥除成对引号内的对白，合法台词不误报，驳回文案带行号与命中词，仍可 `force` 放行。机审 `metaNarrative` 同步并入强/软工程词表。

- **润色数字/专名保护**：`validatePolishEdits` 新增数字 token 多重集不变与人物专名出现次数不变两条 error 级守卫（全角/半角数字格式归一不误判，未提供人物表时保持旧行为）；两条润色链路均接入本书人物表。

- **补丁类型修改提案**：`novel_propose` 支持 `patches: [{ find, replace }]` 与可选 `base_version`。每条 find 必须唯一匹配、补丁区间不得重叠、从后往前应用、find/replace 逐条取大者的修改比例 ≤35%；任一条件不成立整份提案不落盘。提交时先应用成完整文本，预览/三路合并/应用通道完全复用；代码只校验定位与比例，改写语义是否正确已在提案与回执中如实标注为未判定。

- **批量短稿有界续写**：批量起草在单章字数低于下限且非截断时，带「从最后一段接着写、不重复初稿」指令续写一次，合并后仍走完整提交门禁；整份初稿或原段落被复述时拒绝合并并保留恢复候选，总字数越界同样整章按生成失败处理，绝不裁剪；截断稿不续写，会话内写作路径不变。

- **回执与恢复候选保留策略**：宿主提供 `deleteFile` 时**真删**过期数据（删除带读时捕获的版本守卫，撞版本冲突即跳过，绝不删期间被写回的有效数据）；老宿主（`peerDependencies` 为 `*`，删除能力可能缺席）回退为墓碑记录（读路径视为不存在，同键/同 id 可安全重跑），两条路径外部行为一致。真删后恢复候选的 404 靠有界「已清理 id」索引（`.novel/recovery-pruned.json`，上限 200 条、按时间淘汰最旧）区分「已被保留策略清理」与「从未存在」；索引落盘失败则本轮不删，保住该区分。幂等回执与恢复候选均按「最近 N 条」与「30 天内」取**并集**保留（幂等回执 200 条、恢复候选 20 个），只有既超出条数又超龄才清出；已提交的恢复候选无恢复价值，扫描时优先清出；清理按节流触发（每 20 次写或每 60 秒至多一次全量扫描），扫描失败只告警不阻断主流程。

- **带证据的旧稿档案抽取**：新增第 24 个工具 `novel_extract`，复用 `annotate` 从已存章节提出人物卡、别名与世界书候选；每条必须带含候选名或别名的逐字原文证据。模型只能创建提案，锻炉面板支持逐项编辑、勾选和应用，未选项继续保留；已有人物卡只追加补充，世界书与人物档按抽取时基线防止覆盖后续人工修改。

- **可重定位持久批注**：审稿项保存引文、段落哈希、邻近上下文与章节版本，写章、面板保存和提案应用后自动重锚；只接受精确或唯一邻近匹配，无法可靠定位时标为 `stale`，不静默猜段落。面板可解决或重开，记录跨版本保留。

- **本书作者偏好与题材读者承诺**：`novel_project preference` 只记录用户明确确认的偏好，拒收跳门禁、少记账或降低审稿标准等请求，简报按「当前请求 > 本书设定 > 本书偏好 > 通用默认」注入且不参与放行。`promise_template` 零 token 生成题材清单；`promise_review` 复用 `annotate` 复核最近三章，非 `uncertain` 结论必须带原文证据，结果仅供建议，不进门禁、评分或质量债。

- **细纲照搬检测**：写章与面板保存检查正文和同章细纲的长段连续重合，返回真实正文证据并记 minor 质量债，只提示不阻断；必写场景摘要、别名及显式「允许逐字引用」段豁免，重叠命中合并计算，避免重复文本比例超过 100%。

- **带原文证据的语义拆书**：`novel_library` 新增 `semantic`，复用现有 `annotate` 模型路由，按七个固定维度生成技巧分析与可迁移做法；章节范围、维度、JSON 结构、证据长度、章节归属与逐字 grounding 均由代码校验，任一证据不合格即整批拒绝且不保存报告。报告落入书库条目目录，工具回执带模型调用次数与 usage。

- **批量起草逐章留痕**：检查点新增 `records`，持久化每章状态、失败阶段、错误码/原因、路由、调用次数、usage 与耗时；REST 返回最新检查点，面板重开后仍可查看逐章诊断和 tokens，不再只保留一次请求内的成败列表。

- **失败正文恢复与请求幂等**：批量生成失败或门禁驳回的可用正文可保留为恢复候选，面板取回时只进入编辑器，仍须显式保存并过完整门禁；润色、校对和批量起草支持 `invocationNonce`，并发相同请求共享执行，成功回执持久化，网络结果不明时可用同键安全重试。

- **审稿项筛选与作者指导**：面板可勾选本次真正要处理的病灶，未选项不会进入模型提示词；作者指导与原稿、禁项同属不可降载内容。审稿项带稳定 ID 和章节版本，正文变化或选择为空且无指导时由 REST 明确拒绝。

- **原稿 / 提案 / 当前稿逐段三路合并**：提案详情可按共有段落锚点逐段选择，冲突默认保留当前稿；应用时同时核对当前版本与正文哈希，不匹配返回 `409 MERGE_CONFLICT` 且不改变提案状态，避免修订覆盖后续人工改动。

- **前章影响清单**：工具写章、面板保存和提案应用统一记录 `sourceRefs`（依据、账本、伏笔、前章版本与正文哈希）；面板可查看直接影响、传递影响及因缺少来源记录而不可判定的后章，只提示复核，不自动重写或定稿。

- **词库条目级阈值（v3）**：去 AI 味词库每条规则带 `enabled` / `minHits` / `perKilo` / `evidence`——单条规则可单独收紧触发条件（默认口径与旧版逐字等价：命中即计），禁用条目保留在库可见但不参与判定；八维权重与维度数不变。

### 修复

- **幂等回执写入失败不再变成 500**：批量起草/修订成功后回执落盘失败时照常返回结果，响应带 `receiptStored:false` 与可见警示（同键重试可能重新执行，需先核对状态），不再把已完成的执行报成失败；未提供 nonce 不再误报写失败，墓碑化回执视同不存在，同键重跑安全。

- **提案与保留清理竞态收口**：补丁登记时强制复核实际读取基线，防止旧补丁被标成新版本后绕过陈旧守卫；回执与恢复候选的墓碑写入统一使用读时版本，期间产生的新记录不再被覆盖。保留策略计算与进程内扫描状态、日志拆分，纯函数边界恢复。

- **content 提案乐观锁**：`novel_propose` 的 `base_version` 从「仅 patches」扩到 content 与 patches 通用——入口按调用时读到的章版本快拒，登记时对所有提案再做一次 CAS 复核；模型读完正文后隔很久才提交、期间章节已被别处推进时直接拒绝，不再把基于旧稿的整章修订登记成新提案。

- **续写近似复述检查**：短稿续写的复述判据在精确包含之外增加近似重合（规范化后最长公共子序列 ≥12 字且占较长文本 ≥0.8），改标点或个别同义词后的整份复述同样按 `CONTINUATION_REPEAT` 拒绝合并、整章不落盘；正常从末段承接、只重述半句衔接语仍放行，全书通用的逐字复读判据不变。

- **续写与对白边界修复**：续写恢复稿保留初稿并追加分段增量，两次模型调用的 attempts、usage 与总耗时统一汇总；嵌套引号遮罩不再回退游标，合法对白不会重新暴露为工程词泄漏。

- **段落切分唯一口径**：新增 `lib/paragraphs.js`（单换行与空行同权为段边界、剔标题行），机审/体检/人称检测/平台审稿等九处切分统一走它——docx 导入稿（单换行）此前整章被算成 1 段：段数门禁 111/111 全驳回、节奏方差虚高、人称混用永不触发。段数门禁的驳回文案同步改为「按换行分段（空行不是必需）」。

- **REST 请求错误分类**：非法 JSON 统一返回 `400 BAD_BODY`，超过 4 MiB 的请求体返回 `413 BODY_TOO_LARGE`；修订端点不再吞掉请求体解析错误，超大请求不再通过提前销毁连接妨碍错误响应，内部异常仍回 `500 IO_FAILURE`。

- **语义拆书 JSON 保守修复**：模型输出仅做一次封装、标点、控制字符与未闭合结构修复，不改键名、标量或证据文本；修复后仍执行原有逐字 grounding 与业务校验，无法保守修复照旧拒绝且不保存报告，回执显式标记是否发生语法修复。

- **上下文超限自适应降载**：批量起草遇到 `CONTEXT_WINDOW_EXCEEDED` 时，可选简报预算按字符缩到 75% 并保留细纲与硬约束，仅重建一次；修订只裁可选审稿项，原稿、禁项与作者指导不裁，避免原样重试或误删关键输入。

- **重复 JSON 键拒绝**：模型 JSON 解析前扫描同名键，命中即报错并带 JSON 路径（`$["a"]["b"]`）与原文片段；字符串值里的同名文本不误报，保守修复后仍拒绝，不再静默保留最后一个值。

- **账本锚点章缺失可见**：事实行的章号在已写进度内、但章节索引里没有这一章时给出 `ledger-orphan-chapter` 警告（列出章号与相关记录），只提示不阻断写章，正常书零误报。

- **宿主删除能力口径更正**：`COMPATIBILITY.md` 更正为宿主提供 `deleteFile`（版本守卫、沙箱围栏、只删普通文件），书库与提案的软删除属产品选择而非能力限制；宿主缺少的是公开的 `mkdir` / `deleteDir`。

## v1.6.1 (2026-11-06)

### 修复

- **质量债语义收紧（文风体检）**：基线未建/样本不足的跳过说明只进写章回执，不再记成债——`novel_quality` 不再出现「结清了一条其实没欠的债」，也不再挤占体检告警 ≤3 的合并预算。`style-check` 码从 DEBT_CODES 移除（存量旧账自带级别字段，解析不受影响），文风侧唯一债码是 `style-drift`。

- **质量债语义收紧（语言基因体检）**：债务代码透传原码——`voice-taboo` / `voice-tics-missing` / `voice-card-unusable` / `voice-no-card` 分别入表（均 minor），`novel_quality` 可区分「缺卡」与「说错话」；`voice-check` 转为遗留码，仅用于解析 1.6.x 旧账。

- **弧线停走注释钉**：`ARC_STALL_CHAPTERS` 注释写明「只推进过一次的弧线在 gap 15–19 时不报」是刻意保守盲区（stalled 要求 ≥2 次推进、no-move 要求 ≥20 章），防止被当 bug 误修。纯注释，无行为变化。

## v1.6.0 (2026-11-06)

### 新增

- **插件配置 `allowedHosts`**（issue #7）：经自有域名访问 DSH web 时，面板 API 不再无解 403——在配置里显式加入裸主机名（大小写不敏感、不带端口，IPv6 用方括号形式）即放行，`Host` 与 `Origin` 共用同一集合。默认空数组 = 回环白名单行为逐字不变；通配符直接拒绝（不拆 DNS rebinding 防线）；形状错误在 apply() fail-fast。已配置白名单时 403 消息带配置指引。

- **插件配置 `autoOpenPanel`**（issue #8）：锻炉 tab 仍是右侧栏常驻入口，但自动打开变成可关——`false` 后不再每次加载自动弹出。配置经只读 `GET /panel-config` 下发，读取失败/超时/缺字段一律按 `true` 兜底（自动打开不被服务可用性绑架）。

### 修复

- 客户端自动打开的重试链（openForgeTab 返回的 disposer）原先被丢弃——插件卸载后重试定时器仍在跑；现经 effect 清理链在卸载时置失效标记并调用 disposer：已挂起的那次定时器最多空跑一次、不再续链；若 `/panel-config` 尚未返回，也不会再拉起 tab。

## v1.5.0 (2026-11-04)

### 新增

- **语言基因卡升级（rules / notes 两字段）**：卡新增「行为规则」（别名 rules / rule / 行为规则 / 行为习惯 / 表达规则）与「归档位 notes」（不进注入）。列表切分升级为引号/括号深度感知（配对栈推进，不配平残片按普通字符并单独报错），存量卡读盘保留句末标点。

- **`novel_character` 新 action `voice_repair`**：存量语言基因卡一次性重切 + 规则迁移（taboo 里的规则型条目复制进 rules，原文保留）。默认 dry-run 只出报告，`apply: true` 才落盘并记审计；残片（切坏的引号/括号碎片）只报不猜原句。

- **语言基因一致性闸（写章链 ⑤.8）**：写章落盘后对说话人台词做禁忌词/口头禅核对——禁忌词命中按边界感知收口（台词内任意位置算数，叙述侧只认子句起点，只收窄不放宽）；本章真开口且无卡的角色给 `voice-no-card` 提醒。只 warn 不驳回，放所有硬门禁之后，每章 ≤3 条超出合并为「另有 N 项」。

- **简报语言卡排序 + 主角配额**：简报按「主角（novel 的 protagonist/pov/lead/mainCharacter）优先，其余按题名权重降序」排注入顺序；上下文预算给主角卡独立配额，其余卡均摊——修复多人同台时主角卡先被截尾的问题。

### 优化

- **人物卡校验收口**：口头禅 >12 字、含引号/括号直接拒写（error）；规则型禁忌词、口头禅全部不可匹配降为 warning 随保存返回（`voiceWarnings`）；`novel_character` / `novel_audit` 统一改用读盘口径归一。

### 文档

- SKILL 原则明确：剧情线/伏笔回收只用工具（`novel_briefing` + `novel_ledger` / `novel_arc` / `novel_relation`），不 dump 原始 JSON、不做全书深度探索。

## v1.4.2 (2026-11-02)

### 优化

- **交接会话命名精度**：`书名-YYMMDD` → `书名-YYMMDDHHmm`（本地时区）——同一天多次「创建新会话并交接」不再重名，按名称排序仍即按时间排序。冒烟与 REST 测试断言同步。

### 文档

- README 中英双语：工具数 20→23，英文表补 `novel_relation` / `novel_arc` / `novel_quality` 三行（中文表 1.4.0 已有），标题与导航锚点对齐。

## v1.4.1 (2026-11-02)

### 重构

- **账本家族纪律收敛单实现（新增 `lib/ledger-core.js`）**：行守卫、时间线排序（章号升序+原始下标升序）、时点快照三条纪律从 facts/relations/arcs/cognition 四份实现收敛为一个纯函数模块；四账本改为薄壳委托，输出形状逐字段保留（`{f,i}` 映射壳），全部消费方零改动。冲突拒绝不进 core——四账本语义不同（facts/relations 同章改值=拒绝、arcs 允许改值、cognition 认知转变合法），各账本自留冲突闸。

- **arcs 补独立 timeline**：`arcTimeline` / `latestArcRows` 独立导出（此前唯一没有独立 timeline 函数的账本，`arcsAt` 自写 inline 快照）；`arcsAt` 改走共享快照口径。

- **cognition 畸形行口径**：章号非整数的行从「直接丢弃」改「降级为 0 参与时间线」（只影响手改账本产生的畸形行；降级行排序最前、必被合法行覆盖，方向保守）。

- **测试 +21（共 892）**：`test/ledger-core.test.mjs` 钉住 core 三纪律与四账本输出逐字段等价、补录早章乱序修正、cognition 降级覆盖——防各账本将来回退成自己抄一份排序逻辑。

- AGENTS.md 不变量2 纯逻辑名单补 `ledger-core` / `relations` / `arcs`（后两者 v1.4.0 起漏列）。

## v1.4.0 (2026-11-01)

### 新增

- **关系账本（`novel_relation`，新数据文件 `账本/relations.json`）**：事实账本记「实体的状态」（境界/位置/持有），关系账本记「两个实体之间的关系」（盟友/仇敌/师徒/信任度…）。append-only 行日志，与 facts 同构（补录早章、同章同对同维度改值=冲突拒绝、(A,B) 与 (B,A) 自动归一同一对）。纯逻辑在 `lib/relations.js`（纯函数名单成员）：时点推演（`relationsAt`）、演化线（`relationTimelineOf`）、矛盾闸（`detectStaleRelations`——正文仍按旧值写时 warning 点名，与 ①b 过期状态词同档）。写章链每章读关系账本，命中矛盾进内容门禁 warnings；不拦（关系是软设定，误拦比漏报更糟），但每章都可见。

- **弧线账本（`novel_arc`，新数据文件 `账本/arcs.json`）**：人物弧光维度（成长/无畏/信任度/嫌疑度…）随章推进的独立账。append-only 行日志；`diagnoseArcStall`（纯函数）零 token 诊断停走：`stalled`（count≥2 且末次推进距当前 ≥15 章）/ `no-move`（count=1 且距当前 ≥20 章）。写章链命中 `stalled` 自动落 **major 质量债**（「需重规划」档，`novel_quality` view 可见）；`novel_arc diagnose` 给人看的全书诊断。弧线与事实账本、关系账本三者分工明确：境界/位置/持有 → `novel_ledger`；人物**间关系** → `novel_relation`；单人物**弧光维度** → `novel_arc`。

- **全书深扫（`novel_project check fullscan:true`，v1.4.0 主线2）**：`validateContinuity` 新增 `fullscan` 档（纯函数，零 token，不读正文）——跨全部台账（关系线/弧线/伏笔/质量债）的「线程」自洽：关系线停走（≥20 章未推进，warning）/ 弧线停走（复用 `diagnoseArcStall` 唯一判据）/ hard 级质量债未结清（error）/ 无 plan 伏笔（warning）。REST `/continuity` 与面板体检自动带上 `checkRelations`（关系账本畸形行/同章双值）；`fullscanThreads` 单独导出供 `novel_project check fullscan:true` 调用。深扫是**结构层**（扫台账不自洽），与既有 `validateContinuity` 的**事实层**（死人复活/伏笔倒挂/索引缺失）互补，不重叠。

- **审稿引文 grounding（`novel_polish submit review_quotes`，v1.4.0 主线3）**：`validateReviewQuotes`（纯函数，`lib/polish.js`）——审稿/润色回执如果带「引用了正文某句」，引文必须逐字（忽略空白差异）在**原文**里找到，太短（归一后 <4 字）或找不到即整章拒收（计熔断口径）。与 `facts_evidence` 同一道闸：不提供不校验（向后兼容：没有引文诉求的普通润色不受影响），提供了就必须是真的。凭印象补全/改写转述的引文在审校环节被拦——审稿幻觉的高频形态。

### 修复

- **一致性输入损坏必须响亮**：`loadContinuityInputs` 读关系/弧线账本遇到坏 JSON 不再静默当空——静默等于内容门禁的关系矛盾检测与全书深扫的关系/弧线检测悄悄失效；缺文件仍按「无数据」处理不受影响。另随发行收编两处工具接线护栏：`novel_relation` query/status_at 的 a/b 必须成对给出（此前单边给参报「实体名不能为空」，费解）；`novel_arc` query/status_at 回执带 `snapshotChapter` / `forwardRows` 并在文案标注「快照：第 N 章；另有 M 条已登记未生效」（时点快照语义不变，前瞻登记可见不再像凭空消失）。

- **MCP 通道同步（主线4）**：`novel_relation` / `novel_arc` 经 `ctx.tools.register` 自动流入 `buildStandaloneTools`（`mcp/server.mjs` 的 `tools/list` 现报 23 工具）；`novel_polish` 的 `review_quotes` 参数与 `quoteViolations` 输出字段在独立 MCP 通道与宿主通道**同一份实现**（`lib/index.js` 的 `apply()` 是唯一注册面），双通道零漂移。

## v1.3.5 (2026-10-31)

### 修复

- **一个不可读的扫描根不再拖垮整个项目列表（issue #6）**：Android 上 `dsh web` 以 cwd=/ 启动时，/ 能过 stat 但 readdir 被拒（SELinux），旧代码该失败从扫描一路抛到 `/api/novel-forge/projects` 整体 500——排在坏根前面的好书一张都回不去。现在扫描根准入校验用 readdir（stat 合法 ≠ 可列举），不可列举的根就地剔除并告警（同一根去重不刷屏）；扫描中途抛错的根降级为跳过（TOCTOU 与后端差异兜底）。建书 allowlist 与书籍定位共用同一套根过滤；**权限类**坏根（EACCES/EPERM）被任一路径标记后持续剔除，**瞬时类**存储抖动（EIO/EBUSY）只告警不隔离、下一请求自动重验恢复——存储抖动不能演变成书静默消失到进程重启。`ENOENT`（目录真被删）与抖动同档只告警不隔离，但它的恢复路径是「宿主重建该工作区」而非「等存储回来」——诊断行与告警行各管各的，不再混着说。

## v1.3.4 (2026-10-28)

### 新增

- **上下文包硬约束完整性告警**：硬约束块（细纲/承诺书/场景契约/追读节奏/事实账本/未回收伏笔）被预算截断时逐块登记（`truncated:[{name,original,kept}]`，随 `novel_briefing` 输出并同步 schema），`buildBriefing` 把硬块的截断/整块挤掉升成 warnings 并附恢复路径（read 源文件 / `novel_ledger query` 等）——不再静默丢弃。回归钉在 `test/pack-integrity.test.mjs`。
- **事实账本证据 grounding（`facts_evidence`）**：`novel_write_chapter` 新可选 `facts_evidence`（多行「实体|键|正文原句」，原句含竖线不切断）：给了就硬校验——证据忽略空白差异后必须逐字出现在本章正文里，太短（归一后 <4 字）或对不上 `facts_updates` 的实体|键即整章拒绝（计熔断口径）；通过的证据随行落账（facts.json 行与 `addedFacts` 回执带 `evidence`）。不提供不校验（批量起草/面板保存无证据通道，向后兼容）。纯函数 `validateFactEvidence` 在 `lib/ledger.js`，回归钉在 `test/fact-evidence.test.mjs`。
- **认知账本（谁知道什么 / 不知道什么 / 读者已知什么）**：新数据文件 `账本/cognition.json`（append-only 行日志，当前状态是视图派生物）；`novel_write_chapter` 新可选 `cognition_updates`（多行「谁|知道|信息」/「谁|不知道|信息」/「读者|知道|信息」；严格词表，「读者|不知道」拒收）；随章落账并在 `addedCognition` 回执显形；`novel_briefing` 按本章出场人物注入「人物认知边界（信息差）」段（负向条款排前、整条呈现、按条数封顶绝不按字符截断），出场人物带「不知道」清单时逐人警戒走 warnings；认知行涉隐藏人物按场景契约同口径洗白；`novel_ledger` 新 `cognition` 动作（不带 updates = 视图，带 = 补录/订正）。纯函数在 `lib/cognition.js`，回归钉在 `test/cognition.test.mjs`。

### 修复

- **认知倒退判据的时点基线**：基线定为「截至本章（含本章更早的行）、只排除 chapter 更大的行」——补录早章不被后来认知倒灌；同章更早调用落的认知行仍参与前情检查（版本化重写/面板存章会再次落行）；批内重复「不知道」作为叠加信号保留。判据改走不封顶的 `cognitionFlatRows`（此前建在按 8 条封顶的展示视图上，「已知第 9 条之后被撤销」永远报不出来——展示截断不是事实截断）。四条时点关系补回归钉（跨章仍报 / 补录晚章不报 / 同章重写要报 / 批内重申不豁免）。

## v1.3.3 (2026-10-28)

### 修复

- **★ 简报依据指纹的跨版本误报真的拦住了**：1.3.2 的第 8 条声称「confirmed 保持裸值口径，老书升级不会误报一批设定过期」——那只对**全部事实都是 confirmed** 的书成立。带 unknown/pending 的书实测会误报：旧记录无后缀、新算的有后缀，一比对就是 `modified:[实体|键]`，写章当场报「账本在简报之后被改写」并落一条 major 质量债。现在 `BASIS_VERSION` 1→2 标出口径变更，并在 `diffBasis` 里做真护栏：版本不同就**跳过账本比对**（`factsSkipped` 显式回传，不让人以为真的没变）。⚠️ 只跳账本、不跳 digest——细纲/契约/世界书三项的 sha 语义从没改过，跨版本比仍然有效，别顺手一起关掉。回归钉在 `test/basis-stale.test.mjs`。
- **★ 账本「截至第 n 章的当前值」五份实现收口成一份**：此前 `ledger.queryFacts`（简报摘要的底座）、`ledger.factsAt`（status_at）、`ledger.statusTimeline`（演化线）、`book-console.currentFacts`（面板）、`content-gate.factStatesAt`（内容门禁）、`basis.factsEntries`（依据指纹）各写一遍同一规则，且对**畸形行**的处理互不相同：缺章号/章号非整数的行在简报与面板里能当「当前值」，在内容门禁与指纹里却被跳过——同一份 facts.json 两处不同答案，正是 0.13.6 修过的「供给与检测不对称」换个入口重演。1.3.2 修补录回退时也只改了其中一份。现在唯一实现是 `ledger.factTimeline`（行守卫 + 按章号、同章按写入序排序），其余全部薄壳化委托。新回归 `test/fact-latest-source.test.mjs` 钉死各出口同答案，并明确「畸形行不参与当前值竞逐」。
- **质量债合入也收口成一份实现**：1.3.2 把「空债也覆盖（清零）」改进了两处生产写法，但自称「增量合入用的纯函数版本」的 `accumulateDebt` 仍留着「空列表就不写键」，并被一条单测当契约钉住——一旦被接上，刚修的清零立刻回归。现在它改为无条件覆盖（空账清旧账），写章链、驳回合入路径、面板保存三处全部走它。
- **污染标签清理只留一条正确路径**：迁移的污染分支里 `UPDATE chunks SET tags=''` 与逐块 `setChunkTags` 是同一次改动的两条路，而**只有 `setChunkTags` 会重建 `seg`**（检索列里拼着 `bigrams(正文)+bigrams(标签)`）。两条都跑结果是对的，但留着就有「谁把逐块循环当重复代码删掉」的陷阱——那时标签从表上消失、污染仍留在检索面（误召回原样还在）。删掉 bulk UPDATE，注释写死原因，并加回归：污染章的标签必须从检索列里一起抹掉，同时正文仍可搜到。
- **迁移不再静默**：`migrateLegacyTagsOnce` 此前丢弃全部统计、失败还 `catch {}`。从 v2 起它会破坏性改写派生数据（清正文索引标签），悄悄做掉又不留痕，出问题时连「到底动过没有」都查不到。现在成功打一条工作量日志（补录/污染章数/清掉条数）、失败 `console.warn` 并说明下次开库重试。
- `factStatesAt` 的值归一与指纹对齐（`String(f.value ?? '')`，不再产出 `'undefined'` 这种看着像值的字符串）。
- **`novel_project` 的 `chars` / `platform` 动作回执不再渲染崩溃**：两个 action 没补 render 分支，回执在宿主侧整包判无效（`Cannot read properties of undefined (reading 'length')`，模型拿不到任何数据）。补上分支，status 行兜底改为可缺省；回归钉在 `test/char-limits-scope.test.mjs`（宿主 render 不许抛）。
- `migrateLegacyTags` 空库早退的返回形状与尾部对齐（`clearedTags` 恒在三键里），统计消费方不再可能读到 undefined。

## v1.3.2 (2026-10-28)

### 修复

- **老库标签污染残留清得掉**：迁移遇到被广播污染的章，此前只跳过缓存回填——chunks 里的污染标签原样留着，增量索引靠指纹跳过、untagged 又看不见非空标签，永久卡死。现在连正文索引一起清（逐块重建 FTS），缓存版本 → 2 强制老库重迁移。
- **账本时点推演按章号取终态**：补录早章不再把当前值回退成旧值（此前按数组顺序覆盖）；同值换状态（confirmed→unknown）也生效。简报依据指纹对 confirmed 保持裸值口径，老书升级不会误报一批「设定过期」。
- **质量债两处断账**：写章链空债也覆盖（人工重写干净后旧账必须清零，此前只在有债时才写）；面板保存与写章链同源记账（此前面板改稿根本不写债，账面干净是假象）。
- **节奏冷却不再倒灌**：补写/回写早章时，后面章节的事件记录不再把当前章判进冷却。
- **novel_quality 结清无债章节的 worst 形状违规**：settle 打到本章无债的书上时 worst 原样带出整行对象撞 additionalProperties:false，报 INVALID_TOOL_OUTPUT；先裁剪成 {chapter, level} 再回传，回归测试钉住。
- **面板 REST 请求体按字节流整体解码**：此前逐 chunk 转字符串，跨 chunk 边界的多字节字符被解成 U+FFFD，JSON 还能解析时损坏的字静默进了书稿。现收 Buffer 后一次解码。
- **fence 头校验中央收口**：此前 6 个路由文件手抄 30+ 遍——新增端点漏写一行就是静默开放的写端点且无测试拦。现在派发层统一拦（Host/Origin 防线之后），路由内不再各自检查，护栏测试钉死「全仓恰一处」。
- **面板软删后同名书可重建**：DELETE 把 novel.json 写成空串留审计，此前重新 init 撞「不是合法 JSON」的误导报错。现在识别为软删除、以 replace 意图重建，回执提示 novel_project repair 对账孤儿文件；空 JSON 文件改报可行动错误而非裸 SyntaxError。

### 新增

- **audit.jsonl 疲劳聚合读缓存**：面板每次书详情请求都全量重读疲劳账本是 io 放大点。按「版本 + size」双键缓存（任一不可判即读穿不缓存——宁可无加速不读旧账），超 4MB 告警一次并提示归档。
- **导入素材提示注入自查**：novel_import preview 回执提醒落盘前自查内容；README 已知边界补「导入素材先自查」条目（检索隔离 + 工具门禁下最坏是内容污染，不是文件系统逃逸）。
- **index-store 回退分支安全前提注释锁**：免 containment 的两个前提（固定路径模板 + 书名白名单）写进注释，数据驱动化时必须先补越界校验。

## v1.3.1 (2026-10-28)

### 修复

- **novel_quality 结清无债章节不再报 INVALID_TOOL_OUTPUT**：settle 打到「本章无债」的书上时，若书里其他章仍有债，回执的 worst 字段原样带出了整行对象（含 items 数组），撞上 worst 声明的 additionalProperties:false 被宿主校验器判违规。现在与其他两条路径一致，先经 worstOf 裁剪成 {chapter, level} 再回传；补回归测试钉住该路径（注入别章债务 → 结清本章两次 → 宿主校验器零违规）。

## v1.3.0 (2026-10-27)

### 修复

- **打标不再张冠李戴**（**已复现的真实数据损坏**）：给第 2 段正文打了标签「雪夜 决斗」之后，下次建索引会把**整章所有块**都刷成这一份标签——第 1、3、4 段也背上「雪夜 决斗」。检索因此会召回根本不写决斗的段落，**标签增强反而在制造误召回**。根因是三处相乘：标签继承是**章级**的（`SELECT DISTINCT ch, tags` → 整章共用一份）、块的指纹 `hash(正文\0标签\0语料)` **含标签**（打标这个动作改掉了块的指纹）、增量索引靠「指纹没变」跳过（指纹一变整章判为「更新」，于是被那份章级标签重写）。现在：块的指纹只吃**正文 + 语料**（标签是派生属性，不是内容的一部分），标签改绑**内容指纹**——跟着内容走，块的序号因正文改写而移位也不会错位。
- **老库迁移不丢标签**：指纹口径一改，老库下次建索引会把所有块判为「更新」。用户**已经付过模型调用费**换来的标签不能白花，所以开库时把老库的标签按内容指纹补录进缓存（幂等）。但**被广播污染的章整章跳过**——老库里「整章标签一模一样」正是污染的签名（正常情况下各块标签各不相同），把这种标签补录进缓存等于**把污染固化**，宁可丢掉让那几章重新打标。

### 新增

- **打标的内容指纹缓存**（新建 `lib/tag-cache.js`，纯函数 + 索引库里的 `tag_cache` 表）：**标签是「块文本」的函数，不是「章」或「块序号」的属性**——同一个指纹 → 同一组标签 → **同样的输入不重复调模型**。降本来自三处：① **缓存命中**——这段文字以前打过标，标签直接写回，零模型调用；② **同文本合并**——本批里出现同样的文字（书里重复段落、跨章相似段落）只调一次模型，其余块复用它的标签；③ **重建索引后标签自动回来**（从缓存回填），不必把几百块重新打标一遍。这三条在**批量起草**场景最值钱：写章落盘会自动补标（`config.search.autoAnnotate` 默认开），批量几十章下来就是几百次调用，重建索引后的补标则一分不花。缓存只存**指纹与标签、不存原文**（外部参考素材的原文因此不会多出一处落地位置），超上限时淘汰最老的一批。
- **打标回执报出成本口径**：`novel_search action=annotate` 现在给 `reused`（复用了几块、没花模型调用）/ `calls`（真正调了几次模型）/ `deduped`（其中同文本合并省下的块数），面板与回执都能直接看出这次省了多少。

## v1.2.1 (2026-10-27)

### 修复

- **冲突裁决理由的方向不再反**：v1.2.0 的裁决理由文案拿 `>` 当「对」的分隔符（`权威性 ${a} > ${b}`），读起来却是一个不等式——败者侧会印出「权威性 50 > 100」，胜者侧会把并不起作用的优先级也并列出来（人物卡赢在权威性 100 > 50，它的优先级反而更低 0 < 50，文案却写成「优先级 0 > 50」）。这段文案会进简报告警给模型看，**一句假的不等式足以让模型误判谁更权威**。现在只说**决定胜负的那一个键**，且方向与事实一致（「权威性 100 高于对方 50」/「权威性 50 低于对方 100」）。

## v1.2.0 (2026-10-27)

### 新增

- **上下文冲突组消解**（新建 `lib/contextpack-group.js`，纯函数）：`lib/contextpack.js` 的 `push()` 此前是**纯顺序填充**——同一实体被多块各讲一遍时（世界书里同一个角色散在好几条条目里各写各的、人物卡又另有一份描述），谁挤掉谁靠遍历顺序，不是显式规则。现在按主题分组建冲突组，组内按「权威性 → 新鲜度 → 优先级 → 硬需求 → 声明顺序」裁决：人物卡（专用描述）压世界书条目（泛设定）；没有人物卡时，两条世界书按**触发词连通分量**归组、按 priority 决胜负；**裁决键完全相同（讲得同样权威）时两块都留**——替用户挑一条留下就是凭空替他做主。裁决结果进简报回执的 `conflicts` 字段与 warnings：被裁掉的那块不是「预算不够」而是「有另一个说法」，作者不知道就永远不知道自己写了两套打架的设定。
- **丢弃次序声明（dropOrder）**：预算不够时被牺牲的块由**声明**说了算，不再由遍历顺序隐式决定。各弹性块声明牺牲优先级（原著锚段 50 / 世界书条目 40 / 语言基因卡 30 / 术语表 20 / 人物卡 10，越大越先牺牲）；硬需求块（细纲/承诺书/契约/账本/伏笔/节奏）**不声明 = 永不牺牲**。牺牲品必须严格比当前块更可牺牲——否则会出现「锚段自己装不下却去踢语言卡」这种反直觉的取舍。**默认行为一字不变**（没声明的块永不被踢），保留额机制原样保留。
- **质量债分级：局部问题不阻塞全书**（新建 `lib/quality-debt.js`，纯函数 + 新工具 `novel_quality`）：门禁此前只有 blocking/warnings 两档 + 章级熔断，缺**书级**视角——第 30 章有个非致命瑕疵，不该让作者觉得整本书写不下去了。现在写章链的每个警告项落成一条**结构化的质量债**（有级别、有来源代码、有章号、有时间戳），落在 `novel.json.quality.debts[章号]`（按章号覆盖的不可变条目，不是计数器）。三级口径：**minor 质量债**（局部瑕疵，正文保留，继续写下一章）/ **major 需重规划**（影响后续章节结构）/ **hard 硬门禁放行**（本该拒稿、被 force 放行，必须回头核对）。`novel_quality` 工具给书级视图（欠了多少、最重的是哪章、**现在该不该继续写**）与结清（改了正文或设定就结掉，别让账越积越多）。写章回执新增 `qualityDebt` 字段（本章最重的一档 + 明细）。

### 修复

- **硬需求块不会再被误当牺牲品踢掉**：挑选牺牲品时，优先级查询回调对「没声明 dropOrder」的块返回 `undefined`，而 `undefined <= -Infinity` 恒为 false——不做规范化的话，细纲/承诺书/契约这类硬需求块会被当成「最该牺牲的」踢走（4 个既有用例当场变红）。回调返回值现在统一规范化为 `-Infinity`（= 永不牺牲）。

### 文档

- `AGENTS.md` 不变量 2 的纯函数模块名单补入 `contextpack-group` / `quality-debt`。

## v1.1.1 (2026-10-27)

### 修复

- **连续快档的「连续」按章号算，不再按记录链算**：v1.1.0 的连续快档判定只遍历「有节奏记录的章」，没校验章号是否相邻——于是第 10 章是快档、第 13 章才动笔（中间两章没有记录），会被判成「第10章已经是快档…连着 2 章爽点」，章号和数字双双对不上，属于凭空捏造的证据；写前推荐的「上一章是快档，本章别再连着快」同样误报。缺记录 ≠ 快档，现在要求章号**严格相邻**才计入连续链（新增纯函数 `consecutiveFastChain`，体检与写前推荐共用同一口径），告警文案改为写清真实连着的是哪几章。

## v1.1.0 (2026-10-27)

### 新增

- **跨章叙事配额与节奏状态机**（新建 `lib/pacing.js`，纯函数）：本项目的门禁此前全是**单章**判定——noai 八维只看本章、重复检测只看最近 N 章，跨章约束只有 contextpack 注入的一段纯文本（靠模型自觉）。本轮补上三道代码闸：① **反向刹车**——「解决类信号 + ≥2 组配额信号（主线格局变化 / 关系决定性升级 / 秘密完整揭露）」同时命中即拒稿（force 可放行），治「一章把长线底牌全翻了，后面无事可写」；② **事件冷却矩阵**——5 类事件（冲突爽点 / 人物羁绊 / 势力经营 / 风土人情 / 危机升级）冷却章数 2/1/2/3/2，冷却期内再写同类要报；③ **节奏档位**——快档每卷 ≤3 个、连着 ≤1 个，慢档连续 4 章内 ≤2 章。状态表落 `novel.json.pacing`（**章号 → 记录**的不可变条目，合并按章号覆盖，没有计数算术——并发写同书时计数键最容易算错）；写前简报新增「跨章节奏建议」段：哪些事件类型现在可写、哪些还在冷却、第几章解冻、当前档位配额用了多少。阈值与档位可在 `pacing` 配置段调（`brake: blocking/warning/off`）。
- **事实账本三态**：账本条目加 `status`（`confirmed` / `unknown` / `pending`，旧记录缺省 confirmed，不改旧书语义）。`unknown` = 设定明确未定，**必须写明原因**（没边界它就会变成「懒得查设定」的挡箭牌），且**正文不得替它补齐**；`pending` = 有候选值但待复核。事实摘要里三态显形——模型在简报里看见「这里还没定」，才不会自己编一个值填进正文。工具行格式扩为「实体|键|值[|备注][|状态]」。

### 修复

- **未知补齐会被内容门禁拦下**（新增第 ⑥ 维）：账本标 unknown 的属性，正文却对它做了正向断言（「境界是筑基三层」）——这是「设定凭空长出来」的入口，模型编的值随后落进账本就成了「事实」。判定要求同段落出现实体名与属性名、断言给的是**具体值**、且该值不是「未知/不详/不得而知」这类占位词（守住未知不算补齐）。阻断级，force 可放行。

### 文档

- `AGENTS.md` 不变量 2 的纯函数模块名单补入 `pacing`。

## v1.0.9 (2026-10-27)

### 修复

- **客户端**：阅读卡（📖 展开正文）不再固定在章节目录顶部，改为插在**所点章节行的正下方**——长目录里点哪章就展开在哪章，不用回头找；换章、收起均不残留卡片。

### 新增

- **检索语料的字段级隔离**：索引块新增 `corpus` 列（`project`/`reference`），建索引路径写死 `project`，检索接口加语料过滤参数，`novel_search` 的 `query` 默认**只召回本书正文**（外部参考素材不会顺着检索结果流进续写上下文）；`status` 回执给出语料构成。旧索引自动补列（保留已打的语义标签），语料进入内容指纹——同一段文字换语料必须重写，否则库里会留着旧标记。
- **写前简报的依据指纹（basis）**：`novel_briefing` 回执新增 `basis`（细纲/场景契约/世界书的内容哈希），服务端另存一份记录；写章提交时**服务端重算并比对**，简报生成后设定被改动过就明确告警「简报已过期，请重新 briefing」。账本只做精确旁证（新增条目静默、改写与删除才报），避免批量起草路径逐章误报。`novel_write_chapter` 新增可选参数 `basis`，带上它会多一道交叉核对。
- **去 AI 味：词表互补 + 跨章频次判据**：并入外部词表 7 类共约 100 词条（AI 高频词/弱化副词/意义膨胀/通用结论套话/段首总结句/正式语体入侵/排比三连），按现有八维归位，不改八维权重与维度数；新增 `lib/noai-cross.js`（纯函数）补上八维全都看不见的那类病：同一标志小动作反复出现、与前文撞场（重复桥段）、格言式收尾、单一意象刷屏、「不是A是B」句式过多。判据结论在写章回执的 `warnings` 与去 AI 味 `topIssues` 里可见（只报不拦，与既有 noai 同一档）。

### 文档

- `AGENTS.md` 不变量 2 的纯函数模块名单补入 `basis` / `noai-cross`。

## v1.0.8 (2026-10-27)

### 修复

- **MCP 通道**：`tools/list` 的 `inputSchema` 不再把已是 JSON Schema 的参数表二次包裹——此前 20 个工具全部暴露空参数表，按 `inputSchema` 渲染参数表单的 MCP 客户端（Claude Desktop / Cursor 等）一个参数都填不了；schema 生成下沉为 `lib/mcp-standalone.js` 的 `toInputSchema`（成品直通 + 兼容旧「参数名 → spec」形状），回归由 stdio 全链测试钉住。
- **MCP 通道**：独立启动不再因宿主 peer 包缺席崩溃——`@deepseek-ai/dsh-tools` 与 `@deepseek-ai/schemastery` 改为动态导入 + 缺席回退（输出校验退化、Config 走构造壳），零宿主环境可正常 `initialize` / `tools/list` / `tools/call`。

## v1.0.7 (2026-10-26)

### 新增

- **创作驾驶舱**：新增只读聚合层与 `GET /projects/:id/dashboard`，打开书自动汇总进度、全书体检、大纲里程碑、提案、黄金三章诊断与本书字数口径；面板详情页顶部给“下一步动作”和状态分级，失败可见且不阻塞写作。
- **平台审稿聚合**：驾驶舱抽样“前 3 + 最近 12”章，按本书生效字数口径跑五平台审稿，聚成硬伤/警告/均分/通过章数与高风险条目；单章全表仍走 `novel_audit platform`。
- 书稿章节只读新增共享收口 `lib/chapter-io.js`：细纲对齐与驾驶舱同一套越书路径拒读、缺文件跳过逻辑，避免两份 IO 拼装漂移。

### 修复

- 里程碑台账支持条目开区间，并按当前细纲区分“已回应 / 已排补 / 仍未安排”；回执增加行数与词数截断，长卷大纲不再把一次 align 的回执撑爆。
- 直角引号存量迁移脚本改为按书目录参数执行，并保持同一份 `normalizeQuotes` 转换、长度等价与剥引号等价双重验证。
- 驾驶舱平台审稿抽样改为只认本书 `novel.platform`；修掉未设平台默认起点、番茄书可能跑错口径的问题。
- 发行面源码注释、演示脚本与测试夹具继续收敛为中性示例名，避免真实书稿或人物特征进入包体。
- 客户端驾驶舱并行加载补齐测试替身的请求编排，保存门禁 409 不再被新端点占用；陈旧响应守卫同步覆盖四路并行追拉。

### 文档

- README（中英）新增创作驾驶舱入口说明，明确它只做本地零 token 聚合与抽样审稿汇总。

## v1.0.6 (2026-10-25)

### 新增

- `novel_outline action=align`：细纲生成前必调的对齐检查——读取全书大纲对应卷段，输出「第 N 章对齐哪个大纲节点」+ 里程碑台账（本卷规划节点是否已被正文兑现、哪些短概念词逾期未付，只摊开不终审），堵住细纲脱离大纲自行漂移的缺口
- 配套 `lib/milestone.js`：按章号区间解析全书大纲的卷规划节点，与措辞相似度的 outlineDivergence 互补——相似度看不出「里程碑整段没写」，台账按「章号已过、短概念词零命中＝欠账候选」摊开
- `save_chapter` 回执新增「【大纲对齐】」块：没先调 align，落盘瞬间也回显本章对齐节点与尚未兑现的概念词
- 里程碑台账判据打磨：度量词（「并发」类内含功能字的固定词）切分前整词保护；钩子/伏笔/换图类元注释词进停用表，不冒充情节点记欠账
- align 两条返回路径落 `outline/align` 审计行（此前是该工具唯一的审计盲区）

## v1.0.5 (2026-10-23)

### 新增

- 上下文体量护栏：疲劳检测新增体量判据（hard 级排第一）——按本会话写章行累计草稿字数估 token（草稿双份 + 每回合简报包，保守下限），预估 ≥ 256k 预算 60% 即硬警告「换会话交接」；估算数字（turns/draftChars/estTokens/pct）未达阈值也常驻返回，横幅按 hard/soft 分级渲染，写章回执与详情视图带体量估算
- README FAQ（中英）：写到几十章后 400 token 超限 = 换会话交接，书没坏、原会话别重试

### 修复

- 会话归属兜底：面板会话 id 与审计记账不同源/缺失时，单会话书按唯一会话兜底估算并自报口径——修外部实证「42 章连写爆栈，疲劳横幅与交接按钮整个缺席」；多会话书宁缺不假
- 疲劳默认值合并跳过显式 undefined（调用方传 `config?.x` 缺项不再把估算打成 NaN）
- 详情路由无条件聚合疲劳数据（不再以 `?session=` 为前提）

## v1.0.4 (2026-10-23)

### 新增

- 平台审稿扩到五家：晋江（3000–6000，开篇忌虐、字数足额按 error）、七猫（2000–3500，强情绪、章末钩子按 error）、飞卢（档案包络 1500–5050；上架前 1500–2000 / 上架后 2500–5050 分带，两带间隙 2001–2499 单独 warn；前 300 字出事、第二章亮金手指、第三章打脸的黄金三章定式）。novel_audit / novel_project 平台参数、工具描述、技能与预设全量同步五平台
- `novel_search query` 弱结果自动查询扩写：零召回或命中不足时把检索词改写 3–5 路重查合并重排；命中扎实不触发，扩写失败按原词结果返回并如实说明
- 写章落盘后自动对本章新块补语义标签（每章封顶 4 块、连败即停、不阻塞提交链）；新增配置 `search.autoAnnotate`（默认开）

### 修复

- 细纲 save_chapter 拦「场景自引禁词」：禁项词出现在必写场景条目里时落盘前拒收，不再烧一整轮写章才被机审驳回（E14）
- 机审连驳且字数停滞（比上一被驳稿净增不足 100 字）时，驳回文案追加「换新回合全文重写」指引（E15）
- 简报「本章字数目标」按本书审计现算首稿均长，低于下限+余量时追加差额与段数配方（E5）
- 预设 persona 移除未注册模板变量 `{{cwd}}`（prompt 组装失败隐患）
- 细纲契约段拍行格式口径与 novel_outline 描述对齐（行内括号与独立行两种都认）
- 平台 id 集合单点化：`PLATFORM_IDS` 改由档案表键派生，platform-review 模块加载时双向对账键集——加平台漏一处即测试红，不再出现「准入放行、审稿炸未知平台」的分家

### 文档

- 具体书名撤出 lib/ 源码注释、test/ 夹具与工作脚本，统一中性指代（不变量 12 延伸到随包发行的 lib 与公开仓库）
- README（中英）新增「为什么不是又一个提示词合集」：三条可验证事实

## v1.0.3 (2026-10-22)

### 体检轮：审计收口（错误分类与时钟出纯模块）

1. **★ 门禁拒绝分类改 `code` 标记**（`lib/chapter-commit.js`）：新增 `GateRejectionError`（`code=GATE_REJECT`），提交链 8 个 throw 站点全部迁移；`isGateRejection` 优先认 `code`、文案前缀正则降为历史兜底。旧实现按**驳回文案开头**识别 409/500——文案一改，REST 面就把内容问题静默报成 `IO_FAILURE`（恰与「代码强制」主线相悖）。回归钉：`test/logic.test.mjs`「门禁拒绝分类认 code 标记」（文案前缀完全变了也认 409）。
2. **契约表时钟出纯模块**（`lib/scene-contract.js`）：`setContract` 的 `updatedAt` 兜底从内部 `new Date()` 改为调用方传参 `now`（工具层盖章）——该模块在纯函数名单里（AGENTS.md 不变量 2），时钟进纯函数后直测要 mock、重放会漂移。回归钉：B3 用例补「传 now 落值 / 不传不盖章」两条断言。

### 复核轮：细纲拍行形态与驳回文案可执行性（监控驱动）

1. **★ 裸「拍：」续行归属上一场景，不再灌水覆盖率的分母**（`lib/gate-metrics.js` `parseScenes`/`countSceneBeats`）：有的书把拍写成场景行下方的「拍：…」独立行，旧解析把每行拍当场景（「拍」单字不满足标题冒号 `{2,40}`，整行成了标题）——3 个真场景 + 16 行拍 → 19 个「场景」里命中 3 个 = 覆盖率 15.8%，模型按警告字面去逐字复现拍短语，越追越低、白写两版正文。现在拍行归巢成上一场景的 `beatLines`（行首没有场景时丢弃），容量估算拍数以显式拍行为准（单场景封顶 5 仍生效）；行内「（拍：…）」路径不变，两种写法都认。回归钉：`test/beat-lines.test.mjs`（归属/容量/覆盖率三层纯测 + `novel_write_chapter` 端到端）。
2. **细纲禁项驳回带声明句与正文定位**（`lib/gate-metrics.js` `computeGateMetrics` 新增内部字段 `bannedHitsDetail` + `lib/chapter-commit.js` 驳回文案）：旧文案只给「命中禁项：X」，模型要猜去哪改。现在逐条给出禁项段声明句（截 60 字）与首个命中位置（正文行号 + ±12 字片段）——学 ledger-conflict 的自解释范本。纯内部字段，不进工具 `output.schema`。
3. **覆盖率警告把「什么要逐字」说死**（`lib/chapter-commit.js`）：旧文案列一串拍行让模型「补写」、下一句又提示拍不参与匹配，自相矛盾——正是「越追越低」的直接推手。新文案：需要逐字（跨标点）出现的是场景条目「：」前的**摘要短语**，拍只是节拍提示写意即可。
4. **ledger-conflict 文案删「或换新版本」死路**（`lib/ledger.js` `applyFactUpdates`）：冲突按章号记、与版本无关，同章重写换新版本照样冲突——旧补救指了条走不通的路。新文案给出合法修订通道：重写同章时从 `facts_updates` 省略已落账的键；正文表述确实变了，用 `novel_ledger update` 落到实际变化的章号并备注。`reason` 截断上限回归钉随放（250→320；截断语义不变，未截断值 1100+ 字）。
5. **细纲「必写场景」格式示例进技能页**（`skills/novel/SKILL.md`）：补一份可直接照抄的示例（括号拍与独立拍行两种写法），写明「摘要短语要逐字、拍不要求逐字」——把格式约束从错误信息回教前移到动手前。
6. **预设 persona 隐私清洗**（`lib/preset/novel-forge/agent.cordis.yml`）：去 AI 味铁律段中书内角色名换中性指代（不变量 12；该文件随 npm 包发行并部署到每个用户的 agent-presets 目录，属发行面）。

## v1.0.2 (2026-10-21)

### 代码审查轮：schema 漂移与回显一致性（1.0.2 复核）

1. **★ `novel_noai_scan` 补 `defaultword` 输出 schema**（`lib/tools/noai-scan-tool.js`）：第八维 `defaultword` 进了 `scanAiFlavor` 的返回，但工具 `output.schema` 的 categories 还停在七维、且 `additionalProperties:false`——宿主对工具输出做 lossless 严格校验，多一个键整次调用 `INVALID_TOOL_OUTPUT`，该工具上线后每次调用必炸（与 0.13.3 style / 0.13.7 summary / S1 propose 同族缺陷）。schema 补 `defaultword`（与 stock 同形 `score/total/hits:[{term,count,per1k}]`）。**两层回归钉**：`test/smoke.test.mjs` 一致性抽查改成「categories 返回键集 == schema 声明键集」的集合相等（不依赖 SDK，双向漂移即红）+ 真校验器用例把 `novel_noai_scan` 纳入 `validateJsonSchemaValue` 面。
2. **`phase` 动作回显归一后的阶段 id**（`lib/tools/project-tool.js`）：返回体此前回显 `args.stage` 原值，入参给旧别名（planning/drafting…）时回执说别名、盘上与审计记的却是归一 id（topic/writing…），两处对不上。改回显 `res.phase`。回归钉：`phase stage=planning` 断言回执 `stage==='topic'` 且落库同源。
3. **`platform` / `chars` 补未落盘守卫**（`lib/tools/project-tool.js`）：同批重构的 `phase`/`set_stage` 有「书目在并发里被删 → `written:false` → 抛未落盘」守卫，这两处漏了——mutator 见 `latest` 缺失返回 undefined 时静默返回缺 `charMin/charMax` 的成功回执。补同形 `if (!written) throw`，并在 `test/batch5.test.mjs` 锁死 `updateJson` 的 `written:false` 契约原语（mutator 返 undefined 绝不写盘、不凭空造文件）。
4. **简报草稿残留扫描的列举兜底**（`lib/briefing.js`）：`io.listNames?.(book).catch(...)` 依赖「可选链短路整条 `?.().catch`」这条反直觉特性，且漏掉「listNames 存在却同步抛」的形态。改显式 try/catch + `??`，三条失败面（方法缺失 / async reject / 同步抛）都收成「当没有」。回归钉：`test/briefing-draft-residue.test.mjs` 补「listNames 同步抛不崩」。
5. **文档口径对齐八维**：`novel_noai_scan` 描述、README/README.en 的「六维去 AI 味扫描」更正为八维（补「断章公式 / AI 默认值词」两项；`novel_style` 的六维文笔基线是另一码事，不动）。CHANGELOG「流程死锁」节编号从误写的 4–7 更正为 1–4。

### 写入形态、归属闭环与假阳性收窄（1.0.2）

1. **项目设置的读-改-写统一走冲突重放**（`lib/tools/project-tool.js` 的 `platform` / `chars` / `phase` / `set_stage`）：四处改为 `updateJson`（读时捕获版本、冲突重读重放），与 REST 面同形。旧实现读一次快照后整份回写、版本在写前一刻才 stat——与面板同期保存撞车时会覆盖掉窗口期内写进去的章节索引、会话归属与熔断计数。回显（字数区间 / 阶段看板）一律在**重读后的最新内容**上算。
2. **列表端按会话挑拷贝**（`lib/server-workspace.js` `scanAllBooks({ session })`、`lib/server-routes/projects.js` 列表与认领）：同名书在多工作区根下并存时，列表此前恒取根排序先到者当「这本书」，过滤用的 novel 与展示的 novel 不是同一份拷贝——会话名下那份不在首根时书会被整个过滤掉（面板空白），或显示 A 份章数、点进去读 B 份。现在与 `locateBook` 共用 `bookInSession` 选拷贝；无 session / 会话无归属时维持 cwd 根优先，同名书仍只出一张卡（副本数照旧标注）。
3. **预约式收尾取窄**（`lib/hook.js`）：【】推送标签与「配送/送达/取餐/出发+冒号」开场后，必须真钉了一个可指认的时点（数字或中文数字紧贴时间单位，或明晚/午夜一类时间锚）才判 announce。首版只要求「标签后跟若干非句号字符」，普通叙事（标签后接一句动作）会被误判成钩子——把「无钩」报成「有钩」等于放行一次真正的断章。
4. **面板字数输入框用服务端现值初始化**（`src/client/controllers/projects.js`、`src/client/state.js`）：`charsValue` 以详情 `charView.charLimits` 为初值，并区分 `undefined`（未拿到/未编辑）与 `''`（明确清除）。此前恒为空串，输入框却显示着盘上的区间——用户没改动就点「保存」会把自定义区间清掉，无报错无提示。
5. **上下文包结尾改截尾**（`lib/contextpack.js`）：「上一章结尾」装不下时保留**结尾**（新增 `clipTail`，标记前置为「前文截断」），不再截头把钩子与最后一句扔掉；截断标记计入 cap（此前实长为 cap+5，按剩余预算现算的区块会静默超支）；给前文摘要留次级保留额（只从结尾超出下限的富余里划），避免结尾先占位把摘要整块挤进 dropped。
6. **平台审稿读本书字数口径**（`lib/platform-review.js` `reviewForPlatform` 新增 `charConfig` / `charSource`，`lib/tools/audit-tool.js`）：字数条目按「本书自定义 > 投放平台 > 插件配置」判（与写章门禁同一个 `effectiveCharConfig`），文案写明数字出处。此前审稿只读静态平台档案——书设 3000–6000、平台番茄时，5000 字的正文在「写」这边通过、在「审」这边被判超长。黄金三章下限改为 `max(2500, 本书下限)`：自定义档高于 2500 时不许被顶回去（原实现是「只抬不压」，写死的 2500 反过来把自定义下限压低了）。
7. **字数口径回执引用真实参数名**（`lib/store.js` `charLimitsNote`）：自定义入口的提示写的是「传 `chars_min` 与 `chars_max`」，而工具 schema、REST、面板都只收单个 `chars` 字符串（"2500-3500"）——模型照回执传参会撞非法入参。改为 `chars: "2500-3500"`，`test/platform-persist.test.mjs` 加「回执参数名必须真实存在」回归钉。
8. **phase 回执回显归一后的阶段 id**（`lib/tools/project-tool.js`）：入参给旧别名（`planning`）时盘上落的是归一 id（`topic`）、审计行也记 id，返回体却回显入参原值——「回执说 planning、盘上是 topic」。改为返回 `res.phase`；`test/smoke.test.mjs` 加旧别名回归钉。

### 检测面假阳性收窄

1. **单 token 兜底不成立**（`lib/gate-metrics.js` `sceneMatched`）：desc 只抽得出一个 ≥2 字词时不再启用降级互证——判据会退化成「正文任意处出现该词」，把「漏场景」的警告静默吞掉（注释承诺的「两条短词须同时出现」此前没有代码保证）。
2. **破折号要求的否定守卫**（`lib/gate-metrics.js` `dashEndingNote`）：细纲写「章末**不得**用破折号收尾」时形状与要求型一致，会被反向读成要求、劝模型去违反自己的细纲。现在只在**命中跨度**内查否定（同一行里并列的「不许用句号收平」不误杀真要求），并要求句含祈使语气（只陈述不算硬要求）。
3. **段落规格不再倒挂**（`lib/audit.js` `paragraphSpecRange`）：下限 >4500 字的长章书此前输出「单段 170–150 字」，三个消费方（简报/批量起草/驳回文案）一起失真——上限钳住。

### 语句层面：抓得到「不通顺」，报得出默认值词（1.0.2）

1. **润色新增「言说动词的宾语被物件顶替」病灶**（`lib/polish.js` `findSpeechObjDefects`）：这类病句此前 100% 漏检——润色只认三类病灶（AI 味 / 段长 / 结论式短句），而「把账本喊了三条巷」在字面上一个禁用词都没有。病根是言说动词的宾语槽被物件顶了，读者按字面读会卡住。三件同时成立才判定（把/将字句 + 言说动词 + **范围补语**），缺一放行：「把他喊了回来」「把话说清楚」都是正常句，没有范围补语就不判；宾语含言说内容词（话/事/名字/消息/经过/原委…）也一律放行。141 章语料实测命中 2/141、零假阳性。
2. **去 AI 味新增第八维 `defaultword`**（`lib/noai.js`、`lib/data/noai-lexicon.json`）：AI 默认值词（动作与身体部位的默认选项）此前不在任何一维里——cliche 收的是长模板句，stock 收的是修饰词，而「摩挲」这类实词谁都能写一次。它必须**按密度计、不能命中即计**，因此配两道闸门：① 绝对计数 <3 不计分（「屏住气息」是正常写法）；② 篇幅 <800 字不计分（polish 逐段扫描时每段只有几百字，短样本上密度必然失真——不加这道闸门时，12 字里 1 次命中就是每千字 83 次、直接打满 100 分）。权重从其余七维按比例匀出，八维合计恒为 1。
3. **开书工具描述改成宿主真实能力**（`lib/tools/project-tool.js`、`AGENTS.md` 不变量 1）：`novel_project init` 只落 `novel.json`、不建五个空目录——此前被描述成「novel.json + 目录骨架」，与实现不符。原因是**宿主 `FileSystem` 接口没有 `mkdir`**，local 后端只在 `writeText` 内部递归建父目录，空目录创建不是公开能力。结论是这是正确行为而非缺陷：目录随首次写入自然出现，别为建目录破例用 node:fs、也别造占位文件。
4. **简报报书根草稿残留**（`lib/briefing.js`）：模型爱先用宿主 write 在书根写 `.draft-chN.md` 再搬进 `novel_write_chapter`——那一步绕过门禁、版本记录与账本联动，搬完还常常不删。简报每章扫一次书根的 `.draft*` 并告警，定位是**行为纠正**（指回 `novel_write_chapter`、点名「宿主 write」是错误动作），不是让模型去删它删不掉的文件。

### 流程死锁与纵深防御

1. **陈旧提案可以丢弃**（`lib/proposals.js` `discardProposal`、`src/client/views/project-detail.js`）：陈旧守卫拒下 apply 的文案让用户「请丢弃后重提」，而丢弃只收 `pending`、面板又只渲染 `pending`——照提示操作无路可走。现在 `superseded` 可丢弃，面板把它显示出来（标「已陈旧」、不给「应用」、说明为什么）。
2. **批量起草先读 body 再定位书**（`lib/server-routes/insights.js`）：`draft-batch` 的 `locateBook` 此前排在 `readJsonBody` 之前，`body.session` 完全不参与归属判据——书按 query/头定位、引擎按 body 锚定，多根同名书时两个会话口径分家。
3. **`body.book` 过 id 形状校验**（`lib/server-routes/session.js`）：会话轮换的书名要拿去拼读写路径（含认领时的写路径），与全站其它端点统一先过 `validBookId`。
4. **回退提示只打一次**（`lib/server-workspace.js` `locateBook`）：「会话在本书所有拷贝上都无归属」此前每个请求都 `console.info`，反复输出会淹掉真正的告警。

### 监控轮修复（1.0.2）

1. **W1 场景匹配约定入文**（`lib/tools/outline-tool.js`、`lib/chapter-commit.js`）：细纲工具描述写明「描述必须是正文里逐字出现的短语，（拍：…）括号内不参与场景匹配」；场景未覆盖的警告附带同一提示——治「逐字短语写进拍里」的系统性漏判（第 1 章覆盖仅 28.6% 的根因约定缺口）。
2. **W2 desc 全 <3 字兜底**（`lib/gate-metrics.js` `sceneMatched`）：keywordsOf 抽空时降级取 ≥2 字词，互证结构不变（仍需 ≥2 条命中）——治「谢谢，兄弟」这类短描述被 ≥3 字下限整条滤空的漏判（第 10 章「交接」场景）。
3. **W3 许可触发词扩展 + 否定守卫**（`lib/gate-metrics.js` `parseBanRules`）：PERMISSIVE_BEFORE_RE 增补 只称/只叫/只用/指称/名叫；调用点加否定守卫（触发词前 1–2 字含 不/勿/别/非/禁 时不按许可处理）——治「只用绰号指称某角色」被收进禁词表的误拦，同时防「不得只写「X」」被反向误放。
4. **W4 预约/推送式收尾**（`lib/hook.js`）：新增取窄模式——【】推送标签或「配送/送达/取餐/出发+冒号」开场的章末判定为 announce；普通时间陈述句不受影响。
5. **W5 ledger list 动作**（`lib/tools/ledger-tool.js`）：novel_ledger 新增 list——列出全部伏笔（id/埋设章/预计回收章/是否已收），治「伏笔 id 只在 setup 返回体里出现、事后 payoff 拿不到 id」的登记缺口。

### 提交链与熔断

1. **非成稿提交不再计入熔断**（`lib/audit.js` 新增 `nonDraftFloorChars` / `nonDraftNote` / `nonDraftRejection`，`lib/chapter-commit.js`）：阈值由 `minChapterChars / 4` 派生，取不到有效下限时为 0（不判定）。低于阈值的提交照旧驳回（机审判定不变），但不调 `recordRejection`、不落盘计数；审计行带 `nonDraft: true` 与 `nonDraftFloor`。熔断解除通道与 `force` 语义不变。
2. **驳回文案改为可执行信息**（`lib/audit.js` 新增 `paragraphSpecRange` / `PARAGRAPH_SPEC_MAX`、`auditVerdict`、`nonDraftRejection`）：段落过少的驳回写明按**空行**分段（单换行算同一段）、单段字数区间（下限由 `minChapterChars` 派生，上限 150）与全文应分段数；非成稿提交改用「这不是一章」文案，并回显段落数、非空行数、弯引号数、直角引号数。
3. **细纲的破折号收尾要求进 warnings**（`lib/gate-metrics.js` 新增 `dashEndingNote`，`lib/chapter-commit.js`）：细纲声明末段/章末须收在破折号上、正文末段未收在 `—` / `——` 时，写入本章返回的 `warnings`；只提醒，不阻断。

### 覆盖率与人物称谓

4. **覆盖率要素只取「本章必写场景」段**（`lib/contextpack.js` `declaredCoverageTerms`）：世界书关键词仅当出现在场景段（`本章必写场景` / `必写场景` / `本章场景` / `场景清单` / `本章场景清单`）时才计入要素；卷属、本章任务、禁止偏离项里的词不再进要素表。细纲无场景段时退回全文匹配（旧书口径不变）。
5. **写章与审阅共用已知称谓证据**（`lib/audit.js` 新增 `knownAddressCandidates`、`computeAudit` 新增 `castAliasSources`，`lib/chapter-commit.js`、`lib/tools/audit-tool.js`）：对全名未出现在正文的角色，`老/小/大/阿 + 姓` 候选只有在人物卡、语言基因卡或既往章节正文中出现过才计入覆盖（去姓短称仍无出处要求）。两处调用点都只在全名缺席时读卡，读不到降级为空证据。**证据分两层，不拼一锅**：档案证据按人归人（同书两个同姓人物共享同一个候选称呼，把所有人的卡拼成一个证据池，别人档案里写明的「人称老X」就会替这个人交卷、把真漏写吞成没漏）；既往正文没有归属信息，只能整体共享（这一点在代码注释里如实标为残留串味面，且覆盖率本来就是 warning 档、不参与驳回）。

### 上下文包

6. **上一章结尾按剩余空间截断，不再整块丢弃**（`lib/contextpack.js` `buildContextPack`）：保留上限取 `min(600, 剩余空间)`，剩余空间不足 `TAIL_FLOOR_CHARS`（160 字）才进 `dropped` 并给找回指令。原实现只有 600 字整块或 0 字两种结果。

### 会话归属定位（多工作区同名书）

1. **`locateBook(bookId, { session })`**（`lib/server-workspace.js`）：同一本书在多个工作区根下各有一份拷贝时，给了会话就优先返回该会话名下的那份（判据与列表端 `bookInSession` 同一函数）；会话在所有命中拷贝上都无归属 → 按根排序回退第一份（旧行为，不 404）；不带 session → 与旧版逐字节一致。
2. **读/写端点接会话**：章节目录、读正文、保存、一键修订、详情、要素、导出、删除、改名、克隆，以及会话轮换的「新会话工作区推导」与「自动认领书」两处，一律带会话归属判据（`requestSession` 为唯一取法）。
3. **客户端取数带会话**：章节目录 / 阅读器 / 听书播放器走 `withSession()`，保存把 session 放进 body。

### 提案制

7. **提案登记基线，apply 前校验陈旧**（`lib/proposals.js`）：提案文件与索引都写 `baseVersion`（登记时的 `latest`）；apply 先比基线，无 `baseVersion` 的存量提案退回「提案 `createdAt` 早于章记录 `updatedAt`」判定；陈旧提案标 `superseded`（提案文件与索引双写）、落 `propose/superseded` 审计并抛中文错误。`listProposals` / `readProposal` 输出 `baseVersion` 与 `latestVersion`。
8. **同章拒绝重复提案**（`lib/proposals.js` `submitRevisionProposal`）：入口快照 + 登记时复核两段判定；同章已有 pending 提案时抛「先在面板应用或丢弃」。
9. **`discard` 补 id 形状校验**（`lib/proposals.js` `discardProposal`）：与 read / apply 同款 `validProposalId`，阻断把非法 id 拼进提案目录写路径。
10. **apply 保住 gate 字段**（`lib/proposals.js`）：`chapterRecord` 的 prev 改传完整当前记录，契约指标重算返 null 时回落到上一版 gate。
11. **propose 工具补基线字段**（`lib/tools/propose-tools.js`）：返回体与 proposals 条目新增 `baseVersion`、`latestVersion`（integer，无值时不携带）。

### 字数口径（单一真相 + 本书自定义）

12. **字数区间的唯一真相在 `lib/store.js`**：新增 `PLATFORM_IDS`、`PLATFORM_PROFILES`（起点 2000–4000、番茄 1500–3000）、`parsePlatform`、`platformOf`、`parseCharsSpec`、`parseCharLimits`、`charLimitsOf`、`effectiveCharConfig`、`charLimitsView`、`charConfigSourceLabel`、`charLimitsNote`、`platformNote`。生效优先级 **本书自定义（`novel.charLimits`）> 投放平台（`novel.platform`）> 插件配置**；三档都没设过时 `effectiveCharConfig` 原样返回传入的 config 引用（默认行为不变是结构性保证）。`charConfigForPlatform` 保留为「只算平台档」的底层件，判定链一律走 `effectiveCharConfig`。
13. **平台数字不再抄第二份**：`lib/platform-review.js` 反向 import `PLATFORM_PROFILES`，番茄/起点的 `chapter-length` 判定值与文案（label/target/advice）全部由表生成——此前 store 与 platform-review 各抄一份字面量，正是「写审相反」的温床。段落规格同理：`lib/briefing.js` 与 `lib/batch-draft.js` 的内联算式改调 `paragraphSpecRange`，全项目只剩一份。
14. **★ 口径闭环到每一条链**（上一版只改了工具面两处，本轮补全其余六处）：写章 `novel_write_chapter`、写前简报 `novel_briefing`（含 D2 批量起草的 `draftSystem`/`buildBriefing`）、面板存章 REST `POST /chapters/:no`、面板批量起草 `POST /draft-batch`、提案 `novel_propose` 上下限、润色 `novel_polish submit`、细纲 `save_chapter` 的容量门禁与逐场景预算、`novel_audit` 的字数判定与默认平台审稿——全部按本书生效区间算。工具描述里写「以简报为准」，简报就必须报同一个数（旧状：简报说 2000–4000、门禁按本书档位判，模型照简报写完再被退稿）。
15. **`novel_project` 新增 `action=chars`（读/写/清除本书每章字数区间）**：`chars` 参数写「下限-上限」（认 `- – — ~ 、，/` 与空格），不传＝只读，空串＝清除；半套区间、非整数、越界（100–20000 之外）、上下限倒挂一律响亮报错且**不改坏已落库的值**。`init` 也接受 `chars`（与 `platform` 一起在第一次写盘落地，不留「书已建好、区间没落地」的窗口）。`status` / `platform` 回执一并带 `charMin`/`charMax`/`charSource`/`charLimits`（没设自定义时省略 `charLimits`，不送 null）。
16. **面板能设字数**：项目详情新增「✒️ 每章字数」卡（显示生效区间 + 出处，改数保存、一键清除自定义），建书表单新增选填的「每章字数」输入框——**开书时就收集用户的字数设置**（用户不答就不传，回落默认口径）。新端点 `POST /projects/:id/chars`（走 `updateJson` 读时版本 + 冲突重写、fence、审计行 `rest/chars`），`POST /projects` 建书接受 `chars`/`platform`（非法值 400 而不是静默丢弃），`GET /projects/:id` 回 `bookId`（目录名）与服务端算好的 `charView`（面板不重算优先级）。常驻 systemPrompt 与 preset persona 各加一条纪律：字数属于用户，开书先问，绝不替用户定、不拿上一本书的区间套用。

### 平台审稿

17. **判定项的窗口写进 label/target**（`lib/platform-review.js`）：`first-3-faceslap` 改为「前三章内本章须含打脸/逆转（窗口：本章全文）」并由 error 降为 warn；`first-1k-thrill` label 改为「前 1000 字窗口：给一个小爽点」。
18. **判定 value 不回显词表**（`lib/platform-review.js` 新增 `hitSummary`）：所有基于 `hitsOf` 的 value 只输出「命中 N 项 / 未检出」。
19. **番茄超上限改 error**（`lib/platform-review.js`）：`chapter-length` 在低于下限或高于上限时均判 error（数值取自 store 的档案表，见 13）；起点分支不变。

### 卷结构与阶段闸

20. **卷头支持开区间**（`lib/gate.js` `volumeRange`）：认「第 N 章起/开始/往后」（起头标记须收在行尾），返回 `to = Infinity`。`volumeSection` 两处一并收口：① 标题形状与 `phase-io.detectVolumePlan` 对齐（1–6 级、`#` 后可不带空格、7 个 `#` 不算），否则「卷结构过了阶段闸、方向闸却看不见」；② **区间重叠时取最后一个命中卷**——开区间未必排在大纲末尾（作者改了卷规划忘了给老卷头封顶，「卷一 1-100」+「卷二 71 章起」并存是常态），取第一个命中会让 71–100 章落在卷一，方向闸拿着错的规划段稳定报「你拐线了」，比没有闸更坏；规范大纲（区间不重叠）下两种取法等价。
21. **「卷一」写法认作分卷**（`lib/phase-io.js` `detectVolumePlan`）：新增「卷/幕/部/篇 + 序数」判据，**但锁在 Markdown 标题行内**——这一支没有「第」当前缀，放宽到正文就会把「这本设定集分 3 卷出版」当成结构信号、让阶段闸形同虚设（红绿实测：撤掉行锚点即误判）。带「第」的「第X卷」仍允许出现在正文任意位置（旧判据不动）。`lib/phases.js` 的阶段闸缺失文案列出被接受的写法清单。

### 诊断

22. **对白统计改认弯引号**（`lib/diagnose.js` 新增并导出 `countDialogue`）：主判弯引号，兼容直角引号与直引号；`openingScore` 与 `conflictScore` 共用同一口径（此前只匹配 `「」`）。

### REST 与会话归属

23. **`locateBook` 接受 `opts.session`**（`lib/server-workspace.js`）：命中拷贝中优先返回 `bookInSession` 名下那份；均不归属时按根排序回退第一份并打 `console.info`；不传 session 保持首命中即返回。
24. **会话取法收口成一份**（`lib/server-api.js` 新增 `requestSession(req, body)`）：POST body 的 `session` 优先，退回 URL 的 `?session=`。此前各域各读各的（GET 只读 query、POST 只读 body），面板漏带一处就悄悄落到**另一会话的同名拷贝**上。
25. **全部按书定位的端点都带归属**（`server-routes/` 的 chapters、projects、proposals、worldbook、insights、session 六域）：目录、读正文、保存、一键修订、详情、要素、导出、删除、改名、克隆、**每章字数设置**、提案队列/全文/应用/丢弃/清理、世界书四种方法、体检、诊断、批量起草、会话轮换与工作区推导、自动认领——一律走 `requestSession`。
26. **★ 面板 session 在唯一出口自动附加**（`src/client/api.js`）：`apiFetch` 对**书作用域路径**（`/projects/<书>/…`、`/worldbook/<书>`）自动附加 `?session=`，逐处补参数的写法退场——上一版只覆盖列表/详情，章节目录/阅读器/听书/保存/提案/导出/删除全都按根排序定位（书卡显示 A 拷贝 105 章、点进去读到 B 拷贝 103 章，删除还会删错那本）。裸 `/projects`（列表范围由 `sessionScope` 决定）与 `/projects/claim`（挂的是**动作段**不是书目名，会话走 body）显式排除在外。
27. **面板存章版本号走统一入口**（`lib/server-routes/chapters.js`）：由内联 `latest + 1` 改为 `versioning.nextVersion`（按磁盘文件名取最大版本）。

### 场景契约

28. **未声明 hidden 时给提示**（`lib/tools/scene-tools.js`）：`args.hidden === undefined` 时追加一条 warning；显式传空串不提示。

### 会话交接

29. **「创建新会话并交接」传错书键**（`lib/server-routes/projects.js` 详情响应新增 `bookId`，`src/client/controllers/projects.js` 改传它）：客户端把 `detail.id` 当 book 传给服务端，而 detail.id 是 novel.json 的内部 id（`nb_…`），`locateBook` / `requireBook` / 认领认的都是**目录名**。实测（某连载本，第 14 章交接）：新会话创建成功、落点靠旧会话注册表兜底，但 `claimed:false`，新会话面板书列表 **0 本**；同一次调用把 book 换成目录名后 `claimed:true`、列表 1 本。详情响应在 `...novel` **之后**补 `bookId`（目录名），`id` 旧契约不动。

### 文档与回归

30. **改稿通道边界统一为两条**（`lib/index.js`、`lib/tools/propose-tools.js`、`skills/novel/SKILL.md`、`lib/preset/novel-forge/agent.cordis.yml`）：自己动笔改稿（含机审驳回后重写同章）走 `novel_write_chapter`；登记待批提案走 `novel_propose`。删除「修改已存章节只能走提案」的表述。
31. **回归测试**：新增 `test/m15-coverage-scope-and-continuity.test.mjs`、`test/m15b-session-handoff.test.mjs`、`test/diagnose-quotes.test.mjs`、`test/volume-open-range.test.mjs`、`test/platform-review-fixes.test.mjs`、`test/platform-persist.test.mjs`、`test/char-limits-scope.test.mjs`（口径闭环 + 本书区间：写章/简报/提案/润色/审计五面同一数）、`test/proposal-guardrails.test.mjs`（陈旧提案两分支 + 同章去重 + discard id 守卫 + 称谓证据）、`test/helpers/plugin.mjs`（装插件共用载体，含造字工具）；`test/client.test.mjs` 增「书作用域请求统一带 session」与交接 `body.book` 两条**驱动真控制器**的行为用例（原 `test/m15b-session-handoff.test.mjs` 里读源码字符串的那条断言已按 AGENTS.md 换成行为测试）；`test/server-api.test.mjs` 增「会话归属定位」集成用例并把路由清单加到 28 条（R1 fence 全覆盖）；`test/batch5.test.mjs`、`test/logic.test.mjs`、`test/smoke.test.mjs` 随行为调整断言。

## v1.0.1 (2026-10-16)

### 修复版：机审/门禁假阳性三连修 + 字数口径对齐（20 章监控日志定型，全程零 force 写入）

1. **章末钩子检测扩展四类**（hook.js `detectHookKind`）：20 章监控累计 9 例漏检定型——
   ① 拟声收尾（同一拟声字连响 ≥2 次，如叩门/更鼓 cliffhanger；单字不认）；
   ② 省略型（指代主语+「没+言说动词」收尾，可带 ≤6 字宾语——「他没说。」「谁也没提…」）；
   ③ 宣告型（独立短句「来了。」「到了。」「找上门了。」，主语排除食物/天气等日常宾语）；
   ④ 在场型（「他就在。」「它还在。」）。全部取窄：宁可维持漏检现状，不制造假阳性驱动改稿。
   比喻类收尾（正则分不出比喻与平叙）明确不在范围，留给人工/模型自查。
2. **novel_audit 覆盖率词表取本章契约参与者**（tools/audit-tool.js）：有场景契约的章，
   词表与人物缺失判定的 castNames 优先取 `participants`（契约在场时它才是「本章出场」
   的真值），无契约回退工程 cast 全员——旧口径把全书人物名都算成本章要素，终章回看段
   列举的已完结人物全数误报为「要素字面未逐字出现」（单章累计 10 项误报）。
3. **内容门禁「死者复活」结账回看豁免**（content-gate.js）：死者在本章每一次出现都落在
   含结词指纹（「讫」/「一笔勾销」/「账已平」）的句子里时，降级为 `dead-character-mention`
   warning 请人工确认——整章回看账册逐页列举已完结账目（页脚「讫」句式）不再被判复活
   拦章；任一次出现不带结词则维持阻断（真复活仍拦）。
4. **机审字数口径写进简报**（briefing.js `charTargetSection`，抽为导出纯函数）：「本章
   字数目标」段新增口径说明——含标题全文、剥 markdown 强调标记后按非空白字符计数
   （标点计入；省略号/破折号各按 2 字符计），明确禁止自查自己剥标题或估字。监控
   实测自查与机审两种口径同稿差 45–76 字，「过下限但差目标」的判断随口径漂移，从此
   有唯一口径可对齐。

## v1.0.0 (2026-10-16)

### 里程碑版：引用规范 + 细纲契约对同义改写的完整支持（0.19.1 → 1.0.0 累计，两本样书全程验证）

#### 25 章完结本验证轮（0.19.1–0.20.0，含 v0.20.0 四项修复）

1. **引号规范链路**（punctuation.js `normalizeQuotes`，0.19.2）：直角引号「」『』在三个入口
   （写章/批量起草/面板人工保存）落盘前统一转国标弯引号“”‘’，计数进 `quoteConverted`
   返回值与 softWarnings——转换幂等、零信息损失；`proposeRevision` 归一化先于机审，
   提案与应用双链路同口径。某完结本迁移 1526 处直角引号即走此链路。
2. **场景标题别名**（gate-metrics.js `splitTitleAliases`，0.20.0）：细纲条目支持
   「标题｜别名1/别名2」与「标题（别名）」——同义改写场景从此可声明词面，
   `sceneMatched` 任一命中即算落实；aliases 同样进 desc 词互证豁免。
3. **hidden 人物出场剔除**（scene-contract.js，0.20.0）：场景契约 participants 里
   匹配「X不出场/不得出场/不得出现/不登场/不许出场」模式的人，从注入名单剔除——
   声明式防「参与名单把隐藏人物档案带进上下文」。
4. **提案应用重算 gate**（proposals.js `recomputeGateFor`，0.20.0）：apply 提案后
   契约指标按新版本正文重算并写入 `chapterRecord.gate`（含 at 时间戳）——
   版本演进与 gate 留痕不再脱节。
5. **简报注入未覆盖场景欠账**（briefing.js openGates，0.20.0）：写前简报列出全部
   `gate.missedScenes` 非空的历史章——欠账对下一章写作者可见，不再沉默跳过。

#### 20 章监控轮（本版新增，监控日志全程留痕）

6. **短别名同窗共现**（gate-metrics.js `proximityHit`）：2 字词面「落闩」在
   「门闩…咔…自己落了」里跨字拆写，连续 includes 必漏。判定放宽：
   2 字别名全部字符出现在 ≤12 字窗口内即算命中（声明即意图，宁松勿漏；
   叠字词去重后不足 2 字不判——单字共现过宽）。3+ 字别名仍要连续词面。
7. **预告式收尾钩子**（hook.js `foreshadow`）：「明日…就到了。」「账也还在等。」
   「是账还没落笔。」——账簿流/规则流网文的标准断章形态（6/6 章漏检）。
   模式取窄：需「明日/明早/天亮前」时间锚或「在等/还没落笔/还没到…日子」未落定措辞。
8. **元叙述（破墙）词检测**（audit.js `metaNarrative`）：正文出现「本章/读者/作者/
   这个故事」即警告——模型补写「故事本该这么写」级别的越权句，noai 六维抓不住，
   只有启发式能拦。
9. **目标字数达成率留痕**（gate-metrics `chars`/`targetRatio`）：gateRecord 落
   达成率（机审 chars 口径/机审同源目标值，非阻断）——「长期贴下限」从体感变数字。
10. **机审文本补 quoteConverted 展示**（writing-tools.js render）：结构化返回早有
    该字段、textBlock 漏显示——补齐（>0 显示转换数，=0 显示 0，与 quoteStyle 警告联动可读）。

#### 测试

`test/monitor-fixes.test.mjs` 14 用例锁定上述行为；全套 495/495 通过，
`npm run audit` 硬故障 0。

## v0.19.0 (2026-10-15)

### 六个防偏离 guardrail

针对「剧情脱离大纲 / 伏笔零登记 / 断章公式化 / 英文残留 / 数值口径漂移 / 自批不可见」
六类偏离，各补一道机制闸（全部「代码强制>提示词自觉」）：

1. **大纲方向闸**（gate.js `volumeSection` + `outlineDivergence` 纯函数；outline-tool
   的 save_chapter/approve 接线）：细纲与全书大纲本章所在卷规划段的 2-gram 重合度
   <0.15 → 可见性警告（不阻断——拐线可能是合理的创作演化，但要可见），同时提醒
   `save_book` 更新全书大纲。
2. **开钩登记闸**（content-gate `open-hook-unregistered` + briefing 跨轮重算）：章末
   检出语义钩但伏笔台账无本章 setup → 非阻断点名 + 下一章写前简报再次提醒——
   `foreshadow_setup` 从自愿调用变成每次开钩可见。
3. **断章公式维**（noai 第 7 维 `formula`）：章末「短宣言+叹号」直接计分 + 全文短叹号句
   占比两个口径计分。
4. **纯感叹收尾从钩子除名**（hook.js 删 `exclaim`）：拆除三处反向激励——content-gate 的
   「欠账未还禁开新钩」此前被一个叹号绕过、diagnose 给叹号 70 分、audit 文案把感叹列为
   合格钩子；书库画像换 `exclaimEndingRate` 独立维度（对标书叹号收尾章占比照样可量化）。
5. **英文残留阻断**（audit `latinRuns`）：连续 ≥4 英文字母机审拒收；
   单双字母（A 股/X 光/维生素 C）不误伤。TODO/FIXME 归机审、待补/待写归内容门禁，分层合理。
6. **数值口径漂移**（continuity `numeric-drift`）+ **批准通道归属**（`outlineVia` +
   status `approvedVia`）：短值数词归一化比对抓「十年 vs 十一载」两套并行（长叙述值不做，
   无分词器硬抽数词只会刷噪声）；approve 记 via 标记、status/面板 API 统计自批占比——
   先可见，面板人工批准通道后续补。

## v0.18.0 (2026-10-14)

### 用户报障三条：世界书首发报错 / 首稿字数不达标 / 第三章就「会话疲劳」（183 章监控数据修根）

外部用户（新书验证场景）回报三个症状，逐条在本地复现后定位，
**三条都不是门禁失灵，而是判据/口径本身错了**——用本机 7 本书 183 章的审计流水
（`test/tmp/firstdraft-full.mjs` 等四个分析脚本）做了标定与反证。

- **① 世界书：初次会话第一条红色报错**「世界书条目需要至少一个关键词，或 always:true 常驻注入」。
  复现：`novel_worldbook add` 只给 content 就抛。病根是**开书阶段要固化的天然是全书级设定**
  （题材定位/主线/金手指），本来就没有触发词，而 `always` 是可选布尔、要靠模型先想到它——
  常驻 systemPrompt 只带过一句「或 always」。按本项目老规矩（靠模型自觉的约束视同没有），
  这一步改由代码补位：`store.resolveWorldTrigger` 先从内容里挑**本书已知实体名**
  （cast ∪ 账本实体 ∪ 术语表 ∪ 已有条目关键词，只长者优先、单字不取，不凭空造 2-4gram），
  挑不到就转 `always:true`，两条兜底路都带**可见 warning** 并在 render 里转述。
  `normalizeWorldEntry` 的抛错分支保留给没有兜底通道的调用方（REST 面板/import）。
  顺带把 `novel_worldbook` 里 update/remove/import 的裸 `e.id === args.id` 比较统一成
  `sameEntryId`（历史数字 id 与 `'W5'` 字符串混存时，裸比较会静默删不掉/改不到）。
- **② 会话疲劳：第二章就误报**（文案「本会话已写 2 章，首稿均长 1459 字低于全书基线 2242 字的 70%」）。
  **量纲错配**：分子是首稿（门禁驳回前的裸稿），分母是全书**落盘**均值（被门禁顶到 ≥2000 的成稿）。
  门禁越起作用比值必然越低——「门禁正常工作」这件事本身被判成疲劳。本地复刻同形状
  （首稿 1197/1717 → 落盘 2046/2429）实测：比值 0.651 < 0.7，**第 1 章落盘就告警**；
  换成同口径（首稿 vs 首稿）比值 1.001，零退化。重写 `sessionFatigue` 判据（全部同口径）：
  ① 趋势（主判据）——本会话首稿序列后半 < 前半 × 0.75，样书实测均测到负斜率
  （四本样书：−24 至 −10 字/章，corr −0.80 量级），
  且换会话立刻回弹（两本样书换会话后首稿均值回弹 15%–95%）；
  ② 水平——本会话首稿均值 < **其它会话**首稿均值 × 0.7，且本会话 ≥3 章、参照池 ≥3 章
  （新书没有跨会话参照 → 不判，此时「换会话」零收益）；③ 连写 ≥8 章兜底。
  文案与面板横幅都标出口径「首稿＝门禁驳回前的初稿字数，不是成稿字数」——
  用户把 1459 读成了「放行了短章」，这本身是第二条报障的来源。
  `bookCharBaseline` 退成纯展示口径（不再当分母）。
- **③ 首稿字数：为什么第一次写就不达标。** 先立事实：**一次过率 79%**（151 章里 119 章首稿 ≥2000），
  失败集中在长会话后段（某连载本 ch75–104 首稿 558–1706，换会话后回到 1625–2233）——
  所以主因是 ②，不是细纲。但顺带查出细纲容量闸的判据与实测不符：
  旧口径 `场景数 × 480` 对首稿字数的解释力 **R²=0.033**（4 场景细纲实测 median 2087 字），
  拿它当硬闸在 151 章上**拦 35 章、误驳 22 章（63%）**，同时漏判 19/32 章真正写不够的，
  而且开的药方（「拆到至少 7 个场景」）打错靶子。换成 `场景数×300 + 拍×160`
  （拍＝描述里的动作分隔符，封顶 5）：**拦 15、误驳 2、精确率 87%**。
  驳回文案改成点名「哪几个场景只有一拍」+「还差几拍」，并明说**加拍比加场景有用**；
  过线但离目标远时 save_chapter 与写前简报各给一张**逐场景字数预算**
  （`sceneCharBudget`，按声明密度加权、合计贴住目标）——把「本章 3000 字」翻译成
  「这一场 ≈1350 字」，模型对前者无感、对后者可执行。召回只有 87%/41% 是诚实上限：
  剩下那半由会话退化造成，细纲层看不见它，硬拦只会误伤，交给机审与 ② 兜。
- **外部用户回采数据（0.17.1，单会话 20 章 / 3.5 小时 audit.jsonl）**
  ——这份数据同时验证并修正了上面三条：
  - 旧算法在早期章报疲劳、到后期反而沉默——它测的是「首稿与成稿的落差」而非疲劳本身；
    新算法在此形态下只出章数兜底、不出趋势/水平（已固化成 logic 用例）。
  - 细纲字数与首稿字数正相关：细纲 ≥1284 字之后首稿基本 ≥2000——把字数线翻译成
    细纲阶段的素材要求，比事后提醒更有效。
  - 章数兜底文案修正：章数只回答「上下文规模在涨、重开是零损失的成本控制」，
    退化与否归趋势判据（原文案「会稀释输出质量」删除，用例同步钉住）。
  - 世界书 `add` 抛错发生在写盘前 → 审计无痕迹、用户只看得见红字——补写盘前兜底与
    触发词自动推导（见世界书条目）。
- 用例：logic 新增/重写 9 条（疲劳新形状、趋势、水平参照、章数兜底口径、
  firstDraftByChapter、容量估算、逐场景预算、拍数封顶、世界书触发词兜底），
  smoke 新增 2 条端到端（世界书兜底三态 + 简报预算表），server-api 的疲劳用例改按新形状断言。
  测试 436。
- 附带：`novel_write_chapter` 的 `progress.session` 输出形状变更
  （`baselineAvg` → `bookFirstAvg` + `firstSeries` + `referenceChapters`），output.schema 与
  面板横幅同步；README 中英两版的疲劳判据行按新规则改写，并补「第一章就写不够字数」一行。

### 补洞：面板「💾 保存」接入同一套门禁

`POST /projects/:id/chapters/:no`（面板编辑器的保存按钮）
**不过任何一道判定**——任意字数（含空稿）都能落盘、登记版本，
机审/内容门禁/账本/审计全被绕空。修法分三层：

- **判定段只此一份**：把提交链的 ①→⑤.6（阶段门禁 → 细纲存在性 → 熔断 → 机审 →
  账本冲突 → 内容门禁 → 细纲契约指标）从 `commitChapter` 里**纯提取**成
  `runChapterGates()`，面板与模型/批量起草共用同一个函数——不在路由里另抄一份预检
  （抄出来的第二份一定在保护条款上漂移）。**写段留在路由里**：面板的版本号必须
  在 `updateJson` 的冲突重放里算（两个面板同时存同一章不能撞车，`并发提交书` 用例钉着），
  `commitChapter` 的写段没有这个重放。
- **面板只豁免流程门禁**（`stageGate: false`：该章细纲是否已批准）——那是管模型的，
  不该拦住人改自己的稿子；内容级判定（字数/重复/死人复活/泄底/占位符/账本冲突/熔断）
  一条不让。被拦下回 **409 `GATE_REJECTED`**（与 500 `IO_FAILURE` 分码，判据是
  `chapter-commit.js` 导出的 `isGateRejection`，新增门禁必须同步进去），面板把原文摆出来
  并给一次显式的「仍要保存（跳过内容门禁·记审计）」——`force` 只放行内容门禁/禁项，
  字数线、账本冲突、熔断连 force 也顶不开，文案如实说明。
- **同一条路上的三个缺陷一并修复**：① 空稿一存 → 0 字章节落盘 + 索引登记 + 版本 +1，
  现在 400 `EMPTY_CHAPTER`；② 面板每次 POST 都送 `第 N 章` 当 title，而 `chapterRecord`
  的 title 无兜底 → 存一次就抹掉一次真标题（文件名同样被改），现在不送 title、
  服务端沿用原标题；③ 面板落盘的 `chars` 直接数原文（含 `**`），与机审的
  「先剥 markdown 强调再数」不同口径 → 面板显示的篇幅虚高，现在取
  `auditResult.chars` 同口径。另外面板存章现在也走索引续建与
  `rest/chapter_save` 审计（带 `forced` / `blocked` 清单，放行了什么硬伤事后查得到）。
- 客户端：`apiFetch` 把服务端 `error.code` 挂到抛出的 Error 上（只抛 message 的话，
  分流就得靠正则匹配中文文案——那正是会静默漂移的写法）；`state.saveBlocked` 承载拦停
  原文，换章/换书/保存成功后复位。
- 用例：server-api 重写 R4（空稿 400 / 短稿 409 且盘上零残留 / 合格稿落盘 + 审计
  `actor=user` + `forced=false` + `blocked=[]`）、新增 R4b（标题不被抹）、R4c
  （占位符 409 → force 200 + 回显 + `content_gate_forced` 留痕）；client 新增
  「第一击不带 force、第二击才带」两段确认用例，并给 `scriptedFetch` 补**带 code 的
  失败响应**能力。REST 测试配置补 `minChapterChars`（不配 = 面板字数门禁在测试里
  永远不生效）。

### 并发竞态三根因修复

REST 层真后端回归（独立进程 + `createNodeFsBackend` + 真 http + 真 fetch，
`scripts/rest-real-check.mjs` 固化为 15 项可重复回归）暴露并发双开存同一章的竞态，
三个根因一次关死（`8ff781d`）：

- **写原子化**：`createNodeFsBackend.writeText` 原为裸 `writeFile`——O_TRUNC 中间态被并发
  `readText` 读到 → novel.json「不是合法 JSON（可能被手工改坏）」误报。改为同路径写互斥
  （校验-写-递增 seq 成为原子段）+ tmp+rename 原子替换，读侧永远看到完整旧版或新版。
- **追加原子化**：`appendLine` 适配器的「stat→不存在 create / 存在 read+replace」在并发下
  两请求都 stat 到 null → 后者 `FS_NOT_OBSERVED`；读同一版本 → `FS_STALE_VERSION`。backend
  新增原生 `appendLine`（锁内读-拼-原子替换），fsio 两适配器检测到即委托——宿主后端没有
  此方法走原逻辑，零行为变化。
- **重放接住 mutator**：`updateJson` 的重放 try 只包写步，mutator 内的守卫写撞并发
  （两边都从 latest=0 算出 v1，正文 create 撞车）直接炸成 500。现 mutator 抛版本类冲突也
  视同「别人先写了」接进重放（重算落下一空位），上限 3→8 加微退避。锁清理链
  `next.finally` 的 rejection 泄漏（业务全 200 仍 unhandledRejection）一并修掉。
- 守卫进 `npm test`：`test/rest-race.test.mjs` 用真 node:fs 后端直驱 handler
  （同步内存替身没有异步交错窗口，测不出竞态）。断言语义：并发下两个响应的落账顺序无保证，
  真语义是「版本集合连续无重复无空洞」。

### 面板保存不再驱动熔断（skipBreaker）：熔断是给模型执笔流程的闸

熔断防的是「模型无意识循环硬压」；面板保存是人有意识的编辑行为，解锁条件
（聊天里 `novel_outline approve`）对人工编辑不可达也无意义。`runChapterGates` 新增
`skipBreaker`（默认 false，模型/批量路径行为一字不变）：面板路径不推进驳回计数、
不受 tripped 拦截；审计行照记（`by:user`）。用例 `test/panel-breaker.test.mjs`
双向钉住：面板三连拦计数零推进；默认路径 3 驳后第 4 次照常熔断。

## v0.17.1 (2026-10-13)

- **英文版 README 入包**：`files` 白名单加 `README.en.md`——0.17.0 起仓库有两份 README
  （中文 / English 互链），npm 包此前只带中文版。
- **界面截图更新**：dark / real 两套共 12 张面板实渲染截图重新生成（`preview-ui.mjs`
  同步微调）；README「界面一览」引用的就是这套图。

## v0.17.0 (2026-10-13)


### 摘录路线修通：检索输出被宿主整次拒收 + 衔接被预算饿死

完整写章链回放（`scripts/real-turn-test.sh`）暴露两个断点，都在「用摘录代替整章 read」
这条路上：检索一调就被宿主整次拒收、衔接材料被预算整块挤掉——模型只能退回 grep/read
整章，上下文随之膨胀。

- **`novel_search query` 一调就被拒**：未打标块的 `tags` 归一成 `null`，而工具层
  `{ ...h, ...(h.tags === null ? {} : { tags: h.tags }) }` 里那个 spread 把 `tags: null`
  原样带了出去 → 宿主 lossless 校验判 `"value.hits[0].tags" must be a string` 并**整次调用
  拒收**。修法：`hits` 逐条只投影 schema 声明过的字段，`tags` 非空 string 才带键；
  `mode` 判定同步修正（`null` 不再算「有标签」）。
- 同族第二颗：bm25 的极小负分 `toFixed(3)` 得到 `-0`，宿主按 JSON 规范判
  `"must be a finite JSON number"` 同样整次拒收（`-0` 在诊断字段里显示为 `"0"`，
  隐蔽性强）。修法：铸造点 `finiteOr` 统一收敛（非有限记 0、`-0` 归一为 `0`），
  非有限的命中比例不进结果。用例拿宿主真校验器逐个喂 `0 / -0 / NaN / ±Infinity`。
- **衔接三块被预算整块饿死**（同一发会话的第二推力）：101 章书在默认 `contextBudgetChars=6000`
  下，7 张人物卡 + 7 张语言基因卡 + 12 条世界书吃掉 room 只剩 ≈113 字，简报当面写着
  「因预算丢弃：上一章结尾、原著锚段、全书大纲」——模型看不到上一章结尾，只能自己去
  grep/read 整章捞前文（18 次退路、上下文从 1.7 万一路爬到 18 万）。
  修法给「衔接」划**保留额** `min(1500, budget/3)`：随书规模线性增长的弹性区块
  （人物卡 / 语言基因卡 / 术语表 / 世界书 / 原著锚段）封顶在 `budget - 保留额`，装不下
  如实进 `dropped`；固定需求的衔接组（上一章结尾 + 摘要窗口 + 全书大纲）用得到保留额。
  **默认预算没动**。被裁的只有弹性区块（可用 `novel_worldbook list` / 契约白名单再得，
  而上一章结尾没有别的获取路径）。contextpack 优先级注释改为两层分配
  （硬需求 / 弹性 / 衔接）。
- 用例：`logic`「衔接保留额」（断言衔接两件套不得进 `dropped`、细纲与账本
  不受保留额影响、总占用不得越过预算）；`smoke`「检索命中的输出必须过宿主真校验器」。
  测试 420。
- **修后对照**（同一脚本、同一本书副本重跑）：

  | | 修前 | 修后 |
  |---|---|---|
  | 步数 | 38（跑完未落盘） | 16 |
  | 峰值上下文 | 189,025 | **87,069（−54%）** |
  | 宿主 read/grep/glob | 18 | **0** |
  | 工具被宿主拒收 | 2 | **0** |
  | 检索调用 | 断在拒收上 | 11 次全部返回 |

（峰值口径：cacheReadTokens + inputTokens，不含 completion 输出。）

  修后行为序列：`skill → project → briefing → search ×11 → outline/scene → write_chapter`
  ——摘录路线走通；检索索引随写章自动续建。遗留观察：峰值上下文仍随会话历史单调累积
  ——那是「换会话/交接」机制管的维度，与本轮三处修复正交；单次 completion 未再触发截断
  （`reason=completed`），支持「暂不做分段写章」的判断。技能按需加载（`skill(novel)`
  首步自调）在该链路上已生效；保留额仍然必要——简报本身要等 `novel_briefing` 返回。

### 数值铸造统一 / 衔接找回指令 / 写章链门禁（复核轮）

- **修实例 → 修类**：-0/NaN 同族雷在 style `normalizeZero`、retrieval `finiteOr`、
  library `round` 三处各自为战。统一收编进 `lib/json-numbers.js`：铸造点全走 `finiteOr`
  （非有限收 0、`Object.is` 归一 -0），新增 `jsonSafeIssues` 递归扫「待输出对象」的
  JSON 安全性（NaN/±Infinity/-0/undefined 全抓、带路径）。退化输入断言进 logic
  （空文本 style/library 指标）、library analyze 数值输出过宿主真校验器（smoke）。
- **丢弃给路**：衔接两件套被预算挤掉时，contextpack 生成 `recoveryNotes`（novel_search 摘录 / read 尾部 ~40 行，点名整章 read 是禁路），briefing 走 warnings 注入——不占包预算。坦白要带恢复路径，避免反过来变成逼模型自救的信号。
- **写章链门禁**：`read-turn-usage.mjs` 加 `--events` + `--assert` 模式（步数 >0、峰值上下文 ≤120k、退路读取 =0、宿主拒收 =0，越线 exit 1），real-turn-test.sh 的内联分析器收编为脚本调用。阈值调整须连同理由写注释。
- 测试 420 → 422（新增「数值铸造统一」「衔接找回指令」两条 logic 用例 + smoke 校验器扩 library analyze 路径），realboot 36/36。



### 熔断闭环收紧：不认 force、解除须真实改动、全程留痕

审计轨迹暴露两类绕过熔断的循环：`force` 硬压（force 放不了机审字数线，熔断后仍被拒绝，
只能无限重试）与「outline 微调 → approve → scene/save」三连清零续命。三刀堵死：

- **熔断不再被 `force` 放行**：单章路径 `chapter-commit.js` 与批量路径 `batch-draft.js`
  此前都允许 `force:true` 静默绕过「同章连续驳回 ≥3 次」熔断。现改为 `force` 只 override
  内容判定（细纲门禁 / 内容门禁 / 细纲禁项），不放开熔断；tripped 后 force 照样拒绝，
  拒绝发生在计数递增之前、不写盘。`circuit-breaker.js` 注释与 `breakerState` 文案同步。
- **approve 解除通道带细纲内容 sha1 指纹**（`approvals.outlinePrints`，按章存）：与上次
  approve 相同＝零改动重批，**不清零**并返回警告；**首次批准（无批准记录）同样不清零**——
  否则「存一版细纲 → 熔断后补一次 approve」就是一次免费解锁。
  真改 → 清零，若此前已熔断写专项审计行 `breaker/released_via_outline_approve`。
- **scene save 对比 `contractFingerprint`**（scene-contract.js 新纯函数，只含语义字段、
  不含 updatedAt——原 contractDigest 是人读摘要，只含人数当不了变化检测键）：原样重存
  **不清零**，tripped 时返回「熔断未解除」警告并写 `breaker/unchanged_save`；真改清零
  同样留痕（`breaker/released_via_scene_save`）。
- **写前自查字数口径对齐**：`novel_write_chapter` 描述新增自查提示（按插件字数口径——
  先剥 markdown 强调标记、再去空白）；CHAR_MARGIN（100 字）提为 audit.js 导出常量，
  自查线统一「≥ min+100 再提交」——机审退稿线是 min 且要求留余量，卡整线值仍会被口径
  抖动打回；`force` 参数描述收窄为「不放开熔断」。
- **测试**：commitChapter 级「tripped + force → throw、不递增、不写盘」；工具级
  「approve/scene 改了才清零、原样重存带警告」；批量 planDraftBatch 用例改为 force 放行
  未批准细纲、但不放行熔断。

### 细纲契约段书级策略（strict / warn）+ backfill 粗纲补契约段

容量门禁与契约指标（场景覆盖率 / 禁项拒绝）全部「有「## 本章必写场景」段才算」——
无段细纲此前是**静默旁路**。按书级 `novel.outlineContract` 分档落地：

- **strict（新账新办法）**：init / import（`defaultNovel`）与 clone 新建的书默认
  strict——save_chapter 缺段（`outline/rejected_contract` reason=no_section）或有段
  无条目（reason=unparsed）直接驳回并教格式（「- 标题：描述」，每场景 3–5 拍）。
- **warn（旧书软着陆）**：存量书无字段缺省 warn——不拒稿，但返回 note 指路 +
  审计留痕（`outline/no_contract_section` / `outline/contract_unparsed`）；旁路从
  静默变显式，留痕出现率决定存量书要不要手动升 strict。
- **解析口径单源**：gate-metrics 新导出纯函数 `outlineContractCheck`（与
  sceneCapacityShortfall 共用同一份 sectionOf/parseScenes，判定不许漂移）。
- **backfill 补契约段**：roughOutline 生成的回补粗纲带「## 本章必写场景」段
  （开场复现 / 章末收束两条确定性场景，不编造中间拍）——导入书一并纳入容量门禁
  与覆盖率指标。
- **防线分工**：散文行会被 parseScenes 当成 1 个场景（标题=整行），默认配置下
  先被容量门禁接住（480 < 2000，「拆到 N 个」驳回）；strict 的
  格式教学兜住空段与低下限情形。
- **测试**：strict 两分支 + warn 留痕 + 克隆书 strict 戳 + roughOutline 契约段断言；
  smoke 加 `setOutlineContract` helper，与细纲格式无关的用例打 warn 保持原意图。

### 面板样式审查修复

- **`--nf-elev-*` 阴影变量改注面板根**：原写在 `:where(:root, body)` 上，被「每条规则
  必须以面板根限定」护栏测试拦下；改注 `[data-dsh-novel-forge-panel]` 后，深色补丁
  （`:where(body[data-ds-dark-theme])` 权重 0）与浅色同特异性、靠后声明压过浅色，
  面板内所有 `var()` 引用照常继承，styles.js 回退值继续兜底。
- **prefers-reduced-motion 补 `[data-nf-tap]:hover`**：悬停抬升 `translateY(-1px)`
  此前不在 `transform:none` 清单里，与该行「位移与过渡都停」的注释自相矛盾；现已归零。
- **死代码清理**：`accentHover` / `onFill` / `sectionTitleStyle` 三个无引用导出删除
  （Section 的区块标题样式以 ui.js 内联为准）；`card` 的「不用阴影」旧注释随层级化
  改版一并更正。
- **前景金改双档主题变量 `--nf-accent`**：单一 `#e0890f` 作文字/焦点环在浅色下仅
  ≈2.7:1（<3:1），深色 ≈6.4:1——金是中亮度色，单一值无法两主题同时过 4.5。
  css.js 在面板根注入浅 `#a86200`（≈4.7:1）/ 深 `#f3a62a`（≈8.6:1），
  `color.accent` 指向 `var(--nf-accent, #a86200)`：文字、chip、accent 按钮、
  焦点环、品牌块一次全修，主题切换实时生效（var 随 `body[data-ds-dark-theme]` 换档）。
- **主按钮改深字压金**：白字压金渐变在两主题都 2.3–2.7:1（<4.5:1）；新增
  `color.onGold = #231303`，rest/hover/active 三态 5.1–8.8:1 全过，亮金渐变不动；
  头部品牌图标块同改 `onGold`（深色主题下白图标压亮金仅 ≈2:1）。

### 全书监控八项发现修复（导入旧书回归）

- **细纲禁项范围限定括号不再误杀整章**：排除行里
  「（只推进到"X"）（仅限"Y"）（止于"Z"）」类括号是禁令推进程度的说明，不是禁词本体——
  在括号跨度内独立提取引号词归条件型（主循环的括号开启符会吞掉紧随的开引号，须剥到
  首个引号再匹配）。放宽方向是「少禁」：漏禁缓降、误禁拦章。
- **对话占比计入直引号**：`dialogueRatio` 正则补 U+0022——插件的写作规范要求对话用
  直引号，此前直引号对白不进对话占比统计。
- **mapWithConcurrency 自兜异常**：fn 同步/异步抛错以 Error 实例占位收进 results，不再
  依赖调用方自带 try/catch（导出函数裸调一个抛错 fn 就炸整批的坑）；调用点映射回章级
  失败形状，测试补同步抛错回归。
- **章末钩子检测补两类强钩子**：倒计时式宣告与打断式收尾——陈述句收口的教科书
  cliffhanger，旧四模式全检不出。模式取窄：只认明确的倒计时/打断措辞，宽松化会制造
  假阳性驱动无谓改稿。
- **场景契约跨章提醒**：novel_outline save_chapter 结果带出上一章契约的禁项与隐藏人物
  （延续则重申、解除则放行——把「靠模型自觉记」变成显式决定）；无上一章契约时不打扰。
- **字数目标 85% 硬约束**：写前简报加「不足目标 85% 不许收尾」；机审下限只是拒绝线。
- **要素警告措辞降误导**：「字面未逐字出现（同义改写不算缺失，请人工判断）」——字面
  includes 匹配下同义改写必然误报，语义匹配纯本地做不到，先如实说明。
- **人称混用改判「段落叙述声音」**：引语里的他/她是角色在说话（剥对话跨度）；叙述句首的
  「他」也常是第一人称笔法（「。他把钥匙放到桌上」是转述，甚至可有整段无「我」的交代段）
  ——回归抓出按章数代词必误报。改为「连续 ≥3 段句首他/她且段内无我」与第一人称
  并存才算混用；多视角真混用（整段成串）仍报。

### 源码注释匿名化（发布卫生）

`lib/` 与 `src/client/` 是随 npm 发布的面，其中 16 处注释带具体书稿的书名（书名 / 书内
人名 / 书内原句例证 / 面板克隆占位符示例）。全部替换为中性指称（某连载本 / 某完结本 /
某导入书 / 某章），机制性数字原样保留；`lib/client.js` 是
esbuild 产物，随源码改动重建。`scripts/` 与 `test/` 不在 npm `files` 内未动——那里的
书名是运行参数与测试数据，改动会破坏可跑性。

## v0.16.3 (2026-10-12)

### 输出预算纪律（回应 discussion #3：200 章后「输出token超过预算」）

- SKILL.md 首要原则新增第 7 条（工具回合零前置说明：调 `novel_write_chapter` 的回合开头
  直接调工具，前置说明放落盘后的收尾汇报）与第 8 条（回溯用摘录不整章读：优先
  `novel_search` 摘录 / `novel_ledger status_at`、`timeline` 时点值）。第 8 条同时注明检索词的
  参数名是 `q`（`action:query`）——文案口径与工具契约对齐，别让模型照着文案去传 `query:`。
- 写前简报新增注入段「输出预算纪律（回合怎么开）」——与收尾纪律同族：回合开头的大段
  前置说明 + 回合内整章 read 前文，都会挤占写章工具调用的输出预算（长篇实测：97 章新会话
  第一回合 in_tok 13 万级触发 compaction；前置说明 + 正文挤爆预算 = 工具调用中途截断）。

### 前文可见性：摘要窗口修到根上（上面那条禁令的落脚点）

- **旧实现只注入第 1–10 章**：`lib/contextpack.js` 的 `summaries.slice(0, 10)` 取的是升序数组
  的**前**十条——写第 200 章时第 11–199 章在模型视野里全部不存在，能看到的只有上一章结尾 600 字。
  它为了衔接只能自己整章 `read` 前文，in_tok 因此堆到 13 万级，反过来又压小单回合输出预算。
  所以「回溯用摘录不整章读」在窗口修好之前，要的是模型放弃它唯一的自救手段——按本项目
  「代码强制 > 提示词自觉」的主线，那是提示词补丁，不是修复。
- **现在给「开篇 + 最近」窗口**（开篇留 2 章保人物第一印象，其余 8 个名额给最近章节），区块名
  显式标注非全量，中间留一句 `novel_search` 找回通道。200 章书实测第 200 章可见章号
  `1,2,192,193,…,199`（旧：`1..10`，即 189 个近期章全部不可见）。
- **合成一个区块**：旧的逐行 push 让同一个 `<<前文章节摘要>>` header 重复 10 遍（实测区块数
  10 → 1，同名 header 开销 100 字 → 21 字），更糟的是预算耗尽时按 push 顺序丢掉的是**数组尾部**
  ——恰好是最接近当前的那几章，裁剪方向整个是反的。现在单条超长就地截断（不整行挤掉），整块
  装不下时从**头部**淘汰（开篇先让位，最近一章绝不许掉队），完全放不下才如实进 `dropped`。

### 受众门控：会话纪律段不再进批量起草的提示词

- 「待批提案／交付纪律／输出预算纪律」三段管的是「会话执笔人怎么发起调用、怎么收尾、怎么报数」。
  `buildBriefing` 新增 `audience`（默认 `'session'`；值写错 fail-fast 报错，不许静默退化成
  「没有纪律段」），D2 批量起草传 `'batch'`——那里的读者是旁路引擎的单次补全（`draftSystem`
  第 1 条硬要求就是「只输出正文，不要任何解释/前言」），手上没有任何 `novel_*` 工具可调用，
  也不向用户汇报。把「每一步直接发起调用」拼进它的提示词，等于指挥它去调它调不到的工具
  （诱导假工具调用），还每章白烧输入（200 章书实测三段共 620 字/章，一批 40 章就是 2.5 万字）。
  上下文包仍只有一个实现，变的只是给谁看；写作规格（「本章字数目标」）与上下文告警两条路径
  一致，未受影响（实测两边 `warnings` 完全相同）。
- 「输出预算纪律」段补上它的前提：前文由简报给够（上一章结尾 + 开篇与最近摘要），不再是一句
  没有出路的禁令。
- 测试 413（较 0.16.2 的 408 +5：本轮 4 条 + 「输出预算纪律」段自身那条同轮落地）。本轮四条：
  摘要窗口与淘汰方向（logic）、受众门控（logic）、批量起草提示词真跑抓取
  （batch5——断言**实际发给引擎的 prompt** 里没有那三段、仍有字数目标，不 grep 源码）、
  SKILL.md 第 7/8 条常驻断言（smoke）。四条都做过红绿双向验证：换回 HEAD 的旧实现必须红
  （旧 contextpack → 「实得 10 个区块」「最近一章优先保住」红；旧 batch-draft → 「待批提案不该
  出现在起草提示词」红；旧 briefing → 「必须带输出预算纪律段」红；旧 SKILL.md → 第 7/8 条断言红），
  换回新版全绿。

### 回合预算纪律常驻（投放面收口）

- 上面两条纪律原先只写在 SKILL.md 与写前简报里，**两者都晚于病发时刻**：宿主的技能是按需加载的
  （`dsh-tool-skill` 常驻只有目录里的 name+description，正文要模型自己调 `skill` 工具才拿到），
  简报更要等 `novel_briefing` 返回才进上下文——而「回合开头先写一大段前置说明」发生在第一个工具
  调用之前。管得住那个时刻的只有常驻段。
- `lib/index.js` 纪律清单新增**第 21 条**（约 130 字；实测常驻段 3253 字 → +4%）：产出长文本的
  回合开头直接发起第一个 `novel_*` 调用、解释留到落盘后的汇报里；回溯用 `novel_search` 摘录与
  `novel_ledger` 时点值，不整章 read 正文。
- **不往 preset persona 复制**：persona 要走 `preset-deploy` 版本升级、只覆盖用预设的会话，
  与常驻段收益完全重叠。`smoke`「回合预算纪律常驻」钉住这条判断（含"必须是清单第 21 条"，
  编号断号=被覆盖过）。

### 索引新鲜度变成代码强制（让「用摘录代替整章读」真的做得到）

- 规则 8 让模型别整章 read，前提是**索引跟得上**：索引缺章 → 召不回 → 只能回去捞正文。
  量化：某 101 章完结本全书正文 22.0 万字，按中文约 1.6 字/token 折 ≈ **13.8 万
  token**——与故障记录「in_tok 13 万级」同量级；而插件侧只喂了 6,751 字简报。整章捞正文才是
  那 13 万的来源，索引跟不上就是它的诱因。
- **写章落盘后自动增量续建本章**（`lib/chapter-commit.js` 提交链，会话与批量起草共用同一链）。
  建索引逻辑收口成 `indexStore.indexChapters` **单一实现**，`novel_search build` 改为调它——
  原先长在工具 execute 里，想在提交链复用就得抄第二份，抄出来必然在「标签保留 / 越书路径收口 /
  全量时清删章幽灵块」三条保护上漂移。`indexChapters({ full })`：只有全量才清删章的旧块，
  单章增量不碰别章（用例专门钉了这条）。
- **回执必须可见**：`novel_write_chapter` 新增 `indexNote`（同步 output schema 与 render），
  成功给「已续建 N 块 / 全库 M 章 / K 块」，降级给原因并指路 build；建索引失败**绝不**把成稿
  报成失败（与 saved 审计同一档——假阴性会诱导调用方重试，批量路径重试出的是重复版本）。
- **简报点名落后多少章**：`novel_briefing` 只读探测索引（`create:false`——简报绝不凭空造库），
  索引不可用或缺章时告警「先 build 再摘录，别整章 read」；build 之后告警自愈。
- 用例（`smoke`）：「索引自动续建」一条覆盖 落盘后不 build 即可召回 → 删库后简报必须点名 →
  build 后自愈 → 增量不误伤别章；红绿双向：停用自动续建 → 「落盘后必须自动续建索引」红；
  改掉第 21 条标题 → 常驻断言红。⚠️ 第一版把降级分支写成「凡未更新就 return」，会把
  「自动续建根本没跑」吞成假绿——已收紧成只允许运行时能力（无 sqlite / 后端不给真实路径）
  这一种早退。全量 418 绿（0.16.2 的 408 → +10，含 headless 修复批的回归钉）。

### 暂不做：分段写章 / 草稿缓冲（记录依据，不是遗忘）

- 曾考虑给 `novel_write_chapter` 加分段 append，治「一次输出整章被截断 = 整回合白跑」。
  实测数据不支持这个前提：插件侧输入约 6k token（简报 6,751 字 + 常驻段 3,253 字），
  一章 2,180 字 ≈ 1.4k token 输出，远没贴到单回合输出上限——截断是**输入侧**把预算挤掉的
  结果，而输入侧已由摘要窗口 + 受众门控 + 索引自动续建三件事修掉。
- 分段要连带动四件事：熔断计数语义（半章算不算一次驳回）、悬挂草稿寿命管理、面板要显示
  「未完成」态、批量路径不得读到半章。复杂度远大于当前收益。
- 判据待复测：账户额度恢复后跑一次写章回合量 in_tok；若已降下来却仍报输出超限，
  那时再上缓冲。

### headless 不再整块挂起：宿主服务改走数组 inject 独立 fiber

- 缺陷：`dsh --profile headless` 上 `dsh-novel-forge: pending (waiting for services:
  sessionController, workspaceController)` + `warning: 1 entry did not activate`——主插件顶层
  `inject` 硬声明了这两个宿主真名，headless 没有它们，cordis 数组 inject 又没有可选语义，
  于是 **20 个 novel_* 工具 + 面板在 headless 上整块消失**。讽刺的是
  `probeSessionCapabilities` 早就写了「逐名 try/catch、拒绝式代理安全降级」的可选链，
  却被 mount 挡在门外，那段降级代码永远轮不到执行。与 `'skills'` 同一课
  （skill-registration.js：数组 inject 无可选语义，要用独立 fiber，父插件不受牵连）。
- 修法：真名从顶层 `inject` 撤下（顶层只留确实存在于各 profile 的服务），改在 `apply()` 里
  用数组形式 `ctx.inject([name], cb)` **各建一条独立 fiber**（不是一条数组要两个名字——
  宿主哪天只给其一，能力也应点亮一半，轮换面本来就是两段各自尽力），回调把服务写进 holder，
  REST 逐请求重读。`ctx.inject` 的返回值（Disposable）**不得接住**——接了迟早被 `using`，
  插件退出时连 fiber 一起释放（测试里把这条路堵死）。
- 探测契约同步收紧：`probeSessionCapabilities` 只认 fiber 交付的**真名**服务，不再按候选名
  peek——唯一的例外候选 `'sessions'` 是浏览器面假体（有 create 但建的是内存 session-N，
  宿主面板可见、磁盘无目录、工具拿不到工作区），旧实现会把它当能力「成功」开出不可用会话。
  holder 声明失败（`probeError`）与拒绝式代理都进 `detail` 留痕，探测路径上一个字符都不许
  未加防护地直读（68cb694 的同类缺陷）。R-轮换-0 用例按新契约重写，假体陷阱钉死。
- 修复前后对照：`1 entry did not activate` + `pending (waiting for services: …)`
  两条全消失，session 事件正常、进程走到模型调用；realboot 36/36 全绿（新增 MOUNT 层：S11a/S11b 计分、S11c 留痕），
  realboot 新增 **MOUNT 层**（S11a 前置：headless 真的完成启动，防「没有 pending 行」空判 /
  S11b 本插件不再 pending / S11c 模型侧 402 留痕——余额故障与本层无关）。

### 摘录路线修通：检索输出被宿主整次拒收 + 衔接被预算饿死

完整写章链回放（`scripts/real-turn-test.sh`）暴露两个断点，都在「用摘录代替整章 read」
这条路上：检索一调就被宿主整次拒收、衔接材料被预算整块挤掉——模型只能退回 grep/read
整章，上下文随之膨胀。

- **`novel_search query` 一调就被拒**：未打标块的 `tags` 归一成 `null`，而工具层
  `{ ...h, ...(h.tags === null ? {} : { tags: h.tags }) }` 里那个 spread 把 `tags: null`
  原样带了出去 → 宿主 lossless 校验判 `"value.hits[0].tags" must be a string` 并**整次调用
  拒收**。修法：`hits` 逐条只投影 schema 声明过的字段，`tags` 非空 string 才带键；
  `mode` 判定同步修正（`null` 不再算「有标签」）。
- 同族第二颗：bm25 的极小负分 `toFixed(3)` 得到 `-0`，宿主按 JSON 规范判
  `"must be a finite JSON number"` 同样整次拒收（`-0` 在诊断字段里显示为 `"0"`，
  隐蔽性强）。修法：铸造点 `finiteOr` 统一收敛（非有限记 0、`-0` 归一为 `0`），
  非有限的命中比例不进结果。用例拿宿主真校验器逐个喂 `0 / -0 / NaN / ±Infinity`。
- **衔接三块被预算整块饿死**（同一发会话的第二推力）：101 章书在默认 `contextBudgetChars=6000`
  下，7 张人物卡 + 7 张语言基因卡 + 12 条世界书吃掉 room 只剩 ≈113 字，简报当面写着
  「因预算丢弃：上一章结尾、原著锚段、全书大纲」——模型看不到上一章结尾，只能自己去
  grep/read 整章捞前文（18 次退路、上下文从 1.7 万一路爬到 18 万）。
  修法给「衔接」划**保留额** `min(1500, budget/3)`：随书规模线性增长的弹性区块
  （人物卡 / 语言基因卡 / 术语表 / 世界书 / 原著锚段）封顶在 `budget - 保留额`，装不下
  如实进 `dropped`；固定需求的衔接组（上一章结尾 + 摘要窗口 + 全书大纲）用得到保留额。
  **默认预算没动**。被裁的只有弹性区块（可用 `novel_worldbook list` / 契约白名单再得，
  而上一章结尾没有别的获取路径）。contextpack 优先级注释改为两层分配
  （硬需求 / 弹性 / 衔接）。
- 用例：`logic`「衔接保留额」（断言衔接两件套不得进 `dropped`、细纲与账本
  不受保留额影响、总占用不得越过预算）；`smoke`「检索命中的输出必须过宿主真校验器」。
  测试 420。
- **修后对照**（同一脚本、同一本书副本重跑）：

  | | 修前 | 修后 |
  |---|---|---|
  | 步数 | 38（跑完未落盘） | 16 |
  | 峰值上下文 | 189,025 | **87,069（−54%）** |
  | 宿主 read/grep/glob | 18 | **0** |
  | 工具被宿主拒收 | 2 | **0** |
  | 检索调用 | 断在拒收上 | 11 次全部返回 |
  | 第 102 章 | **未落盘** | **v1 落盘 2,499 字** |

  行为轨迹变化才是重点：修前检索一拒收就改用 `grep "冬至"` 命中 95 处、再 read 整章；
  修后序列是 `skill → project → briefing → search ×11 → outline/scene → write_chapter`
  ——摘录路线真的走通了。落盘过程中门禁按设计拦了两次（机审 1,960<2,000 带定向补字配额、
  细纲禁项「添灯的那位」），第三次通过，回执同时打出
  `检索索引已续建：第102章 8 块（全库 102 章 / 742 块）`。
  遗留观察：峰值上下文 8.7 万仍不算小（11 次检索回执 + 会话历史单调累积），
  那是「换会话/交接」那条机制管的维度，与本轮三处修复正交；单次 completion 峰值
  25,692 未再触发截断（`reason=completed`），进一步支持「暂不做分段写章」的判断。
- 附带收获：这发会话第一步就自己调了 `skill(novel)`（2,627 字进上下文），说明技能按需加载
  在真实写章链上确实发生——之前担心的「纪律到不了首回合」在这条路径上不成立；但保留额
  与常驻第 21 条仍然是必要的，因为简报本身要等 `novel_briefing` 返回。

## 0.16.2 (2026-10-10)

### 会话交接全自动（realboot S10 新增 11 项检查，29/29 全绿）

- **交接摘要直发**（用户钦定）：创建新会话后由服务端直接把交接摘要 prompt 进新会话
  （mode:queue，点开即写，不手动粘贴）；prompt 失败不吞创建结果（promptError 如实上报，
  剪贴板兜底只在未 prompt 时生效）。
- **延迟归档**（用户钦定）：`deferArchive` 跳过 create 内联归档——客户端先跳进新会话，
  再调新增的 `POST /session/archive` 补归档，躲开「归档当前会话 → 宿主 clearMain 踢回
  首页」的竞态；归档路由带 fence/形状校验/全局限流，宿主无 archive 能力 501 指路手动。
- **自动认领书**：create 带 book 时把新会话 id 写进 novel.json.sessions（locateBook→
  updateJson→addBookSession，幂等）——跳进新会话面板立即见书，不用先跑一次工具触发补录。
- **跳转前先渲染反馈**：openSession 之前先 notify 落 notice（面板随即卸载，同步赋值
  来不及渲染，表现为「点了没反应」）。
- **prompt 直发修复**：宿主 typert host 面 `prompt(request, signal)` 的 **signal 是必传
  第二参**（宿主实现裸调 `signal.throwIfAborted()`，不传 = TypeError "reading
  'throwIfAborted'"，交接摘要直发整条链静默降级成复制粘贴）。补 `new AbortController().signal`
  （queue-and-forget 无取消方，给常驻未 abort 信号）；单测桩按 AGENTS「替身镜像宿主」补第二参
  并断言 `instanceof AbortSignal && !aborted`。
- realboot web 层新增 S10 会话交接全自动链：create+handoff+deferArchive 真容器端到端
  （命名 书名-YYMMDD / prompted / claimed / accounted / novel.json 磁盘对账 / 新会话面板立即
  见书 / /session/archive 归档成功 / 归档不存在会话不假成功）。

## 0.16.1 (2026-10-09)

### 会话交接修复（403 用例全绿）

- **命名（用户钦定）**：新会话 `《书名》续写` → **`书名-YYMMDD`**（如 `samplebook-261009`）——归属一眼可见，按名称排序即按时间排序。
- **创建时直接带 `workspaceId`**（types.d.ts 实证 `SessionCreateRequest = { workspaceId?, cwd?, … }`）：注册表命中工作区时，首个 create 形状为 `{ workspaceId, cwd }`——**宿主在创建时就完成工作区登记**，绕开事后 attachSession 的两个失败点（新会话 header cwd 校验、持久化滞后）。此前「创建后插到原会话旁边」的链路依赖创建后的 cwd 正确，任何一环失败侧栏就看不见。
- **建完直接跳进新会话**（用户钦定：点完按钮就落在新会话里，不落在「选择工作区」空白页）：经宿主 `uiWorkspace.openSession` 导航；导航失败不吞创建成功的事实（notice 仍给出会话名，可手动打开）。
- **登记终验**：响应新增 `accounted`（重读注册表确认新会话真的进了某个工作区分组——GUI 侧栏可见的唯一判据）与 `title`（真实命名结果）；面板通知直接显示会话名，`accounted:false` 时明示「侧栏暂未登记」。
- 新增 R-建会话-11（workspaceId 优先形状）+ 命名断言更新。

### 0.16.0 复核跟进

- MCP 通道补 `readBytes`（createNodeFsBackend）：docx 导入此前在 MCP 直连必炸
  `ctx.fs.readBytes is not a function`（宿主 dsh-fs 有该原语、node 后端漏了）。与宿主
  契约同语义：maxBytes 必传、先 stat 校大小超限 FS_TOO_LARGE 拒绝而非截断。补两条
  用例：字节逐个一致 + 超限拒绝；novel_import .docx 经 MCP 通道 preview 全链。
- docx 数字实体越界码点（`&#x110000;`）原样保留，不再抛 RangeError（负数此前已被
  正则挡住）；合法数字实体（`&#x41;`/`&#66;`）照常还原，有单测钉住。
- 批量 resume 防双跑：检查点 `status === 'running'` 且 startedAt 距今 10 分钟内 →
  409 BATCH_RUNNING（面板按钮按 status !== 'done' 就显示，双跑会对同章各落一版、
  白烧配额）；startedAt 缺失/损坏或超过 10 分钟（web 重启残留）放行。
- 面板 chapterNo 注释校准：'1.5' 已拦，'2e3'（=2000）仍是整数会放行、由服务端 404
  兜底——原注释过claim。

## 0.16.0 (2026-10-09)

### 批量起草断点续跑

- 批量起草全程写检查点 `.novel/batch-checkpoint.json`（机器状态；每章提交/被拦后更新，
  状态 running→done|partial）。REST `draft-batch` 新增 `resume:true`：参数从检查点恢复，
  已落盘章由 planDraftBatch 自动挡掉、只重试未完成的；无检查点 400 NO_CHECKPOINT、
  已完成 409 BATCH_DONE。请求形状校验先于引擎 503（4xx 不被 503 抢答）。
- 面板：书详情携带 batchCheckpoint，批量区出现「继续上次批量（第a–b章，已落N）」按钮
  （partial 时可见）；续跑后 notice 带「断点续跑：」前缀。检查点写失败不阻断批量
  （正确性靠 plan 对已落盘章的自动拦截，重跑同范围天然续跑）。

### novel_import 支持 .docx（Word 稿直接导入）

- `novel_import` 的 `file` 参数接受 `.docx`：经宿主 `ctx.fs.readBytes` 取原始字节（不走
  文本通道，避免二进制解坏），`lib/docx.js` 纯函数抽取——手写 ZIP 读（STORED/DEFLATE、
  拒 zip64，48MB 解压上限防炸弹）+ OOXML 段落解析（Heading1-9/1-9/标题N 样式 → md 标题，
  「第N章」正则兜底；w:t 实体/tab/br 按序保留）。找不到 `word/document.xml`（.doc/改后缀）
  明确报错，不静默半截导入。txt/md 通路不变。

### npm 首发 + 两个拆分回归修复（387 用例全绿）

- **npm 首发占名**：`dsh-novel-forge` 首次发布到 npm（此前仅 GitHub 安装，dshmarket
  "Most installed" 榜按 npm 周下载排名，缺席即永久榜外）。
- **润色/校对 REST 双写修复**（`server-routes/chapters.js`，04e377a 拆分回归）：
  polish/proofread 分支曾 `return runChapterRevision(...)`——该函数经 writeJson/fail
  收口返回 undefined → dispatch 落到 404 二次写响应（ERR_HTTP_HEADERS_SENT），
  症状是面板只收到半截错。改为显式 `await …; return true`；R1+ 回归用例
  （带 fence 真进分支收口处）补上 fence:false 抓不住的盲区。
- **engine resume 句柄解包**（`engine.js anchorParent`）：宿主契约是
  `(await agents.resume(...)).agent`（发布句柄 {agent, signal, publish, dispose}），
  此前把句柄当 parent 直传 subagents.start——宿主在 parent.options 处 TypeError。
  现解包 .agent 后再传；batch5 替身改为镜像宿主形状（替身必须镜像宿主而非自己的实现，
  断言原文「物化出的 handle 直接当 parent」一并纠正）。

### 安全审计修复（外部双路审计 2026-10-09，383 用例全绿）

高危：

- **REST 入口 Host/Origin 白名单**（`server-api.js`）：fence header 不是秘密（写死在面板 JS），
  只挡普通跨域；DNS rebinding 下攻击页与 127.0.0.1「同源」可自由带 fence 调全部 API。
  现在 Host 必须是 `localhost/127.0.0.1/[::1]`，Origin 存在时同样校验，畸形 Origin 拒绝。
- **novel.json 路径字段收口**（`store.js containedBookPath`）：`chapterRelPath` 支持 bookId
  收口——必须以书名开头、无空段/./.. 段，不合式按缺文件处理（REST 章节读、诊断、导出、
  repair 五个调用点全部接入）。此前被污染的索引可越出书目录**任意读**（fsio 沙箱只护写）。
  提案 id 同样白名单化（`validProposalId`，alnum/_- 限长 64），list/read/apply 三处接入。
- **批量起草陈旧快照回写**（`chapter-commit.js saveBookMerged`）：批量从计划到提交可达几十
  分钟，整批结束后拿启动快照整体 saveBook 会把并发期间的改名/提案应用/驳回计数**整份抹掉**
  （熔断计数清零）。改为 updateJson 版本重放：在最新文档上只合入本次三类增量（本章
  gateFailures 两条键、真正改写的章节记录、advanceStage 只前进语义重放），驳回路径不碰
  chapters/stage。顺带补 `write_chapter/breaker_forced` 审计（force 绕熔断此前零留痕）。

中危：

- engine 流式 abort 后 pending `next()` 接住 rejection（裸 rejection 在宿主是 fatal）。
- search build 全程 try/finally 关 sqlite 句柄（此前中途抛错即泄漏，annotate 早有此纪律）。
- 客户端跨书竞态三处守卫（applyProposal / runBatch / runRevision）：快照 bookId + 迟到写回
  丢弃 + 表单值发起时快照（M15 重载判断不再被中途改表单带偏）。
- `/session/rotate|create` 全局节流（6 次/分 → 429）+ session id 形状校验；测试经
  `resetSessionRateLimit` 隔离。
- `fail()` 统一路径脱敏：错误消息里家目录→`~`、cwd→`.`（FS_SANDBOX_DENIED 原文带绝对路径）。
- 书库索引 import/delete 改 updateJson 版本重放（并发导入不再互相抹条目）。
- projcache 单文件读取加 24MB 上限：超限跳过该形态（目录态/反推仍在），不再可能数秒冻结
  web 事件循环；跳过事实进扫描根诊断行。
- REST `validBookId` 对齐工具面 `assertBookName`（限长 64、拒前导点）；create 书名超长仍 400
  （R2c 契约），rename title 截 64。

低危：章号输入只收正整数；`setSession` bump 序号作废在途响应；`anchorParent` 重试检查
abort signal；`readJsonBody` 拒绝后不再拼残余 chunk。测试 383 全绿（新增 S-1..S-4 安全
用例 + containedBookPath/validProposalId 单测）。

### 安全审计跟进项（2026-10-09 复核后收尾，与上批同源）

- **工具层读路径全部收口**（跟进项①）：上批只收了面板侧五个读点，`novel_search`
  build/degrade、`novel_style`、`novel_noai_scan`、`novel_audit`（本章+重复窗口）、
  `novel_polish`（analyze/守卫原文/重复窗口）、`novel_diagnose`、`novel_import` 回补、
  `novel_library` 并排分析、`chapter-commit` 重复窗口、`novel_briefing` 锚段样本、
  `novel_project` 一致性体检（stat+正文读，经 `pathsFor` 新增的 `bookName` 随行书名，
  免去五个调用点层层加参）、`novel_export` 全版本拼装共 17 处仍裸读索引里的 `rec.path`
  /`files[].file`。现全部走 `chapterRelPath(rec, book)`/`containedBookPath(book, file)`：
  越书路径按缺章跳过（窗口/导出/体检类）或给可行动错误「越出书目录（先 novel_project
  repair 对账）」（单章类）；`novel_polish` submit 守卫原文读不到直接拒绝提交（空原文
  会让保守守卫形同虚设）；`novel_project repair` 把越书文件按「不可达」进 missing 随
  对账清出索引。新增 smoke 用例：污染索引 + 书外「机密」文件 → 工具拒读、repair 清账、
  机密内容零泄漏。
- **Host 白名单小写归一**（跟进项②）：Host 是 case-insensitive 头，浏览器恒小写但
  本地工具可能大写——先 `toLowerCase()` 再比白名单。S-1 补 `LOCALHOST:3080` 放行断言。
  本机限定的行为变化（LAN IP 访问将 403）已写入 README「已知边界」。
- **驳回计数改增量合入**（跟进项③）：`saveBookMerged` 此前拿快照的 gateFailures
  绝对值覆盖 latest 同章键——并发期间同章被别处驳回的递增会被抹掉。现在捕获提交起点
  计数（prevCount），合入时只加本次递增（`latest + (快照 - prevCount)`）；`:last` 仍
  快照覆盖；成功路径删键归零语义不变；updateJson 版本冲突重放每次从最新 latest 重算，
  不会双记。新增 batch5 两条用例：驳回合入撞冲突重放后计数 = 7（6+1，旧的绝对值覆盖
  会写成 1）、成功合入后并发提案/别章计数存活且越书路径不进重复窗口（内容与正文完全
  相同的越书「上一章」作为金丝雀——读了必被重复率拦下，收口生效才落得了盘）。

- **修复「创建新会话后侧栏不显示」**：旧实现对宿主工作区服务调
  `insertSessionBefore({workspaceId, sessionId, ...})` ——**对象参数形状在宿主上根本不存在**
  （宿主 `dsh-workspace` 实证：控制器 `get(workspaceId)` → 每工作区实体，
  `entity.attachSession(sessionId)` 先登记，`entity.insertSessionBefore(sessionId, beforeSessionId)`
  是**位置参数**且只重排已登记会话，未登记直接抛 "the session is not accounted"）。
  旧实现连登记（attach）都没做，插入从未成功过——测试假探针也按对象形状写，
  等于给错误背书。现改为：get 实体 → attachSession 登记（两种参数形状逐试）→
  位置参数 insertSessionBefore 排位（锚点=原会话），响应补 `attached/attachError`，
  面板通知区分「已插到原会话旁边 / 登记失败（原文可见）/ 宿主未暴露工作区面」三态。
  测试假探针同步改真形状 + 新增 attach 失败可见性用例（cwd 落点不匹配场景）。

- **疲劳横幅一键轮换（服务端能力探测 + 降级）**：新增 `POST /session/rotate { session }`——
  服务端对宿主会话/工作区控制器做**非阻塞属性直读探测**（候选服务名逐请求重读，绝不写进
  inject 清单——cordis inject 未知名会挂死插件加载）：create + archiveSession 全有 → 开新
  会话并归档指定会话（归档可逆、带准入门禁：归档会话恢复前不能跑模型步）；探测不到 →
  结构化 501 `SESSION_ROTATE_UNSUPPORTED`，面板退回「复制交接摘要」。横幅第二按钮只在
  详情块 `rotate:true` 时渲染，两段确认防手滑（第一击 arm、第二击才发）；create 成功而
  archive 失败时 200 带 `archiveError` 不吞新会话。请求形状未静态实证（宿主包是打包产物），
  create 按最小形状逐个尝试、失败原文进错误消息——重启验证时据此校准。
  - 「创建新会话并交接」（create 单能力，实证注入的 sessions 服务在服务端带
  create）：疲劳横幅主按钮单击即建新会话——先 list 找当前会话行的 workspaceId
  （命中就带位置建，新会话落同一工作区），失败逐级兜底裸 create；交接摘要自动进
  剪贴板，提示如实说明「归档请在会话列表手动完成」。归档通道仍被宿主门禁封死，
  create+archive 双能力的「开新会话并归档本会话」按钮保持隐藏、端点 501 明细如实
  报告，宿主开放即自动点亮。写章工具输出的会话疲劳警示升级为显式转述指令（agent
  必须向用户建议换会话——会话区内宿主未给第三方插槽，agent 通道是唯一在对话里
  可见的提示位）。
  **实证（2026-10-07）**：①cordis ctx 代理对未 inject 的服务名访问即 throw
  （"cannot get property X without inject"）而非返回 undefined——探测必须逐名
  try/catch，首个实现因此炸掉疲劳横幅整块（回归钉已加：对拒绝式代理安全降级）；
  ②注入的 `sessions` 服务在服务端带 `create`（建会话通道在），但 workspace 控制器
  未注册任何 cordis 服务名 → 归档对第三方插件不可见 → 旋转按钮保持隐藏、端点 501
  明细如实报告，宿主哪天开放即自动点亮。
- **会话疲劳进面板：横幅 + 复制交接摘要**：`GET /projects/:id?session=<id>` 按会话聚合首稿
  趋势（health.js sessionFatigue）并在详情响应里带 `session` 块；面板详情页渲染疲劳横幅
  （本会话章数 / 首稿均长 / 基线 + 警示文案），动作是**「复制交接摘要」**——新会话粘一句即可
  续写（书的状态全在盘上）。一键创建会话宿主未对第三方 client 暴露（网关是读取向，0.15.x
  复核），不做假按钮。细节：详情请求经 `withSession` 带 session 参数；`navigator` 必须先过
  `typeof` 再取 clipboard（headless vm 里是未声明标识符，可选链不防 ReferenceError）；
  陈旧响应守卫测试的锚定正则放行可选 query。
- **会话疲劳检测（首稿退化根因的代码强制对策）**：长篇连写场景——同一会话连写 19 章，首稿字数
  从 1939 一路退化到 558，全靠门禁驳回硬顶；换新会话首稿立回 2559。根因是对话历史堆积
  （模型把自己最近的短稿当上下文示例继续模仿），而退化发生时没有任何信号提示该换会话。
  修法：① `audit.jsonl` 的 write_chapter 行带 `session` 字段（历史行没有——统计只覆盖
  本版本之后的行，预期行为）；② `health.js` 新增纯函数 `sessionFatigue`（按章取第一次
  rejected/saved 的字数＝首稿，聚合本会话均值对比全书基线 `bookCharBaseline`）；
  ③ 进度卡新增 `progress.session`（本会话已写章数 / 首稿均长 / 基线），低于基线 70% 或
  本会话章数 ≥8 时警示「开新会话」（软警告；首稿退化警示优先于章数阈值；无基线/无会话
  id/审计读不到一律跳过，绝不阻断写作）。回归 4 例 + 真校验器同步（session 字段名与
  schema 逐字段对齐）。

## 0.15.0 (2026-10-06)

面板提案与正文对齐 + 预设新增「交付不走 present」纪律，测试 331 → 333。

- **应用提案后编辑器自动切到被改的那一章**：提案的成功提示与门禁提示都是页面级的，而章号下拉
  停在开书时固定的第 1 章——应用第 N 章的提案后会出现「提示说第 N 章、正文却是第 1 章」的错位。
  现在应用后把编辑器对齐到被改的那一章：正开着该章就重新载入取新版本；**别的章有未保存草稿
  则不静默丢弃**，挂起交给你点「丢弃改动 / 取消」；服务端没回章号时不猜（`Number(undefined)=NaN`
  会切到幽灵章），改为提示 + `console.warn`。
- **预设纪律「交付不走 present」**：实测模型每写完一章都自发调宿主 `present` 交付章节文件，
  连续 22 章 22/22 全失败——它在 `files[].path` 里塞进了成片的 `\r`，拼出的路径磁盘上根本不存在
  （盘上真名是干净的 `第N章-标题-vN.md`），每章白烧上千字符。章节落盘时插件已把文件登记为
  「已交付」，故在 persona 里写明：交付用工具返回的文件信息，别自己拼路径。

## 0.14.0 (2026-10-05)

四个演进方向：汇报走代码强制 / 反复故障体检 / 提案寿命管理 / 同名书稳定身份，测试 306 → 315。

- **① 汇报走代码强制**：`novel_write_chapter` 落盘后由工具现算「进度卡」（已写章数 / 账本条数 /
  在册伏笔 / 待批提案 / 下一章细纲是否就绪）随返回值给出，模型只据实转述，不再自数、也不再照抄
  历史消息里的旧数字——实测 P45/48/49 应用两天后，交付消息仍复述「三个待审提案」，病根就是
  事实靠模型记忆而非当次现算。
- **② 反复故障体检 + repair 扩项**：`novel_project repair` 先**归一化**含控制字符的章节路径
  （路径混入 `\r`/`\n` 会让 fs 判 `file not found`，且含 `\r` 的好章会被误判「整章丢失」而误删），
  并检出「数值字段落成 null」（`JSON.stringify(NaN/Infinity)` 的盘面残留，对应
  `value is not lossless JSON` 一类错误）。新增纯函数模块 `lib/health.js`——工具面 repair 与
  REST `/continuity` **共用同一实现**，面板「🩺 全书体检」归并展示，体检结果不再只活在工具输出里。
- **③ 提案寿命管理**：repair 检出「幽灵提案」（索引登记但 `.novel/proposals/*.json` 不在 →
  面板点开必失败 / 文件在但索引无 → 冷归档），**只报告不删**（文件缺失可能是同步未落盘，清索引
  就再也找不回）；终态裁剪沿用既有 `prune`。
- **④ 同名书稳定身份**：`novel.json` 落稳定 `id`（`nb_*`，不引 `node:crypto` 以便进浏览器 bundle），
  老书 repair 时补写；多工作区扫描同名书不再「先到者胜」静默丢一份，改为只出一卡并标注
  「同名书另有 N 份」（`duplicates` / `duplicateRoots`），面板书卡显式提示。
- 测试伴改：`lib/health.js` 纯函数属性测试、REST `/continuity` 归并体检集成测试、repair 体检回归。

## 0.13.9 (2026-09-24)

排障两连修 + 插件携带 novel skill，测试 296 → 297。

- **提案文件状态回写**：apply/discard 此前只更新 novel.json 索引，盘上
  `.novel/proposals/*.json` 的 status 永远停在创建时的 pending（双源分裂——索引说 applied、
  文件说 pending，读文件的诊断全被带偏）。apply/discard 终态 best-effort 回写文件，失败降级
  不阻断（索引为唯一真相）。
- **面板提案队列加载失败可见**：加载失败曾被静默渲染成「没有待批的修订」，与真空态不可分辨
  （用户误以为提案被吞）。新增 proposalsError 状态 + 详情页错误分支 + 重试动作。
- **novel skill**：插件携带会话内工作流指令包（`skills/novel/SKILL.md`）——首要原则、开书七步、
  续写四步、写作纪律、质检发布、面板联动，新会话可点名触发。

## 0.13.8 (2026-09-21)

E2E 全流程测试（3 章试写本）抓出并修复三个 bug + 面板写界收口，测试 285 → 296。

- **fsio 策略探测修复（novel_outline / novel_write_chapter 写盘全线抛错）**：cordis 对未
  inject 声明的服务，`ctx.sandboxPolicy` 的 getter 直接 throw（可选链防不住 getter 内部 throw）——
  补 try 视为缺失，降级走 `ctx.get` 双路探测；双路全缺失回 4 参旧形状。
- **面板世界书「启用/停用/删除」按钮全坏**：REST PUT/DELETE 把条目 id `Number` 强转
  （`W1`→NaN 永不匹配→404），改为字符串匹配；PUT 合并保留存储原 id（防数字 id 被腐蚀成字符串）。
- **旁路引擎抽文件健全性闸**：推理模型无围栏输出时，整段原始响应（实测 59KB、中文占比
  0.24）被兜底当成润色正文入库成提案——超原文 3 倍或中文占比 <50% 即判抽取失败，走
  `EMPTY_AFTER_EXTRACT` 干净报错，绝不入库。
- **REST 面写界对齐**：面板写盘（无 exec）以绑定书根覆写 `workspaceRoot`（mode 仍归
  resolver），writeText / writeTextAtVersion / appendLine 全写通道覆盖；沙箱拒绝识别走结构化
  `FsError.code`；拒绝提示按「策略是否线程成功 × 有无会话 × 宿主 mode」三段定向（REST 面
  明说切会话策略无效）。
- **扫描根新鲜度**：持久源内容签名失效（projcache 目录态落盘即时进场，TTL 降兜底）；
  projcache 双落盘形态（目录态 + 老单文件都读）；目录名反推 Windows 感知（~XXXX / 盘符形态）。
- 测试伴改：假后端真实施放 workspaceRoot 边界、cordis getter-throw 语义替身、W1 形态 id
  开关+删除闭环回归。

## 0.13.7 (2026-09-20)

Windows 三连修，测试 278 → 285。

- **插件写盘被沙箱误拒**（`file access denied under workspace-write mode`）：fsio 全部写盘统一
  `writeGuarded`，session 线程沙箱策略作第 5 参（与内置 fs 工具同参位）；服务缺失复刻旧 4 参
  形状零回归；拒绝文案补可行动指引。
- **细纲禁项解析器纠偏**：否定词/人名被误收成禁词、枚举行与裸词表行漏解析——按句式规约收
  禁词（「不得让X说…」收引号宾语），真实细纲数据双向回归。
- **面板扫书根 Windows 修正**（面板永远空书）：POSIX 专属目录名反推改为三源合并——live
  sessions、projcache `identity.cwd`（持久层）、目录名反推兜底，全部 statSync 验证后采用。

## 0.13.6 (2026-09-19)

审查修复收口 + REST 面护栏从零建立，测试 274 项。

- **乐观并发通道**（H2 根因修复）：`updateJson` 读时捕获基线 → 守卫写 → 冲突重读重放；
  提案链与 REST 写路径全部改走它；删除假守卫 `writeTextIfVersion`；`rememberSession` 只重放
  会话归属增量。
- **REST 加固**：同名建书 409、非法书名 400、章号守卫、workspace 白名单 403、请求体 4MB
  上限、claim/rename/delete 补审计；createServerFsio 补 create/replace/auto 写语义（与工具面同构）。
- **提案链**：全链路版本守卫（连点「应用」不互覆）、id 加随机后缀、应用返回内容门禁 notice。
- **导出自毁通道封死**：`novel_export` 的 `file` 只允许落在 `书/导出/` 内。
- **面板**：aria-label 真正生效（键名对不上曾静默丢弃）；内容门禁 notice 进详情页；删除确认态
  不跨书存活；体检/诊断切书守卫；未保存确认；批量起草落盘后重载受影响章。
- **工具/数据**：REST 存章 undefined summary 炸 status/repair 三层修复；账本最新值按章号取大、
  冲突条件改 `===`、`now` 必填；审计写失败降级不拖垂整章；检索幽灵块出口过滤 + sqlite 句柄
  try/finally；repair 孤儿正文扫描（对账后扫、只报告不删）；子代理传输接重试；工具面小修一批
  （ledger 多实体、glossary remove 报错、outline 先验书存在、场景序号边界等）。
- **听书**：暂停落在取文窗口可恢复续播；无句读超长段按字数硬切。
- **测试面**：REST 数据面首批行为测试 13 例（fence 全覆盖、假 fs 按宿主真语义）；并发回归翻转
  为断言不丢更新；面板 7 例；孤儿扫描回归 3 例。

## 0.13.5 (2026-09-19)

- **novel_propose list 输出修复**：`proposals[]` 条目实际携带的 title / missing /
  reason / preview 四字段未在 output.schema 声明（additionalProperties:false），
  宿主严格校验拒收——模型每次调用 list 均得无效输出。修：schema 补四字段；
  章标题为 null 时改缺键不再显式携带。
- **novel_project set_stage render 修复**：set_stage 返回值落进 render 链的
  status 兜底分支读 `v.chapters.length` 必 TypeError（输出被判无效）。补专属分支。
- **REST 面 fence 校验补齐**：`GET /projects/:id/continuity` 与
  `GET /projects/:id/diagnose` 补 trusted(req) 前置检查，与其余端点一致。
- **REST 章节保存加固**：章节号正整数校验（原先 `chapters/abc` 会落出
  「第NaN章」文件与索引键）；每笔保存写审计行（actor=user），「谁改的这一版」
  在 audit.jsonl 可查。
- **内容门禁误伤修正**：「待定」「略去」从阻断级降为软警告——『后续安排待定』
  『细节略去不表』是正常叙事措辞（「略去不表」为传统套语），阻断会产生假阳性
  熔断计数。
- **敏感自查词表修正**：亲密词表移除单字「性」（性格/理性/可能性全命中），
  以 性爱/性行为/性器官 替代；未成年主体词补 十一岁/十二岁/十七岁 与
  阿拉伯数字写法（12岁–17岁）。
- **测试面护栏**：新增「全工具×全 action」用例——用宿主真校验器
  （validateJsonSchemaValue）验证每个成功 action 的输出，并对 output.render
  冒烟。scene updatedAt（0.13.3）、propose list、set_stage render 三个同类
  同类缺陷覆盖的盲区自此结构性关闭。测试 245 项。

## 0.13.4 (2026-09-19)

- **批量起草并发父锚定收敛**：并发>1 时原先每章独立走候选链，多章并发
  `agents.resume` 同一持久化会话有撞宿主持久化写锁的风险。收敛为
  `engine.anchor()` 起草前解析一次、经 `run({ parent })` 传给每一章；
  锚定失败自动把并发降回 1（单章路径给出完整人话诊断）。
- **GitHub Actions CI**：push/PR 自动跑 `npm test`（构建 + 双静态审计 +
  全量单测）；README tests 徽章从静态文字换成动态 workflow 徽章。
- **README npm 死链摘除**：`npm:dsh-novel-forge` 从未发布（registry 404），
  安装指南里的 npm 路改为注释并标注 scoped 包名 `@huangziyuan-general/dsh-novel-forge`，
  发包后启用。
- 测试 244 项（新增 4 条：anchor 独立可用、预解析 parent 不碰注册表、
  批量锚定只一次、无 anchor 面兼容旧替身）。

## 0.13.3 (2026-09-19)

- **novel_scene 恒 invalid output 修复**：`normalizeContract` 产出 `updatedAt`，
  但 output schema 的 `contract` / `contracts[]` 条目都没声明它——宿主按
  `additionalProperties:false` 严格校验直接拒收。回放定位：该工具在
  整个连载会话 13 次调用全部失败、0 成功（场景契约读写一直没生效过）。
  修：schema 两处补 `updatedAt`；出口对存量数据（无 updatedAt）盖章成 string。
- **novel_style check 对旧基线防御**：旧版本基线条目可能缺 `sigma`/`tolerance`，
  `judgeAgainstBaseline` 逐项兜底（undefined 混进输出会被宿主 lossless JSON
  拒收，报「value is not lossless JSON」）；`chapters` 同样兜底为整数。
- 测试 240 项（新增 3 条：schema 声明、存量盖章、旧基线无 undefined）。

## 0.13.2 (2026-09-18)

- **工具参数严格化（全工具）**：`define-tool.js` 垫片包装 `execute`，未知参数字段一律拒绝，20 个工具一处生效（宿主参数 schema 无 `additionalProperties:false` 开关）。
- **全工具 schema 形状守卫**：装载测试逐一校验每个工具的 `output.schema` 与归一化 `parameters`（type / additionalProperties / required 幽灵字段）。
- **旁路引擎修复**：
  - inject 补声明 `agents`；
  - 父会话锚定加 `agents.resume({ resumeSessionId })` 按需物化兜底（会话未驻留也可锚定）；
  - 通道 `maxTokens` 默认 0＝不传（继承宿主按模型校准的上限），显式配置才设限；
  - 长文通道 `timeoutMs` 默认 600s（polish / proofread / draft），annotate 保持 512 / 60s；
  - `stopReason=max-tokens` 独立为 `OUTPUT_TRUNCATED` 错误码（含当前上限与配置指引）；锚定失败报错自带诊断段（agents 可解析性、resume 失败原因）。
- **章节路径统一**：新增 `store.chapterRelPath(rec)`（`path` 优先、`files[].file` 回退），读章 / 修订端点共用，修复阅读器恒为空；存量书目记录兼容。
- **导出修复**：导出端点改走 `collectBookChapters` + `assembleBookText` + `bookStats`，修复恒 500。
- **新端点**：`GET /projects/:id/diagnose`（黄金三章确定性诊断，纯词表零 token）、`GET /projects/:id/proposals/:pid`（单条提案全文）。
- **章节版本链**：保存端点版本号改 `prev?.latest` 起算，`chapterRecord` 记 `path` / `files` / `latest`，chars 按非空白字符计。
- **批量起草**：接入同一父会话锚定链路（`sessionId` + 书归属会话候选）。
- 面板请求超时与引擎对齐（600s）。
- 测试 237 项。

## 0.13.1 补六 (2026-09-17)

- **导出按钮修复**：新增 `collectBookChapters(io, novel)`，REST 导出走正确链路（v1/v2 版本指向、空章跳过、md/txt 两形态）。
- **润色/校对/批量起草的 web profile 可用性**：引擎增加 subagents 备用传输（`subagents.start('spawn', …)`，`result.output` 取文本）；isAvailable = llm 或 subagents 任一可用；直连路径保留。
- **字数标准**：`cordis.patch.yml` 覆盖值改 2000/4000（与 schema 默认对齐）。
- 修订端点空值判断改 `!recRel`；新增临时诊断端点 `GET /debug-services`。
- **子代理调用崩溃修复**：`SubagentStartRequest.parent` 必填，引擎先解析父会话再发起；`subagents.start()` 全部 await。

## 0.13.1 补五 (2026-09-16)

- `lib/proposals.js`：`listProposals` 每条附 `reason`、`preview`（120 字摘要）、`title`（章标题），提案文件丢失标 `missing`；新增 `readProposal` 读单条全文。
- REST：`GET /projects/:id/proposals/:pid`。
- 提案卡重做：三行结构（章号·标题 + 提案号 + 时间 + 查看/应用/丢弃）、说明行（reason 优先）、查看展开全文（可滚动收起）、丢弃联动收起、陈旧响应守卫。
- `preview-ui.mjs` mock 路由正则修复。
- 新增回归 2 条（listProposals/readProposal 全链路、面板查看契约）。测试 208 项。

## 0.13.1 补四 (2026-09-16)

- 界面修缮：世界书删除两步确认；`:focus-visible` 覆盖全部按钮；`Feedback` 原语（`role=alert` / `role=status`）；表单 label / aria-label 补全；Stat 数字 `tabular-nums`；日期 `toLocaleDateString`；章节目录与时间线 `content-visibility: auto`；书列表筛选（>8 本）；书名输入非受控化；`touch-action` 与 `prefers-reduced-motion`；StageRail 已过段半透明。
- settings 移除写死的工具数量。
- 假 DOM 的 `createElement` 镜像真 React 元素形状。
- 新增回归 5 条。测试 210 项。

## 0.13.1 补三 (2026-09-16)

- **克隆为模板**：新增 `lib/clone.js`（章节按版本复制重建索引、大纲/细纲/人物卡/世界书/账本/伏笔/术语表/场景契约/语言基因全复制、阶段重置、提案与熔断清空、审计落新书）；`novel_clone_project` 与 REST 共用。
- REST：`POST /projects/:id/clone`（归属打 `body.session`，重名/不存在/同名克隆拦截）。
- 面板：书卡「⧉ 克隆」内联表单（目录名必填、互斥打开、成功刷新）。
- `createServerFsio` 补 `listNames`。
- 新增回归 2 条。

## 0.13.1 补二 (2026-09-16)

- 书卡标题重叠修复：裸 `<button>` 背景重置 + 热区负边距只向上/左/右扩。
- `server-api.js` 认领/写章记录改用 `fsio.writeTextIfVersion`；补 `createServerFsio.writeTextIfVersion` 实现。
- `phases.js`：force 放行时 report status 改 `'in_progress'`（原恒 `'approved'`）。
- `forge-tab.js` 自动开 tab 重试支持 dispose。
- 会话工作区根扫描 60s TTL 缓存；非法 JSON 书目给 console.warn。
- 题材 chip 显示中文：`state.js` 默认值改空、服务端兜底 '未分类'；新增 `genre.js`（21 个常见英文题材映射，表外透传）。
- 回归 3 条（writeTextIfVersion、题材映射、克隆前置）。

## 0.13.1 (2026-09-15)

- **深色主题配色修正**：语义色改宿主真实 token（`bg-layer-1/2/3`、`button-primary-fill/-hover/-dimmed`、`label-tertiary`）；`label-dimmed` / `bg-overlay` 误用回归正确语义。
- **按钮交互态**：新增 `src/client/css.js`（`buildCss()` 以面板根为作用域生成样式表，`ensureStyles()` 幂等注入）；`Btn` 输出 `data-nf-btn` + `data-variant` + `data-size`，外观走样式表、布局走内联；各变体 rest/hover/active 三态（active 带 `translateY(1px)`）；分段控件、输入框 focus 环、summary 悬停补齐。
- **装配期安全**：`lib/engine.js` 新增 `readService()`（try/catch 双路探测），可用性改为每次调用时判定；装配期不再访问宿主服务属性。
- **章节字数标准**：`minChapterChars` 2000 / `maxChapterChars` 4000（目标 3000 左右）；`briefing` 新增「本章字数目标」段；批量起草系统提示补字数硬要求；`novel_write_chapter` 描述声明字数标准。
- **章节阅读器**：听书目录行加 📖 阅读钮（章号 + 标题 + 正文卡片，最高 420px），卡头带「▶ 朗读本章」与收起；阅读与播放独立；章号契约与播放钮一致；请求竞态防护（`reader.no` 校验）；换书自动收起。
- 回归 3 条（Config 默认值、简报字数段、阅读器契约）。

## 0.13.0 (2026-09-15)

- **设计系统**：`styles.js` 三层（语义色 → 尺度 → 组件）+ 新增 `ui.js` 原语层（Card / Section / Btn / Chip / Stat / StageRail / Meter / Empty / KV / Fold / Mono）。
- **五个视图重做**：项目列表（书脊卡 + 九阶段轨道 + 统计块）；详情页（面包屑、档案卡、竖轴时间线、伏笔状态胶囊、待批提案卡）；章节听书（置顶播放条 + 目录行状态）；世界书（注入条件摆明：常驻/停用/优先级/关键词）；设置（能力边界清单）。
- **已接上界面的四个端点**：一键润色、机械校对（`POST /projects/:id/chapters/:n/polish|proofread`）、全书体检（`GET /continuity`）、批量起草（`POST /draft-batch`）。
- 润色/校对单请求超时 600s / 900s；错误按状态码翻译（503 引擎未就绪 / 409 无路由 / 422 守卫拦下 / 499 中止）。
- 设置入口常驻头部。
- 新增可交互 UI 预览：`npm run preview` 生成 `preview/forge-ui.html`（真产物 + 宿主真实 token，离线可开，含按钮扫射自检）。
- **修复**：听书整列「▶」与顶部连播钮无效——控制器按 `data-id` 读章号（原读不存在的 `dataset.no`），拿不到章号报错不静默。
- 新增 `npm run audit`（`scripts/audit-static.mjs`）：调用/导入/声明核对 + 孤儿 `dataset.X` 读取检查，硬故障退出码 1，进 `pretest`。
- 列表「有基线」徽标修复（读 `p.style.built` 而非不存在的 `p.styleBuilt`）。
- 测试 185 项。

## 0.12.0 (2026-09-14)

- **角色状态时点推演**：`lib/ledger.js` 新增 `factsAt`（`chapter <= n` 内章号最大一条的时点快照）与 `statusTimeline`（单实体按章演化线）；`novel_ledger` 新增 `status_at` / `timeline` 两个动作（4 → 6）。
- `lib/continuity.js` 新增 `posthumousChanges`（账本级死后活动）并入 `validateContinuity`；死亡词表补 `战死/殉难/殉职/殉道/遇害/气绝/驾崩/玉殒`。
- **书库**：新增 `lib/library.js` + `novel_library`（第 20 个工具）：import / list / read / analyze / delete；章节长度曲线、对话密度、段落节奏、章末钩子率、高频意象；`compare_book` 与本书并排对比。落点在工作区根 `书库/`，与书目体系隔离（不进审计、不进上下文包、不参与一致性判定）。
- 克隆补齐 `设定/场景契约.json` 与 `设定/语言基因.json`。
- 熔断计数落盘：三条驳回路径先 `saveBook` 再抛错。
- 测试 149 项。

## 0.11.0 (2026-09-14)

- **平台审稿**：`novel_audit platform:qidian|fanqie`，起点与番茄两套体检表（字数/章末钩子/对话占比/段长/黄金三章/爽点节奏/完读率/句长变异系数），每条给 `value / target / advice`；复用既有 `computeAudit` / `measureMood` / `measureStyleMetrics`，零模型调用。
- **敏感自查**：`novel_audit censor:true`，七类（涉政/色情擦边/暴力血腥/赌博毒品/封建迷信/现实机构影射/未成年红线）；命中给行号 + 上下文 + 建议；`exempt` 按题材豁免；未成年红线用邻近共现判定；涉政类只做语域识别、命中提示人工复核。
- 测试 142 项。

## 0.10.0 (2026-09-14)

- **九阶段状态机**：立意→设定→人物→大纲→分卷→细纲→正文→修订→完稿，`novel_project phase` 带代码判定的入场条件，`set_stage` 硬设通道，`force` 记审计。
- **熔断**：同一章连续驳回 3 次拒写；改细纲或场景契约后计数清零；面板可查熔断计数。
- 场景契约与语言基因卡的克隆、门禁判定顺序（内容门禁先于细纲契约）等配套修复。
- 测试 149 项（F1 九阶段、E2 熔断等新增）。

## 0.9.0 (2026-09-14)

- **场景契约 + 隐藏人物**（`lib/scene-contract.js` + `novel_scene`）：契约按章存 `设定/场景契约.json`；briefing 只注入 `participants` 人物卡、世界书按 `settings` 白名单取；`hidden` 人物档案不进上下文、注入区块不写其名、正文出现其名内容门禁拒绝落盘（force 记审计）；`participants` 与 `hidden` 同名时保护优先。
- **语言基因卡**（`lib/voice.js` + `novel_character voice`）：`设定/语言基因.json` 结构化存储（句长/逻辑/口头禅/绝不说/标志动作/语域）；briefing 单独注入区块；`novel_audit voice:true` 核对禁忌词硬伤与口头禅缺失提示。
- **细纲契约指标**（`lib/gate-metrics.js`）：`## 本章必写场景` 与 `## 本章禁止偏离项` 由代码计算 `coverage` / `drift` / `missedScenes` / `bannedHits`，带时间戳落盘 `novel.json.chapters[n].gate`；禁项按否定句式三分类；契约段可选、解析失败只提示不阻断。
- **隐藏名双层擦除**：`renderContractSection` 替换 scene/forbidden/notes 里的隐藏名；`scrubHiddenNames` 对最终注入逐行过滤（含账本/摘要派生泄漏），删空整节不注入并尾注「已屏蔽 N 行」。
- `contextpack` 新增 `sceneContract` / `voiceCard` 预算位；`store.pathsFor` 新增 `sceneContracts` / `voices`；新增审计事件 `scene/save`、`scene/delete`、`character/voice`、`write_chapter/gate_forced`、`write_chapter/scene_contract`。
- 测试 142 项。

## 0.8.0 (2026-09-14)

- **全书一致性校验**（`lib/continuity.js` + `continuity-io.js`）：八类检查——死亡实体再现（闪回/梦境自动豁免降级警告）、伏笔倒挂/重复/超期、章节索引缺文件/断档/缺 summary、账本章号超前/同章多值/重复、cast 缺人物卡；死亡判定含反例排除（`不死之身`/`拼死一战`/`死寂` 等）。入口：`novel_project check`、`novel_audit continuity:true`、`GET /projects/:id/continuity`。
- **润色保守编辑守卫**（`lib/polish.js validatePolishEdits`）：标题行被改阻断；高危易混字阻断；整章膨胀 >1.3 倍、段落相似度 <0.4 等给警告；接入 `novel_polish submit`。
- **四维内容门禁**（`lib/content-gate.js`）：死亡实体再现阻断、过期状态词警告、到期伏笔零回应 + 开新钩阻断、占位符阻断、人称混用警告；`force` 记 `write_chapter/content_gate_forced` 审计；force 判据改用显式传参（原恒 false）。
- **追读节奏硬约束**：contextpack 固定注入节；故事承诺书（`novel_project promise`）成为 briefing 固定注入项。
- 测试 130 项。

## 0.7.0 (2026-09-14)

- **apply 摘出工具面**：`novel_propose` 收窄为 `propose`/`list`；apply/discard/prune 仅在面板与 REST，模型无法自己批准提案。新增 `lib/proposals.js` 唯一实现（工具层与 REST 层共用）与 `GET /projects/:id/proposals`、`POST .../apply|discard|prune` 端点；详情页新增待批准提案区块。
- **审计 `actor` 字段**：`user` / `agent` / `system` 三值，置于 detail 展开之后、不可被业务字段覆盖。
- **节奏铁律**：persona + 工具描述 + 系统提示三处写死「一次只写一章」。
- `createServerFsio` 补齐 `readJson` / `readJsonl` / `writeJson` / `appendLine`（与 `createFsio` 接口同构）；提案新增 `appliedAt` / `discardedAt`。
- **preset-deploy 版本感知**：同版本跳过；版本不同逐文件比对，未改动文件直接更新、已改动文件备份 `.user.bak` 再更新；部署写 `.deploy.json` 清单。
- 测试 117 项。

## 0.6.6 (2026-09-14)

- REST 多工作区扫描：从 `~/.dsh/sessions/` 目录名反推会话工作区列表（`statSync` 验证），`scanAllBooks()` 扫全部根合并书目（同名 cwd 根优先）；`locateBook(bookId)` 跨根定位，11 个按 id 找书的端点全部跨根读写；删除端点改走 `locateBook`；`POST /projects` 支持 `body.workspace`。
- 测试 110 项。

## 0.6.5 (2026-09-14)

- 项目改名：卡片内联输入，`POST /projects/:id/rename`，只改 `novel.json.title` 不挪目录。
- 项目删除：卡片两步确认，走既有 `DELETE /projects/:id` 软删。
- 测试 110 项。

## 0.6.4 (2026-09-14)

- 未保存草稿返回/换章前确认（丢弃/取消）。
- 项目卡改真 `<button>`（键盘/读屏可用）。
- 删除二次确认补「取消」出口。
- 颜色 token 化（硬编码 hex → dsw 别名 + 浅色回退）。
- 切章读取失败给报错；`openProject` 并行请求；头部与列表去重刷新；title 输入受控同步。
- 测试 108 项。

## 0.6.3 (2026-09-13)

- TTS 修复：`speechSynthesis.speak()` 只收 `SpeechSynthesisUtterance` 实例（新增 `defaultUtteranceFactory()`，headless 退回普通对象）。
- 连播跳缺口：新增 `nextChapterAfter`（按已排章节目录取下一存在的章）。
- `synth.speak` 包 try/catch，单块同步抛错不卡播放链。
- 服务端路径：`bookId` 一律 `safeDecode` + `validBookId` 校验（拒空/`.`/`..`/分隔符），11 处统一。
- `api.js`：超时与调用方中止分开报错。
- 测试 106 项。

## 0.6.2 (2026-09-13)

- `apiFetch` 加固：单请求 12s 超时（AbortController）；响应非 JSON 给可读指引（硬刷新）；`ok:false` 契约不变。
- `refreshProjects` 加探针日志（请求/失败各一条，console 分诊）。
- 测试 103 项。

## 0.6.1 (2026-09-13)

- 新增 `GET /projects/:id/elements`：聚合档案 / 大纲 / 角色卡 / 设定 / 时间线五类要素。
- `fsio.js` 服务端半新增 `listEntries`。
- 新视图 `views/overview.js`：要素总览 + 空态引导；`<details>` 折叠；接口失败置空不影响打开书。
- 测试 100 项。

## 0.6.0 (2026-09-13)

- 新增 `GET /projects/:id/chapters`（章节目录，按章号升序）。
- 详情页两个标签「基本信息 / 章节听书」；TTS（`src/client/tts.js`）：正文切块逐块合成、连播、代际计数（stop/重播后迟到 onend 作废）、面板卸载/换书/删书/换会话一律 stop、无语音引擎给可读报错。
- 空书章节标签给引导。
- 自检脚本修一处正则误报（`from\s*["']` 加负向后行断言）。
- 测试 99 项。

## 0.5.1 (2026-09-13)

- 撤销「会话有项目才显示」门控：`apply` 无条件 `openForgeTab`，锻炉恢复右侧栏常驻独立 tab；面板内仍按会话过滤项目列表。
- `session-watch.js` 调度语义保留，仅供测试直调。
- 测试 94 项。

## 0.5.0 (2026-09-13)

- 入口迁移到官方右侧栏 tab 三步契约（`sidebarRightTabs.register` → `slots.register` → `sidebarRight.openTab`）；删除左侧栏 DOM 注入路线（`sidebar-entry.js` / `drawer.js` 退场，产物反向断言守着）。
- 项目跟会话走：`novel.json.sessions` 归属集（创建写会话、`requireBook` 补录当前会话）；面板按会话过滤项目列表；新增 `src/client/session-watch.js`。
- `POST /projects` 支持 `body.session` 打归属戳。
- 测试 94 项。

## 0.4.2 (2026-09-13)

- 补上构建链：新增 `src/client/` 源码树（ESM 唯一真相）与 `scripts/build-client.mjs`（esbuild，`src/client/` → `lib/client.js` 经典脚本；react external 由宿主提供）；`npm run build` + `pretest`（测试跑当前源码构建产物）；构建内置版本守卫（`PLUGIN_VERSION` ≠ package.json version 即失败）。
- 移出 `lib/client/` 目录（与产物同名歧义）；`ENTRY_SELECTOR` 转为真用途（幂等去重）；移除遗留 `dsh.client.inject` 声明。
- 测试 79 项。

## 0.4.1 (2026-09-13)

- 修复左侧栏入口被 React reconcile 冲掉后不再恢复：`placeEntry` 族选择器排队 + 双观察自愈（`waitObserver` + `rootObserver`），判据改「现在还在不在」。
- 新增 `data-dsh-plugin` / `data-dsh-part` 标记；`apply()` 加分诊日志。
- 测试重写为行为测试（`test/helpers/dom.mjs` 仿真宿主 DOM，真跑 `apply()`）：插入位置、冲掉自愈、侧栏后到、整棵替换重挂、点入口挂抽屉。测试 78 项。

## 0.4.0 (2026-09-13)

- 入口改为左侧栏 DOM 注入 + 全屏抽屉（0.5.0 撤销）；`lib/client/drawer.js` / `sidebar-entry.js` 初版。

## 0.3.10 (2026-09-13)

- 书目发现区分必需/可选文件：`novel.json` 必需，账本/伏笔/风格基线可选（缺失 = 零值，不进 readError）；仅在读到 `novel.json` 时生成摘要。
- 测试 85 项。

## 0.3.9 (2026-09-13)

- 书目预筛：新增 `dirHasNovel`（1 次 `list` 判目录内有无 `novel.json`，只对真实书目录读盘）；扫描上限 `MAX_SCAN=30` / `MAX_BOOKS=12`；任何异常一律按「不是书」降级。
- 测试 83 项。

## 0.3.8 (2026-09-13)

- 数据面根路径纠正：`list` 用工作区相对根 `"."`（list 受工作区边界限制、read 不受限）；`read` 带 range 必填对象；返回按 `WorkspaceFileText.text` 取值并带出 `absolutePath`；`loadBookConsole` 两态判定（根本身是书 / 一级子目录为候选书）。
- 测试 82 项。

## 0.3.7 (2026-09-13)

- list 根路径用 `$host.home` 作为工作区绝对根；read 实参按「2 业务实参 + 可选 signal」重排。（0.3.8 修正此方案。）

## 0.3.6 (2026-09-13)

- client `inject` 补 `"remote.workspaceFiles"`（remote 子域必须显式声明）。

## 0.3.5 (2026-09-13)

- 数据面接入 `ctx.remote.workspaceFiles`（list / read / stat 探测形态）。

## 0.3.4 (2026-09-13)

- 面板改走 remote 数据面读盘的初版（0.3.6–0.3.8 连续修正调用形态）。

## 0.3.3 (2026-09-12)

- 面板项目列表/详情与 REST 对接（`GET /projects`、`GET /projects/:id`）。

## 0.3.2 (2026-09-12)

- REST 基础面：书目录扫描、novel.json 读取、`trusted` fence 鉴权。

## 0.3.1 (2026-09-12)

- `lib/server-api.js` 初版：REST 注册框架、`readJsonBody` / `fail` / `writeJson` 基元。

## 0.3.0 (2026-09-12)

- 面板雏形：项目列表 + 详情只读（内嵌于产物 bundle）。

## 0.2.0 (2026-09-11)

- 上下文包预算化（人物卡 2800 字符均摊）、`novel_audit` 空指针与缺失文件跳过、账本 chapter 护栏（章号不得超前已写章节 +1）、`repetitionWindow` 可配置（默认 10）、短文本扫描置信提示。
- 世界书 `priority`（0–100）与递归激活（限 2 轮）；伏笔 `plan`（超期硬告警）；伏笔改期通道（同 id 未回收改 plan/setup，审计区分 setup/replan）；`novel_project repair`（索引-磁盘对账）。
- 测试 32 项。

## 0.1.1 (2026-09-11)

- 同 0.2.0 合并发布前的热修批（预算化、护栏、repair 等，随 0.2.0 收口）。

## 0.1.0 (2026-09-11)

首个可用版本。

- 10 个 `novel_*` 工具：project / outline / character / worldbook / briefing / write_chapter / ledger / noai_scan / audit / propose。
- 四道写章门禁：细纲批准 → 细纲文件存在 → 机审（字数/重复/要素）→ 账本同章冲突检查。
- 事实账本与伏笔台账（历史保留、跨章推进放行、同章改值拒绝）。
- 写前简报上下文包（细纲→人物卡→账本→伏笔→世界书→上章结尾→摘要→大纲，预算裁剪）。
- 六维结构性去 AI 味扫描（纯本地计算）。
- 确定性章节审计（字数/对话占比/章末钩子/8 字 shingle 重复率/要素覆盖）。
- 修改提案制（propose → 用户确认 → apply 生成新版本；旧版永不覆盖）。
- agent 预设「小说锻炉」随包部署；全动作 audit.jsonl 审计；书稿 io 走宿主 ctx.fs。
- 测试 25 项。
