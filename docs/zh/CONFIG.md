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
| requireHumanApprove | true | **闸门收紧 B**：默认开=细纲批准只剩人工通道（面板/REST），模型工具面 `novel_outline approve` 与导入补批直接拒绝；面板设置页「人工闸门」可关（关=模型可自批，全自动） |
| requireHumanProject | true | **闸门收紧 C**：默认开=项目面松动入口只剩人工通道（阶段重置/九阶段 force 越级/承诺书模板覆盖/伏笔回收 force/已批准战略蓝图覆盖与批准/破坏性还原类动作：快照恢复·清空回收站·执行回退·撤销回退·承诺书回退旧版），模型面拒绝、REST 人通道恒可用（面板「维护操作」卡也可点）；面板设置页可关 |
| strategyGate | block | **战略蓝图门禁**（长线战略层）：`block`=还没写过正文的新书无完整已批准战略蓝图拒写正文，存量书降级警告+`strategy-gap` major 债；`warn`=只警告记债；`off`=关闭战略层（简报也不出战略位置段）。面板设置页「人工闸门」可改 |
| engine.channels.\* | 继承当前选中的模型 | 旁路通道（polish/proofread/annotate/expand/draft/ledger/consistency）按通道覆盖；不配时优先用当前会话的模型选择（`agent.model.current()`），其次用 DSH 默认模型服务（`agentDefaultModel.currentSelection()`，兼容旧宿主 plain 对象）；长文通道（polish/proofread/draft）`timeoutMs` 默认 600000，短任务超时 annotate/expand 60s、ledger 120s；所有通道输出上限默认继承宿主按模型校准的上限（`maxTokens: 0`），仅 consistency 默认 2048 tok / 120s（仅 `consistencyReview.enabled` 开启时调用） |
| engine.channels.\*.maxTokens | 0 | 0＝不传，继承宿主按模型校准的上限（推荐保持默认）；显式设小会被推理模型的思考+整章重写烧穿（报 `OUTPUT_TRUNCATED`） |
| engine.retries | 2 | 旁路调用的指数退避重试次数 |
| engine.attachSession | false | 旁路流是否写进会话记录；默认不写（这才是"不占主对话"） |
| allowedHosts | [] | 面板 API 的额外本机白名单：裸主机名数组（不带端口，大小写不敏感，Origin 共用同一集合）；默认空 = 只许 localhost/127.0.0.1/[::1]，与未配置逐字相同；拒通配符。经域名访问还需宿主 `--trusted-host`（v1.14.1 起 REST 由宿主准入把关） |
| autoOpenPanel | true | 打开 DSH web 时自动展开锻炉 tab；false 只关自动弹出，tab 仍常驻 |
| search.autoAnnotate | true | 写章落盘后自动给本章新块补语义标签（前台写章链等待本次打标；单次最多 12 块，当前章优先、余量补旧章未标块）；false 整体关掉 |
| ledgerExtract.enabled | true | 批量起草 / 面板保存 / 提案应用**三条路径**落盘后自动抽取账本行（记忆链不断）：每章后台抽「正文里确实发生的状态变化」→ 证据双校验 → 落 pending 事实行，并把该章 `batch-no-ledger` 债自动换成 `ledger-pending`（待你复核）；显式 `false` 才回到 lite（只记 `batch-no-ledger` major 债、零模型成本） |
| ledgerExtract.maxLines | 8 | 每章抽取行数封顶（超限部分不收，回落债——防模型一次性灌爆账本） |
| consistencyReview.enabled | false | **人设一致性复核**（写章时对「设定卡 vs 本章行为」调一次模型找矛盾——行为规则这类语义约束词表判不了）：命中进 warning + `character-inconsistency` major 债，**永不阻断**；engine 不可用/失败静默跳过。默认关＝零模型成本，开启后每章 +1 次调用（走 consistency 短通道） |
| draftRepair.enabled | false | 批量起草**有界修复回环**：提交被正文级门禁拒（机审/内容门禁/细纲禁项）时，把驳回原因喂回模型整章重写再交门禁；默认关（保持「被拒章留候选、手动续跑」的既有行为） |
| draftRepair.rounds | 2 | 每章修复轮数封顶（1–3；第 3 次驳回即触发同章熔断，上限 3）。修复预算耗尽仍拒 → 该章落 `needs-attention` 检查点终态（改细纲/场景契约后续跑），不无限烧调用 |
| includeHostCompensation | false | **宿主补偿纪律开关**：`lib/discipline.js` 里标了 `compensation` 的条目（present 交付退化、回合输出预算被前置说明吃掉）默认不下发——它们是宿主/协议问题的转嫁，不是创作纪律，每回合还占常驻 token。旧宿主仍会撞这两个形状（收尾死锁 / 写章回合被前置说明截断）时打开，行为回到 1.15.x。原文一直留在单一来源里，不丢知识 |
| engine.http.baseUrl | （空＝不启用） | **BYO 直连**：旁路工序（润色/校对/打标/扩写/起草/账本抽取/一致性复核）改走你自己指定的 OpenAI 兼容端点，不再用宿主路由。填到**含版本段**的根（如 `https://<你的端点>/v1`，插件自己拼 `/chat/completions`）；协议必须是 http/https。宿主有模型服务时**宿主路由优先**，这一块只在宿主无服务时生效 |
| engine.http.apiKey | （空） | 该端点的 Bearer 凭证。留空＝端点不校验凭证（本地推理服务常见）。**面板不提供这一项**——含密钥的旋钮不进面板白名单，请手改 `~/.dsh/cordis.patch.yml` |
| engine.http.model | （空） | 模型名。HTTP 传输下 model 是单一来源：通道级 `engine.channels.*.model` 覆写在这条线上不生效 |
| search.embedding.enabled | false | **检索向量层**：给长篇检索加一路语义召回（作者用同义说法也能召回原文段）。开＝正文块会送到你指定的嵌入端点做向量化；不开＝纯本地词法检索，零出网 |
| search.embedding.baseUrl | （空） | 嵌入端点（含版本段，插件拼 `/embeddings`）。`enabled=true` 时必填 |
| search.embedding.model | （空） | 嵌入模型名。`enabled=true` 时必填。**换模型＝向量缓存整体失效**（缓存键带模型标识，不会把旧模型的向量混进新模型的坐标系里算余弦——那会静默地检索错） |
| search.embedding.apiKey | （空） | 嵌入端点凭证。同样不进面板，请手改 patch 文件 |
| search.embedding.dims | 0 | 0＝以端点返回的维度为准（不预先校验）；填正数＝预先校验维度，不符即跳过该批并显形（防错维向量污染缓存） |

