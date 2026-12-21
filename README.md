<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg" />
  <img src="assets/logo-light.svg" width="420" alt="小说锻炉" />
</picture>

# 小说锻炉 · Novel Forge

**让 AI 写长篇，代码替你把关。**

[![npm](https://img.shields.io/npm/v/dsh-novel-forge?label=npm&color=cb3837)](https://www.npmjs.com/package/dsh-novel-forge) [![downloads](https://img.shields.io/npm/dt/dsh-novel-forge?label=downloads&color=2c8a55)](https://www.npmjs.com/package/dsh-novel-forge) [![release](https://img.shields.io/github/v/release/huangziyuan-general/dsh-novel-forge?color=2ea44f)](https://github.com/huangziyuan-general/dsh-novel-forge/releases) [![tests](https://img.shields.io/github/actions/workflow/status/huangziyuan-general/dsh-novel-forge/ci.yml?branch=main&label=tests&color=2c8a55)](https://github.com/huangziyuan-general/dsh-novel-forge/actions/workflows/ci.yml) [![license](https://img.shields.io/github/license/huangziyuan-general/dsh-novel-forge?color=8250df)](https://github.com/huangziyuan-general/dsh-novel-forge/blob/main/LICENSE) [![node.js](https://img.shields.io/badge/node.js-%E2%89%A522.19-43853d?logo=node.js&logoColor=white)](https://nodejs.org/) [![MCP](https://img.shields.io/badge/Protocol-MCP-007ec6)](https://modelcontextprotocol.io/)

[English](./README.en.md) · 简体中文 · [30 秒装好](#30-秒装好) · [界面一览](#界面一览) · [完整文档](#完整文档)

**如果它帮你挡住过一次设定崩、水文或 AI 味，[进仓库按右上角 Star ⭐](https://github.com/huangziyuan-general/dsh-novel-forge) 让更多长篇作者看见**

<a href="https://github.com/huangziyuan-general/dsh-novel-forge"><img src="https://img.shields.io/github/stars/huangziyuan-general/dsh-novel-forge?style=social&label=Star" alt="GitHub Stars"></a>

</div>

---

写到第 60 章，主角的哥哥突然查无此人——他被写成了独生子。

你翻前文，改过三版，没人记得哪版算数。

模型不会承认自己记混了，它只会继续往下写，把裂缝越写越宽。锻炉把「谁在哪一章是什么状态」记成账：写新章前做时点推演（第 40 章断的腿，第 50 章还跑不跑），交稿后跑全书体检（死人复活、伏笔倒挂、章号缺口），同一章同一个值改两次直接拒收；正文按版本落盘，旧版永不覆盖——哪一版算数，有据可查。

一本书崩在第 300 章，很少是文笔问题，多半是账本问题。

它不是更长的提示词。门禁、审计、账本全在工具层和数据层，模型只管动笔；门禁与审计零 token，规则可对着源码核。

**适合谁：** 想写一本真正属于自己的小说、但还没动笔的人；还有已经连载到第 300 章、被「设定崩了」「前文失忆」「悬念泄底」「AI 味太重」卡住的老手。第一次写长篇，它替你把坑挡在前面；写到第 100 章，它替你记住前面 99 章。

## 30 秒装好

三条路线，挑一条：

| 路线 | 前提 | 适合 |
| --- | --- | --- |
| ① 手动装（DSH 宿主） | 已装 [DeepSeek Harness](https://github.com/deepseek-ai) 并跑通模型；Node ≥ 22 | 已经在用 DSH，两条命令装好 |
| ② 自动装（让 Agent 代劳，DSH 宿主） | 同上 | 不想自己敲命令：复制整段丢进 dsh 会话 |
| ③ MCP 装（**无需 DSH**） | Node ≥ 20 | Claude Desktop / Cursor / 任意 MCP 客户端 |

不选 DSH 也能用：③ 是零依赖 stdio MCP Server，暴露同一套 `novel_*` 工具，门禁 / 账本 / 审计行为与宿主内完全一致。

### ① 手动装（DSH 宿主）

**前提**：已装 [DeepSeek Harness](https://github.com/deepseek-ai) 并跑通模型；Node ≥ 22。

```bash
dsh plugin --profile web add npm:dsh-novel-forge   # 装插件
dsh web                                            # 启动，右侧栏出现「🔨 锻炉」tab
```

在会话里说一句「用 novel_project init 建一本书」，跟着九阶段看板走即可开写。

### ② 自动装：让 Agent 帮你装（DSH 宿主）

复制整段发给 dsh 会话：

```text
请帮我在本机安装 dsh-novel-forge 插件并建第一本书：
1. 核对 dsh 已安装且模型已跑通；Node ≥ 22。
2. 执行 dsh plugin --profile web add npm:dsh-novel-forge，然后 dsh web 重启。
3. 右侧栏应出现「锻炉」tab；在会话里让模型执行 novel_project init 建一本新书，
   一句话立意你来定（例如「废柴觉醒了不该属于他的力量」）。
4. 装完不要自动写章——按九阶段看板逐步推进，写章前先 novel_outline approve 细纲。
```

### ③ MCP 装（无需 DSH）

不用 DSH？走 MCP 通道（Node ≥ 20），npx 直跑、零安装：

```json
{
  "mcpServers": {
    "novel-forge": {
      "command": "npx",
      "args": ["-y", "dsh-novel-forge@latest"],
      "env": { "NOVEL_FORGE_ROOT": "/你的小说工作区" }
    }
  }
}
```

Claude Desktop / Cursor / 任意 stdio 客户端通用；完整配置（全局安装常驻形态、工作区环境变量、验证方法）见 [MCP 安装教程](docs/zh/INSTALL-MCP.md)。

## 三道关卡，全在本地

> 模型只管动笔；**写前 / 写中 / 写后**三道关卡全部由本地确定性引擎把守——零模型费用、可对着源码核。

<table>
  <tr>
    <th align="center">📐 写前<br/><sub>九阶段 + 雪花放大</sub></th>
    <th align="center">⚙️ 写中<br/><sub>多道落盘门禁</sub></th>
    <th align="center">📊 写后<br/><sub>零 token 审计</sub></th>
  </tr>
  <tr>
    <td align="center">
      <b>一句话立意 → 五句摘要 → 角色弧三元组 → 场景三要素 → 细纲 beat</b><br/>
      每层放大都进写前简报，动笔前就看见「这本书讲什么、这场要什么、什么在挡」
    </td>
    <td align="center">
      <b>机审 / 账本冲突 / 内容门禁 / 细纲契约 / 熔断</b><br/>
      同章改值=冲突拒绝；隐藏人物=正文出现其名即拦；旧版永不覆盖
    </td>
    <td align="center">
      <b>死人复活 / 账本矛盾 / 伏笔逾期 / 章号缺口 / 平台审稿</b><br/>
      逐章数字全部本地算出，不经过模型之手；五平台表带行号改法
    </td>
  </tr>
</table>

它替你挡住的事（全部代码化，可对着源码核）：

- 同章改值 → 冲突拒绝，不静默覆盖
- 隐藏人物 → 档案不进上下文，正文出现其名 → 内容门禁拦下
- 细纲漏写场景 → 拒稿；旧版 → 永不覆盖
- 跨章复读 / 水文 → 8 字 shingle 超阈值拒绝保存
- 长篇检索 → 零依赖本地跑，百章后仍能找回前文

完整 22 条硬约束见 [硬约束全表](docs/zh/HARD-RULES.md)。

## 界面一览

右侧栏「锻炉」面板实机渲染（以下均为**虚构示例数据**，非真实书目）：

<table>
  <tr>
    <td align="center"><img src="assets/mockups/png/real-5-润色守卫拦下.png" width="420" alt="润色守卫拦下"/></td>
    <td align="center"><img src="assets/mockups/png/real-2-详情-写作台.png" width="420" alt="详情 · 写作台"/></td>
  </tr>
  <tr>
    <td align="center"><b>润色守卫拦下</b>：核心卖点——代码拒绝，理由给全</td>
    <td align="center"><b>详情 · 写作台</b>：写章 / 编辑 / 字数，紧邻资料</td>
  </tr>
  <tr>
    <td align="center"><img src="assets/mockups/png/real-6-批量起草.png" width="420" alt="批量起草"/></td>
    <td align="center"><img src="assets/mockups/png/real-3-章节听书.png" width="420" alt="章节听书"/></td>
  </tr>
  <tr>
    <td align="center"><b>批量起草</b>：并发生成 · 串行过门禁 · 断点续跑</td>
    <td align="center"><b>章节听书</b></td>
  </tr>
</table>

> 以上是 `lib/client.js` 的**真实渲染**（非手绘 mock）；浅色 / 深色两套随宿主主题。其余界面（项目列表 / 资料 / 世界书 / 黄金三章诊断）见 [面板功能一览](docs/zh/PANEL.md)。

看完了觉得有用？[进仓库按右上角 Star ⭐](https://github.com/huangziyuan-general/dsh-novel-forge)

<a href="https://github.com/huangziyuan-general/dsh-novel-forge"><img src="https://img.shields.io/github/stars/huangziyuan-general/dsh-novel-forge?style=social&label=Star" alt="GitHub Stars"></a>

[![Star History Chart](https://api.star-history.com/svg?repos=huangziyuan-general/dsh-novel-forge&type=Date)](https://star-history.com/#huangziyuan-general/dsh-novel-forge&Date)

## 它能干什么

- **建书**：`novel_project init` 一句话建书，九阶段状态机引导 立意→设定→人物→大纲→分卷→细纲→正文，缺什么列什么。
- **写章**：`novel_write_chapter` 走多道落盘门禁（机审/账本/内容/细纲契约/熔断），写坏写穿拦在落盘前。
- **全书体检**：`novel_audit` 零 token 确定性数字——死人复活/账本矛盾/伏笔逾期/章号缺口一次列全。
- **平台审稿**：`novel_audit platform` 五张平台表（起点/番茄/晋江/七猫/飞卢），敏感自查七类带行号改法。
- **长篇检索**：`novel_search` 按记忆碎片把段落找回来，百章后不「看不见前文」。
- **批量起草**：并发生成、串行过门禁、断点续跑，单章失败不回滚整批。
- **章节听书 / 润色校对**：面板旁路引擎，产物是提案，你点「应用」才生效。

## 为什么不是又一个「提示词合集」

多数写作插件的约束写在系统提示里——模型心情好就守，赶进度就绕。本插件把「有明确对错」的部分做进代码，设计主线只有一条：

> **代码强制 > 提示词自觉。** 凡是「靠模型自觉」的约束都会失效；一致性、门禁、审计必须是工具层/数据层的硬约束。

三条可在仓库里对着源码核的事实：

1. **三条入口共用一份判定链**：面板「💾 保存」、`novel_write_chapter`、REST 写入走同一套门禁代码——没有旁路；唯一的放行开关显式记审计。
2. **模型无法自批提案**：修订提案模型只能登记、不能应用——「应用」是面板里用户的主权动作。
3. **审计零 token**：机审、去 AI 味扫描、平台审稿、一致性校验全部是纯本地计算——逐章审计成本为 0。

证据与标定数据见 [设计哲学](docs/zh/PHILOSOPHY.md)。

## 完整文档

| 主题 | 内容 |
| --- | --- |
| [安装方式](docs/zh/INSTALL.md) | DSH 插件三种来源 / 硬刷新 / 验证 / 预设部署 / MCP 客户端 |
| [MCP 接入](docs/zh/INSTALL-MCP.md) | Claude Desktop / Cursor / Codex / 任意 stdio 客户端 |
| [24 个工具](docs/zh/TOOLS.md) | `novel_*` 全量工具参数、职责、硬约束 |
| [硬约束全表](docs/zh/HARD-RULES.md) | 22 条 AI 写作通病与对应代码解法 |
| [设计哲学](docs/zh/PHILOSOPHY.md) | 为什么代码强制 > 提示词自觉 + 真机证据 |
| [面板功能](docs/zh/PANEL.md) | 会话与面板分工 / 典型会话流 / 面板功能一览 |
| [数据布局](docs/zh/DATA-LAYOUT.md) | 一本书的目录结构、账本、索引、提案 |
| [配置项](docs/zh/CONFIG.md) | `cordis.patch.yml` 全量配置参考 |
| [排障 FAQ](docs/zh/FAQ.md) | 装了没 tab / 按钮没反应 / 门禁拒绝 / 403 等 |
| [开发与测试](docs/zh/DEVELOPMENT.md) | 本地开发、构建、测试命令 |
| [已知边界](docs/zh/LIMITATIONS.md) | 安全模型、启发式判据、并发上限 |
| [兼容性](COMPATIBILITY.md) | 宿主版本要求与依赖面清单 |
| [更新记录](CHANGELOG.md) | 版本历史 |

## 社区 / 反馈

- ⭐ Star：[进仓库按右上角 Star](https://github.com/huangziyuan-general/dsh-novel-forge)
- Issue：安装 / 门禁 / 审计 / 面板任一类问题，直接 [开 issue](https://github.com/huangziyuan-general/dsh-novel-forge/issues)；报「按钮点了没反应」时附 console 里 `[novel-forge]` 日志。
- 建议与讨论：同走 issue（label 选 enhancement / discussion 即可）。
- 贡献：改工具先读 [AGENTS.md](./AGENTS.md) 架构不变量；改 `src/client/` 后必须 `npm run build`，提交前 `npm test && npm run audit` 归零。

## License

见 [LICENSE](./LICENSE)。
