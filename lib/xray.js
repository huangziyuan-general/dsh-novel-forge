// lib/xray.js — 横向体检（纯函数，零 IO、零模型调用）：把整本书切成 20 章一段，
// 逐段量「题材词密度」，与**前段基线**比，偏离 ≥2 倍就点名一段——「温水式往某个味
// 漂」在逐章 / 15 章窗口都看不出（逐章单章全绿、15 章窗口只报弧线停滞），只有**一段对
// 一段**的横向对比才把「第 1-40 章几乎没有、第 120-150 章全是明清商战味」这种漂移显形。
//
// 与既有判据的分工（不抄第二份、各管一段盲区）：
//   · 内容门禁（逐章）——单章合不合规；
//   · arcs（15 章窗口）——弧线停没停走；
//   · 批次漂移（lib/promise-terms.js promiseDriftSeries，10 章批、看「可核验条款覆盖率」
//     的**占比**时间线）——「起步强收尾塌」的是**承诺覆盖率**，前提是书里有可核验条款
//     且那些词是「该出现的题材词」。
//   · 本模块（xray，20 章段、看**密度绝对值**的横向对比）——补的是「题材词的**密度**往
//     某个方向越拉越高/越拉越低」——哪怕全书可核验条款一个字都没写（存量书零护栏），只要
//     给一个题材词表（或复用承诺书条款的词）就能跑。这是「跨 50 章的横向体检」位。
//
// 词表来源单一真相：优先吃承诺书「## 可核验条款」段的关键词（parsePromiseTerms 单一实现）
// ——词表是**本书自己**的题材词（作者/模型开书时登记「本书该出现什么词」），不是全题材通用表：
// 写商战的书登记「钱庄,票号,银两」就量这几个词，写修仙的书登记「修为,境界,宗门」就量那批——
// 绝不拿「商战词」去套一本正经写商战的书（那是误伤，不是漂移）。只有「本书承诺的题材词
// 密度相对前段塌了 / 别的词群顶上来」才是「偏离大纲设定」（修仙写成商战）的信号。
// 没条款时调用方可显式传 keywords（按本书题材给），没有词表 → available:false（整段省略，旧书零回归）。
//
// 判定纪律（与全书「报信号不判死刑、摊开不终审」同档）：drifted 只是「偏离本书自己题材词
// 密度基线 ≥ratio」的可疑段——**偏离的是「本书承诺的题材设定」**（如修仙书突然商战味盖过
// 修仙味），不是「某个题材词变多」这种绝对判断（写商战的书本来就该多商战词，不冤枉）。
// 摊开给模型/作者看（哪一段、密度、往哪个方向、基线多少），裁决留给人。

/**
 * 把章节（no/text，任意顺序）切成分段并量逐段题材词密度。
 * @param {Array<{no:number, text:string}>} chapters 已写章节（no/text；调用方升序喂最好）
 * @param {string[]} keywords 题材词表（逐字计数，共享 noai.countAll 口径由调用方保证）
 * @param {{ segmentSize?: number }} opts 段长（缺省 20 章）
 * @returns {{ segments: Array<{from:number, to:number, chars:number, hits:number, density:number}>, available:boolean }}
 *   density = 该段命中总数 / 该段字数 × 1000（‰，千分比，便于比较）；无词表 → segments 空 + available:false。
 */
export function segmentDensity(chapters, keywords, { segmentSize = 20 } = {}) {
    const kws = (Array.isArray(keywords) ? keywords : []).map((k) => String(k)).filter((k) => k !== '');
    if (kws.length === 0) return { segments: [], available: false };
    const rows = (Array.isArray(chapters) ? chapters : [])
        .filter((c) => c && Number.isInteger(c.no) && typeof c.text === 'string')
        .sort((a, b) => a.no - b.no);
    const size = Math.max(1, Number.isInteger(segmentSize) ? segmentSize : 20);
    const countHits = (t) => kws.reduce((s, k) => s + t.split(k).length - 1, 0);
    const segments = [];
    for (let i = 0; i < rows.length; i += size) {
        const chunk = rows.slice(i, i + size);
        const chars = chunk.reduce((s, c) => s + c.text.length, 0);
        const hits = chunk.reduce((s, c) => s + countHits(c.text), 0);
        segments.push({
            from: chunk[0].no, to: chunk[chunk.length - 1].no,
            chars, hits,
            density: chars > 0 ? Math.round((hits / chars) * 1000 * 100) / 100 : 0,
        });
    }
    return { segments, available: true };
}

