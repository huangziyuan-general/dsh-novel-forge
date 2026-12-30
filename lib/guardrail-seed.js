// lib/guardrail-seed.js — 护栏自动派生（纯函数，零 IO、零模型调用）。
//
// 存在理由（数据驱动：全程埋点统计的规律）：规划式护栏（阶梯台账 /
// 承诺书可核验条款 / 弧线基线）默认全是关的——多数书没装、150 章的长书里有
// 全零护栏的，而漂移恰好是长度的函数（50 章起系统性换味，150 章稳定 2.5 倍+）。
// 根因不是作者懒：阶梯要人从零手排、条款要人从零手写，产品从没告诉过作者「你需要装这个」。
//
// 本模块把「装护栏」从**创作行为**降成**派生行为**：
//   · 进度阶梯 ← 大纲卷节点（parseMilestones 单一实现，不抄第二份）+ 世界书条目里的
//     「第 N 章」兑现标记（设定条目自己写了哪章该兑现，直接落成规划级）；
//   · 可核验条款 ← 世界书 always:true 条目的 keywords（常驻设定词——「系统/机制在场」
//     型条款，报信号不判死刑的档位由消费面（content-gate ⑩ / 批次漂移）决定，这里只管派生词）；
//   · 弧线基线 ← 人物卡里第一处「境界/修为/实力/等级/段位/地位/家世/官职/资产」行
//     （开书基准读数，让弧线账本有参照物：没有基线的「成长线」永远量不出「该走没走」）。
//
// 纪律（同 arcs/ladders 台账先例）：
//   · 派生结果是**可删改的默认值**，不是权威——作者删了就是删了（merge 侧只补不覆盖）；
//   · **词表/线名全部来自本书自己的大纲与世界书，绝不套通用题材词表**（写商战的书本来
//     就该多商战词，派生自本书的护栏才不会冤枉它）；
//   · 源缺失（没大纲/没世界书/没人物卡）→ 对应部分给 0 行 + notes 说明，不炸、不猜。

import { parseMilestones } from './milestone.js';
import { volumeRange } from './gate.js';
import { NON_NUMERIC_LINE } from './goldfinger.js';

