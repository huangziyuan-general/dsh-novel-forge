// lib/dialogue-texture.js — 对白机械度（「对白像交接任务 / 说明书」检测，纯函数，零 IO、零模型调用）。
//
// 缺口（用户 2026-12-04 钦定）：AI 写的对白默认输出「平均人」——礼貌、完整、逻辑严密，
// 但最没辨识度：①拒绝是念规则（「编外时段是十一点半之后。现在，不属于你。」像播报），
// ②陈述无波澜（「表上写十一点。」干巴巴），③强行升华（「规矩是给人定的，铁疙瘩不在此列。」
// 稽查员现实里不会这么说）。人版把这三处改成：带场景的指令感、口语强调（「我的表**可是**到了十一点」）、
// 具体质疑（「你那块表是自己调的吧」）——**有摩擦、有潜台词、有动作**。
//
// 与 ⑫ 记账体（ledger-flavor）同型：三条件同时成立才算「对白机械」（单维高不算——
// 语气词少可能是冷面人设，升华可能是题材，只有「有对白 + 零摩擦 + 有格言」三者叠上才是病）：
//   dialogueChars ≥ 40     （守卫：对白量足够才量对白——**不看占比**，动作密集章对白 24% 照样判；
//                                   2026-12-04 真书校准：某书第 1 章对白 572 字、占比 24%，旧 30% 占比守卫整维静默）
//   markerPerK   < 8       （对白千字语气词 <8 = 零摩擦：没有 可是/吧/嘛/呢/打断/让步）
//   apodicticPerK ≥ 1      （对白千字格言/规矩话 ≥1 = 强行升华 / 念规则）
//
// 口径纪律（同 ledger-flavor）：
//   · 词面计数借 noai.js 的 countAll（单一计数器，不抄第二份）；
//   · 对白占比口径同 ledger-flavor.dialogueRatioOf（引号内字数 ÷ 去空白总字数，恒 ≤ audit.js 值）；
//   · 语气词 / 格言词只在**引号内对白**上计（叙述里的「不过/索性」不进分母，防题材误伤）；
//   · 判定结果永远只是「证据 + 处方」，不阻断写作（同 ⑫/⑩ 的 report-only 档）。
//
// ⚠ 词表是启发式（宁漏勿误报）：单章只走 content-gate ⑬ 维 warning；近 3 章 ≥2 章对白机械的
// 批次债在 commit 链落 minor（同 ⑫ 记账体档位）。阈值先按用户给的「改前 AI 版必命中 / 改后人版必
// 不命中」校准，上量后按触发率回放再调（AGENTS 不变量 2 的纯函数纪律）。

import { countAll } from './noai.js';

/** 对白量守卫：对白字数 <40 的章按「无足量对白」处理（不判、不空转）——
 *  ⚠ 不看对白**占比**（2026-12-04 真书校准）：某书第 1 章对白占比只有 24%
 *  （动作密集章），占比 ≥30% 的旧守卫把你最关心的书整个静默了。机械度是**对白行**的
 *  属性，对白少≠对白好——577 字对白足够量，50 字对白统计噪声太大。40 = 用户钦定校准
 *  锚点（改前/改后两段对白例各 ~45 字）的最小意义样本。 */
export const DIALOGUE_MIN_CHARS = 40;

/** 零摩擦阈值：对白每千字语气词 <8‰ = 对白没有任何「人的摩擦」（让步 / 语气词 / 打断 / 自我修正）。
 *  按「改前 AI 版 0‰ / 改后人版 ~44‰」校准——AI 版对白是完整礼貌陈述句，几乎零语气词。 */
export const MARKER_PER_K_MAX = 8;

/** 格言/规矩话阈值：对白每千字 ≥1‰ = 有人在对话里念规则 / 拔高（「规矩是给人定的」型）。 */
export const APHORISM_PER_K_MIN = 1;

/** 语气词 / 口语摩擦词（对白自然度的信号：让步、犹豫、打断、自我修正、语气助词）。
 *  只在**引号内对白**计数——叙述里的同形词（「不过如此」）不进分母。
 *  多字词防单字误报；**语气助词保留单字**（吧/嘛/呢/呗/啊）：引号内出现就是真实
 *  口语毛边，而「平均人」对白（礼貌完整陈述句）几乎一个不带——这是本维度最硬的信号。 */
const MARKER_TERMS = [
    '可是', '但是', '不过', '难道', '未必', '八成', '多半', '兴许', '保不齐', '没准', '说不准',
    '差点', '够呛', '幸好', '幸亏', '还好', '甭', '反正', '总归', '压根', '索性', '干脆',
    '反倒', '不咋', '成吧', '得了', '无非', '顶多', '起码', '少说', '哪成', '哪能', '哪敢',
    '吧', '嘛', '呢', '呗', '啊',
];

/** 格言 / 规矩话 / 强行升华词（对白里念规则、拔高、下判断——稽查员挑刺会说「你自己调的吧」，
 *  不会说「规矩是给人定的」）。宁漏勿误报，只留**强信号**：
 *  · 排除「才是/这才/说白了/说到底」——它们是口语回指/俗语（「这才刚过十二点」是人味，不是升华）；
 *  · 排除单字/虚词（「的」「才」）——引号内密度虚高，全是假阳性。 */
const APHORISM_TERMS = [
    '不在此列', '天经地义', '理所当然', '归根', '铁律', '规矩是', '的道理',
];

/** 对白提取：弯/直双引号内串（口径同 ledger-flavor.dialogueRatioOf）。
 *  ⚠ 逐行匹配（[^\n]）：跨行的大 span 会把两行之间的叙述（人物动作/旁白）卷进
 *  「对白」分母——AI 版例子里「规矩是给人定的」跨行被误计进对白就栽在这，格言密度
 *  虚高 3 倍。引号配平以行为界（对白行天然成行）。 */
