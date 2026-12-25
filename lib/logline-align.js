// lib/logline-align.js — logline 放大校验（纯函数，零 IO、零 token、advisory）。
//
// 雪花法第一步：一句话故事（谁 + 想要什么 + 什么挡着 + 代价）。这一步如果只当
// 「九阶段的入场条件」用，就退化成存了就算——改了 logline，下游大纲/细纲不会
// 有任何反应。本模块把它升级成**下游放大基准**：
//
//   · 从 logline 抽出可机判的锚点（人名、目标词、阻碍词——只抽字面，不判语义）；
//   · 对照本章细纲，报「logline 里的哪个要素在这一章细纲里连字面都没有」；
//   · 只出 advisory（在细纲 approve 的 note 里提示），不拒稿、不进硬门禁。
//
// 为什么只判字面：语义级判定误报率太高（「复仇」写成「血债血偿」就漏了），
// 而 advisory 的价值在于**提醒人去看一眼**，不在于替人下结论。所以宁可漏报，
// 不可误报：只在 logline 要素完全没有任何字面落点时才提示。

/** 从 logline 抽锚点词：中文 2–6 字名词/动名词，剔除停用词。 */
const STOP = new Set([
    '一个', '一名', '一位', '故事', '讲述', '关于', '为了', '因为', '但是', '于是', '最终',
    '这个', '那个', '自己', '他们', '我们', '你们', '什么', '怎么', '如何', '之后', '之前',
    '同时', '并且', '以及', '而且', '虽然', '即使', '如果', '已经', '正在', '将要', '一切',
    // 高频功能词 gram（评审圆桌 2026-12-07：噪声锚点在「命中任一即在轨」的 OR 判据下
    // 系统性压低 drift 检出率——锚点越多越容易撞上任意一个，报告恒「在轨」）。
    // 只收明确的功能词/连接词/跨词边界垃圾，不动动词族（「复仇」这类是 KV 行的值，
    // 加进 STOP 会让「目标：复仇」整行抽不出锚点）。
    '时候', '之间', '之内', '以后', '以前', '其中', '从此', '终于', '竟然', '却是',
    '然而', '可是', '不过', '只是', '还是', '就是', '也是', '都是', '没有', '不再',
    '却被', '但被', '竟被', '终被', '遭到', '受到', '得到', '便被', '遭逢',
]);

// 「键：值」行（规范 5 句摘要 / 结构化 logline）：主角/目标/阻碍/代价/结局 各一行。
// 散文形态走下面的动词族正则，两路在 parseLogline 里取并集——只认一种就会让另一种
// 规范输入抽不出任何锚点（实证：「目标：复仇」这类键：值行过动词族解析 anchors 恒空，
// 整个 synopsis 层退化成空操作）。只认白名单键，行首匹配，散文里的冒号句不误收。
const KV_KEYS = new Set(['主角', '目标', '阻碍', '代价', '结局']);

/** 解析「键：值」行 → [{ key, value }]（只认白名单键，每行一个）。 */
function parseLoglineKV(text = '') {
    const out = [];
    for (const line of String(text ?? '').split(/\r?\n/)) {
        const m = /^\s*([^:：\s]{1,8})\s*[:：]\s*(.+?)\s*$/.exec(line);
        if (m === null) continue;
        const key = m[1].trim();
        if (!KV_KEYS.has(key)) continue;
        const value = m[2].trim();
        if (value !== '') out.push({ key, value });
    }
    return out;
}

/** 段 → 2 字滑窗锚点 + 整段锚点（去重，剔停用词）——parseLogline 两条路径共用。 */
function segAnchors(seg, out) {
    if (seg === '') return;
    for (let i = 0; i + 2 <= seg.length; i += 1) {
        const w = seg.slice(i, i + 2);
        if (STOP.has(w) || out.includes(w)) continue;
        out.push(w);
    }
    // 短语整体也是锚点（「寻找凶手」在细纲里照抄即算对齐）
    if (seg.length >= 3 && !out.includes(seg)) out.push(seg);
}