const clip = (s, n = 40) => {
    const t = String(s ?? '').trim().replace(/\s+/g, ' ');
    return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/**
 * 大纲 → 阶梯线「主线」：卷节点（from–to 有限区间）逐节点落成「第 to 章前应到」级。
 * @param {string} outline 全书大纲 Markdown
 * @returns {{ lines: Array<{name:string, rungs: Array<{chapter:number, label:string, check:string}>}>, notes: string[] }}
 */
export function seedLadderFromOutline(outline) {
    const notes = [];
    const lines = [];
    const nodes = parseMilestones(outline ?? '')
        .filter((n) => Number.isInteger(n.to) && n.to !== Number.POSITIVE_INFINITY && n.to >= 1)
        .sort((a, b) => a.to - b.to);
    if (nodes.length === 0) {
        notes.push('大纲没有可解析的章号区间节点（「## 卷一（第 1-30 章）」或「- 第 31-50 章：…」写法）——阶梯未派生');
        return { lines, notes };
    }
    // 同章号多节点合并成一级：卷头（「卷一 · 某镇」）与回落到卷区间的条目常撞同一章号，
    // 全拼起来是一句巨长摘要——具体章节节点优先，卷头主题词只在没有具体节点时兜底。
    // 卷头里带「（第 1–3 章）」这类区间括注（volumeRange 解析残留）无论中间有没有空格都整段剥掉。
    // 上限 8 级（超过的节点留给 align/里程碑台账，阶梯只背「该走没走」的重线，不背全量欠账清单）。
    const stripRange = (text) => clip(
        String(text ?? '')
            .replace(/[（(]?\s*第?\s*\d+\s*[\-–—~至到]\s*第?\s*\d+\s*第?\s*章?\s*[）)]?/g, ' ')
            .trim(),
        24,
    ).trim();
    // 剥掉区间后只剩一个光秃秃词组（≤8 字且无标点）＝卷头主题词，不当具体节点占位
    const isHeaderLabel = (s) => s !== '' && s.length <= 8 && !/[：:，,。；;「」『』【】]/.test(s);
    const byCh = new Map();
    for (const n of nodes) {
        const key = n.to;
        const bucket = byCh.get(key) ?? { specific: [], headers: [] };
        const label = stripRange(n.text) || `第${n.to}章节点`;
        const bucketKey = isHeaderLabel(label) ? 'headers' : 'specific';
        if (!bucket[bucketKey].includes(label)) bucket[bucketKey].push(label);
        byCh.set(key, bucket);
        if (byCh.size >= 8) break;
    }
    // 同章只取最短的 2 条拼级名；拼起来超 48 字就少取一条，不做句中硬切（避免「…发现」半句截尾）。
    const joinLabels = (list) => {
        const picked = [];
        for (const x of [...list].sort((a, b) => a.length - b.length)) {
            if (picked.length >= 2) break;
            if (picked.length > 0 && `${picked.join('；')}；${x}`.length > 48) break;
            picked.push(x);
        }
        const joined = picked.join('；');
        return joined.length > 48 ? `${joined.slice(0, 47)}…` : joined;
    };
    lines.push({
        name: '主线',
        rungs: [...byCh.entries()].map(([ch, bucket]) => ({
            chapter: ch,
            label: joinLabels(bucket.specific.length > 0 ? bucket.specific : bucket.headers),
            check: '核对节点情节点是否兑现（novel_outline align 里程碑台账同源）',
        })),
    });
    return { lines, notes };
}

/**
 * 世界书 → 阶梯线「设定兑现·<id>」：条目 content 里自报的「第 N 章」兑现标记（如
 * 「（第4章）首日结算链」「卷一收网段揭晓」里的章号）——设定条目自己写了哪章该兑现，
 * 直接落成规划级。没标章号的条目不猜（猜出来的级 = 误报源）。
 * @param {object[]} worldbook 世界书条目（{id, content, ...} 数组）
 * @returns {{ lines: Array, notes: string[] }}
 */
export function seedLadderFromWorldbook(worldbook) {
    const lines = [];
    const notes = [];
    for (const e of (Array.isArray(worldbook) ? worldbook : [])) {
        if (e === null || typeof e !== 'object' || typeof e.id !== 'string' || e.id === '') continue;
        const chs = [...new Set([...String(e.content ?? '').matchAll(/第\s*(\d{1,4})\s*章/g)].map((m) => Number(m[1])))].filter((c) => c >= 1);
        if (chs.length === 0) continue;
        lines.push({
            name: `设定·${e.id}`,
            rungs: chs.slice(0, 4).map((c) => ({ chapter: c, label: '设定兑现点', check: '世界书该条目所述设定在本章兑现' })),
        });
        if (chs.length > 4) notes.push(`世界书「${e.id}」标了 ${chs.length} 个章号兑现点，只取最早 4 个（ladder_add 可补）`);
    }
    return { lines, notes };
}

/**
 * 世界书 → 可核验条款行（承诺书「## 可核验条款」段的一行式，parsePromiseTerms 单一口径）：
 * always:true 且带 keywords 的条目 = 常驻设定词——每章该被读到（minHits 缺省 1，报信号不判死刑档）。
 * 词表 100% 来自本书世界书（不套通用表）；keywords 为空的条目不派生（无从计数）。
 * @returns {{ lines: string[], notes: string[] }}
 */
export function seedPromiseTermLines(worldbook) {
    const lines = [];
    const notes = [];
    for (const e of (Array.isArray(worldbook) ? worldbook : [])) {
        if (e === null || typeof e !== 'object' || e.always !== true) continue;
        const kws = (Array.isArray(e.keywords) ? e.keywords : []).map((k) => String(k).trim()).filter((k) => k !== '');
        if (kws.length === 0) continue;
        lines.push(`常驻设定·${e.id}|${kws.join(',')}|1`);
        if (lines.length === 6) { notes.push('常驻设定条款取前 6 条封顶（超出的在承诺书里手动补）'); break; }
    }
    return { lines, notes };
}

/** 人物卡 → 弧线基线行：卡内第一处「实力/境界」相关行当开书基准读数（没提到 → 不给基线，不猜）。
 *  基线章固定 1（开书时点）：arcs 停滞判据「count≥2 才报」，单行基线永不误报；
 *  后续模型 arc_add 推进同一维度时 count 自增，停滞监测自然接管。
 *  @returns {{ rows: object[], notes: string[] }} */
// 人物卡实力行只认**实力/境界域**的词——「等级/级别/段位」太泛（人物卡里的
// 「保密等级为零」这类行会误命中，真书语料实证 2026-12 沈彪卡），裁掉。
const REALM_LINE = /境界|修为|实力|练气|筑基|金丹|元婴|化神|家世|官职|资产|身价|战力/;

export function seedArcBaselines(cast, cards, _chapter, ts) {
    const rows = [];
    const notes = [];
    const list = Array.isArray(cast) ? cast : [];
    for (const name of list) {
        const md = cards && typeof cards === 'object' ? cards[name] : null;
        if (typeof md !== 'string' || md.trim() === '') {
            notes.push(`人物「${name}」无人物卡，未生成弧线基线`);
            continue;
        }
        const line = String(md).split('\n').map((l) => l.trim()).find((l) => l !== '' && !l.startsWith('#') && REALM_LINE.test(l));
        if (line === undefined) {
            notes.push(`人物「${name}」卡里没写境界/实力基准，未生成弧线基线`);
            continue;
        }
        rows.push({
            character: name,
            dimension: '开书基线',
            value: clip(line, 48),
            chapter: 1,
            trend: 'flat',
            note: '自动生成·人物卡基准（可删改）',
            ts,
        });
    }
    return { rows, notes };
}

/**
 * 大纲 → **非数值主弧**阶梯线（#2 金手指红灯的直接补救面）：
 * 某连载本「数值阶梯装得最全、塌得也最深」——因为数值线是燃料不是刹车。非数值线（关系/立场/
 * 认知的「从X到Y」推进）才是能撑 150 章的钟。本派生器把大纲里**自报的**非数值弧线抽成
 * 阶梯线（复用 goldfinger.js 的 NON_NUMERIC_LINE 单一真相，两处不漂移）：
 *   · 行内含「从…到…」且命中非数值词 → 抽成一条「<弧线名>线」，级章号取该行所属卷区间的
 *     卷末；末卷（开区间/无穷）用大纲里能抽到的最大有限卷末兜底；
 *   · 抽不出任何非数值线 → 0 行 + notes（诊断面据此给「补一条非数值主弧」的处方，不硬造）。
 * 纪律（同全书）：只派生**大纲明确写了的**非数值推进，不猜不造；线名取「从X到Y」的语义，
 * 作者删改即权威（merge 侧只补不覆盖）。
 * @param {string} outline 全书大纲 Markdown
 * @returns {{ lines: Array, notes: string[] }}
 */
export function seedNonNumericLadder(outline) {
    const notes = [];
    const lines = [];
    const linesArr = String(outline ?? '').split('\n');

    // 卷末章号：**复用 gate.js 的 volumeRange 单一真相**（与 outlineDivergence / parseMilestones
    // 同一份卷区间解析——卷头带「（第A-B章）」的开闭写法它全认，这里不抄第二份正则）。
    // 非卷头的普通 # 标题清卷（同 parseMilestones 纪律——不清会把纪律段条目挂到上一条卷区间上，
    // 凭空多出一批假节点）。开卷（「第A章起」，to=Infinity）的卷末用全书最大有限卷末兜底。
    let maxFiniteEnd = 0;
    const volEndByLine = new Map();
    let curEnd = null;
    for (let i = 0; i < linesArr.length; i += 1) {
        const line = linesArr[i].trim();
        if (/^#{1,6}/.test(line)) {
            const isVolume = /^#{2,6}\s*卷/.test(line);
            if (isVolume) {
                const r = volumeRange(line);
                curEnd = r === null ? null : (r.to === Number.POSITIVE_INFINITY ? null : r.to);
                if (curEnd !== null) maxFiniteEnd = Math.max(maxFiniteEnd, curEnd);
            } else {
                curEnd = null;
            }
        }
        volEndByLine.set(i, curEnd);
    }

    // 第二遍：抽「从X到Y」的非数值弧线，章号取该行所属卷末（开卷/末卷兜底 maxFiniteEnd）。
    // 必须真的命中 从…到… 结构才派生（真实书稿实证）：NON_NUMERIC_LINE 的关键词
    // （身份/打脸/立威…）会把卷内**设定 bullet**（「某角色＝某机构编外顾问…身份错位
    // 反复立威」）也命中，走 slice(0,40) 兜底就派生出带 `-`/`＝` 前缀的截断垃圾线。
    // 弧线是「从X到Y」这种**方向性结构**，没有它的行不是弧线，跳过。
    const seen = new Set();
    for (let i = 0; i < linesArr.length; i += 1) {
        const line = linesArr[i].trim();
        if (line === '' || line.startsWith('#')) continue;
        if (!NON_NUMERIC_LINE.test(line)) continue;
        const m = line.match(/从(.{1,12}?)到(.{1,12}?)(?:[。．.，,；;）)]|$)/);
        if (m === null) continue; // 有关键词但没有 从X到Y 结构 = 设定 bullet，不是弧线
        const core = `从${m[1].trim()}到${m[2].trim()}`;
        let rung = volEndByLine.get(i);
        if (rung === null) rung = maxFiniteEnd > 0 ? maxFiniteEnd : null;
        if (rung === null || !Number.isInteger(rung) || rung < 1) continue; // 不猜章号
        const name = `${core.replace(/\s+/g, '')}线`;
        if (seen.has(name)) continue;
        seen.add(name);
        lines.push({
            name,
            rungs: [{
                chapter: rung,
                label: core,
                check: '核对非数值主弧（关系/立场/认知）是否推进到该卷末——不靠数字变大，靠「从X到Y」的关系是否真倒转',
            }],
        });
        if (lines.length >= 4) break; // 封顶 4 条非数值线（多了变清单，同主线 8 级的纪律）
    }
    if (lines.length === 0) {
        notes.push('大纲里没有可解析的「从X到Y」非数值主线（关系/立场/认知弧线）——金手指诊断若亮红灯，请手动补一条（ladder_add 或改大纲）');
    }
    return { lines, notes };
}

