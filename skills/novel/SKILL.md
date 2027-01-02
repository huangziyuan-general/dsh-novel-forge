---
name: novel
description: Use when the user asks to write, create, outline, or continue a novel/小说/网文（开书/新书/下一章/续写/细纲/大纲/世界观/人物卡/伏笔/发书），or when novel_* tools or the 锻炉面板 workflow are involved. Enforces dsh-novel-forge discipline: briefing before writing, ledger after every change, stage gates, one chapter at a time.
---

# 小说锻炉工作流

长篇一致性靠工程不靠记忆。所有 novel_* 工具在本插件里；面板（锻炉 tab）是同一套数据的图形入口。

## 首要原则（纪律正文在工具层，本技能不抄第二份）

写前 briefing、写后落账、细纲/场景契约门禁、逐章推进（不连写）、提案主权、字数口径、检索口径——这批**常驻纪律只维护一份**：插件装配时注入的 systemPrompt，源码单一来源是 `lib/discipline.js`。本技能不再复述它们：三处措辞必然漂移，而「技能说能、门禁说不能」比少一条更伤。技能只负责**怎么做**（顺序、参数形状、技法索引）。

三条只在技能里说的执行口径：

1. **证据要么照抄、要么别传**：`facts_evidence` 每行是 **「实体|键|正文原句」三段**——实体与键必须和同批 `facts_updates` 的某一行一致（中间的键不能省），正文原句必须**逐字**出现在本次提交的正文里（忽略空白差异），找不到就整章拒收——凭印象转述等于自拒。
2. **回溯只用工具**：引用「第 N 章时」的状态用 `novel_ledger status_at`，查某值哪章改的用 `timeline`，找前文段落用 `novel_search query`。**不要 dump `novel.json`/`facts.json`，也不对全书做「深度探索」**——原始 JSON 没有叙事结构，塞进上下文只会挤爆本回合预算，越挖越深还拼不出剧情线。
3. **字数以简报为准**：本书自定义 > 投放平台 > 插件默认，动笔前看 `novel_briefing` 的「本章字数目标」段，别拿工具描述里的默认数或上一本书的区间硬套。

## 开新书（无书时按序走）

