# 合成样例库

`灯下归客/` 是一本**纯合成**的短样例书（人物、地名、情节全部虚构），用本插件自己的工具链
（`novel_project init` → `novel_outline save_book/save_chapter/approve` → `novel_character save`
→ `novel_worldbook add` → `novel_ledger foreshadow_setup` → `novel_write_chapter`）生成。

## 里面有什么

| 文件 | 内容 |
| --- | --- |
| `novel.json` | 书目档案：两章已落盘（各 v1）、细纲已批准、平台口径（起点）、账本来源指纹 |
| `大纲/全书大纲.md` | 两卷规划（卷一 1-10 章、卷二 11-20 章） |
| `大纲/细纲/第1章.md`、`第2章.md` | 带「对齐」行 + 「本章必写场景」（含拍行）+ 「本章禁止偏离项」的严格档细纲 |
| `人物/沈青梧.md`、`周砚.md` | 人物卡（含语言基因写法） |
| `设定/世界书.json`、`写法规则.json` | 两条世界书条目 + 默认写法规则台账 |
| `账本/facts.json`、`伏笔.json`、`outline-log.json`、`阶梯.json` | 事实 / 伏笔 / 细纲留痕 / 进度阶梯台账 |
| `正文/第1章-灯下无客-v1.md`、`第2章-红线-v1.md` | 两章正文（各约 2100 字，机器口径） |

`novel.json` 的 `sessions` 留空（未认领旧书），`.novel/`（审计、索引、快照等机器状态）
不随样例发布——插件读到后按需重建。

## 怎么用

- **拷进工作区**：把 `灯下归客/` 整个目录复制到你的小说工作区根目录，打开锻炉面板即可看到
  这本书（首次访问会按「未认领旧书」询问归属）。
- **验证/测试**：`test/samples-library.test.mjs` 把样例拷进临时工作区，用真实工具链跑
  `novel_project check`（零硬伤）、`novel_briefing`、`novel_audit`、`novel_quality check`
  与「注入预览」数据面，防止样例腐烂。
- **发布验收**：`npm run verify-release` 会检查样例结构是否自洽。

样例只用于演示与测试，不要拿它当正式书稿。修改样例题材时请同步更新本说明与测试。