// ── 合并侧（只补不覆盖：作者删过/改过的护栏永不被自动派生顶掉）─────────────────

/** 阶梯：只添加 existing 里没有的线名（同名线＝作者已管理，原样保留）。
 *  @returns {{ lines, added:string[], kept:string[] }} */
export function mergeSeedLadders(existing, seedLines) {
    const cur = Array.isArray(existing) ? existing : [];
    const have = new Set(cur.map((l) => l?.name));
    const fresh = (Array.isArray(seedLines) ? seedLines : []).filter((l) => l && !have.has(l.name));
    return { lines: [...cur, ...fresh], added: fresh.map((l) => l.name), kept: [...have] };
}

/** 弧线基线：只添加 existing 里没有的 (character, dimension) 组合。
 *  @returns {{ rows, added:string[] }} */
export function mergeSeedArcRows(existing, seedRows) {
    const cur = (Array.isArray(existing) ? existing : []).filter((r) => r && typeof r === 'object' && r.character && r.dimension);
    const have = new Set(cur.map((r) => `${r.character}\u0000${r.dimension}`));
    const fresh = (Array.isArray(seedRows) ? seedRows : []).filter((r) => {
        if (!r || typeof r !== 'object' || !r.character || !r.dimension) return false;
        return !have.has(`${r.character}\u0000${r.dimension}`);
    });
    return { rows: [...cur, ...fresh], added: fresh.map((r) => `${r.character}·${r.dimension}`) };
}

