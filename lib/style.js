// lib/style.js — 文笔六维基线（纯函数，零依赖，零模型调用）。
//
// 把「文风跑偏了」变成可对照的数字：对全书各章测六个维度，
// 得到每维 μ±σ 基线带；新章逐维对照，带内 ✓ / 出带 ⚠。
// 灵感来自 dsh-novel-writer（siweina，MIT）的六维测量思路，实现为本插件
// 自己的口径：密度维统一「每千字」，句法维为「小句/句」。
//
// 设计约束（与插件整体一致）：
//   - 只报数不贴标签：这里产出的是测量与偏差，判断留给模型/人；
//   - 全部启发式可解释，每一维都能说出「为什么这个数」。

import lexicon from './data/style-lexicon.json' with { type: 'json' };
import { splitParagraphs } from './paragraphs.js';
import { finiteOr } from './json-numbers.js';
import { countAll } from './noai.js';

/** 密度维的统一分母：每千字。 */
const PER_1K = 1000;

// ── 词表（外置在 lib/data/style-lexicon.json，与 noai/diagnose 词库同一约定；
//    刻意精简：宁漏勿误，误报比漏报更伤可信度） ──────────────────────────

/** 模糊限制语（不确定性维度）：叙述犹疑/推测的口癖。 */
const HEDGE_WORDS = lexicon.hedgeWords;

/** 抽象名词后缀（抽象度维度）：以这些字结尾的 2-3 字词多为抽象名词。 */
const ABSTRACT_SUFFIXES = lexicon.abstractSuffixes;

/** 高频动作动词（动作密度维度）：白话叙事的高频具象动作，两字组合不重复计。 */
const ACTION_VERBS = lexicon.actionVerbs;

/** 动态助词：动词后缀上这些字视为动作完成/进行（「她推开门」型）。 */
const DYNAMIC_PARTICLES = lexicon.dynamicParticles;

/** 「X地」排除表：这些「地」结尾是名词词素，不算修饰语。 */
const DI_NOUN_ENDINGS = new Set(lexicon.diNounEndings);

// ── 基础切分 ─────────────────────────────────────────────────────────────