/**
 * 解析 logline 要素（粗粒度，字面级）。认两种形态，锚点取并集：
 *   · 「键：值」行（白名单键：主角/目标/阻碍/代价/结局）——规范摘要/结构化写法；
 *   · 散文句（动词族正则）——自由写法。
 * @returns { protagonist, goal, obstacle, anchors }
 */
export function parseLogline(logline = '') {
    const text = String(logline ?? '').trim();
    if (text === '') return { protagonist: '', goal: '', obstacle: '', anchors: [], reliable: false };

    // 「键：值」形态：字段直接取键值（散文正则在这种输入上恒空——冒号打断动词族匹配）。
    const kv = parseLoglineKV(text);
    const kvBy = new Map(kv.map((e) => [e.key, e.value]));

    // 主角：句首 1–5 字人名/称谓（「一个X」「X为了Y」）。
    // {1,5}? 非贪婪：先试最短（1 字）——「墨复仇」匹配「墨」（后面是目标动词「复仇」）；
    // 旧 {2,5} 漏 1 字名（「墨」「白」）→ 主角为空 → anchors 缺主角段 → 全书覆盖率虚高。
    const protagonist = (text.match(/^(?:一个|一名|一位)?([\u4e00-\u9fa5]{1,5}?)(?=为了|想要|想|寻找|找到|夺回|拿回|成为|查明|查清|揭开|保护|拯救|复仇|逃离|登上|建立|摧毁|赢得|因|被|在|遇|发现|踏上|决定|面对|对抗|受制于)/) ?? [])[1] ?? '';

    // 目标：目标动词族后的短语（想要X / 寻找X / 夺回X / 成为X / 查明X / 保护X / 复仇）
    const goalMatch = text.match(/(?:想要|想|寻找|找到|夺回|拿回|成为|查明|查清|揭开|保护|拯救|复仇|逃离|登上|建立|摧毁|赢得)([\u4e00-\u9fa5]{1,10})/);
    const goal = goalMatch ? goalMatch[0] : '';

    // 阻碍：阻碍动词族后的短语（却被X / 但X / 遭X / 被X阻挠 / 面对X）
    const obstacleMatch = text.match(/(?:却|但|然而|遭|被|面对|对抗|受制于)([\u4e00-\u9fa5]{1,12})/);
    const obstacle = obstacleMatch ? obstacleMatch[0] : '';

    // 锚点：两路取并集——
    //   ① KV 行值（规范「键：值」摘要的每行值：主角/目标/阻碍/代价/结局）；
    //   ② 散文三段（主角/目标/阻碍）的 2 字滑窗。
    // 滑窗只取自语义段，不对整句滑窗——整句滑窗会造出「个落魄」「生为了」这类跨词垃圾，
    // 既污染报告又让「命中任一」退化成恒真。
    const anchors = [];
    for (const seg of [
        ...kv.map((e) => e.value),
        protagonist, goal, obstacle,
    ]) {
        segAnchors(seg, anchors);
    }

    // 字段：KV 键值优先（规范形态下散文正则恒空或误配），散文解析兜底。
    // reliable（B6，2026-12-21）：这份解析够不够格支撑「零落点」判据。
    //   · KV 形态：≥1 行键值 → 作者主动结构化过，语义段可信 → true；
    //   · 散文形态：主角/目标至少解析出一个 → true；两者全空 → false。
    //     实测（某连载本 ch3 approve）：散文 logline 里主角/目标正则双空，唯一解析出的
    //     段是阻碍——而阻碍词族第一个命中往往是高频字「被」，锚点退化成这一段的
    //     2 字滑窗垃圾（如「被拦」「拦在」），细纲零命中必然误报。
    //     按本模块「宁可漏报，不可误报」的既定哲学，残缺解析不支撑判据。
    //   · KV 形态只写「阻碍/代价/结局」而缺「主角/目标」→ 同样视为残缺（false）：
    //     logline 的骨架是主角+目标，缺骨只留一段值，锚点全落在单段滑窗上。
    const kvHasCore = kvBy.has('主角') || kvBy.has('目标');
    const proseTrust = kv.length === 0 && (protagonist !== '' || goal !== '');
    const reliable = kvHasCore || proseTrust;
    return {
        protagonist: kvBy.get('主角') ?? protagonist,
        goal: kvBy.get('目标') ?? goal,
        obstacle: kvBy.get('阻碍') ?? obstacle,
        anchors,
        reliable,
    };
}