const QUOTE_SPANS = /["“][^\n”]*["”]/g;

/**
 * 一章的对白机械度测量 + 处方（纯函数）。
 * @returns {{
 *   applicable: boolean,          // 对白量达标（守卫通过）才量
 *   chars: number, dialogueChars: number, dialogueRatio: number,
 *   markerPerK: number, markerHits: number,   // 语气词密度（对白内）
 *   apodicticPerK: number, apodicticHits: number,  // 格言/规矩话密度（对白内）
 *   stiff: boolean,                // 三条件同时成立（对白机械）
 *   missingLayers: string[],       // 'markers'（零摩擦）| 'aphorism'（有格言）
 *   prescriptions: string[],       // 可执行改写指令（按缺失层生成，空 = 本章对白够人）
 * }}
 */
export function measureDialogueTexture(text, opts = {}) {
    const t = String(text ?? '');
    const chars = t.replace(/\s/g, '').length;
    const minChars = opts.minDialogueChars ?? DIALOGUE_MIN_CHARS;

    // 对白：引号内串（叙述不进对白分母——对白里的叙述插笔按「非对白」处理，保守计）。
    const spans = t.match(QUOTE_SPANS) ?? [];
    const dialogue = spans.map((s) => s.slice(1, -1)).join('');
    const dialogueChars = dialogue.replace(/\s/g, '').length;
    const dialogueRatio = chars > 0 ? Math.round((dialogueChars / chars) * 1000) / 1000 : 0;

    // 守卫：对白量不足（<minChars，默认 40）→ 整维静默（统计噪声太大）。
    // 占比仅作回显（report 面）——动作密集章（对白 20%）照样判对白机械度。
    if (dialogueChars < minChars) {
        return {
            applicable: false, chars, dialogueChars, dialogueRatio,
            markerPerK: 0, markerHits: 0, apodicticPerK: 0, apodicticHits: 0,
            stiff: false, missingLayers: [], prescriptions: [],
        };
    }

    // 对白内词面计数（countAll 单一实现；只在引号串上数，叙述同形词不误伤）。
    let markerHits = 0;
    for (const w of MARKER_TERMS) markerHits += countAll(dialogue, w);
    let apodicticHits = 0;
    for (const w of APHORISM_TERMS) apodicticHits += countAll(dialogue, w);
    const markerPerK = dialogueChars > 0 ? Math.round((markerHits / dialogueChars) * 1000) : 0;
    const apodicticPerK = dialogueChars > 0 ? Math.round((apodicticHits / dialogueChars) * 1000) : 0;

    const zeroFriction = markerPerK < (opts.markerPerKMax ?? MARKER_PER_K_MAX);
    const apodictic = apodicticPerK >= (opts.aphorismPerKMin ?? APHORISM_PER_K_MIN);
    const stiff = zeroFriction && apodictic;

    const missingLayers = [];
    const prescriptions = [];
    if (zeroFriction) {
        missingLayers.push('markers');
        prescriptions.push('对白零摩擦（语气词 ' + markerPerK + '‰）——给人物说话加毛边：让步/犹豫/打断/自我修正（「可是」「吧」「没准」），别每句都是完整礼貌的陈述句。');
    }
    if (apodictic) {
        missingLayers.push('aphorism');
        prescriptions.push('对白里有格言/规矩话（' + apodicticPerK + '‰）——把「规矩是给人定的」这类拔高换成具体质疑/动作（「你那块表是自己调的吧」），让人物挑事、较劲，别替读者总结。');
    }
    if (stiff) {
        prescriptions.push('对白像交接任务/说明书（零摩擦 + 有格言）——边做事边说、互相有目的（谁在瞒、谁在装傻），删掉规则播报。');
    }

    return {
        applicable: true, chars, dialogueChars, dialogueRatio,
        markerPerK, markerHits, apodicticPerK, apodicticHits,
        stiff, missingLayers, prescriptions,
    };
}

/**
 * 对白机械批次债（commit 链接线，判据镜像 ledgerFlavorDebtItems 的「窗口攒够才成债」）：
 * 近 3 章（含本章）≥2 章对白机械 → 一条 minor 债（可欠着，回头把对白改人味）。
 * 单章对白机械只走 content-gate ⑬ 维 warning，不落债（报信号不判死刑，同 ⑫/⑩ 承诺债档）。
 * @returns [{ code:'dialogue-stiff', message }]
 */
export function dialogueStiffDebtItems({ content = '', chapter = 0, history = [] } = {}) {
    if (!Number.isInteger(chapter) || chapter < 1) return [];
    const prevRows = (Array.isArray(history) ? history : [])
        .filter((h) => h && Number.isInteger(h.no) && h.no < chapter && typeof h.content === 'string')
        .sort((a, b) => a.no - b.no)
        .slice(-2);
    const self = measureDialogueTexture(content);
    const stiffCount = [
        ...prevRows.map((r) => measureDialogueTexture(r.content)),
        self,
    ].filter((m) => m.stiff).length;
    if (stiffCount < 2) return [];
    const m = self;
    return [{
        code: 'dialogue-stiff',
        message: `对白连续偏机械（近 3 章 ${stiffCount} 章零摩擦/带格言：语气词 ${m.markerPerK}‰·格言 ${m.apodicticPerK}‰）——对白在往「交接任务/说明书」滑。回头核对：给对白加口语毛边（可是/吧/打断），把规则播报换成具体质疑与动作；样稿库里已有「人对人」的对白就 sample_allow 注入当校准位。`,
    }];
}