/**
 * 横向漂移判定：前 ⌈段数/2⌉ 段取均值当基线，后半段里密度偏离基线 ≥ratio 倍（双向）就点名。
 * 基线=0（前段零命中）时的「往多了漂」用**后段多数段**判（>0 的段占后段一半以上）——
 * 单一后段偶发命中（后 40 章才开打是合法写法）不报；「第 1-40 章没有、**后段全是**」
 * 的温水换轨才报。归零判据与 signatureActionCurve 对齐：density ≤ max(基线/r, 基线/20)
 * ——同一本书「近零」一个口径，xray 报 down、招牌曲线报 collapsed 不会同信号两个方向各报一次。
 * @returns {{ segments, baseline:number, ratio:number, drifted:Array<{from,to,density,baseline,ratio,direction:'up'|'down'}> }}
 */
export function xrayDrift(chapters, keywords, { segmentSize = 20, ratio = 2 } = {}) {
    const { segments, available } = segmentDensity(chapters, keywords, { segmentSize });
    if (!available || segments.length < 2) {
        return { segments, available, baseline: 0, ratio, drifted: [] };
    }
    const first = Math.max(1, Math.ceil(segments.length / 2));
    const early = segments.slice(0, first);
    const baseline = early.reduce((s, seg) => s + seg.density, 0) / early.length;
    const r = Math.max(1, Number.isFinite(ratio) && ratio > 1 ? ratio : 2);
    const later = segments.slice(first);
    // 基线=0 的「往多漂」：后段里 density>0 的段占**一半以上**才算（基线 >0 走单段 ≥r 倍判据）。
    const upMajority = baseline === 0
        ? later.filter((seg) => seg.density > 0).length * 2 > later.length
        : false;
    const drifted = [];
    for (const seg of later) {
        // 往多了漂（换味的主方向）：基线 >0 → 单段 ≥ 基线×r；基线=0 → 后段多数段 >0。
        const up = baseline === 0 ? upMajority && seg.density > 0 : seg.density >= baseline * r;
        // 往少了漂（对称，少漂通常不是「换味」但也要能看见）：基线 >0 且该段 ≤ 归零阈值。
        const down = baseline > 0 && seg.density <= Math.max(baseline / r, baseline / 20);
        if (up) {
            drifted.push({
                from: seg.from, to: seg.to, density: seg.density,
                baseline: Math.round(baseline * 100) / 100,
                ratio: baseline === 0 ? null : Math.round(seg.density / baseline * 100) / 100,
                direction: 'up',
            });
        } else if (down) {
            drifted.push({
                from: seg.from, to: seg.to, density: seg.density,
                baseline: Math.round(baseline * 100) / 100,
                ratio: Math.round(seg.density / baseline * 100) / 100,
                direction: 'down',
            });
        }
    }
    return { segments, available, baseline: Math.round(baseline * 100) / 100, ratio: r, drifted };
}

/**
 * 简报 / check 回执用的可读渲染（纯函数）：无词表（available:false）或无漂移 → 空串（整段省略，
 * 旧书零回归）；有则逐段给密度 + 点名可疑段（往多了/往少了漂）。封顶输出，不吃 pack 预算。
 */