/**
 * B6（2026-12-21）：logline/synopsis 的解析是否可信到足以支撑「零落点」判据。
 * logline 不可信时看 synopsis（散文正文常缺结构，规范摘要救回来）。
 * 三个消费方（单章校验 / 全书覆盖 / 更新反应）统一走这个入口，判据单一实现。
 */
export function loglineParseReliable(logline = '', synopsis = '') {
    if (parseLogline(logline).reliable) return true;
    const syn = String(synopsis ?? '').trim();
    return syn !== '' && parseLogline(synopsis).reliable;
}

/**
 * 对照细纲：logline 锚点有没有字面落点。
 *
 * 锚点 = loglineAnchors(logline, synopsis) 并集（评审圆桌 2026-12-07 修复：此前单章
 * 校验只解析 logline，「logline 短、摘要规范」的书在 approve 关口整层静默空转——
 * 与 loglineCoverage / loglineUpdateReaction 两条消费路的「logline+synopsis 并集」
 * 口径不一致）。B6：并集只收「解析可信」的一路——不可信 logline 的垃圾锚点不得
 * 污染可信 synopsis 的锚点（否则 synopsis 救回校验后仍被垃圾锚点恒命中，漏洞复现）。
 *
 * 判据刻意保守：
 *   · 锚点数 < 2（logline/synopsis 太短）→ applicable=false，不提示；
 *   · 命中任一锚点即算「这一章还在 logline 轨道上」，不要求全中；
 *   · 完全零命中才报——这是唯一足够强的信号。
 *
 * @returns { applicable, ok, confirmed, missing, message }（ok 在不可适用时也返回
 *   false——消费方虽都有 applicable 前置守卫，形状统一免得下一个消费方漏守卫）
 */
export function loglineOutlineCheck({ logline = '', outline = '', synopsis = '' } = {}) {
    const p = parseLogline(logline);
    // B6 守卫：散文形态解析残缺（主角/目标双空，锚点全来自阻碍段）时判据不可信，跳过——
    // 拿残缺锚点跑「零落点」是必然误报（实测实证）。
    if (!loglineParseReliable(logline, synopsis)) {
        return { applicable: false, ok: false, confirmed: [], missing: [], message: '' };
    }
    const anchors = loglineAnchors(logline, synopsis);
    if (anchors.length < 2) return { applicable: false, ok: false, confirmed: [], missing: [], message: '' };
    const text = String(outline ?? '');
    const confirmed = anchors.filter((w) => text.includes(w));
    const missing = anchors.filter((w) => !text.includes(w));
    const ok = confirmed.length > 0;
    return {
        applicable: true,
        ok,
        confirmed,
        missing,
        message: ok ? '' : `⚠️ 本章细纲与一句话立意零字面落点：logline 的主角「${p.protagonist || '未解析出'}」/ 目标「${p.goal || '未解析出'}」/ 阻碍「${p.obstacle || '未解析出'}」在细纲里一个都没有——若是有意拐线请同步改 logline，若无意拐线请重写细纲对齐立意。`,
    };
}

/**
 * 全书级放大检查：统计各章细纲对 logline 的落点覆盖率。
 * 只给 advisory 报告，不做门禁判定。
 * @param outlines { '3': '细纲文本', ... }
 */