/** 切句：按句末标点切分；剥 Markdown 标题行；连续句末符不拆残片。 */
export function splitSentences(text) {
    return String(text ?? '')
        .replace(/^#{1,6}[ \t]+[^\n]*\n?/gm, '')
        .split(/(?<=[。！？!?])(?![。！？!?])\s*|\n+/)
        .map((s) => s.replace(/[”」』’"']+$/, '').trim())
        .filter((s) => s.length > 0 && !/^[。！？!?]+$/.test(s));
}

/** 非空白字符数（测量分母口径）。 */
function countChars(text) {
    return text.replace(/\s/g, '').length;
}

// 词串出现次数走 noai.js 的共享 countAll（全项目单一实现）——本处旧有一份同语义计数
// （子串、非重叠），并入共享口径，避免第四份副本漂移。

// ── 六维测量 ─────────────────────────────────────────────────────────────

/**
 * 对一段正文测六个维度。
 * 句法复杂度 = 小句/句；其余五维 = 每千字命中数。
 * 返回 { chars, sentences, syntax, modifier, abstract, action, hedging, blank }。
 */
export function measureStyleMetrics(text) {
    const raw = String(text ?? '');
    const t = raw.replace(/^#{1,6}[ \t]+[^\n]*\n?/gm, '');
    const chars = countChars(t);
    const sentences = splitSentences(t);
    const per1k = (n) => (chars > 0 ? (n / chars) * PER_1K : 0);

    // 1) 句法复杂度：逗号/分号/冒号分隔的小句，平均每句几个
    let clauses = 0;
    for (const s of sentences) {
        clauses += s.split(/[，、；：,;:]/).filter((p) => p.trim() !== '').length;
    }
    const syntax = sentences.length > 0 ? clauses / sentences.length : 0;

    // 2) 修饰密度：「X的」「X地」（X 为单字，且排除名词词素「X地」）
    let modifier = 0;
    for (const m of t.matchAll(/([\u4e00-\u9fff])的/g)) modifier += 1;
    for (const m of t.matchAll(/([\u4e00-\u9fff])地/g)) {
        if (!DI_NOUN_ENDINGS.has(`${m[1]}地`)) modifier += 1;
    }

    // 3) 抽象度：以抽象后缀结尾的双字词（穷举二字窗口代价高，滑窗匹配）
    let abstractHits = 0;
    for (const m of t.matchAll(/([\u4e00-\u9fff]{2,3})/g)) {
        const w = m[1];
        if (w.length === 2 && ABSTRACT_SUFFIXES.includes(w[1])) abstractHits += 1;
        else if (w.length === 3 && ABSTRACT_SUFFIXES.includes(w[2])) abstractHits += 1;
    }

    // 4) 动作密度：动作动词命中（+1）；动词后跟动态助词再计一次完成态
    let actionHits = 0;
    const seen = new Set();
    for (const v of ACTION_VERBS) {
        if (seen.has(v)) continue;
        seen.add(v);
        let i = t.indexOf(v);
        while (i !== -1) {
            actionHits += 1;
            if (DYNAMIC_PARTICLES.includes(t[i + v.length] ?? '')) actionHits += 1;
            i = t.indexOf(v, i + v.length);
        }
    }

    // 5) 不确定性：模糊限制语命中
    let hedging = 0;
    for (const w of HEDGE_WORDS) hedging += countAll(t, w);

    // 6) 留白指数：省略号 + 破折号（每千字），外加未完句占比加权
    const ellipsis = (t.match(/……|\.\.\.|…/g) ?? []).length;
    const dash = (t.match(/——/g) ?? []).length;
    const unfinished = sentences.filter((s) => /[—…]$/.test(s)).length;
    const blankBase = per1k(ellipsis + dash);
    const blank = sentences.length > 0 ? blankBase + (unfinished / sentences.length) * 10 : blankBase;

    return {
        chars,
        sentences: sentences.length,
        syntax: round2(syntax),
        modifier: round2(per1k(modifier)),
        abstract: round2(per1k(abstractHits)),
        action: round2(per1k(actionHits)),
        hedging: round2(per1k(hedging)),
        blank: round2(blank),
    };
}

// ── 氛围光谱（灵感来自 dsh-novel-writer 的氛围轴思路，口径为本插件自己的） ──

/** 12 轴氛围词表：外置在 lib/data/style-lexicon.json 的 moodAxes，每轴一组
 * 高置信词，命中数/千字即为该轴强度。宁漏勿误。 */
export const MOOD_AXES = lexicon.moodAxes;

/**
 * 氛围光谱：对一段正文测 12 轴强度（命中数/千字，round2）。
 * 返回 { chars, axes:{key:score}, top:[前三轴 key] }。
 */
export function measureMood(text) {
    const raw = String(text ?? '');
    const t = raw.replace(/^#{1,6}[ \t]+[^\n]*\n?/gm, '');
    const chars = countChars(t);
    const per1k = (n) => (chars > 0 ? (n / chars) * PER_1K : 0);
    const axes = {};
    for (const { key, words } of MOOD_AXES) {
        let hits = 0;
        for (const w of new Set(words)) hits += countAll(t, w); // Set 去重，防词表重复词把该轴命中双倍计分
        axes[key] = round2(per1k(hits));
    }
    const top = Object.entries(axes).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k]) => k);
    return { chars, axes, top };
}

/** 氛围轴 key → label 查表。 */
export function moodLabel(key) {
    return MOOD_AXES.find((a) => a.key === key)?.label ?? key;
}

// ── 锚包（照味道写，别抄数字——灵感来自 dsh-novel-writer 的锚包哲学） ────

/** 切段落：走 lib/paragraphs.js 的唯一口径（单换行/空行同权，剔标题行）。 */

/**
 * 从已写章节正文里挑「锚段」：给续写当味道样本。
 * 启发式：段落长度 80~240 字为宜；分「对话段」（引号占比高）与「叙述段」各挑一条，
 * 倾向取最近的章节（texts 按新旧传入，[0] 最新）。纯函数。
 * @returns [{ kind:'dialogue'|'narration', para }]
 */
export function extractAnchors(texts, { max = 2 } = {}) {
    const cands = [];
    for (const text of texts ?? []) {
        for (const para of splitParagraphs(text)) {
            const n = para.replace(/\s/g, '').length;
            if (n < 60 || n > 260) continue;
            const quotes = (para.match(/[「『“"]/g) ?? []).length;
            cands.push({ kind: quotes >= 2 ? 'dialogue' : 'narration', para, len: n });
        }
        if (cands.length >= 40) break; // 只扫最近几章，够挑即可
    }
    const pick = (kind, exclude) => {
        const pool = cands.filter((c) => c.kind === kind && !exclude.has(c.para));
        // 取长度最接近 140 的（信息量适中的中长段最具代表性）
        pool.sort((a, b) => Math.abs(a.len - 140) - Math.abs(b.len - 140));
        return pool[0] ?? null;
    };
    const chosen = [];
    const used = new Set();
    for (const kind of ['narration', 'dialogue']) {
        if (chosen.length >= max) break;
        const hit = pick(kind, used);
        if (hit) { chosen.push({ kind: hit.kind, para: hit.para }); used.add(hit.para); }
    }
    return chosen;
}

/** 六维基线压成一行指纹（给人/模型扫一眼的口径提示，不是写作规则）。 */
export function styleFingerprintLine(baseline) {
    if (!baseline?.dims) return '';
    const parts = STYLE_DIMENSIONS.map(({ key, label, unit }) => `${label} ${baseline.dims[key]?.mu ?? '—'}${unit === '小句/句' ? '' : `/${unit}`}`);
    return `全书文风指纹（μ 值）：${parts.join('·')}`;
}

export const STYLE_DIMENSIONS = [
    { key: 'syntax', label: '句法复杂度', unit: '小句/句' },
    { key: 'modifier', label: '修饰密度', unit: '次/千字' },
    { key: 'abstract', label: '抽象度', unit: '词/千字' },
    { key: 'action', label: '动作密度', unit: '次/千字' },
    { key: 'hedging', label: '不确定性', unit: '次/千字' },
    { key: 'blank', label: '留白指数', unit: '混合' },
];

// round2 原是本模块私有的「Math.round + 归正零」——69 章样本里第 14/35/46/57 章
// 间歇性失败（Math.round 在 (−0.5, 0) 区间产 **-0**，宿主 lossless-JSON 报
// 「value is not lossless JSON」，整条工具输出被拒）。同族本地变体已统一收编进
// lib/json-numbers.js 的 finiteOr（顺带补上 NaN/±Infinity 守卫），此处只留调用。
function round2(n) {
    return finiteOr(Math.round(n * 100) / 100);
}

function mean(xs) {
    return xs.length > 0 ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
}

/** 总体标准差；单样本返回 null（无波动信息，基线带退化为 ±默认容差）。 */
function stdev(xs) {
    if (xs.length < 2) return null;
    const mu = mean(xs);
    return Math.sqrt(xs.reduce((acc, x) => acc + (x - mu) ** 2, 0) / xs.length);
}

/** 默认容差：1.5σ 相对 μ 的占比，夹在 10%~100%；σ 未知时用 35%。 */
export function defaultTolerance(mu, sigma) {
    if (sigma === null || sigma === undefined || mu === 0) return 35;
    const rel = Math.round((sigma / Math.abs(mu)) * 150);
    return Math.min(100, Math.max(10, rel));
}

/**
 * 从各章测量值算基线：每维 { mu, sigma, tolerance, chapters }。
 * metricsList：measureStyleMetrics 输出的数组（每章一个）。
 */
export function computeBaseline(metricsList) {
    const chapters = metricsList.length;
    const dims = {};
    for (const { key } of STYLE_DIMENSIONS) {
        const xs = metricsList.map((m) => m[key]);
        const mu = round2(mean(xs));
        const sigma = stdev(xs);
        dims[key] = {
            mu,
            sigma: sigma === null ? null : round2(sigma),
            tolerance: defaultTolerance(mu, sigma),
        };
    }
    return { chapters, dims };
}

/**
 * 新章对照基线：逐维给出带内/出带与偏差百分比。
 * baseline：computeBaseline 输出；toleranceOverrides：{ dim: pct } 可选。
 * dimBases（可选）：{ dim: { mu, sigma, tolerance } } 逐维基线来源覆盖——
 * 场景分带判定用它把「同带 μ/σ/容差」灌进去（其余逻辑与全基线一致）。
 * 返回 { verdict, inBand, deviations, dims }。
 */
export function judgeAgainstBaseline(metrics, baseline, toleranceOverrides = {}, dimBases = null) {
    const dims = {};
    const deviations = [];
    let outCount = 0;
    for (const { key, label, unit } of STYLE_DIMENSIONS) {
        // 旧版本基线可能缺字段（sigma/tolerance/mu）——逐项兜底，杜绝 undefined
        // 混进工具输出（宿主 lossless JSON 拒收 undefined，报「not lossless JSON」）
        const raw = dimBases?.[key] ?? baseline?.dims?.[key];
        const base = (raw && typeof raw === 'object')
            ? { mu: Number.isFinite(raw.mu) ? raw.mu : metrics[key], sigma: raw.sigma ?? null, tolerance: Number.isFinite(raw.tolerance) ? raw.tolerance : 35 }
            : { mu: metrics[key], sigma: null, tolerance: 35 };
        const tol = toleranceOverrides[key] ?? base.tolerance;
        const mu = base.mu || 0;
        const devPct = finiteOr(mu !== 0 ? Math.round(((metrics[key] - mu) / Math.abs(mu)) * 100) : (metrics[key] > 0 ? 100 : 0));
        const inBand = Math.abs(devPct) <= tol;
        if (!inBand) {
            outCount += 1;
            deviations.push({ dim: key, label, unit, value: metrics[key], mu, deviationPct: devPct, tolerance: tol });
        }
        dims[key] = {
            value: metrics[key], mu, sigma: base.sigma, tolerance: tol,
            deviationPct: devPct, inBand,
        };
    }
    deviations.sort((a, b) => Math.abs(b.deviationPct) - Math.abs(a.deviationPct));
    const verdict = outCount === 0 ? 'in_band' : outCount <= 2 ? 'minor_drift' : 'drift';
    return { verdict, outCount, inBand: outCount === 0, deviations, dims };
}

// ── 场景分带基线（0.24.x，借 siweina/dsh-novel-writer 的分带思路，口径自定）──
//
// 全书单基线的问题：动作章拿全书均值量必然出带（动作密度天然高、句子天然碎），
// 对话章的修饰密度又天然低——出带告警里混着大量「场景差异」，不是「文风跑偏」。
// 分带后：按「对话文戏 / 动作冲突 / 叙事过渡」各算一条基线带，判某章时先把它
// 分进带里，带内样本够（≥ minChapters）就按同带 μ±σ 判，不够回退全书基线。
// 全部纯规则零模型：引号占比划对话带，动作密度 + 短句爆发划动作带，其余叙事。
// 宁漏勿误：拿不准的一律落叙事带（全基线兜底），不误伤。

export const SCENE_BANDS = ['dialogue', 'action', 'narration'];

/** 分带阈值默认值（词表 sceneBands 段可整组覆盖；数值只认整型/正数）。 */
export const SCENE_BAND_DEFAULTS = {
    dialogueRatioMin: 0.3,    // 引号内文本（对白）占全章非空白字符 ≥ 30% 判对话文戏
    actionPer1K: 25,          // 动作密度 ≥ 25 次/千字 才有资格判动作带
    shortBurstMin: 0.3,       // 且短促句（≤4 非空白字）占句数 ≥ 30%（动作冲突的外形）
    minChapters: 3,           // 同带基线最少样本章数；不足回退全书基线
};

function bandThresholds() {
    const raw = lexicon.sceneBands ?? {};
    const out = {};
    for (const [k, dv] of Object.entries(SCENE_BAND_DEFAULTS)) {
        const v = raw[k];
        out[k] = Number.isFinite(v) && v > 0 ? v : dv;
    }
    return out;
}

/**
 * 把一段正分进一个场景带（纯函数，零 io）。
 * 判据顺序：先对话（引号占比）→ 再动作（密度 + 短句爆发）→ 兜底叙事。
 * @returns 'dialogue' | 'action' | 'narration'
 */
export function classifySceneBand(text) {
    const raw = String(text ?? '');
    const t = raw.replace(/^#{1,6}[ \t]+[^\n]*\n?/gm, '');
    const th = bandThresholds();
    const metrics = measureStyleMetrics(t);
    const total = Math.max(metrics.chars, 1);
    // 对白占比：开引号（「『“"）起、闭引号（」』”"）止的一段段对白正文，
    // 非空白字符之和占全章非空白字符的比例。数引号符号本身只占零头、到不了
    // 阈值——要量的是引号里装的对白字数，才分得开「对话文戏」与「叙事过渡」。
    // 嵌套引号（「…」里再开一对）按「最近的开引号到最近的闭引号」切，切不净的尾段
    // 整段计入对白——误判方向是「多算一点对白」，宁可偏对话带，不漏判对话章。
    // 注意弯引号：AGENTS 规定正文用 “”（U+201C/U+201D），开引号集合必须含 “，
    // 否则合规书全被判成 narration，分带基线永远建不出来。
    let dialogueChars = 0;
    for (const seg of t.matchAll(/([「『“"])[^「『“"」』”]*([」』”"]|$)/g)) {
        dialogueChars += seg[0].replace(/\s/g, '').length;
    }
    if (dialogueChars / total >= th.dialogueRatioMin) return 'dialogue';
    const sents = splitSentences(t);
    const shortCount = sents.filter((s) => s.replace(/\s/g, '').length <= 4).length;
    const burst = sents.length > 0 ? shortCount / sents.length : 0;
    if (metrics.action >= th.actionPer1K && burst >= th.shortBurstMin) return 'action';
    return 'narration';
}

/** 场景带 label（渲染用）。 */
export function sceneBandLabel(band) {
    return { dialogue: '对话文戏', action: '动作冲突', narration: '叙事过渡' }[band] ?? band;
}

/**
 * 从各章 { band, metrics } 算分带基线（纯函数）。
 * 每带各跑一次 computeBaseline；样本不足的带标 sparse（判定时自动回退全书）。
 * @param chapters [{ band:'dialogue'|'action'|'narration', metrics:measureStyleMetrics 输出 }]
 * @returns { bands: { dialogue: {chapters, sparse, dims}…, }, minChapters }
 */
export function computeBandBaselines(chapters) {
    const minChapters = bandThresholds().minChapters;
    const bands = {};
    for (const band of SCENE_BANDS) {
        const xs = (chapters ?? []).filter((c) => c?.band === band).map((c) => c.metrics);
        const base = computeBaseline(xs);
        bands[band] = {
            chapters: base.chapters,
            sparse: base.chapters < minChapters,
            dims: base.dims,
        };
    }
    return { bands, minChapters };
}

/**
 * 为「对照某段正文」选每维的 μ/σ/容差来源（纯函数）。
 * 规则：该段所在带样本 ≥ minChapters → 全部维度用同带基线；否则全部用全书基线。
 * 不做逐维度混搭——同带样本够就整带用，口径简单可解释（混搭会把「该带没测出的维度」
 * 误判成出带）。
 * @returns { band, source:'band'|'full', note, dimBases: { dim: { mu, sigma, tolerance } } }
 */
export function selectDimBases(band, bandBaselines, fullBaseline, fullChapterCount) {
    const minChapters = Number(bandBaselines?.minChapters) || bandThresholds().minChapters;
    // 叙事带是兜底类（拿不准的章全落这里，成分杂），按全书基线对照更稳——
    // 只有对话/动作两个「特征带」才启用同带基线。
    const base = (band === 'dialogue' || band === 'action') ? bandBaselines?.bands?.[band] : null;
    if (base && !base.sparse && base.chapters >= minChapters) {
        const dimBases = {};
        for (const { key } of STYLE_DIMENSIONS) {
            dimBases[key] = {
                mu: base.dims[key]?.mu,
                sigma: base.dims[key]?.sigma ?? null,
                tolerance: base.dims[key]?.tolerance,
            };
        }
        return {
            band, source: 'band',
            note: `对照「${sceneBandLabel(band)}」带基线（同带 ${base.chapters} 章）`,
            dimBases,
        };
    }
    const dimBases = {};
    for (const { key } of STYLE_DIMENSIONS) {
        const raw = fullBaseline?.dims?.[key];
        dimBases[key] = {
            // 旧基线缺 mu：留 null（judgeAgainstBaseline 见到非有限 mu 会退回本章值，
            // 该维判 in-band），不能落 0——μ=0 会让每章都报 100% 偏差。
            mu: raw && Number.isFinite(raw.mu) ? raw.mu : null,
            sigma: raw?.sigma ?? null,
            tolerance: Number.isFinite(raw?.tolerance) ? raw.tolerance : 35,
        };
    }
    const why = base && base.chapters > 0
        ? `「${sceneBandLabel(band)}」带仅 ${base.chapters} 章（不足 ${minChapters} 章），回退全书基线（${fullChapterCount} 章）`
        : `未建「${sceneBandLabel(band)}」带基线，对照全书基线（${fullChapterCount} 章）`;
    return { band, source: 'full', note: why, dimBases };
}

// ── 写章链的文风体检（0.21.x，只 warn 不驳回）────────────────────────────
//
// 六维全报会把别的告警淹掉，而且真正能反映「AI 腔」的是少数几维：
//   · 句法复杂度——长句/复句层层连缀是 AI 腔最典型的外形；
//   · 抽象度——抽象名词空转（说了一堆概念、画面一个没有）是第二个典型外形。
// 其余四维（修饰/动作/不确定性/留白）与叙事节奏强相关，误杀面大，本轮不接；
// 要继续扩，先拿两本书回放看触发率，别一次全上。

/** 写章链只报的维度（顺序即优先级）。 */
export const STYLE_GATE_DIMS = ['syntax', 'abstract'];

/**
 * 最少样本章数。
 *
 * computeBaseline 对 1 章返回 sigma=null、容差落 35% 兜底；2–4 章的 σ 由极少样本
 * 估出，defaultTolerance 会把容差夹到 10%~100% 的边界——判出来的「漂移」基本是
 * 噪声。写章链宁可先不判，也不拿拍脑袋的数字吓人（用户口径：样本不足就跳过并说明）。
 */
export const STYLE_GATE_MIN_CHAPTERS = 5;

/**
 * 写章前的文风对照（纯函数，零 io）。
 *
 * @param inputs {
 *   metrics,       measureStyleMetrics(content) 的结果（无基线时可传 null）
 *   baselineRaw,   .novel/style-baseline.json 原文（也接受只有 baseline 段的裸对象）
 *   savedChapters, novel.chapters 里已存正文的章数（用于「没基线但已够样本」的提示）
 *   minChapters,   最少样本章数（默认 STYLE_GATE_MIN_CHAPTERS）
 *   band,          本章场景带（classifySceneBand 输出）；带基线够样本时按同带对照，
 *                  不够回退全书基线（基线文件的 baseline.bands 段由 build 写入）
 * }
 * @returns { status, chapters, reason, issues, gateNote }
 *   status: 'disabled'（没建基线）/ 'thin'（基线样本不足）/ 'ok'
 *   issues: [{ code, dim, label, message }]——只在出带时产生，最多两条（两维各一）
 *   gateNote: 判定口径说明（场景带来源，如「同带 4 章」或回退原因），null = 走全基线
 */
export function styleGateIssues({ metrics, baselineRaw = null, savedChapters = 0, minChapters = STYLE_GATE_MIN_CHAPTERS, band = null } = {}) {
    const baseline = baselineRaw?.baseline !== undefined ? baselineRaw.baseline : baselineRaw;
    const chapters = Number(baseline?.chapters) || 0;
    const need = Number.isInteger(minChapters) && minChapters >= 2 ? minChapters : STYLE_GATE_MIN_CHAPTERS;
    if (baseline === null || typeof baseline !== 'object' || typeof baseline.dims !== 'object' || baseline.dims === null) {
        // 没建基线：书还没写够时不吭声（这时建了也不可信）；够了才提示一次性启用。
        // 不在每章都催——那是永久噪声，比不说更烦。
        const saved = Number(savedChapters) || 0;
        return {
            status: 'disabled',
            chapters: 0,
            reason: saved >= need
                ? `还没有文风基线：本书已存 ${saved} 章，跑一次 novel_style build 后每章自动对照（本轮跳过）`
                : null,
            issues: [],
            gateNote: null,
        };
    }
    if (chapters < need) {
        return {
            status: 'thin',
            chapters,
            reason: `文风基线只覆盖 ${chapters} 章（少于 ${need} 章样本门槛），σ 不可信，本轮跳过判定；写满 ${need} 章后 novel_style build 重算即可启用`,
            issues: [],
            gateNote: null,
        };
    }
    if (metrics === null || typeof metrics !== 'object') {
        return { status: 'disabled', chapters, reason: null, issues: [], gateNote: null };
    }
    // 场景分带：带基线够样本按同带 μ/σ 判；不够（或没建）回退全书基线——
    // 选哪个来源与为什么选，都写进返回（gateNote），判定口径对用户可见。
    let selected = { note: null };
    if (band && baseline?.bands) {
        selected = selectDimBases(band, { bands: baseline.bands, minChapters: baseline.bandsMeta?.minChapters }, baseline, chapters);
    }
    const judged = selected.dimBases
        ? judgeAgainstBaseline(metrics, { dims: {} }, undefined, selected.dimBases)
        : judgeAgainstBaseline(metrics, baseline);
    const issues = [];
    for (const key of STYLE_GATE_DIMS) {
        const d = judged.dims[key];
        if (d === undefined || d.inBand) continue;
        // 抽象度只报「高」：低抽象 = 更具体，对 AI 腔没有解释力；且抽象词表宁漏勿误，
        // 动作密集的正常章 0 命中是常态，报一条「低 100%」纯属噪声（两本书回放实证）。
        if (key === 'abstract' && d.deviationPct <= 0) continue;
        const meta = STYLE_DIMENSIONS.find((x) => x.key === key);
        issues.push({
            code: 'style-drift',
            dim: key,
            label: meta?.label ?? key,
            message: styleDriftMessage(d, meta ?? { key, label: key, unit: '' }),
        });
    }
    return { status: 'ok', chapters, reason: null, issues, gateNote: selected.note };
}

/** 文风偏差的文案：说清「高于/低于 μ±σ 带多少」+ 能照做的建议，不只给数字。 */
function styleDriftMessage(d, meta) {
    const dir = d.deviationPct > 0 ? '高' : '低';
    const pct = Math.abs(d.deviationPct);
    const head = `本章${meta.label} ${d.value}${meta.unit === '' ? '' : ` ${meta.unit}`}，比本书基线 μ=${d.mu}（容差 ±${d.tolerance}%）${dir} ${pct}%`;
    if (meta.key === 'syntax') {
        return d.deviationPct > 0
            ? `${head}——长句、层层从句会让叙述显得端着（AI 腔最典型的外形），建议把一部分复句拆成短句，让动作和对话自己推进`
            : `${head}——句子切得过碎，读起来像提纲，建议把相邻短句并成一句，补上连接与因果`;
    }
    return `${head}——抽象名词堆叠最容易空转（概念说了一堆、画面一个没有），建议落成具体动作、物件或能听见的对话`;
}