export function renderXraySection(result, { keywordsLabel = '本书题材词' } = {}) {
    const { available, segments, drifted, baseline } = result ?? {};
    if (available !== true || segments.length === 0) return '';
    const body = segments.map((s) => `第${s.from}–${s.to}章 ${s.density}‰`).join('；');
    const lines = [`横向密度（${keywordsLabel}每段密度，前段基线 ${baseline}‰）：${body}`];
    if (drifted.length > 0) {
        const flags = drifted.map((d) => {
            const dir = d.direction === 'up' ? '高于基线' : '低于基线';
            const r = d.ratio === null ? '（基线为 0）' : `（≈${d.ratio}× 基线）`;
            return `第${d.from}–${d.to}章 ${d.density}‰ ${dir}${r}`;
        });
        lines.push(`—— 偏离本书前段基线 ≥ 阈值的段：${flags.join('；')}。这是「偏离本书题材设定」的横向信号（词表来自本书自己的条款/题材词，不是拿别的题材套这本书）：核对全书大纲/承诺书，这些段是不是跑偏了；确属主动换线请改口径，确属漂移请往回收。`);
    } else {
        lines.push('—— 各段密度与本书前段基线相差不超阈值，无明显偏离。');
    }
    return lines.join('\n');
}

/**
 * 招牌动作密度曲线渲染（简报 / check 回执用，与 renderXraySection 同一纪律）：
 * 无声明（available:false）→ 空串（整段省略，旧书零回归）；有则逐段密度 + 点名
 * 近零段（collapsed）与低于下限段（belowFloor）。
 */
export function renderSignatureActionSection(result, { actionName = '招牌动作' } = {}) {
    const { available, segments, collapsed, belowFloor, baseline, minDensity } = result ?? {};
    if (available !== true || segments.length === 0) return '';
    const body = segments.map((s) => `第${s.from}–${s.to}章 ${s.density}‰`).join('；');
    const lines = [`招牌动作「${actionName}」密度（前段基线 ${baseline}‰${minDensity !== null ? `、下限 ${minDensity}‰` : ''}）：${body}`];
    if (collapsed.length > 0) {
        lines.push(`—— 近零段（≤ 基线 1/20）：${collapsed.map((c) => `第${c.from}–${c.to}章（基线 ${c.baseline}‰）`).join('、')}——「${actionName}」近零形态（词没换、心死了）：把它拉回大纲必写场景，或确认主动收线（改承诺书「## 招牌动作」口径）。`);
    }
    if (belowFloor.length > 0 && minDensity !== null) {
        lines.push(`—— 低于你声明的下限（${minDensity}‰）：${belowFloor.map((b) => `第${b.from}–${b.to}章（${b.density}‰）`).join('、')}——回头把「${actionName}」拉回必写场景，或改承诺书声明口径。`);
    }
    if (collapsed.length === 0 && belowFloor.length === 0) {
        lines.push('—— 各段密度无明显衰减，招牌动作在场。');
    }
    return lines.join('\n');
}

/**
 * 招牌动作密度曲线（「密度守卫」的机器位：开书声明的招牌动作逐段密度曲线）：
 * 量**本书自己的招牌动作**（承诺书「## 招牌动作」段声明的词表）在每段的密度，报「越写越窄」——
 * 题材词 xray 测的是「往别的味漂不漂」，招牌动作曲线测的是「本书自己的心跳还在不在」。
 * 「词没换、心死了」式的衰减（招牌动作密度从基线滑到近零，通用题材词表抓不到）只有作者开书时声明
 * 招牌动作词才测得出。
 *
 * 判据（报信号不判死刑，同 xray 同档）：
 *   · belowFloor：设了密度下限（minDensity‰）且某段 < 下限 → 点名「低于你开的下限」；
 *   · collapsed：前段基线 >0 且某后段密度 ≤ 基线/20（近零）→ 点名「招牌动作近乎停了」。
 * @param {Array<{no, text}>} chapters
 * @param {{ name, keywords, minDensity:number|null }} action 招牌动作（parseSignatureActions 单一来源）
 * @returns {{ segments, baseline:number, minDensity:number|null, belowFloor:Array, collapsed:Array, available:boolean }}
 */
