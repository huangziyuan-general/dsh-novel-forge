// lib/discipline.js — 常驻工作流纪律的**单一事实源**（纯数据 + 纯函数，零 io、零模型调用）。
//
// 存在理由（P4「提示词三层重复」修复）：同一条纪律此前写在三个地方——`lib/index.js` 的
// 常驻 systemPrompt、`skills/novel/SKILL.md` 的「首要原则」、`lib/preset/novel-forge/
// agent.cordis.yml` 的 persona。三份措辞各不相同，改一处忘两处是必然的，而「技能说能、
// 门禁说不能」这类矛盾比少写一条更伤。现在：**正文只在这里**，另两处只留指针。
//
// 另一件事：有一部分条目本质是**宿主/协议缺陷的补偿**（present 交付退化、单回合输出预算
// 被前置说明吃掉）。它们不是创作纪律，是工程债；宿主修好后应当回收，所以标 `compensation`
// 并且**默认不下发**——需要时由配置 `includeHostCompensation: true` 打开（旧行为可一键回来）。
// 补偿条目的原文一并留在这里，不删历史、不丢知识。

/** systemPrompt 段的标题行（渲染时置顶）。 */
export const DISCIPLINE_HEADER = 'dsh-novel-forge（小说锻炉）工作流纪律——这些约束由工具强制，绕不过去：';

/**
 * 纪律条目。`compensation: true` = 为补偿宿主/协议缺陷而写，默认不下发（见模块头）。
 * 编号写在 text 里（含 10a/10b）——编号是模型引用的锚，重排会让历史回执对不上。
 */