> `engine` 整块都可省略——省略即「用当前路由、重试 2 次、不写会话」，最省心的默认。
> 宿主没有模型服务时插件照常装载，只有真正调用旁路通道时才返回可读错误。

### 出网行为（配了端点之后，什么会离开你的机器）

默认**不出网**：宿主路由可用时，模型调用全走宿主；检索、门禁、审计全在本地算。
只有你**显式配了**下面两类端点，插件才会自己发请求——而且请求**不经宿主**，直接发往你写的地址。

| 通道 | 什么会离开本机 | 什么时候发 | 怎么关 |
| --- | --- | --- | --- |
| `engine.http`（BYO 直连） | 旁路工序的提示词与模型产出（润色/校对/打标/扩写/起草/账本抽取/一致性复核的输入片段） | 那些旁路工序被调用时 | 删掉 `engine.http` 整块 → 回到宿主路由 |
| `search.embedding`（检索向量层） | **本书正文切出的块**（约 300 字一段）与你的检索词 | 建索引 / 写章 / 面板保存 / 提案应用后的向量回填，以及每次 `novel_search query` 的检索词 | `search.embedding.enabled: false` → 只走本地词法检索 |
| 更新检测（设置页「检测更新」） | 只向 `registry.npmjs.org` 请求本包 latest 版本号（不发送任何书稿/个人数据） | 只有你点设置页「检测更新」按钮时发一次（REST `GET /update-check`） | 不点就不出网；检测只展示升级命令，不自动安装 |

要点：向量回填是**后台**跑的（写章落盘即返回，不等嵌入）；嵌入失败只影响语义召回这一路，
词法检索照常；向量缓存是**派生物**，删掉 `书/.novel/index.db` 重跑 `novel_search build` 即得。

MCP 通道用环境变量配这两类端点（`NOVEL_FORGE_API_BASE/KEY/MODEL`、`NOVEL_FORGE_EMBED_BASE/KEY/MODEL`），
见 [MCP 安装教程](INSTALL-MCP.md)。

---

[← 返回主 README](../../README.md)
