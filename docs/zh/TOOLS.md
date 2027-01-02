> 本文从 [主 README](../../README.md) 拆出。

## 25 个工具

| 工具 | 职责 | 硬约束 |
| --- | --- | --- |
| `novel_project` | init / status / **phase（九阶段看板与入场判定）** / set_stage / repair / check（含**派生面漂移对账**：已写章未进检索索引 / 风格基线落后 / 台账脏行，只报不修） / **rollback / rollback_cancel（非破坏性回退事务）**：to+1..M 章归档为旧线（正文多版本文件与账本行**全保留不删**，旧线账本行按事务 id 打标退出时点推演）——重写归档章即移出归档、进度跟着前移，归档清空回退自动解除；导出/检索/驾驶舱只带现行线 / promise / promise_template / promise_review / preference / platform / chars / **logline_update**（改一句话立意，advisory 报告下游细纲对齐） / **synopsis_update**（改 5 句摘要，logline 放大，advisory 同档） / **backup / backups / backup_restore**（书稿状态快照：novel.json + 大纲/人物/设定/账本；写章/提案/面板保存自动快照保最近 5 份，恢复前自动再拍一份 pre-restore） / **trash / trash_restore / trash_purge**（回收站：世界书/场景契约/术语删除与整书删除的 novel.json 存证，可按条恢复） | 题材模板与偏好存储零 token；`promise_review` 复用 `annotate`，默认复核最近三章、引文逐字核验，只给建议不进门禁；偏好必须经用户明确确认，不能削弱硬约束；`logline_update` / `synopsis_update` 改立意后自动跑 `loglineCoverage`，**已批准细纲**里零落点的章列在回执里（雪花法放大链反应；未 approve 的细纲不参与扫描） |
| `novel_outline` | 全书大纲 / 第N章细纲 / **批准**（批准关口预检：细纲点名已死实体 / 关系线过期值 → warning 不拦，拦截语义仍归写章门禁）；`save_chapter` 换纲即废批准（批准挂内容指纹，写章门禁按指纹比对） | 写章门禁的钥匙；批准默认只剩面板/REST 人工通道（requireHumanApprove 默认 true，面板设置可关）；`strategy_save/check/approve/review/backfill/template` 战略蓝图六动作（backfill 从大纲卷头抽旧书骨架，template 查题材/平台节奏与节点模板）（卷表覆盖/弧线终点/节奏参数完整性判定、人工批准、计划 vs 实际复盘） |
| `novel_character` | 人物卡 + **语言基因卡**（voice：句长/逻辑/口头禅/绝不说/小动作/语域，结构化存储）+ **角色弧三元组**（`arc`：「目标→变化→结局」一句话，自动登记进弧线台账 `dimension=角色弧`，`diagnoseArcStall` 纳入停滞监测——15 章停走落 major 债） | 写章单独注入成区块；audit voice:true 核对禁忌词；`arc` 不填 = 不登记（旧行为零回归） |
| `novel_worldbook` | 世界书条目（add/update/list/remove + import/export）+ **酒馆只读导入**（`import_tavern`：自动识别酒馆世界书 / 预设 / 角色卡，默认预览不落盘+`apply:true` 才写；预设原样转 Markdown 保留宏字面、不执行脚本）+ **世界规则台账**（`rules`/`rules_add`/`rules_remove`/`rules_check`：设定域 × 冲突优先级「史实锚点/架空改造/史实优先·架空优先·均衡」） | 设定只认这里；update 保 id；缺触发词不再报错——先抽本书已知实体名，抽不到转常驻并给可见警告；**双键门槛**（`selective:true` + `secondaryKeywords`）：主键与次级键同时在场才注入，压掉大设定整串泛词的单词误激活；世界规则按书隔离、report-only 不拦（rules_check 对正文确定性点名，拦的语义归内容门禁），口径进写前简报「世界设定纪律」段 |
| `novel_scene` | 场景契约（save/get/list/delete）：本章场景/出场人物/**隐藏人物**/世界书白名单/禁项/**场景三要素**（`goal/conflict/outcome`：目标/冲突/结局，写进写前简报当「这场有没有事发生」的结构锚——雪花法第 6 层） | 隐藏人物档案不进上下文且正文不许出现其名；契约外人物不注入（省 token）；三要素缺项时 save 出 warning（不拒稿），补齐后简报「本章场景骨架」段自动注入 |
| `novel_briefing` | 写前上下文包（细纲→承诺书→**场景契约（含三要素骨架）**→人物卡→**语言基因卡**→账本→伏笔→世界书→上章结尾→锚段→**全书方向（logline + synopsis）**→**叙事契约**（本章到期与在途）→**写作样稿**（表达校准，按章号轮转取段）→**写法规则（本书纪律）**→**相关历史章节**（四维台账反查该回读的旧章，带推荐理由）→**本章情感弧线**（写前规划的情感形状）→**世界设定纪律**（设定域×冲突优先级）→**进度阶梯（该走没走）**（书级进度线逾期/停滞点名）） | 一致性供给侧；按契约裁剪 cast 与世界书；「全书方向」在上下文包核心段与「本章字数目标」**之后**注入（推在预算裁剪之外，不被挤掉）；logline/synopsis 为空时该段整段省略（旧书零回归） |
| `novel_chars` | 字数预检（`book` + `text`）：直接返回 N 字 / 段数 / 本书字数区间（自定义 > 平台 > 默认）/ 达标与否（below/ok/above） | 纯本地计算、零模型调用、不落盘；字数口径与写章门禁同源（先剥 markdown 强调标记再去空白，`lib/audit.js` 的 `countChars`）——提交前用它自查，别把整章塞进 shell 数字数 |
| `novel_write_chapter` | 写章落盘 | 门禁→机审→账本→**内容门禁（死人复活/欠账未还开新钩/隐藏人物泄底/未知补齐/成稿缺陷/**书级写法规则**：作者登记台账里「禁用」词面命中≥1 即拒稿，拒绝理由带修正方向；「风险」成片出警告；「鼓励」只走简报）**→**对白机械度**（对白像说明书/零摩擦念规则：单章警告，近 3 章 ≥2 章落批次债）→**细纲契约指标**→版本化；与同章细纲长段逐字重合只告警并记 minor 债；**无效重写观察**（同章重存实质句子零增零删 → 报告不拦）；**硬债结算关**：有未结「force 放行硬门禁」债时，机器通道（模型/批量）提交被确定性拦下，人工通道只列复核清单 |
| `novel_ledger` | 事实账本（含 note）+ **时点推演**（`status_at` 第 n 章快照 / `timeline` 演化线）+ 伏笔埋/收/改期 + **回收证据校验** + 认知账本 + **叙事契约**（pledge/deadline/secret）+ **写作样稿库**（sample_* 六动作）+ **情感节拍卡**（`beat_set`/`beat_list`：写前规划本章情感弧线「整体弧线 + 场景目标/情感基调/读者感受/角色变化」）+ **进度阶梯台账**（`ladder_add`/`ladder_reach`/`ladder_check`/`ladder_remove`/`ladder_list`：书级「随进度演进的线」，规划式先排后验） | 同章改值拒绝；章号超前拒绝；超期伏笔告警；回收章必须已写且正文命中关键词（force 记审计）；契约到期未兑现写章时点名，broken 且仍有到期伏笔未还 → 拒绝落盘；补录不改历史；认知倒退显形；情感节拍一章一张卡（同章覆盖、空卡删除）；进度阶梯逾期/停滞以计划线为钟（刚达标下一格在窗口内不误报、从未登记实绩不算停滞），实绩必须落在已写章节，写前简报带出「进度阶梯（该走没走）」段 |
| `novel_relation` | 关系账本：人物/组织**之间**的关系状态线（盟友/仇敌/师徒/信任度…）：`update` 登记推进 / `query` 当前值 / `status_at` 时点推演 / `timeline` 演化线 | (A,B) 与 (B,A) 自动归一同一对；同章同对同维度改值=冲突拒绝；正文仍按旧值写 → 内容门禁每章 warning |
| `novel_arc` | 弧线账本：单人物**维度**随章推进（成长/无畏/信任度/嫌疑度…）：`update` 登记推进 / `query` 当前读数 / `status_at` 时点 / `diagnose` 全书停走诊断 | `stalled`（≥15 章未推进）命中时写章链自动落 major 质量债；`no-move`（全书≥20章只推进过一次）warning；零 token 纯函数 |
| `novel_quality` | 书级质量债：`view` 看欠了多少账 / 最重是哪章 / 现在该不该继续写，并给**质量趋势**（逐章 noai 分/覆盖率/债档序列 + 方向与风险旗标——这本书在变好还是变差）；`settle` 结清某章的债 | 三级口径（minor 质量债 / major 需重规划 / hard 硬门禁放行）；局部瑕疵不阻塞全书，硬门禁放行必须回头核对；趋势零 token 现算（审计/索引/债表既有数据，不新写盘）。**hard 债模型面 settle 拒**：只能由作者在锻炉面板「已核对，结清」（REST /projects/:id/quality/settle）结清——被硬债拦住的机器通道不能自己解锁 |
| `novel_noai_scan` | 八维去 AI 味扫描 + **句式腔调判据**（微动作补语成片/音量反差腔/否定排比/预告式收尾，report-only 不进八维分）+ **书级写法规则计数**（`bookRules` 段，确定性计数不进八维分） | 纯本地零费用；扫描前自动应用本书文风白名单（`novel_style whitelist` 登记的「这是我，别拦」写法） |
| `novel_audit` | 确定性章节审计 + 契约指标 + `continuity` 全书一致性 + `voice` 语言基因核对 + `platform` **起点/番茄/晋江/七猫/飞卢五平台审稿** + `censor` **敏感自查七类** | 机审证据；平台体检表给出可执行改法 |
| `novel_style` | 文笔六维基线（μ±σ 带）+ **氛围光谱 12 轴**：build 建基线 / check 对照（含主导氛围漂移）；`whitelist` / `whitelist_add` / `whitelist_remove` 管理**本书文风白名单**（作者登记的「这是我，别拦」字面串，去 AI 味扫描前掩码）；`rules` / `rules_add` / `rules_remove` 管理**书级写法规则台账**（「禁止/风险/鼓励」三态：禁用词面命中 ≥1 进**写章提交链拒稿**（force 可放行并记审计+硬债），风险成片出警告+批次债，鼓励只进简报推荐位——台账空时整维静默，旧书零回归；新书 `novel_project init` 自动落一份默认种子台账，可删可改） | 纯本地零费用；只报数不贴标签；白名单按书隔离、逐字匹配，只影响 AI 味证据面与简报注入（不产生门禁）；写法规则是本书纪律位——命中判据是确定性词面匹配，拦的是「你登记过的那串字」，不是它理解的语言 |
| `novel_propose` | 提案 / 列表 | 修订走提案，用户在面板应用；旧版永不覆盖 |
| `novel_import` | 本地书籍导入（preview/import/**backfill 门禁回补**；file 支持 `.md`/`.txt`/`.docx`——docx 按 Word 标题样式与「第N章」规则切分） | 纯函数切分章节；建书+版本化落盘；docx 走 `readBytes` 字节通道（文本通道会解坏二进制），拒 zip64、48MB 解压上限 |
| `novel_export` | 导出整本（md/txt/docx/epub + stats；`split_volumes` 按卷拆分） | 按版本顺序拼装，写 `导出/` |
| `novel_diagnose` | 黄金三章四维诊断（钩子/开场/冲突/灌输） | 确定性数字，机审与模型审分离 |
| `novel_polish` | 段落级病灶定位 + 润色提案提交 + 审稿引文 grounding（`review_quotes`） | 润色也走提案制，永不覆盖旧稿；引文必须逐字（忽略空白）在原文里找到，太短/找不到即整章拒收 |
| `novel_search` | 长篇检索（build / query / annotate / status）：返回章号+摘录+命中比例；query 弱结果时**自动查询扩写**（改写多路候选重查合并），写章落盘后**新块自动补语义标签** | 索引是**派生物**（`书/.novel/index.db`），删了重跑即得；无 sqlite 自动退化 |
| `novel_library` | **书库饲料**（import/list/read/analyze/semantic/delete）：`analyze` 拆章长曲线/对话密度/段落节奏/章末钩子率/高频意象；`semantic` 按七个维度提炼技巧与可迁移做法，每条带章节原文证据，另出**特色词库**（特色词 + 出处引文，逐字 grounding） | `analyze` 零 token；`semantic` 复用现有 `annotate` 模型路由（无需新增 key），默认前 3 章、单次最多 5 章/30000 字；JSON 仅做一次保守语法修复且不改证据，修复后仍逐字核对引文，报告写入 `书库/<id>/语义拆书-第N-M章.md`；不参与本书一致性判定 |
| `novel_extract` | 从本书旧稿抽取人物卡、别名与世界书候选（all / character / worldbook） | 复用 `annotate`；每条候选必须有含候选名或别名的逐字原文证据；只创建待批提案，模型不能应用，用户编辑勾选后才写入正式档案 |
| `novel_glossary` | 术语表（add/remove/list） | 随上下文包注入，防专有名词乱译 |
| `novel_clone_project` | 整书克隆为模板 | 阶段重置、批注/提案与熔断计数清空；人物卡/世界书/账本目录整体（facts/伏笔/认知/关系/弧线/契约/样稿）/术语表/场景契约/语言基因/承诺书/本书偏好一并带走 |

> **参数约定**：工具参数刻意只用了标量（字符串/整数/布尔），结构化数据用分隔行表达
> （如账本更新 `实体|键|值[|备注]`）——对量化小模型也友好。

---

[← 返回主 README](../../README.md)
