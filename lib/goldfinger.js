// lib/goldfinger.js — 金手指形态诊断（纯函数，零 IO、零模型调用）。
//
// 存在理由（全书库埋点复盘的规律：多本长书漂死在**开书前就注定**的金手指形态）：
//   · 某资源型金手指「资源打空即哑火」→ 有限资源锁死在一重，150 章没升过一重；
//   · 某概率型金手指「以概率、损耗系数丈量世界」+「战斗严禁超当前并发」→ 每场战斗都变成结算报告；
//   · 某规则型金手指「每惩治一桩确凿恶行，威力精进一分」+「罚当其罪，不无脑杀伐」→ 每次升级前压一道立案程序；
//   · 某双系统金手指「每日结算，恒持平」→ 修为线平，卷一锁死。
//   统一规律：**若主角变强的触发条件是「可举证的 / 可计数的事实」，正文就必然收敛成举证与计数**
//   （对账、核验、报数）——这是「核对」成为最低成本章节路径的根因。
//
// 关键区分（否则误伤规则怪谈 / 账目流）：病症不在「有计数词」，而在「计数**绑在升级触发上**」。
//   · 某账目流书「每客一笔账·读账解谜」/ 某规则书「规则可对账」——对账是**解谜爽点本身**，不驱动
//     「变强」，全书从头就是账目流（是题材不是漂移），不该红灯。
//   所以判据＝「升级/变强结果词」与「可计数/可举证机制词」**共现**（两簇都出现），单有计数词不亮。
//
// 做成**开书时的一次性问诊**（不进门禁、不拦写作——是提醒作者「主线会自动变记账」，裁决留给人）。
// 确定性、零 token；词表是「升级触发 × 可计数」的**结构**信号，不套具体题材词（写商战的书不会被套修仙词）。

// 簇 A：可计数 / 可举证的「机制词」（核对/结算/换算/举证…）。
export const COUNT_WORDS = [
    '结算', '换算', '系数', '并发', '线程', '损耗', '举证', '确凿', '立案', '定案', '对质',
    '核对', '对账', '盘账', '报数', '计数', '档位', '跳档', '弹匣', '哑火', '守恒', '恒持平',
    '不可超', '严禁超', '读账', '账目',
];
// 簇 B：升级 / 变强的「结果词」（精进/突破/提升/修为/境界/战力…）。
// ⚠ 词表去重是判据的一部分（growthHits 按词计次，重复词让红灯门槛 growthHits>=2 被
// 同一处命中偷偷凑满）——写新词先查表，别 append 就完事。
export const GROWTH_WORDS = [
    '精进', '突破', '提升', '变强', '修为', '境界', '战力', '升级', '晋', '成长',
    '爽点', '力量', '进阶', '晋级', '跃升', '强化',
];

/** 词表无重复词（growthHits/countHits 按词计次，重复词等于把门槛做松——静态护栏）。 */
export function noDuplicateWords(table) {
    const seen = new Set();
    for (const w of table) {
        if (seen.has(w)) return false;
        seen.add(w);
    }
    return true;
}

if (!noDuplicateWords(GROWTH_WORDS) || !noDuplicateWords(COUNT_WORDS)) {
    throw new Error('goldfinger 词表含重复词——判据会误计数');
}

// 非数值弧线信号：阶梯线里出现这类「从A到B」/ 关系/立场/认知/身份反转词 = 有非数值的钟可量「该走没走」。
// 打脸/立威/反杀/身份/倒挂/复仇 = 网文里最常见的非数值爽点线（真机样本：某师徒本的「打脸立威线」）。
// 导出作单一真相：goldfinger 判「有钟兜着」与 guardrail-seed 派生「非数值主弧」线用同一份词——
// 两处各抄一份必漂移（派生出来的线诊断不认，白派生）。
export const NON_NUMERIC_LINE = /从.{1,12}到.{1,12}|关系|立场|认知|信任|敌意|和解|倒转|权力|地位|师徒|身份|倒挂|打脸|立威|反杀|复仇|逆袭|信念|态度|情感|感情/;

/**
 * 诊断金手指形态（纯函数）。
 * @param {{ promise?: string, outline?: string, ladderLines?: Array<{name:string, rungs:Array}> }} o
 * @returns {{ risk:'red'|'yellow'|'green', countHits:number, growthHits:number,
 *             nonNumericLadderLines:number, message:string }}
 *   red    ＝ 升级触发词 × 可计数词**共现**（两簇各 ≥1）且 阶梯无一条非数值线
 *            ——「变强全靠再核一次/再举一次证，且没有非数值的钟兜着」；
 *   yellow ＝ 共现但**有**非数值线（数值线仍会吸走爽点，但有钟可量）；
 *   green  ＝ 未共现（无「升级×计数」耦合）。
 */
export function diagnoseGoldfinger({ promise = '', outline = '', ladderLines = [] } = {}) {
    const text = `${promise ?? ''}\n${outline ?? ''}`;
    const countHits = COUNT_WORDS.reduce((s, w) => s + (text.split(w).length - 1), 0);
    const growthHits = GROWTH_WORDS.reduce((s, w) => s + (text.split(w).length - 1), 0);
    const lines = (Array.isArray(ladderLines) ? ladderLines : []).filter((l) => l && l.name && Array.isArray(l.rungs));
    let nonNumericLadderLines = 0;
    for (const l of lines) {
        const blob = `${l.name} ${l.rungs.map((r) => `${r.label ?? ''} ${r.check ?? ''}`).join(' ')}`;
        if (NON_NUMERIC_LINE.test(blob)) nonNumericLadderLines += 1;
    }
    const coupled = countHits > 0 && growthHits >= 2; // 升级 × 计数 共现（成长词须 ≥2 处，1 处散见不算强耦合——
                                                       // 否则规则怪谈里「读账破解」撞上一个「破」字就误红灯，实证样本：两本账目流书各只散见 1 处）
    const risk = coupled ? (nonNumericLadderLines === 0 ? 'red' : 'yellow') : 'green';
    const message = risk === 'red'
        ? `金手指形态红灯：「变强/升级」（${growthHits} 处）绑在「可计数/可举证机制」（${countHits} 处）上，且阶梯里**没有一条非数值线**——主角变强全靠「再核一次/再举一次证」，爽点供给会自动变成记账（同类长书都在 50–150 章往对账/核验/报数收敛）。处方：把升级触发从「可计数事实」换成「付不可逆代价」，或加一条非数值主弧（关系/立场/认知），让爽点不只靠数字。`
        : risk === 'yellow'
            ? `金手指形态黄灯：「变强/升级」绑在「可计数/可举证机制」上（共现），但有 ${nonNumericLadderLines} 条非数值线兜着——数值线仍会吸走爽点（每跳一档就派一张记账任务），留意后续章节是否往「对账/核验/报数」收敛。`
            : '金手指形态健康：未见「升级触发 × 可计数机制」的强耦合，正文不易自动收敛成记账。';
    return { risk, countHits, growthHits, nonNumericLadderLines, message };
}
