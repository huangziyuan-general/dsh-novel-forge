// lib/cognition.js — 认知账本（谁知道什么 / 不知道什么 / 读者已知什么）。
//
// 三态认知账本 + 读者已知（readerKnows）信息差维。
// 它治的病在 DSH 同样真实：事实账本记的是「世界是什么样」，记不了「**人物以为**
// 世界是什么样」——身份保密、伏笔未揭、背后议论，这些桥段的崩法从来不是设定错，
// 而是「不该知道的人知道了」。此前 DSH 没有任何一层管这个边界。
//
// 数据：`账本/cognition.json`，**append-only 行日志**（与 facts 同构）：
//   { subject, verb: 'knows'|'doesNotKnow', info, chapter, ts }
// 当前状态永远是视图函数算出来的派生物——「谁在哪一章得知了什么」可重放、可对账，
// knows 后声明自动顶掉同名 info 的 doesNotKnow（认知转变是合法事件，不是冲突）。
//
// 判据（与 facts/relations/arcs 同 timeline 纪律，但 cognition 有特化）：
//   · **时间线**：收敛到 ledger-core.timeline()，但 cognition 的 chapter 字段
//     允许非整数（降级为 0）——畸形认知行不参与时间线排序，但不会像 facts/relations
//     那样被直接丢弃；
//   · **时点快照**：收敛到 ledger-core.snapshot()，按 `${subject}\u0000${info}` 组键；
//   · **读者/普通分离**：特化——resolveCognition 在 snapshot 之后再分两组，
//     读者 info 不受 subjects 过滤。
//
// 口径（代码强制 > 提示词自觉）：
//   · 输入走严格词表「知道 / 不知道」，不做「得知/察觉/意识到」的同义词解析
//     （让模型显式声明而不是用正则从自然语言里猜——猜错就静默记反）；
//   · 「读者|不知道」拒收：悬念是默认态，读者不知道的事不需要记账，记账只记「事件」；
//   · 负向条款（不知道）在简报里**整条呈现、按条数封顶、绝不按字符截断**——
//     截断一条否定句会反转它的语义（同类实现的已知教训）；
//   · 认知倒退（对已知的 info 重申「不知道」）不拦——失忆/假装失忆是合法桥段，
//     但必须显形（regressions），不许静默。判据基线是「**截至本章**的已知集合」：
//     排除未来章（补录早章不许被后来的认知倒灌拦住）、含本章更早调用落的行（重写同章
//     是常态路径），且走**不封顶**的解析结果——展示视图截断不等于事实截断。

import { timeline as coreTimeline, snapshot as coreSnapshot, isArchivedRow } from './ledger-core.js';

/** 输入词表：verb 的两种合法声明。 */
export const COGNITION_VERBS = { knows: '知道', doesNotKnow: '不知道' };

/** 视图里每个人物的条目数封顶（知道/不知道各算一套；负向条款不截断、只按条数限量）。 */
export const COGNITION_VIEW_CAP = 8;

/**
 * 解析认知更新多行文本（纯函数）。
 *
 * 行格式：「谁|知道|信息」 / 「谁|不知道|信息」 / 「读者|知道|信息」。
 * 与 facts_updates 的三段位对齐，模型不需要学第二套分隔符语法。
 *
 * @param text 多行文本；undefined/空串 → []（不提供不校验）
 * @param onDropped 可选回调：被剔除的行（如「读者|不知道」）通过它带出告警文案；
 *        不传则静默剔除。B4（2026-12-21）：剔除不再整章 throw——剔除后账本语义
 *        依旧正确，整批拒收只会让模型白跑一轮完整提交。
 * @returns [{subject, verb, info}]（verb 为机器值 knows/doesNotKnow；被剔行不在内）
 */