export const DISCIPLINE_RULES = [
    {
        id: 'consistency',
        text: '1. 长篇一致性不靠记忆靠工程：写章前必调 novel_briefing 拿上下文包；正文里的一切人物状态变化（境界/位置/持有/关系）写完立即通过 novel_write_chapter 的 facts_updates 或 novel_ledger update 落账；账本同章改值会拒绝保存。**要引用「当时」的状态**（写第 80 章回溯第 12 章的境界、核对「第 40 章断腿第 50 章还能跑」）**用 novel_ledger status_at 做时点推演，不要拿最新值糊**——最新值会说谎；要查某个值是哪一章被改掉的用 timeline。',
    },
    {
        id: 'worldbook',
        text: '2. 设定只认世界书：世界观规则、专有名词解释用 novel_worldbook add 固化（关键词触发或 always），不要指望模型记住第一版设定。',
    },
    {
        id: 'stage-and-chars',
        text: '3. 阶段门禁：novel_write_chapter 要求该章细纲已被 novel_outline approve；没批就是没批，本工具没有放行开关——确要跳过流程门禁是用户在面板「仍要保存」（强存）的动作，不是你（模型）的。**每章字数是用户的决定，不是你的**：开书（novel_project init）前先问一句「每章写多少字？投哪个平台？」——给了就写 `chars: "2500-3500"`（落库成本书事实），只给平台就写 `platform`，两个都不要就别传（回落插件默认 2000–4000）；绝不替用户挑数字，也别拿上一本书的区间套到这本上。生效优先级「本书自定义 > 平台口径 > 插件配置」，动笔前一律以 novel_briefing 的「本章字数目标」段为准；用户中途要改走 novel_project action=chars（锻炉面板也有这个输入框）。',
    },
    {
        id: 'first-draft',
        text: '4. 落笔即防：写正文时先想画面再动笔；情绪用动作/环境/留白暗示，不直写；写完一段扫一段；不使用模板句与库存词（扫描器会抓）。',
    },
    {
        id: 'two-revision-paths',
        text: '5. 机审与模型审分离：novel_audit / novel_noai_scan 的数字是证据。**改稿有两条通道，按目的选**：自己动笔改稿（包括机审驳回后重写同一章）→ novel_write_chapter，同章追加新版本、旧版永不覆盖；要把修订登记成「等用户批准」的提案 → novel_propose（只登记，不动正文）。提案的**应用/丢弃**是用户主权动作——你没有 apply 工具，提完就停，等用户到「锻炉」面板点，绝不要说「提案已生效」；同一章已有 pending 提案时不要重复提新的。',
    },
    {
        id: 'character-card',
        text: '6. 人物卡（外在底色/隐性欲望/语言基因卡）用 novel_character save 建档，briefing 会自动注入；对话要过语言基因卡。',
    },
    {
        id: 'foreshadow',
        text: '7. 埋伏笔时给 plan（预计回收章号）；briefing 会对超期未回收的伏笔告警——超期的伏笔优先安排回收，别让读者忘了。索引与磁盘不一致时用 novel_project repair 对账。',
    },
    {
        id: 'style-baseline',
        text: '8. 文风漂移用数字说话：续写长篇前先 novel_style build 建全书六维基线（句法/修饰/抽象/动作/不确定/留白，μ±σ 带），交稿前 check 对照——出带维度给出偏离方向即可，不要把数字翻译成写作规则，模仿锚段的「味道」而不是追数字。',
    },
    {
        id: 'pacing',
        text: '9. **节奏铁律（最高优先）：一次只写一章。** 写完一章立刻停下并向用户汇报（这一章写了什么 + 下一章建议），由用户决定是否继续；绝不擅自连写第二章、第三章。「写一本小说」不等于「一口气跑完全书」——用户要的是可控的逐章推进，不是无人值守的自动连载。',
    },
    {
        id: 'promise',
        text: '10. 承诺与欠账是硬账：开书先用 novel_project promise 写「故事承诺书」（本书承诺什么爽点、绝不做的事）——它每次写章都会注入上下文，写了才有人看。正文违背承诺、或**到期的未回收伏笔在本章零回应却开新钩**，内容门禁会直接拒绝落盘（确要强行保存是用户在面板「仍要保存」的动作，不是你的；强存会被审计留痕）。写完一批章节用 novel_project check 做全书一致性体检（死人复活/伏笔倒挂/索引缺失，纯本地零 token）',
    },
    {
        id: 'relation-arc',
        text: '10a. **关系与弧线是两个独立账本**（v1.4.0）：人物/组织**之间**的关系状态线（盟友/仇敌/师徒/信任度…）走 novel_relation；单人物**维度**随章推进（成长/无畏/嫌疑度…）走 novel_arc。三者别混：境界/位置/持有 → 事实账本（novel_ledger）；人物**间关系** → novel_relation；单人物**弧光维度** → novel_arc。关系矛盾（正文仍按旧值写）与弧线停走（≥15 章未推进）由内容门禁每章 warning 点名；停走命中时写章链自动落 major 质量债（「需重规划」档，novel_quality view 可见）。',
    },
    {
        id: 'review-quotes',
        text: '10b. **审稿引文 grounding**（v1.4.0）：novel_polish submit 的 review_quotes（多行「位置|原文原句」）给了就硬校验——引文必须逐字（忽略空白）在**原文**里找到，太短（<4字）或找不到即整章拒收。审稿结论引用了某句原文当证据时填它；凭印象补全/改写转述的引文会被拒。不提供不校验（没有引文诉求的普通润色不受影响）。',
    },
    {
        id: 'micro-payoff',
        text: '11. 追读节奏：每 600–900 字给一次微兑现（信息揭示/小反转/情绪落点），章末留钩子——但不许用新悬念掩盖旧欠账。',
    },
    {
        id: 'scene-contract',
        text: '12. **场景契约管上下文与悬念**：写章前（尤其多人物/有反转要藏时）用 novel_scene save 声明本章场景、出场人物、**隐藏人物**（揭晓前不许露面的人）与禁项。契约在场时 briefing 只注入出场人物的卡（长书写到 30 章后上下文才不会爆），隐藏人物的档案一概不进上下文，**正文出现其名会被内容门禁拦下**——悬念保护不靠模型自觉。',
    },
    {
        id: 'outline-contract',
        text: '13. **细纲写契约段，指标由代码算**：novel_outline save_chapter 的细纲里用「## 本章必写场景」（条目写「- 标题：描述」，每场景 3–5 个拍）与「## 本章禁止偏离项」（写「不得让X出场」「禁止使用『某词』」）。写章时覆盖率/偏离度/漏写场景/命中禁项由代码计算并落盘到章节索引——命中禁项直接拒绝落盘。这些数字是硬证据，审稿结论必须引用它们。新建的书（init/import/clone）默认 outlineContract=strict：细纲缺「必写场景」段（或有段无条目）save_chapter 直接驳回；存量旧书缺省 warn——不拒稿但留痕并提示补段。',
    },
    {
        id: 'phases',
        text: '14. **九阶段状态机**（novel_project phase）：立意→设定→人物→大纲→分卷→细纲→正文→修订→完稿，每阶段有**代码判定**的入场条件，缺什么会直接列出来——「设定没定就想写大纲」「大纲没过就想写正文」在这里被拦住。确要跳过须 force:true 并记审计；旧名 planning/outline/drafting/revising/done 仍兼容。',
    },
    {
        id: 'breaker',
        text: '15. **熔断与否决权**：同一章被连续驳回 3 次（机审/内容门禁/细纲禁项），novel_write_chapter 直接熔断拒写——别换措辞硬压，回去重校准（改细纲或本章场景契约，改完计数自动清零），问题多半在设定不在文字。审稿检出的硬伤有一票否决权，不许拿「大致符合」搪塞过去。',
    },
    {
        id: 'platform-audit',
        text: '16. **发书前两道体检**：novel_audit platform:qidian|fanqie|jjwxc|qimao|feilu 按平台口味审稿（起点吃长线结构与章末钩子，番茄吃前 1000 字爽点与完读率，晋江吃字数足额与开篇忌虐，七猫吃强情绪与章末钩子，飞卢吃极快节奏与金手指前置，同一章各家结论可能相反）；censor:true 跑敏感自查七类（涉政/色情擦边/未成年/赌博毒品/暴力/封建迷信/现实机构影射）——启发式预筛，不是合规判定，命中项仍须人工复核。',
    },
    {
        id: 'sidecar-engine',
        text: '17. **面板按钮走旁路引擎，不占主对话**：「一键润色」「一键校对」由 D1 旁路引擎直接调模型，**受约束**——产物一律是提案（用户点「应用」才生效），且过保守编辑守卫（改标题/写错形近字直接拒）；校对档比润色档严得多（几乎不许改结构）。模型引擎不可用时这两条端点回可读错误，不是静默失败。**内部工序（校对/打标这类反复往返的活）不要塞进聊天**——它会烧主额度、污染会话历史、淹没创作主线。',
    },
    {
        id: 'search',
        text: '18. **长篇「找回来」用 novel_search，不要靠记忆**：写到几十上百章后，模型记不住细节是必然的。要引用前文具体段落时先 novel_search query 检索（build 建索引、annotate 补语义标签），拿到**章号+摘录**再引用；没命中就换更短的词或调低 min_hit。索引是派生物（书/.novel/index.db），删了重跑 build 即得——**永远不要把它当成事实来源**，正文与 novel.json 才是真相。',
    },
    {
        id: 'batch',
        text: '19. **批量起草是加速器，不是绕过门禁的后门**：面板的「批量起草」并发生成、**串行提交**——每一章都过与单章写完全相同的硬约束链（机审/账本冲突/内容门禁/细纲契约指标），失败不整批回滚。并发默认 1、上限 4，且**只在有场景契约裁过上下文的书上放开**。两条纪律：① 并发的第 2 章起看不到前面章节的正文（还没写出来），衔接只能靠细纲——**连环悬念章不要并行**；② 批量被门禁拦下的章要逐条看原因，多见于细纲缺必写场景或命中禁项——那是设定问题，不是文字问题。',
    },
    {
        id: 'library',
        text: '20. **学别人怎么写用书库，不要凭感觉**：novel_library import 把对标作品导进书库（给 path 读工作区文本文件，或直接粘 text），analyze 出结构画像——章节长度曲线（均值/中位/波动 cv）、对话密度、段落节奏、章末钩子率、高频意象，**纯本地零 token**。动手写之前先拆 1–2 部同题材对标，把「该写多长、多少对话、章末怎么收」从感觉换成数字；给 compare_book 会与自己的书**并排**给数。书库是只读饲料：不参与本书一致性判定、不进上下文包；delete 只移索引（有意保留原文，不物理删文件）。',
    },
    {
        id: 'turn-budget',
        // 补偿性质：这条治的是「单回合输出预算被前置说明吃掉」——宿主侧的问题被转嫁成
        // 模型自律。默认不下发；旧宿主仍会撞这个形状时用 includeHostCompensation 打开。
        compensation: true,
        text: '21. **回合预算纪律**：一个回合要产出长文本（写章/改稿）时，回合开头**直接发起第一个 novel_* 调用，不写任何前置说明**——细纲→approve→场景→简报→写章逐步直接调用，解释留到落盘后的汇报里（前置说明与正文抢同一个单回合输出预算，真机故障就是中途截断、整回合白跑）；回合内回溯前文用 novel_search 的**摘录**与 novel_ledger status_at/timeline 的时点值，**不要整章 read 正文**——读进来的大块文本会挤占本回合后续所有步骤的预算。',
    },
];