/** 承诺书：把派生条款行补进「## 可核验条款」段（段不存在则追加段；段存在则只补段里没有的行名）。
 *  行名 = 首个 | 前的格子。
 *  @returns {{ md, added:string[], sectionExisted:boolean }} */
export function mergeSeedTermLines(existingMd, termLines) {
    const md = String(existingMd ?? '');
    const fresh = (Array.isArray(termLines) ? termLines : []).filter((l) => typeof l === 'string' && l.trim() !== '');
    if (fresh.length === 0) return { md, added: [], sectionExisted: true };
    const headingRe = /^#{1,6}\s*.*(可核验条款|机判条款)/m;
    const m = headingRe.exec(md);
    const wantNames = fresh.map((l) => l.split('|')[0].trim()).filter((n) => n !== '');
    if (m !== null) {
        // 段落存在：段落体 = 该标题行到下一个 # 标题/文末之间；只补缺失行名（按「行首名」粗判，
        // 作者改过行名的不重补——同名才算已在）。
        const headIdx = md.slice(0, m.index).length + m[0].length;
        const tail = md.slice(headIdx);
        const nextHead = tail.search(/^#{1,6}\s/m);
        const sectionBody = nextHead === -1 ? tail : tail.slice(0, nextHead);
        const present = new Set(sectionBody.split('\n').map((l) => l.trim().split('|')[0]?.trim()).filter((n) => n !== ''));
        const missing = fresh.filter((l) => !present.has(l.split('|')[0].trim()));
        if (missing.length === 0) return { md, added: [], sectionExisted: true };
        const block = `${sectionBody.replace(/\n*$/, '')}\n${missing.join('\n')}\n`;
        const out = md.slice(0, headIdx) + block + (nextHead === -1 ? '' : md.slice(headIdx + nextHead));
        return { md: out, added: missing.map((l) => l.split('|')[0].trim()), sectionExisted: true };
    }
    // 段落不存在：追段（带「自动生成」标记，作者一眼看得出可删改）
    const block = `\n## 可核验条款（自动生成，可删改）\n${fresh.join('\n')}\n`;
    return { md: (md.replace(/\n*$/, '') + block), added: wantNames, sectionExisted: false };
}