export function parseCognitionLines(text, onDropped) {
    if (text === undefined || text === null) return [];
    if (typeof text !== 'string') throw new Error('cognition_updates 必须是多行文本（每行「谁|知道|信息」）');
    const lines = text.split('\n').map((l) => l.trim()).filter((l) => l !== '');
    const rows = [];
    for (const [idx, line] of lines.entries()) {
        const parts = line.split('|').map((s) => s.trim());
        if (parts.length !== 3 || parts.some((s) => s === '')) {
            throw new Error(`cognition_updates 第 ${idx + 1} 行格式错误：「${line}」——每行三段「谁|知道|信息」，两根竖线都不能少`);
        }
        const [subject, verbRaw, info] = parts;
        const verb = verbRaw === COGNITION_VERBS.knows ? 'knows'
            : verbRaw === COGNITION_VERBS.doesNotKnow ? 'doesNotKnow' : null;
        if (verb === null) {
            throw new Error(`cognition_updates 第 ${idx + 1} 行动词不认识：「${verbRaw}」——只接受「知道 / 不知道」，统一词表才对得上账（「得知/察觉/意识到」请改写为「知道」）`);
        }
        // 「读者|不知道」剔除（B4，2026-12-21 由整章 throw 改为剔除+告警）：
        // 悬念是默认态，读者不知道的事不需要记账，只有「读者知道了」才改变信息差格局。
        // 为什么不再 throw：整批拒收的代价是一轮完整提交（正文+facts+evidence）作废重传，
        // 而这一行的错误是「多余」而不是「有害」——剔除后账本语义完全正确。实测
        // （某连载本 ch3）模型按 schema 文档「谁|不知道|信息」的合法写法提交即被整章拒，
        // 一轮白跑。剔除走 onDropped 回调带出告警（writing-tools 塞进回执 warnings），
        // 不传回调则静默剔除——5 个既有调用方零改动即获得正确行为。
        if (subject === '读者' && verb === 'doesNotKnow') {
            const msg = `cognition_updates 第 ${idx + 1} 行「${line}」已剔除：「读者|不知道」不记账——悬念是默认态，只有「读者知道了」才改变信息差格局`;
            if (typeof onDropped === 'function') onDropped(msg);
            continue;
        }
        rows.push({ subject, verb, info });
    }
    return rows;
}

/**
 * 追加认知更新（纯函数）。认知倒退不拦但显形。
 *
 * @param rows    既有行日志（账本/cognition.json）
 * @param updates [{subject, verb, info}]（parseCognitionLines 的产物）
 * @param ctx {chapter, now} 章号与时间戳（纯函数不取钟，调用方传）
 * @returns {{rows, added, regressions}}
 *          rows = 追加后的全量行日志；added = 本次新增行；regressions = 倒退提示（人话）
 */