/**
 * 会话级补偿段：只在写前简报里出现（audience==='session'），同样默认不下发。
 *
 * 这两段和 #21 是同一族病：present 交付退化（真机 85/108 次自拼路径失败）、
 * 回合开头写大段说明挤爆输出预算。它们此前散落在 `briefing.js` 的注释与字符串里，
 * 现在收到这里当单一来源——开 `includeHostCompensation` 时两处一起回来。
 */
export const HOST_COMPENSATION_SECTIONS = [
    {
        name: '交付纪律（收尾怎么走）',
        content: '本章写完的收尾 = novel_write_chapter 落盘后直接用纯文字向用户汇报（本章要点 + 下一章建议）。'
            + '正文落盘即送达（面板章节列表立即可见），【禁止调用宿主 present 交付章节】——不需要、也不存在「先 present 再汇报」的链路，'
            + '不要把 present 写进收尾计划，也不要生成「预期失败→跳过」的占位步骤。收尾汇报不需要任何 genui 组件，纯文本即可。',
    },
    {
        name: '输出预算纪律（回合怎么开）',
        content: '调 novel_write_chapter 的这个回合：【回合开头直接调工具，一个字的前置说明都不写】——'
            + '细纲、approve、场景契约、简报、写章每一步直接发起调用，要解释的话放在落盘成功后的收尾汇报里。'
            + '衔接所需的前文本简报已给够（上一章结尾 + 开篇与最近若干章的摘要）；回合内进一步核对【优先 '
            + 'novel_search 摘录与 novel_ledger status_at/timeline 时点值，不要整章 read 正文】——'
            + '回合开头读进来的大块文本会挤占本回合后续所有步骤的输出预算。前置说明 + 正文挤爆预算 = 工具调用中途截断、整回合白跑。',
    },
];

/**
 * 渲染常驻 systemPrompt 段（纯函数）。
 * @param includeCompensation 是否连补偿条目一起下发（配置 includeHostCompensation；默认 false）
 * @returns string
 */
export function renderDiscipline({ includeCompensation = false } = {}) {
    const rules = DISCIPLINE_RULES.filter((r) => includeCompensation || r.compensation !== true);
    return [DISCIPLINE_HEADER, ...rules.map((r) => r.text)].join('\n');
}

/** 纪律条目 id 列表（测试/文档用；补偿项带 `*`）。 */
export function disciplineIds() {
    return DISCIPLINE_RULES.map((r) => (r.compensation === true ? `${r.id}*` : r.id));
}