export function loglineCoverage({ logline = '', outlines = {}, synopsis = '' } = {}) {
    // B6 守卫：解析残缺时不跑全书级「零落点」报告，避免整本书被垃圾锚点误判成 drift。
    if (!loglineParseReliable(logline, synopsis)) {
        return { applicable: false, anchors: [], chapters: [], drifted: [], note: 'logline 解析残缺（散文形态未解析出主角/目标），跳过放大校验——建议把 logline 改成「主角：…/目标：…/阻碍：…」结构化写法后再校验' };
    }
    const anchors = loglineAnchors(logline, synopsis);
    if (anchors.length < 2) return { applicable: false, anchors: [], chapters: [], note: 'logline/synopsis 太短（抽不到 2 个锚点），跳过放大校验' };
    const chapters = Object.keys(outlines)
        .map(Number).filter(Number.isInteger).sort((a, b) => a - b)
        .map((n) => {
            const text = String(outlines[String(n)] ?? '');
            const hits = anchors.filter((w) => text.includes(w));
            return { chapter: n, hits: hits.length, total: anchors.length, aligned: hits.length > 0 };
        });
    const drifted = chapters.filter((c) => !c.aligned).map((c) => c.chapter);
    return {
        applicable: true,
        anchors,
        chapters,
        drifted,
        note: drifted.length === 0
            ? ''
            : `${drifted.length}/${chapters.length} 章细纲与 logline 零字面落点（第${drifted.slice(0, 10).join('、')}章${drifted.length > 10 ? '…' : ''}）——建议复核是立意变了还是细纲漂移`,
    };
}

/**
 * P4：logline + synopsis（5 句摘要）合并锚点。
 * synopsis 是 logline 的放大（主角/目标/阻碍/代价/结局 各一句），信息量更大，
 * 锚点更准。只有 logline 时退化为纯 logline 锚点（旧行为，零回归）。
 * @returns {string[]} 去重后的锚点词
 */
export function loglineAnchors(logline = '', synopsis = '') {
    const p = parseLogline(logline);
    // B6：只收可信来源的锚点——logline 解析残缺（reliable=false）时它的滑窗垃圾
    // 一个都不进并集；synopsis 同理（不可信的摘要也不该贡献锚点）。
    const set = new Set(p.reliable ? p.anchors : []);
    const synText = String(synopsis ?? '').trim();
    if (synText !== '') {
        const sp = parseLogline(synText);
        if (sp.reliable) for (const w of sp.anchors) set.add(w);
    }
    return [...set];
}

/**
 * P1：logline 更新后的放大链反应（advisory，不拒稿）。
 * 改了 logline/synopsis 后，检查已有细纲是否仍与新立意对齐——零落点的章列在回执里，
 * 让作者知道「你改了立意，这些章还按旧立意写的」。
 * @returns {{ changed: boolean, drifted: number[], note: string }}
 */
export function loglineUpdateReaction({ logline = '', outlines = {}, synopsis = '' } = {}) {
    // B6 守卫：解析残缺时不跑更新反应，防垃圾锚点把全部旧章误判成 drift。
    if (!loglineParseReliable(logline, synopsis)) {
        return { changed: true, drifted: [], note: '新 logline 解析残缺（散文形态未解析出主角/目标），无法校验下游对齐——建议改成「主角：…/目标：…/阻碍：…」结构化写法' };
    }
    const anchors = loglineAnchors(logline, synopsis);
    if (anchors.length < 2) return { changed: true, drifted: [], note: '新 logline/synopsis 太短（抽不到 2 个锚点），无法校验下游对齐' };
    const chapters = Object.keys(outlines)
        .map(Number).filter(Number.isInteger).sort((a, b) => a - b)
        .map((n) => {
            const text = String(outlines[String(n)] ?? '');
            return { chapter: n, aligned: anchors.some((w) => text.includes(w)) };
        });
    const drifted = chapters.filter((c) => !c.aligned).map((c) => c.chapter);
    const note = drifted.length === 0
        ? ''
        // 中性文案：logline_update 与 synopsis_update 共用本函数，固定写「logline 已改」
        // 会把只改了摘要的回执误归因（P3.2）。「立意已更新」对两条通道都成立。
        : `立意已更新，${drifted.length}/${chapters.length} 章细纲与新立意零字面落点（第${drifted.slice(0, 10).join('、')}章${drifted.length > 10 ? '…' : ''}）——若有意拐线请逐章重写细纲对齐新立意；若只是补充措辞，这些章不必动。`;
    return { changed: true, drifted, note };
}

/** 把 advisory 拼进 approve note（有内容才拼，免得刷屏）。 */
export function renderLoglineNote(check) {
    if (check === null || check === undefined || check.applicable !== true) return '';
    return check.message ?? '';
}