export function signatureActionCurve(chapters, action, { segmentSize = 20 } = {}) {
    const kws = (Array.isArray(action?.keywords) ? action.keywords : []).map((k) => String(k)).filter((k) => k !== '');
    if (kws.length === 0) return { segments: [], available: false, baseline: 0, minDensity: null, belowFloor: [], collapsed: [] };
    const { segments, available } = segmentDensity(chapters, kws, { segmentSize });
    const minDensity = (action.minDensity === null || action.minDensity === undefined) ? null : action.minDensity;
    if (!available || segments.length === 0) {
        return { segments, available, baseline: 0, minDensity, belowFloor: [], collapsed: [] };
    }
    const first = Math.max(1, Math.ceil(segments.length / 2));
    const early = segments.slice(0, first);
    const baseline = early.reduce((s, seg) => s + seg.density, 0) / early.length;
    const round2 = (x) => Math.round(x * 100) / 100;
    const later = segments.slice(first);
    const belowFloor = [];
    const collapsed = [];
    for (const seg of later) {
        if (minDensity !== null && seg.density < minDensity) {
            belowFloor.push({ from: seg.from, to: seg.to, density: seg.density, minDensity });
        }
        // 近零判据：基线 >0 且该段密度 ≤ 基线/20（比例判据随本书基线自动定标）。
        if (baseline > 0 && seg.density <= baseline / 20) {
            collapsed.push({ from: seg.from, to: seg.to, density: seg.density, baseline: round2(baseline) });
        }
    }
    return { segments, available, baseline: round2(baseline), minDensity, belowFloor, collapsed };
}

/**
 * 招牌动作批界债判定（纯函数，单一实现——写章链 ⑩.6 批界记账走它，不内联第二份，
 * 同 promiseDebtItems / ledgerFlavorDebtItems 的纪律）：
 *   · major（signature-action-declining）：10 章批界量全书招牌动作密度曲线，最近一段近零
 *     （≤基线/20）→「招牌动作停了」的结构性信号（影响后续结构，
 *     该停下调大纲/承诺书，故 major 不是 minor——minor 攒着会一路攒到书尾才发现）。
 *   · minor（signature-action-below-floor）：作者声明了密度下限（minDensity‰）而最近一段
 *     低于下限 → 局部信号（可欠着，回头把招牌动作拉回必写场景）。
 * 只在批界（chapter % 10 === 0）判定，批界外不重复报（同 promise-drift 的 10 章批界纪律）；
 * 段长取 10 章（与批界对齐：第 N 批界量的是「最近 10 章这一段」，全书 20 章段曲线仍走
 * signatureActionCurve 的默认 20 章段供 check 面用）；段数 <2（书太短）或无招牌动作声明
 * → 空数组（旧书零回归）。
 * @returns {Array<{code, message}>}（0–2 条）
 */
export function signatureActionDebtItems({ chapter = 0, history = [], action = null } = {}) {
    const kws = (Array.isArray(action?.keywords) ? action.keywords : []);
    if (kws.length === 0 || !Number.isInteger(chapter) || chapter < 1 || chapter % 10 !== 0) return [];
    const rows = (Array.isArray(history) ? history : [])
        .filter((c) => c && Number.isInteger(c.no) && typeof c.text === 'string');
    if (rows.length === 0) return [];
    const curve = signatureActionCurve(rows, action, { segmentSize: 10 });
    if (curve.available !== true || curve.segments.length < 2) return [];
    const last = curve.segments[curve.segments.length - 1];
    // 债只认**最近一段**（批界量的是「最近 10 章这一段」）：curve 的 collapsed/belowFloor
    // 是全书曲线（后段每一段近零都点名，供 check 面看历史），债面若全曲线收债，同一信号
    // 每 10 章落一条会无界累积——动作停了 100 章攒 10 条 major。
    const collapsedNow = curve.collapsed.some((x) => x.to === last.to);
    const belowFloorNow = curve.belowFloor.some((x) => x.to === last.to);
    const items = [];
    if (collapsedNow) {
        items.push({
            code: 'signature-action-declining',
            message: `招牌动作「${action.name}」密度衰减到近零（基线 ${curve.baseline}‰ → 第${last.from}–${last.to}章 ${last.density}‰，≈基线 1/20 以下）——招牌动作近零形态：词没换、心死了。处方：把「${action.name}」拉回大纲必写场景，或确认这是主动收线（改承诺书「## 招牌动作」声明口径）。`,
        });
    }
    if (belowFloorNow && curve.minDensity !== null) {
        items.push({
            code: 'signature-action-below-floor',
            message: `招牌动作「${action.name}」密度低于你声明的下限（第${last.from}–${last.to}章 ${last.density}‰ < 下限 ${curve.minDensity}‰）——回头把招牌动作拉回必写场景，或改承诺书声明口径。`,
        });
    }
    return items;
}

