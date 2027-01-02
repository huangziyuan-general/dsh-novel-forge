> 本文从 [主 README](../../README.md) 拆出。

## 数据布局（一本书 = 会话工作区里的一个目录）

```text
我的书/
├─ novel.json            # 机器状态：九阶段/批准/章节索引/cast/提案索引/熔断计数
├─ 大纲/全书大纲.md
├─ 大纲/细纲/第3章.md
├─ 人物/测试角色.md           # 人物卡（Markdown，briefing 原文注入）
├─ 设定/世界书.json        # [{id, keywords[], content, always, priority}]
├─ 设定/术语表.json        # [{term, definition}]
├─ 设定/场景契约.json      # 按章的出场/隐藏人物、世界书白名单、禁项
├─ 设定/语言基因.json      # 按人物：句长/逻辑/口头禅/绝不说/小动作/语域
├─ 设定/故事承诺书.md      # 自由承诺书或本地题材模板；每次写章注入
├─ 正文/第3章-雨夜来客-v2.md   # 版本化，永不覆盖
├─ 账本/facts.json        # [{entity, key, value, chapter, note}]
├─ 账本/伏笔.json          # [{id, setup, chapter, plan, payoffChapter}]
├─ 账本/relations.json     # 人物/组织间关系状态线（盟友/仇敌/师徒/信任度…）
├─ 账本/arcs.json          # 单人物维度随章推进（成长/信任度/嫌疑度…）
├─ 账本/cognition.json     # 认知账本：谁知道什么 / 不知道什么 / 读者已知
├─ 账本/pledges.json       # 叙事契约：pledge/deadline/secret，带到期章号
├─ 账本/样稿.json          # 写作样稿库：认可样稿与注入批准位
└─ .novel/
   ├─ audit.jsonl         # 全动作审计（谁在哪章做了什么、何时被拒）
   ├─ batch-checkpoint.json # 批量断点 + records 逐章状态/错误/调用指标（status: running→done|partial）
   ├─ index.db            # 检索索引（派生物：删了重跑 novel_search build 即得）
   ├─ invocations/         # 幂等回执（重复请求识别；保留最近 200 个 / 30 天）
   ├─ backups/            # 书稿状态快照（index.json + 每份快照目录；写章/提案/面板保存自动拍，保最近 5 份；不含正文多版本文件）
   ├─ trash/              # 回收站（index.json + 被删条目存证：世界书条目/场景契约/术语/整书 novel.json）
   ├─ recovery-pruned.json # 已清理恢复候选的有界索引（404 区分已清理与不存在）
   ├─ annotations.json    # 可重定位审稿批注（open / resolved / stale）
   ├─ extraction-proposals.json # 待人工编辑、选择和应用的档案候选
   ├─ preferences.json    # 仅由用户明确确认的本书长期偏好
   ├─ reader-promises.json # 结构化题材清单；手工承诺书会将它清空
   ├─ commit-journal.json # 提交事务日志（写章/提案应用/面板保存共用的 pending 账本增量；
   │                        崩溃在 novel.json 之后、账本之前时，下次提交先恢复重放；
   │                        冲突转 hard 债 + 人工核对。确认无用后可手工删除）
   └─ proposals/P3-xxx.json
```

工作区根下还可以有一个与各书目**平级**的 `书库/`——外部小说饲料，多本书共享
（`library.json` + 原文 txt + 可选语义拆书 Markdown 报告；不进本书上下文包、不参与本书一致性判定）。

全部文件都在会话工作区内、走宿主 `ctx.fs`（受沙箱与审批策略约束），可直接进 Git / Obsidian。
卸载插件不影响任何书稿数据。

---

[← 返回主 README](../../README.md)