1. `novel_project init`（book/genre/logline 一句话立意）——**开书前先问一句每章字数**：用户给了就写成 `chars: "2500-3500"`（落库成本书事实，之后所有门禁/简报/提案都按它判），给了平台就写 `platform`（qidian/fanqie/jjwxc/qimao/feilu），两个都不要就别传（回落到插件默认口径，不许自己替用户定）。用户中途想改：`novel_project action=chars`。
2. `novel_project promise` 写故事承诺书（本书承诺什么爽点、绝不做的事——每次写章自动注入）；需要题材基准时用 `promise_template` 零 token 生成固定清单，已有承诺书须用户确认后 `force:true` 覆盖。结构化清单从承诺书派生：「## 读者承诺清单」段每条「- 条目」或「- id｜label：promise」都会成项，「## 可核验条款」段用管道行式「要素|关键词,关键词|每章最低命中」才进机判条款。写完若干章可用 `promise_review` 复核最近三章，非 uncertain 项必须带原文证据；它只是建议，不是门禁或评分。
3. 设定固化：`novel_worldbook add`（关键词触发或 always 常驻）；人物 `novel_character save`（多角色同台务必建 voice 语言基因卡：句长/口头禅/禁忌）
4. `novel_outline save_book` 全书大纲
5. `novel_outline strategy_template` 先查题材/平台模板（节奏/卷长/节点）→ `strategy_save` 战略蓝图（卷表从第1章连续排到预计总章数/弧线终点/节奏参数）→ `strategy_check` 补缺口 → 批准（默认人工闸开，作者在面板「体检」页批准；新书无完整已批准蓝图拒写正文）。每卷末或每 30 章 `strategy_review` 复盘；旧书无蓝图先 `strategy_backfill` 抽骨架再填空
6. 逐章循环：`novel_outline save_chapter`（含 `## 本章必写场景` 与 `## 本章禁止偏离项` 契约段）→ `novel_outline approve` → `novel_scene save`（出场人物/隐藏人物/禁项/**pov 视角人物 + povMode 人称**——第一人称稿填主角名，插件据此判「叙述越权」并豁免第一人称里本名不出现的假缺失；有反转要藏时 hidden 人物档案不进上下文、正文出现其名会被拦）→ `novel_write_chapter`（title/content/summary/facts_updates/beat 节奏申报，可选 facts_evidence、cognition_updates）
   - 「必写场景」格式照抄这个样子（拍写在场景行内括号里，或场景行下方的「拍：…」独立行，两种都认；**「：」前的摘要短语要能在正文里逐字出现，拍不要求逐字**）：

     ```markdown
     ## 本章必写场景

     - 渡口夜审：货单对不上，掌柜的汗比话多。（拍：船工当众发难）（拍：账册摊开对笔迹）（拍：一炷香内破绽自现）
     - 巷口追击：有人比马队先到了一步。
       拍：翻墙、截巷、换衣三段跑位
       拍：追到死巷才发现追错人，真目标已出城
     ```
6. 伏笔：`novel_ledger foreshadow_setup` 必带 plan（预计回收章）；回收时 `foreshadow_payoff`。超期未回收优先安排，别开新钩盖旧账。
7. **关系与弧线落账**（v1.4.0）：人物/组织**之间**的关系变化（盟友→仇敌、信任度升降…）随 `novel_relation update` 落账（多行「A|B|维度|值[|备注]」，(A,B) 与 (B,A) 自动归一）；单人物**弧光维度**（成长/无畏/嫌疑度…）随 `novel_arc update` 落账（多行「人物|维度|值[|趋势][|备注]」）。**三者别混**：境界/位置/持有 → 事实账本（`novel_ledger`）；人物间关系 → `novel_relation`；单人物弧光 → `novel_arc`。正文仍按旧关系写会被内容门禁每章 warning 点名（不拦）；弧线停走（≥15 章未推进）命中时写章链自动落 major 质量债（`novel_quality view` 可见）。收尾体检加跑 `novel_project check fullscan:true`（关系线/弧线/hard 质量债/无 plan 伏笔，零 token）。
8. **旧稿建档案走提案**：需要补人物卡或世界书时调 `novel_extract`（可指定章节范围与 all/character/worldbook）。候选必须有逐字原文证据，模型只负责提交，不能自行应用；告诉用户到锻炉面板逐项编辑、勾选并应用。人工后续改档造成冲突时不得强盖，应重新抽取或请用户手工合并。
9. **本书偏好只记明确授权**：只有用户明确要求长期记住/删除某条创作偏好时，才用 `novel_project preference` 并传 `confirmed:true`；不得从正文或修改历史推断。跳门禁、少记账、降低审稿标准等请求会被拒收，任何偏好都不能成为放行理由。

## 续写已有书

1. `novel_project status` 看阶段/章节/账本概况
2. `novel_briefing` 组上下文包（锚段是语感样本——模仿味道，不抄词句；伏笔回收/剧情线/人物认知边界全在包里，理解剧情要靠它，别去 dump 原文件或发起全书深度探索——见原则 3）
3. 按上一节第 5 步逐章循环推进
4. 写完若干章跑 `novel_project check` 全书一致性体检（死人复活/伏笔倒挂/索引缺失）

## 写作纪律

- 技法问题按下面「技法参考」的索引翻对应一篇（`novel_noai_scan` / `novel_audit` 报的是「哪里不对」，`references/` 给的是「怎么改」）
- 细纲回指前章的事实（谁说了什么、谁做了什么、谁持有何物）先核对前章正文与账本；发现细纲与已写正文冲突，用 `novel_outline save_chapter` 改细纲并重新 `approve` 再写，不要靠临时闪回圆场（写前简报里「细纲把前章账本…写成某角色说的」就是这类警告）
- 续写长篇先 `novel_style build` 建六维基线，交稿前 `check` 对照——报偏离方向即可，别把数字翻译成写作规则
- 字数不足被退稿时：把细纲场景写细写透，不是注水

## 技法参考（corpus，按需读，别整包塞进上下文）

检测层（`novel_noai_scan` / `novel_audit`）报的是「哪里不对」，`references/` 里给的是「怎么改」。出证据面症状才翻对应一篇，读完就动笔，不要预防性全读：

- 开头平 / structure 维低 / platform 前千字不爽点 → `references/chapter-openings.md`（十种强力开头 + 无效开头自查）
- 章末钩子弱 / trailerEnding 句式命中 / 伏笔超期无 plan → `references/hook-endings.md`（十三式钩子 + 与伏笔台账的配法）
- 字数不足被退稿 / dilution 维走高 → `references/content-expansion.md`（五条防注水红线 + 场景肌理充实）
- 对话干瘪 / 全人物一个说话味 / emotion 维高 → `references/dialogue.md`（潜台词 / 节奏 / 与 voice 卡配合）
- 卷级结构没定 / 弧线停走（major 债）/ 伏笔没埋回收 → `references/plot-structures.md`（三幕骨架 + 草蛇灰线进台账）
- 人物扁平 / 反派单面纸板 / 配角工具人 → `references/character-craft.md`（矛盾驱动 + 侧面揭示三法）

参考文件在 skill 的 `references/` 下（宿主注 Base directory），用 read 按名取；一次最多翻一篇，读完即写。

## 质检与发布

- `novel_audit`：platform 按（起点吃长线结构与章末钩子 / 番茄吃前千字爽点）；`censor:true` 发书前必跑（启发式预筛，命中仍须人工复核）
- 机审数字（novel_audit / novel_noai_scan / novel_diagnose）是证据，审稿结论必须引用；`novel_polish submit` 的 `review_quotes`（多行「位置|原文原句」）给了就硬校验——引文必须逐字（忽略空白）在**原文**里找到，太短/找不到即整章拒收；凭印象补全/改写转述的引文在这里被拦，不提供不校验（普通润色不受影响）
- 学习外部作品时：`novel_library analyze` 做零 token 结构画像；需要技巧与迁移方法时再用 `novel_library semantic`（复用现有模型路由）。语义结论必须带原文证据，代码会核对章节范围与引文；JSON 仅允许一次保守语法修复，不得借修复改写证据；校验失败就不保存报告，不得自行补写证据或把失败伪报成空结果。正文与同章细纲长段逐字重合会作为 minor 债提示，不要把场景摘要或登记原话误判成照搬，也不要为了消除提示机械改写必写内容。
- 导出 `novel_export`（md/txt/docx/epub，只允许落到 书/导出/ 内）；`split_volumes:true` 按大纲的卷区间一卷一文件

## 面板联动

面板按钮（润色/校对/导出/提案应用/批量起草）走旁路引擎，产物一律是提案（用户点「应用」才生效）；批量起草并发的第 2 章起看不到前章正文，连环悬念章不要并行。逐章失败原因与模型调用指标在批量断点的 `records` 里，排障先看它，不凭最终结果猜测。审稿项只发用户勾选部分与作者指导；批注跨版本重锚，无法可靠定位会标 stale，解决/重开不等于自动改正文；恢复候选只进编辑器，前章影响只提示复核，三路合并冲突默认保留当前稿——这些都不得被当成自动保存、自动重写或自动定稿的授权。**批量起草的账本盲区**：批量提交没有账本通道，正文落盘了但状态变化没进事实账本——`ledgerExtract.enabled` 默认**开**，插件会后台自动抽「正文里确实发生的状态变化」落成 `pending` 事实行（带逐字正文证据、证据双校验、行数封顶），并把该债换成 `ledger-pending`（minor，待你复核）；显式关掉才会回到每章一条 `batch-no-ledger`（major）债。**抽出来的行是机器初判、status=pending 不进门禁硬判**，务必人工核对无误再改 confirmed（错了就改对或删行），别把它当成已确认的设定。