export function applyCognitionUpdates(rows, updates, { chapter, now }) {
    if (!Array.isArray(rows)) throw new Error('cognition rows 必须是数组');
    if (!Number.isInteger(chapter) || chapter < 1) throw new Error('chapter 必须是正整数');
    const next = [...rows];
    const added = [];
    const regressions = [];
    // 倒退判据的基线 = **截至本章**（含本章更早一次调用落的行）的「已知」集合，
    // 且只排除 chapter > 本章的行。三条理由，都是实测过的：
    //   · 排除未来章：账本允许补录早章，第 30 章才知道的事不该拦住第 12 章的「他还不知道」
    //     （与事实账本 1.3.3「按章号取终态、数组顺序不是时间顺序」同一条纪律）；
    //   · 含本章更早的行：版本化重写与面板存章会再次落认知行（append-only 不清算），
    //     所以同章「先记知道、又记不知道」是真实前情，剔掉它等于把倒退信号整条关掉；
    //   · 本批 updates **不在**基线里（它在循环后才追加），所以「同批先 knows 后 doesNotKnow」
    //     天然不算倒退——不需要靠跳过前情检查来实现（那会给判据留一条旁路：多重申一行
    //     「知道」就能洗掉前情倒退）。
    // 判据走不封顶的 cognitionFlatRows：cognitionView 为上下文预算把每人 knows 截到
    // COGNITION_VIEW_CAP 条，**展示截断不是事实截断**，拿它当判据会让第 9 条之后的倒退永远报不出来。
    const knownBefore = new Set(cognitionFlatRows(rows, { atChapter: chapter })
        .filter((r) => r.verb === 'knows')
        .map((r) => `${r.subject}\u0000${r.info}`));
    const knownAt = (subject, info) => knownBefore.has(`${subject}\u0000${info}`);
    // 本批内同一 (subject, info) 重复声明「不知道」也要点名：要么误录、要么真在反复横跳，
    // 两种都值得作者看一眼。它**叠加**在前情倒退判据之上，不替代它。
    const batchDeclared = new Map(); // "subject\0info" → 'knows' | 'doesNotKnow'
    for (const u of updates) {
        const subject = String(u?.subject ?? '').trim();
        const info = String(u?.info ?? '').trim();
        if (subject === '' || info === '') throw new Error('认知更新的 subject/info 不能为空');
        if (u.verb !== 'knows' && u.verb !== 'doesNotKnow') throw new Error(`认知动词非法：${String(u?.verb)}`);
        const key = `${subject}\u0000${info}`;
        if (u.verb === 'doesNotKnow') {
            if (knownAt(subject, info)) {
                regressions.push(`${subject} 在此之前已经知道「${info}」——本次又声明「不知道」。失忆/装傻是合法桥段，但请确认这不是笔误（账本会如实记下这次倒退）`);
            }
            if (batchDeclared.get(key) === 'doesNotKnow') {
                regressions.push(`${subject} 在本批里已声明过「不知道「${info}」」——同一批重复声明了两次。如果是有意反复横跳，请拆到不同章；如果是笔误，删掉一条。`);
            }
        }
        batchDeclared.set(key, u.verb);
        const row = { subject, verb: u.verb, info, chapter, ts: now };
        next.push(row);
        added.push(row);
    }
    return { rows: next, added, regressions };
}

/**
 * 内部解析（单一真相源）：行日志 → 每个 (subject, info) 的**最终声明**。
 *
 * 收敛到 ledger-core.timeline() + snapshot() —— 与 facts/relations/arcs 同纪律。
 * cognition 特化：chapter 非整数时降级为 0（畸形认知行不参与时间线排序但不丢弃）；
 * subject='读者' 的 info 走独立 Map（不受 subjects 过滤、只认 verb=knows）。
 *
 * append-only 日志的时间序 = 时间线排序后的最后一条胜；atChapter 过滤章号上限。
 */
/** 话题重合判定（纯函数）：两条认知说的是不是同一件事。 */
function sameTopic(a, b) {
    const sa = String(a ?? '');
    const sb = String(b ?? '');
    if (sa === '' || sb === '') return false;
    // 强证据：共同子串 ≥4 字（「无名渡资」这种专有说法）
    for (let len = 4; len <= Math.min(sa.length, sb.length); len += 1) {
        for (let i = 0; i + len <= sa.length; i += 1) {
            if (sb.includes(sa.slice(i, i + len))) return true;
        }
    }
    // 弱证据：共同二字组 ≥3 个
    const A = bigramSet(sa);
    const B = bigramSet(sb);
    let shared = 0;
    for (const g of A) if (B.has(g)) shared += 1;
    return shared >= 3;
}