/**
 * 题材词密度批界债判定（纯函数，单一实现——写章链 ⑩.7 批界记账走它，不内联第二份，
 * 同 signatureActionDebtItems 的纪律）。补的是密度衰减的**逐章盲区**：
 *   · signatureAction 只量**作者声明过**的招牌动作（承诺书「## 招牌动作」段）；
 *   · 可核验条款词（「本书该出现的题材词」）的密度衰减此前只有 check --fullscan 的
 *     横断面可见——写章链上没人管。本函数在 10 章批界量最近一段（10 章段长，与批界
 *     对齐）：基线 >0 且最近一段**明显变淡**（跌破前段基线 50%——与 xrayDrift 的 down
 *     判据同公式 max(基线/ratio, 基线/20)，ratio=2 即基线/2；注意与招牌动作的基线/20
 *     真·近零判据不同档）→ minor 债（题材词可阶段性回落，可欠着；结构性「换味」
 *     由 fullscan 横断面 + 承诺条款漂移债管，批界面只报「最近一段明显变淡」的局部信号）。
 * 无条款词表 / 非批界 / 前段基线为 0 / 最近段未跌破阈值 → 空数组（旧书零回归）。
 * @param {{ chapter:number, history:Array<{no:number,text:string}>, keywords:string[], ratio?:number }} o
 * @returns {Array<{code, message}>}（0–1 条）
 */
export function xrayDebtItems({ chapter = 0, history = [], keywords = [], ratio = 2 } = {}) {
    const kws = (Array.isArray(keywords) ? keywords : []).map((k) => String(k)).filter((k) => k !== '');
    if (kws.length === 0 || !Number.isInteger(chapter) || chapter < 1 || chapter % 10 !== 0) return [];
    const rows = (Array.isArray(history) ? history : [])
        .filter((c) => c && Number.isInteger(c.no) && typeof c.text === 'string');
    if (rows.length === 0) return [];
    const size = 10;
    const { segments, available } = segmentDensity(rows, kws, { segmentSize: size });
    if (!available || segments.length < 2) return [];
    const first = Math.max(1, Math.ceil(segments.length / 2));
    const early = segments.slice(0, first);
    const baseline = early.reduce((s, seg) => s + seg.density, 0) / early.length;
    if (baseline <= 0) return []; // 前段零命中没有「该出现却没出现」一说
    const last = segments[segments.length - 1];
    // 阈值与 xrayDrift 的 down 判据同公式（max(基线/20, 基线/ratio)，ratio=2 → 基线/2）：
    // 最近段密度跌到**前段基线的 50% 以下**即报——注意这是「明显变淡」不是「近零」
    // （招牌动作 signatureActionCurve 的 collapsed 才用基线/20 的真·近零判据，两者刻意分档：
    // 题材词可以阶段性回落、招牌动作归零才是结构信号，故阈值不同，勿混同）。
    const zeroFloor = Math.max(baseline / 20, baseline / Math.max(1, ratio));
    if (last.density > zeroFloor) return [];
    return [{
        code: 'xray-density-collapsed',
        message: `题材词密度明显变淡（前段基线 ${Math.round(baseline * 100) / 100}‰ → 第${last.from}–${last.to}章 ${last.density}‰，跌破基线 50%）——「可核验条款」的题材词在最新章节段明显减少：核对是主动收线（改条款口径）还是题材在换轨，10 章批界只报局部信号，跨段漂移看 check --fullscan 的横向体检。`,
    }];
}
