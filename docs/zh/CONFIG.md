> 本文从 [主 README](../../README.md) 拆出。

## 配置（cordis.patch.yml）

| 项 | 默认 | 说明 |
| --- | --- | --- |
| minChapterChars | 2000 | 单章下限（机审拒绝线，网文连载单章标准） |
| maxChapterChars | 4000 | 单章上限（超了提示拆章） |
| contextBudgetChars | 6000 | 写前简报**核心包**预算（大纲/契约/账本/人物卡等）。推在核心包之后的二十来段追加内容（字数目标、写法规则、样稿、体检……）另有独立硬预算 = 本值的一半（下限 1200 字）：必需段永远装，其余超预算即丢并在回执 `dropped`/warnings 点名。简报回执的「预算报账」行给出两本账的用量/上限与合计，`totalChars` 就是模型实际看到的字数 |
| scanTopK | 8 | 扫描报告每维最多列出的问题数 |
| repetitionWindow | 10 | 跨章重复检测的滑动窗口（与前 N 章比对） |
| skipPresetDeploy | false | 跳过预设部署 |
| requireHumanApprove | false | **闸门收紧 B**：开=细纲批准只剩人工通道（面板/REST），模型工具面 `novel_outline approve` 与导入补批直接拒绝；关（默认）时行为不变 |
| requireHumanProject | false | **闸门收紧 C**：开=项目面四类松动入口只剩人工通道（阶段重置/九阶段 force 越级/承诺书模板覆盖/伏笔回收 force），模型面拒绝、REST 人通道恒可用 |
| engine.channels.\* | 继承当前选中的模型 | 旁路通道（polish/proofread/annotate/expand/draft/ledger/consistency）按通道覆盖；不配时优先用当前会话的模型选择（`agent.model.current()`），其次用 DSH 默认模型服务（`agentDefaultModel.currentSelection()`，兼容旧宿主 plain 对象），长文通道（polish/proofread/draft）`timeoutMs` 默认 600000，短任务通道（annotate/expand/ledger）默认 512 tok（ledger 超时 120s；consistency 2048 tok / 120s，仅 `consistencyReview.enabled` 开启时调用） |
| engine.channels.\*.maxTokens | 0 | 0＝不传，继承宿主按模型校准的上限（推荐保持默认）；显式设小会被推理模型的思考+整章重写烧穿（报 `OUTPUT_TRUNCATED`） |
| engine.retries | 2 | 旁路调用的指数退避重试次数 |
| engine.attachSession | false | 旁路流是否写进会话记录；默认不写（这才是"不占主对话"） |
| allowedHosts | [] | 面板 API 的额外本机白名单：裸主机名数组（不带端口，大小写不敏感，Origin 共用同一集合）；默认空 = 只许 localhost/127.0.0.1/[::1]，与未配置逐字相同；拒通配符。经域名访问还需宿主 `--trusted-host`（v1.14.1 起 REST 由宿主准入把关） |
| autoOpenPanel | true | 打开 DSH web 时自动展开锻炉 tab；false 只关自动弹出，tab 仍常驻 |
| search.autoAnnotate | true | 写章落盘后自动给本章新块补语义标签（后台执行，封顶 4 块）；false 整体关掉 |
| ledgerExtract.enabled | true | 批量起草 / 面板保存 / 提案应用**三条路径**落盘后自动抽取账本行（记忆链不断）：每章后台抽「正文里确实发生的状态变化」→ 证据双校验 → 落 pending 事实行，并把该章 `batch-no-ledger` 债自动换成 `ledger-pending`（待你复核）；显式 `false` 才回到 lite（只记 `batch-no-ledger` major 债、零模型成本） |
| ledgerExtract.maxLines | 8 | 每章抽取行数封顶（超限部分不收，回落债——防模型一次性灌爆账本） |
| consistencyReview.enabled | false | **人设一致性复核**（写章时对「设定卡 vs 本章行为」调一次模型找矛盾——行为规则这类语义约束词表判不了）：命中进 warning + `character-inconsistency` major 债，**永不阻断**；engine 不可用/失败静默跳过。默认关＝零模型成本，开启后每章 +1 次调用（走 consistency 短通道） |
| draftRepair.enabled | false | 批量起草**有界修复回环**：提交被正文级门禁拒（机审/内容门禁/细纲禁项）时，把驳回原因喂回模型整章重写再交门禁；默认关（保持「被拒章留候选、手动续跑」的既有行为） |
| draftRepair.rounds | 2 | 每章修复轮数封顶（1–3；第 3 次驳回即触发同章熔断，上限 3）。修复预算耗尽仍拒 → 该章落 `needs-attention` 检查点终态（改细纲/场景契约后续跑），不无限烧调用 |
| includeHostCompensation | false | **宿主补偿纪律开关**：`lib/discipline.js` 里标了 `compensation` 的条目（present 交付退化、回合输出预算被前置说明吃掉）默认不下发——它们是宿主/协议问题的转嫁，不是创作纪律，每回合还占常驻 token。旧宿主仍会撞这两个形状（收尾死锁 / 写章回合被前置说明截断）时打开，行为回到 1.15.x。原文一直留在单一来源里，不丢知识 |

> `engine` 整块都可省略——省略即「用当前路由、重试 2 次、不写会话」，最省心的默认。
> 宿主没有模型服务时插件照常装载，只有真正调用旁路通道时才返回可读错误。

---

[← 返回主 README](../../README.md)