/** 去掉标点后的二字组集合（纯函数）。 */
function bigramSet(s) {
    const t = String(s ?? '').replace(/[，。！？；：、\s「」『』“”‘’,.!?;:'"]/g, '');
    const out = new Set();
    for (let i = 0; i + 1 < t.length; i += 1) out.add(t.slice(i, i + 2));
    return out;
}

/**
 * 被「同话题、更晚的行」覆盖掉的行键（纯函数）。
 * @param {Array<{r:object,i:number}>} tl 时间线（按章序 + 写入序）
 * @returns {Set<string>} subject\u0000info 形式的键
 */
function supersededKeys(tl) {
    const out = new Set();
    const bySubject = new Map();
    for (const row of tl ?? []) {
        const subject = String(row?.r?.subject ?? '').trim();
        if (subject === '' || subject === '读者') continue;
        if (!bySubject.has(subject)) bySubject.set(subject, []);
        bySubject.get(subject).push(row);
    }
    for (const [subject, rows] of bySubject) {
        for (let i = 0; i < rows.length; i += 1) {
            const a = rows[i].r;
            // 只让**负向行**被覆盖：正向行永不因负向行而消失——
            // ① 认知倒退（失忆/假装失忆）是合法桥段，覆盖掉正向行等于把倒退藏起来；
            // ② 「知道账上多了一笔」与「不知道是谁添的」是**两件事**，
            //    共享一个实体名不等于同一命题（真机实测：宽口径会误删前者）。
            if (String(a.verb) !== 'doesNotKnow') continue;
            const aCh = Number.isInteger(a.chapter) ? a.chapter : 0;
            for (let j = i + 1; j < rows.length; j += 1) {
                const b = rows[j].r;
                if (String(b.verb) !== 'knows') continue;
                if (!sameTopic(a.info, b.info)) continue;
                const bCh = Number.isInteger(b.chapter) ? b.chapter : 0;
                if (bCh > aCh) {   // 严格更晚的章才算「后来者」
                    out.add(subject + '\u0000' + String(a.info ?? '').trim());
                    break;
                }
            }
        }
    }
    return out;
}
function resolveCognition(rows, { subjects = null, atChapter = null } = {}) {
    const at = Number.isInteger(atChapter) ? atChapter : null;
    const want = subjects === null ? null : new Set(subjects);

    // 时间线：过滤 null/object 类型 + 空 subject/info + 旧线（archived）行；
    // chapter 非整数降级为 0；atChapter 过滤
    const tl = coreTimeline(rows ?? [], {
        isValidRow: (r) => {
            if (r === null || typeof r !== 'object') return false;
            if (isArchivedRow(r)) return false;   // 回退旧线的认知行不进当前信息差
            const subject = String(r.subject ?? '').trim();
            const info = String(r.info ?? '').trim();
            return subject !== '' && info !== '';
        },
        chapterNorm: (ch) => (Number.isInteger(ch) ? ch : 0),
        upTo: at,
    });

    // snapshot：按 `${subject}\u0000${info}` 组键，每个键取时间线上最后一条
    const all = coreSnapshot(tl, (r) => `${String(r.subject ?? '').trim()}\u0000${String(r.info ?? '').trim()}`);

    // ── 认知结算（0.21.x 新增）：同话题、**后来的行赢** ───────────────────
    // 旧口径只按 subject+info 取快照：info 文字一变就**不互相覆盖**，于是
    // 「某角色不知道 X（第1章）」与「某角色知道 X（第2章）」会同时留在视图里 →
    // 简报把**互相矛盾的知识状态**注入给模型（真机实测：第 3 章动笔前，
    // 「某角色不知道…」与「某角色知道…」并列出现在认知段里）。
    // 口径：只有**话题重合**才算同一件事（共同子串 ≥4 字，或共同二字组 ≥3 个）；
    // 后来的行覆盖先前的行（认知转变是合法事件，见文件头口径）。
    const superseded = supersededKeys(tl);

    // 分两组：subject='读者' 独立存 info，普通 subject 存 full
    const resolved = new Map(); // "subject\0info" → {subject, verb, info, chapter}
    const readerResolved = new Map(); // info → {subject:'读者', verb:'knows', info, chapter}
    for (const [key, { r }] of all) {
        const subject = String(r.subject ?? '').trim();
        const info = String(r.info ?? '').trim();
        const chapter = Number.isInteger(r.chapter) ? r.chapter : 0;
        if (subject === '读者') {
            if (r.verb === 'knows') readerResolved.set(info, { subject, verb: 'knows', info, chapter });
            continue;
        }
        if (want !== null && !want.has(subject)) continue;
        // 被同话题、更晚的行覆盖掉的旧行不进视图（否则简报注入矛盾的知识状态）。
        if (superseded.has(key)) continue;
        resolved.set(key, { subject, verb: r.verb, info, chapter });
    }
    return { resolved, readerResolved };
}

/**
 * 当前认知视图（纯函数）：行日志 → { characters:[{name,knows,doesNotKnow}], readerKnows }。
 * 同一 (subject, info) 的多行由 resolveCognition 裁决（后声明胜）。
 */
export function cognitionView(rows, options = {}) {
    const { resolved, readerResolved } = resolveCognition(rows, options);
    const byChar = new Map();
    for (const r of resolved.values()) {
        if (!byChar.has(r.subject)) byChar.set(r.subject, { knows: [], doesNotKnow: [] });
        byChar.get(r.subject)[r.verb === 'knows' ? 'knows' : 'doesNotKnow'].push(r.info);
    }
    const characters = [...byChar.entries()].map(([name, slot]) => ({
        name,
        knows: slot.knows.slice(0, COGNITION_VIEW_CAP),
        doesNotKnow: slot.doesNotKnow.slice(0, COGNITION_VIEW_CAP),
    }));
    return { characters, readerKnows: [...readerResolved.values()].map((r) => r.info).slice(0, COGNITION_VIEW_CAP) };
}

/**
 * 认知视图的扁平行形状（纯函数）：与 novel_ledger cognition 动作的 schema 对齐
 * （每行带 chapter，供对账「这个认知是哪一章变的」）。与 cognitionView 同源同判。
 */
export function cognitionFlatRows(rows, options = {}) {
    const { resolved, readerResolved } = resolveCognition(rows, options);
    return [...resolved.values(), ...readerResolved.values()];
}

/**
 * 简报「人物认知边界」段的正文（纯函数）。空视图返回 null（不占预算）。
 *
 * 负向条款排前面（泄底缺陷都出在「不知道」上）；条目按 COGNITION_VIEW_CAP 封顶、
 * 整条呈现——按字符截断一条否定句会反转它的语义。
 */
export function cognitionSection(view) {
    const v = view ?? { characters: [], readerKnows: [] };
    const lines = [];
    for (const c of v.characters ?? []) {
        if (c.doesNotKnow.length > 0) lines.push(`${c.name} 不知道：${c.doesNotKnow.join('；')}`);
        if (c.knows.length > 0) lines.push(`${c.name} 知道：${c.knows.join('；')}`);
    }
    if ((v.readerKnows ?? []).length > 0) lines.push(`读者已知：${v.readerKnows.join('；')}`);
    if (lines.length === 0) return null;
    lines.push('边界纪律：人物只能用自己知道的信息说话行事——「不知道」的事要么自然错过、要么明确写出他的困惑，绝不能未卜先知；「读者已知、人物不知道」的信息差是用来造张力的，不是用来泄底的。');
    return lines.join('\n');
}

/**
 * 信息差警戒（纯函数）：本章出场人物里带着「不知道」清单的，逐人点名。
 * 走 warnings 不走包区块——警戒是元信息，不该吃上下文预算。
 */
export function cognitionWarnings(view, castNames) {
    const v = view ?? { characters: [] };
    const cast = new Set(castNames ?? []);
    const hits = (v.characters ?? []).filter((c) => cast.has(c.name) && c.doesNotKnow.length > 0);
    if (hits.length === 0) return [];
    return [`信息差警戒：${hits.map((c) => `${c.name} 不知道〔${c.doesNotKnow.join('、')}〕`).join('；')}`
        + '——笔下人物只能用自己知道的信息说话行事，别让「不知道」变成说漏嘴。'];
}
