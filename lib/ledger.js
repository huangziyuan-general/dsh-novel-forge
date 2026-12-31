// lib/ledger.js — 事实账本与伏笔台账（纯函数）。
// 一致性硬约束的数据侧：账本冲突在这里判定，写章工具据此拒绝保存。

import { timeline as coreTimeline, latestRows as coreLatestRows, isArchivedRow } from './ledger-core.js';
import { nextSuffixedId } from './versioning.js';

/**
 * 事实的三态（confirmed / unknown / pending——unknown 表示设定未定，正文不去补它）。
 *
 *   confirmed —— 已确认的事实。正文可以直接依据它写。
 *   unknown   —— **明确未知**（且带原因）。正文**不得**替它补齐一个值：
 *                设定里没写的，模型自己编一个填进正文，那个编的值就成了「事实」
 *                （本项目要治的「设定凭空长出来」）。
 *   pending   —— 待复核（有一个候选值，但还没确认）。可以写进正文，但要让读者
 *                看出这是未定论——多半用于「传闻/将信将疑」的状态。
 *
 * 缺省是 confirmed：旧账本记录没有 status 字段，一律按已确认读（向后兼容，
 * 不改旧书语义）。
 */
export const FACT_STATUS = ['confirmed', 'unknown', 'pending'];

/** 归一化事实状态：非法值一律当 confirmed（宁可信旧值，也不让脏数据卡住写作）。 */
export function normalizeFactStatus(status) {
    if (status === undefined || status === null || status === '') return 'confirmed';
    const s = String(status).trim().toLowerCase();
    return FACT_STATUS.includes(s) ? s : 'confirmed';
}

/** 读一条事实的状态（旧记录无 status → confirmed）。 */
export function factStatusOf(fact) {
    return normalizeFactStatus(fact?.status);
}


/** 冲突文案里的值截断：完整值可能上千字符（avg 524 / max 1042），
 * 直接拼进 reason 会让审计行与报错信息不可读。结构化字段 current/attempted 保留全值。 */
function clipValue(v, max = 40) {
    const s = String(v ?? '');
    return s.length <= max ? s : `${s.slice(0, max)}…`;
}

/**
 * facts_updates 解析（多行「实体|键|值[|备注][|状态]」）。
 *
 * 从 `lib/tools/common.js` 挪到这里（2026-12）：REST 面（面板存章 / 提案应用）现在也要
 * 接受同形入参，而 server-routes 不该依赖工具层——解析只有这一份实现，工具层 re-export。
 */
export function parseFactLines(s) {
    if (typeof s !== 'string' || s.trim() === '') return [];
    const isStatus = (x) => x === 'confirmed' || x === 'unknown' || x === 'pending';
    return s.split('\n').map((l) => l.trim()).filter((l) => l !== '').map((l) => {
        const parts = l.split('|').map((x) => x.trim());
        if (parts.length < 3) throw new Error(`facts_updates 行格式错误（需要 实体|键|值[|备注][|状态]）：${l}`);
        if (!parts[0]) throw new Error(`facts_updates 实体名不能为空：${l}`);
        if (!parts[1]) throw new Error(`facts_updates 键名不能为空：${l}`);
        const rest = parts.slice(3);
        let status = 'confirmed';
        let note = '';
        if (rest.length > 0 && isStatus(rest[0])) {
            status = rest[0];
            note = rest.slice(1).join('|');
        } else if (rest.length > 1 && isStatus(rest[rest.length - 1])) {
            // 状态在第 5 段：备注是它**前面**那些段（状态词不能漏进备注里——
            // 备注会进账本事实行，也会进简报摘要，带着一个 pending 很难看）。
            status = rest[rest.length - 1];
            note = rest.slice(0, -1).join('|');
        } else {
            note = rest.join('|');
        }
        return { entity: parts[0], key: parts[1], value: parts[2], note, status };
    });
}

/**
 * facts_evidence 解析：多行「实体|键|正文原句」。
 * 证据原句里可能出现竖线（引语/分行），所以第 3 段之后**全部**归证据，不按段再切。
 * 纯格式解析，不做任何正文比对（那是 validateFactEvidence 的事）。
 */
export function parseFactEvidence(s, options = {}) {
    if (s === undefined || s === null) return [];
    if (typeof s !== 'string') throw new Error('facts_evidence 必须是多行文本「实体|键|正文原句」');
    if (s.trim() === '') return [];
    const updates = Array.isArray(options?.updates) ? options.updates : null;
    // 两段行（实体|原句）是最常见的错法：模型把中间的「键」省了。报错里带上行号，
    // 并按同批 facts_updates 标出该实体可用的键——错误本身告诉模型怎么改对。
    const hintFor = (parts) => {
        if (!updates || parts.length !== 2 || !parts[0]) return '';
        const keys = [...new Set(updates.filter((u) => u.entity === parts[0]).map((u) => u.key))];
        if (keys.length > 0) return `——「${parts[0]}」在本批 facts_updates 里的键是：${keys.join('、')}；每行要写「实体|键|正文原句」，键不能省`;
        if (updates.length > 0) return `——「${parts[0]}」不在本批 facts_updates 里；每行的实体|键 必须对应 facts_updates 中的一条，原句照抄正文`;
        return '——本批没有提供 facts_updates；每行的实体|键 必须对应 facts_updates 中的一条';
    };
    return s.split('\n').map((l) => l.trim()).filter((l) => l !== '').map((l, idx) => {
        const parts = l.split('|').map((x) => x.trim());
        if (parts.length < 3) throw new Error(`facts_evidence 第 ${idx + 1} 行格式错误（需要 实体|键|正文原句）：${l}${hintFor(parts)}`);
        if (!parts[0]) throw new Error(`facts_evidence 第 ${idx + 1} 行实体名不能为空：${l}`);
        if (!parts[1]) throw new Error(`facts_evidence 第 ${idx + 1} 行键名不能为空：${l}`);
        const evidence = parts.slice(2).join('|');
        if (evidence === '') throw new Error(`facts_evidence 第 ${idx + 1} 行证据原句不能为空：${l}`);
        return { entity: parts[0], key: parts[1], evidence };
    });
}

/** 追加事实更新；返回 {facts, added, conflicts}。
 * 冲突规则：同 entity+key 的最新记录与本次值不同、且 latest.chapter === chapter
 * —— 同章内改值视为可疑（重写未换版本），拒绝；补录更早章节或跨章改值是正常
 * 的剧情推进/回填，放行并留历史（0.13.6 修正：原先 >= 把补录也拒了，与报错文案自相矛盾）。
 * @param updates [{entity, key, value, note?, status?, evidence?}]
 * @param now ISO 时间戳——**必填**：纯函数不取钟（AGENTS.md 不变量 2），由调用方传入。
 */
export function applyFactUpdates(facts, updates, { chapter, now } = {}) {
    if (!Number.isInteger(chapter) || chapter < 1) throw new Error('chapter 必须是正整数');
    if (typeof now !== 'string' || now === '') throw new Error('now 必填（ISO 时间戳）——纯函数不取钟，由调用方传入');
    const next = [...facts];
    const added = [];
    const conflicts = [];
    for (const u of updates) {
        if (u === null || typeof u !== 'object') throw new Error('fact 更新必须是对象');
        const { entity, key, value } = u;
        const status = normalizeFactStatus(u.status);
        if (typeof entity !== 'string' || entity.trim() === '') throw new Error('fact.entity 不能为空');
        if (typeof key !== 'string' || key.trim() === '') throw new Error('fact.key 不能为空');
        if (value === undefined || value === null || String(value).trim() === '') {
            throw new Error(`fact.value 不能为空（${entity}.${key}）`);
        }
        const note = u.note ?? '';
        if (status === 'unknown' && String(note).trim() === '') {
            throw new Error(`status=unknown 必须写明未知原因（${entity}.${key}）：`
                + '写成「实体|键|未知|为什么现在还不知道」。未知必须有边界，否则它会变成「懒得查设定」的挡箭牌。');
        }
        // 正文证据（可选）：有就随行落账，没有不造键——老账本行的形状不变。
        const evidence = typeof u.evidence === 'string' && u.evidence.trim() !== '' ? u.evidence.trim() : undefined;
        // 旧线（archived）行不参与当前值竞逐：回退后重写同章、新线记新值，都对旧线行透明。
        // （打标唯一写入方在 lib/rollback-tx.js 的 markRowsArchivedAbove。）
        const history = next.filter((f) => f.entity === entity && f.key === key && !isArchivedRow(f));
        // 按**章序**取行，不能按数组序：补录早章的行 append 在数组尾，拿它当
        // 「最新行」会让同章改值闸失效——先落第10章「筑基」、补录第3章「练气」
        // （尾行变第3章），再改第10章为「金丹」时 latest.chapter=3≠10，冲突
        // 不成立、静默覆盖。同章判定只看同章行；幂等判定只看本章及以前的
        // 最新行（补录早章同值于未来行不是幂等，那是时间线起点，要落账）。
        const valueText = String(value);
        const sameChapterRows = history.filter((f) => f.chapter === chapter);
        const sameChapter = sameChapterRows[sameChapterRows.length - 1];
        const latestAtOrBefore = history
            .filter((f) => Number.isInteger(f.chapter) && f.chapter <= chapter)
            .reduce((best, f) => (best === undefined || f.chapter >= best.chapter ? f : best), undefined);
        if (sameChapter !== undefined && sameChapter.value !== valueText) {
            conflicts.push({
                entity,
                key,
                current: sameChapter.value,
                attempted: value,
                reason: `「${entity}.${key}」当前为「${clipValue(sameChapter.value)}」（第${sameChapter.chapter}章起），同一章内改为「${clipValue(value)}」被拒绝；同一键在同一章只落一行终态——过程变化写进备注（如「先承墨骨拓具、章末并入王贵油纸包」），或只报本章还没落过账的键。重写同章同样受此限（账本按章记终态，与版本无关）：已落账的键从 facts_updates 省略；正文表述确实变了，用 novel_ledger update 落到实际变化的章号并备注`,
            });
            continue;
        }
        if (sameChapter !== undefined && sameChapter.value === valueText) {
            // 同章同值：幂等跳过。但**状态变了**就不是幂等——状态也是终态的一部分。
            if (factStatusOf(sameChapter) === status) continue;
            conflicts.push({
                entity,
                key,
                current: sameChapter.value,
                attempted: value,
                reason: `「${entity}.${key}」在本章已落账（值「${clipValue(value)}」，状态「${factStatusOf(sameChapter)}」），`
                    + `现在要改成状态「${status}」——同一键在同一章只落一行终态，状态不能靠第二次 update 悄悄改。`
                    + '若确实要改状态，请落到实际变化的章号，或用 novel_ledger update 覆盖成新值再标状态。',
            });
            continue;
        }
        if (latestAtOrBefore !== undefined && latestAtOrBefore.value === valueText
            && factStatusOf(latestAtOrBefore) === status) {
            continue; // 本章及以前已是这个终态，无变化，幂等跳过
        }
        const fact = { entity, key, value: String(value), status, chapter, note, ts: now, ...(evidence !== undefined ? { evidence } : {}) };
        next.push(fact);
        added.push(fact);
    }
    return { facts: next, added, conflicts };
}

// ── 事实证据 grounding（账本变更必须带正文原句做证据，逐字校验）──
//
// 病：facts_updates 是模型的自述——模型说「本章写了他突破筑基」，账本就多了
// 「主角·境界=筑基」，但**没有任何机制核对正文里真的写了这件事**。账本记下正文没写
// 的"事实"，后续每一章都会把它当硬约束遵守——一致性偏差被账本放大。
//
// 规则（对齐「代码强制 > 提示词自觉」：不要求模型自觉提供，但**给了就必须是真的**）：
//   · 证据（忽略全部空白差异后）必须是本章正文的**子串**；
//   · 归一后少于 4 字拒收——4 字以下几乎必然在正文里撞上，定位不到具体内容，
//     是仪式不是证据；
//   · evidence 出现 updates 里没有的 (entity,key) 也拒收——多写/写错实体键是笔误
//     信号，静默吞掉会让模型以为「记了」；
//   · 不提供不校验（向后兼容：批量起草 / 面板保存没有证据通道，不能因此被拦）。
// 校验由写章提交链调用（那里同时拿得到 updates 与本章正文）；novel_ledger update
// 没有正文可比，不接这条校验。
// 纯函数（AGENTS.md 不变量 2）。

/** 证据归一后的最小长度。 */
export const MIN_EVIDENCE_CHARS = 4;

/**
 * 证据归一化（忽略全部空白差异）——validateFactEvidence 与 账本抽取共用这一份。
 * 导出是为了「同一算式只抄一份」：抽取侧的「证据必须是正文逐字子串」判定走同一口径。
 */
export const normEvidence = (s) => String(s ?? '').replace(/\s+/g, '');

/**
 * 校验 facts_evidence 与本章正文的一致性。
 * @param updates   本次要落账的事实更新（parseFactLines 的产物）
 * @param evidences [{entity, key, evidence}]（parseFactEvidence 的产物）
 * @param content   本章正文全文
 * @returns [{entity, key, reason}] 违规清单；空数组 = 全部通过（或没提供证据）
 */
export function validateFactEvidence(updates, evidences, content) {
    const list = Array.isArray(evidences) ? evidences : [];
    if (list.length === 0) return [];
    if (!Array.isArray(updates)) throw new Error('updates 必须是数组');
    if (typeof content !== 'string') throw new Error('content 必须是字符串');
    const updateKeys = new Set(updates.map((u) => `${u?.entity}\u0000${u?.key}`));
    const hay = normEvidence(content);
    const violations = [];
    for (const e of list) {
        if (e === null || typeof e !== 'object') throw new Error('evidence 必须是对象');
        const { entity, key, evidence } = e;
        if (typeof entity !== 'string' || entity === '' || typeof key !== 'string' || key === '') {
            throw new Error('evidence 的 entity/key 不能为空');
        }
        if (!updateKeys.has(`${entity}\u0000${key}`)) {
            violations.push({
                entity, key,
                reason: `facts_evidence 里的「${entity}|${key}」没有对应的 facts_updates 行——`
                    + '证据只能给本章实际落账的变化；多写、漏写 updates、或实体/键两边不一致都会被拒。',
            });
            continue;
        }
        const q = normEvidence(evidence);
        if (q.length < MIN_EVIDENCE_CHARS) {
            violations.push({
                entity, key,
                reason: `证据太短（忽略空白后 ${q.length} 字，至少 ${MIN_EVIDENCE_CHARS} 字）——`
                    + '这么短的片段几乎必然在正文里撞上，定位不到具体内容。请摘一个能定位到「这条变化发生在哪」的完整短句。',
            });
            continue;
        }
        if (!hay.includes(q)) {
            violations.push({
                entity, key,
                reason: '证据在本章正文里逐字找不到（忽略空白差异）——证据必须摘自本章正文原句，不许改写转述。'
                    + '找不到说明这条「事实」可能不是本章正文写下的：要么改正文，要么把这条从 facts_updates 里去掉。',
            });
        }
    }
    return violations;
}

/** 事实行守卫：畸形行不参与时间线（与 ledger-core 共享纪律）。 */
function isValidFactRow(f) {
    return f !== null && typeof f === 'object'
        && typeof f.entity === 'string' && f.entity !== ''
        && typeof f.key === 'string' && f.key !== ''
        && Number.isInteger(f.chapter);
}

/**
 * 账本时间线（**唯一一份**「哪些行参与当前值竞逐、按什么顺序」的判据）。
 * 排序逻辑收敛到 lib/ledger-core.js 的 timeline()（账本家族共享）；
 * facts 只负责自己的行守卫（isValidFactRow）和 upTo 过滤（coreTimeline 内置）。
 *
 * 规则（继承自 ledger-core）：
 *   · isValidFactRow 通过 → 参与；
 *   · archived（旧线）行默认剔除——includeArchived=true 的历史视图才收回（timeline 查旧线用）；
 *   · 按 (chapter 升序, 原始下标升序) —— 补录早章不打乱时间序。
 *
 * @param facts 账本行数组
 * @param upTo  可选时点章号（含）；null = 不设上限
 * @param includeArchived true = 收回旧线行（novel_ledger timeline 查旧线用）
 * @returns Array<{ f:object, i:number }> 时间升序
 */
export function factTimeline(facts, { upTo = null, includeArchived = false } = {}) {
    const tl = coreTimeline(facts, { isValidRow: isValidFactRow, upTo, includeArchived });
    // ledger-core 返回 { r, i }，facts 历史上用 { f, i } —— 做薄壳映射，避免改全部消费方。
    return tl.map(({ r, i }) => ({ f: r, i }));
}

/**
 * 截至第 n 章，每个 entity·key 的**最新一行**（时间线上最后写到的那条）。
 * @returns {Map<string, {f:object, i:number}>} key = `${entity}\u0000${key}`
 */
export function latestFactRows(facts, { upTo = null, includeArchived = false } = {}) {
    const map = coreLatestRows(facts, {
        isValidRow: isValidFactRow,
        upTo,
        includeArchived,
        getGroupKey: (r) => `${r.entity}\u0000${r.key}`,
    });
    // ledger-core snapshot 返回 { r, i }，facts 历史上用 { f, i } —— 映射。
    const out = new Map();
    for (const [k, { r, i }] of map) out.set(k, { f: r, i });
    return out;
}

/** 查询：按 entity/key 过滤，取每个 entity+key 的最新值（判据见 factTimeline）。
 *  `sinceChapter` 只做**结果过滤**：当前值章号小于它就当作没这条账——
 *  与「只在 >= since 的行里取最新」等价（最新行的章号恒为最大）。 */
export function queryFacts(facts, { entity, key, sinceChapter, upTo = null } = {}) {
    const rows = [];
    for (const { f } of latestFactRows(facts, { upTo }).values()) {
        if (entity !== undefined && f.entity !== entity) continue;
        if (key !== undefined && f.key !== key) continue;
        if (sinceChapter !== undefined && f.chapter < sinceChapter) continue;
        rows.push({ ...f, status: factStatusOf(f) });
    }
    return rows.sort((a, b) => a.entity.localeCompare(b.entity) || a.key.localeCompare(b.key));
}

/** 上下文包用的紧凑摘要行：「测试角色·境界: 筑基三层（第12章起）」。
 * cast 实体优先、其余实体跟上（都在 limit 内）——写章简报只看人物卡会漏掉
 * 门派/地点/信物的状态线，而一致性检测用的是全部实体（0.13.6 修正：供给与检测对称）。
 *
 * 三态在摘要里**必须显形**：status=unknown 的行标成「未知（原因：…）」，
 * status=pending 的行标成「待复核」——模型在简报里看见「这里还没定」，
 * 才不会在正文里替它编一个值（这正是 A 的 unknown 机制要的效果：
 * 「未知不得用主档或更早值补齐」靠的就是这条摘要行进上下文）。
 */
export function factsDigest(facts, entities, limit = 40, upTo = null) {
    const rows = queryFacts(facts, { upTo });
    if (entities !== undefined && entities.length > 0) {
        const cast = new Set(entities);
        rows.sort((a, b) => (cast.has(a.entity) ? 0 : 1) - (cast.has(b.entity) ? 0 : 1));
    }
    return rows.slice(0, limit).map((r) => {
        const st = factStatusOf(r);
        if (st === 'unknown') {
            const why = String(r.note ?? '').trim();
            return `${r.entity}·${r.key}: 未知（第${r.chapter}章起${why === '' ? '' : `·原因：${why}`}）——**设定未定，正文不得替它补一个值**`;
        }
        if (st === 'pending') {
            return `${r.entity}·${r.key}: ${r.value}（第${r.chapter}章起·待复核）`;
        }
        return `${r.entity}·${r.key}: ${r.value}（第${r.chapter}章起）`;
    });
}

/** 账本 chapter 护栏：更新章号不得超前于已写章节 +1（模型填错章号会静默污染历史）。
 * @param chapter          本次更新的章号
 * @param maxWrittenChapter 已写到的最大章号（无章节传 0）
 */
export function assertLedgerChapter(chapter, maxWrittenChapter) {
    if (!Number.isInteger(chapter) || chapter < 1) throw new Error('chapter 必须是正整数');
    const max = Number.isInteger(maxWrittenChapter) && maxWrittenChapter > 0 ? maxWrittenChapter : 0;
    if (max >= 1 && chapter > max + 1) {
        throw new Error(`chapter 超前：全书已写到第${max}章，账本更新章号不得超过 ${max + 1}。写章时的状态变化应随 novel_write_chapter 的 facts_updates 落账。`);
    }
}

// ── 时点推演（B2）────────────────────────────────────────────────────────────
//
// queryFacts 回答「**现在**是什么」，这里回答「**第 n 章时**是什么」。
// 写第 80 章要回溯第 12 章的境界、或核对「第 40 章断腿第 50 章还能跑」，
// 靠「最新值」是算不出来的——必须按章号累加推演。

/**
 * 第 n 章时点的状态快照。
 *
 * 推演规则：取 `chapter <= n` 的全部记录，每个 entity+key 保留**章号最大**的一条
 * （同章多条取**最后写入**的一条——数组顺序即写入顺序）。
 * 注意不能简单取「数组里最后一条」：补录早期章节是常态（先写第 12 章、后补第 3 章），
 * 那会把新值覆盖成旧值。
 *
 * @param chapter 时点章号（含）
 * @param entities 可选：只看这些实体
 * @param keys 可选：只看这些键
 * @returns [{entity, key, value, status, chapter, note}]（按 entity/key 排序）
 */
export function factsAt(facts, chapter, { entities, keys } = {}) {
    if (!Number.isInteger(chapter) || chapter < 1) throw new Error('chapter 必须是正整数');
    const wantEntities = Array.isArray(entities) && entities.length > 0 ? entities : null;
    const wantKeys = Array.isArray(keys) && keys.length > 0 ? keys : null;
    const picked = [];
    // 判据不在这里重写——与 queryFacts / 内容门禁 / 依据指纹同一份（factTimeline）。
    for (const { f } of latestFactRows(facts, { upTo: chapter }).values()) {
        if (wantEntities !== null && !wantEntities.includes(f.entity)) continue;
        if (wantKeys !== null && !wantKeys.includes(f.key)) continue;
        picked.push(f);
    }
    return picked
        .sort((a, b) => String(a.entity).localeCompare(String(b.entity)) || String(a.key).localeCompare(String(b.key)))
        .map((f) => ({ entity: f.entity, key: f.key, value: f.value, status: factStatusOf(f), chapter: f.chapter, note: f.note ?? '' }));
}

/**
 * 单实体的状态演化线：全部变更记录按章号排序。
 *
 * 回答「X 的状态是怎么一步步变成现在这样的」——status_at / factsDigest 的**事实依据**，
 * 也是对账「某个值是哪一章被谁改掉的」的唯一通道。
 *
 * @param entity 实体名（必填）
 * @param keys   可选：只看这些键
 * @returns [{chapter, key, value, status, note}]（章号升序，同章保持写入顺序）
 */
export function statusTimeline(facts, entity, { keys } = {}) {
    if (typeof entity !== 'string' || entity.trim() === '') throw new Error('entity 不能为空');
    const wantKeys = Array.isArray(keys) && keys.length > 0 ? keys : null;
    // 排序判据复用 factTimeline（章号升序、同章保持写入顺序）——演化线与当前值必须
    // 出自同一份时间线，否则「timeline 说是 A、status_at 说是 B」这种自相矛盾又会回来。
    return factTimeline(facts)
        .filter(({ f }) => f.entity === entity && (wantKeys === null || wantKeys.includes(f.key)))
        .map(({ f }) => ({ chapter: f.chapter, key: f.key, value: f.value, status: factStatusOf(f), note: f.note ?? '' }));
}

// ── 伏笔台账 ────────────────────────────────────────────────────────────────

export function foreshadowSetup(list, { id, setup, chapter, plan }) {
    if (typeof setup !== 'string' || setup.trim() === '') throw new Error('伏笔 setup 不能为空');
    // 自动 id 取已用最大编号+1（gap 安全），不会和手工删条目留下的 id 静默碰撞。
    const fid = id ?? nextSuffixedId(list.map((f) => f.id), 'F');
    // plan：预计回收章号（Crucible 式 Plants & Payoffs——超期未回收是可代码判定的硬信号）。
    // 传了就必须是正整数：非法值不许静默变成 null（那会把已有 plan 无声抹掉，
    // 超期判定从此看不见这条伏笔）。只有「不传」才表示沿用旧值。
    if (plan !== undefined && plan !== null && (!Number.isInteger(plan) || plan < 1)) {
        throw new Error(`伏笔 plan 必须是正整数章号（收到：${String(plan)}）——不填请省略，不要传 0/负数`);
    }
    const planChapter = Number.isInteger(plan) && plan >= 1 ? plan : null;
    const existing = list.find((f) => f.id === fid);
    if (existing !== undefined) {
        // 同 id 且未回收 = 改期/改写（否则超期的 plan 永远只能等 payoff，没有重新规划通道）。
        if (existing.payoffChapter !== null) {
            throw new Error(`伏笔 ${fid} 已在第${existing.payoffChapter}章回收，不能再改期`);
        }
        const nextPlan = (plan === undefined || plan === null) ? existing.plan : planChapter;
        return list.map((f) => (f.id === fid ? { ...f, setup: setup.trim(), chapter, plan: nextPlan } : f));
    }
    return [...list, { id: fid, setup: setup.trim(), chapter, plan: planChapter, payoffChapter: null }];
}

export function foreshadowPayoff(list, id, chapter) {
    const f = list.find((x) => x.id === id);
    if (f === undefined) throw new Error(`伏笔不存在：${id}`);
    if (f.payoffChapter !== null) throw new Error(`伏笔 ${id} 已在第${f.payoffChapter}章回收`);
    return list.map((x) => (x.id === id ? { ...x, payoffChapter: chapter } : x));
}

/** 中文虚词表（关键词候选过滤的**单一来源**：content-gate 的欠账判据与
 *  foreshadowPayoffVerified 的回收证据校验共用这一份——抄第二份必漂移）。 */
export const STOP_CHARS = new Set('的了是在和与之有个被把就都也很会能要不这那你我他她它们着过又还没从向对为以于而但其此所述等再更最只么呢吧啊'.split(''));

/** 从伏笔描述里提取 2-4 字关键词候选（滑窗 + 虚词过滤）。宽松匹配：宁多勿漏。
 *  消费方：content-gate（到期未还判定）与本文件 foreshadowPayoffVerified（回收证据判定）。
 *  定义在 ledger.js（不变量 2 纯函数叶子）——content-gate 本就 import ledger，正方向引用。 */
export function setupKeywords(setup, { min = 2, max = 4 } = {}) {
    const t = String(setup ?? '').replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g, '');
    const out = new Set();
    for (let len = min; len <= max; len += 1) {
        for (let i = 0; i + len <= t.length; i += 1) {
            const seg = t.slice(i, i + len);
            // 丢掉以虚词开头/结尾的片段（「的下」「的来」这类不是有效关键词）
            if (STOP_CHARS.has(seg[0]) || STOP_CHARS.has(seg[seg.length - 1])) continue;
            out.add(seg);
        }
    }
    return [...out];
}

/**
 * 回收证据硬校验（回收必须带正文证据：回收章正文须命中埋设关键词）。
 *
 * 现有 foreshadowPayoff 只认「模型说收就收」——一条伏笔在第 30 章埋下，模型第 50 章
 * 登记 payoff，但第 50 章正文里根本没提这条伏笔（甚至读者都不记得了），账本却已标
 * 「已回收」。这是「提示词自觉」失效的典型：回收是语义层判断，代码不假装能判「读者
 * 是否真收到了」，但可以**硬判**「回收章正文是否出现了伏笔 setup 的关键词」——
 * 零命中 = 回收证据缺失，拒绝登记（判据与 content-gate 的欠账机制同一份 setupKeywords，
 * 单一实现，不抄第二份）。
 *
 * @param list  伏笔台账
 * @param id    伏笔 id
 * @param chapter 回收章号
 * @param content 回收章正文（必填——零命中才拦，有正文才判；纯补录旧章且无正文时
 *              调用方可传 null 豁免，但工具层默认从 io 读正文，不豁免）
 * @returns 新数组（含 payoffChapter）
 * @throws 若 content 非空且 setup 关键词在 content 中零命中
 */
export function foreshadowPayoffVerified(list, id, chapter, content) {
    const f = list.find((x) => x.id === id);
    if (f === undefined) throw new Error(`伏笔不存在：${id}`);
    if (f.payoffChapter !== null) throw new Error(`伏笔 ${id} 已在第${f.payoffChapter}章回收`);
    // 零正文豁免（纯补录场景）：content 为 null/空 = 跳过证据校验，只登记。
    // 工具层默认从 io 读回收章正文——只有「补录更早章节且该章无正文文件」才走这里。
    const text = String(content ?? '');
    if (text.trim() !== '') {
        // 判据强度：单条 2 字窗口命中 ≈ 恒真（setup「三星堆金面具」会被「三星手机」过闸），
        // 但只认"连续 3 字"又会误杀合法改写（正文写「铜镜，裂纹」并不连续）。
        // 折中为两条通道，命中其一即放行：
        //   ① 有 ≥3 字关键词命中（连续原文重合，最强信号）；
        //   ② 2 字关键词命中 ≥2 个（分散重合，覆盖「铜镜 + 裂纹」这类改写）。
        // 只有 2 个字可切的短 setup（如「铜镜」）只要求唯一那个 2 字词命中。
        const strong = setupKeywords(f.setup, { min: 3, max: 4 });
        const weak = setupKeywords(f.setup, { min: 2, max: 2 });
        const strongHit = strong.some((k) => text.includes(k));
        const weakHitCount = weak.filter((k) => text.includes(k)).length;
        const weakNeed = Math.min(2, weak.length);
        const hit = strongHit || (weakNeed > 0 && weakHitCount >= weakNeed);
        if (!hit) {
            throw new Error(
                `伏笔 ${id}（${f.setup}）第${chapter}章回收，但本章正文未出现该伏笔的关键词证据`
                + `（需 ≥3 字关键词命中，或 2 字关键词 ${weakNeed} 个；实际 2 字命中 ${weakHitCount} 个）`
                + `——回收需要正文证据（读者要能收到这个回收）。请在第${chapter}章正文里`
                + `明确回应这条伏笔，或把回收登记到实际回应的章号。`
                + `（若确为「读者已忘、无需明写」的暗回收，用 force:true 放行并记审计。）`,
            );
        }
    }
    return list.map((x) => (x.id === id ? { ...x, payoffChapter: chapter } : x));
}
export function openForeshadows(list) {
    // 旧线（archived）伏笔不算「在册」：回退后旧线的未收伏笔不该逼新线还账。
    // （行仍保留在台账里可查——非破坏性回退；archive 标记唯一写入方在 rollback-tx。）
    return list.filter((f) => f.payoffChapter === null && !isArchivedRow(f));
}

/** 超期伏笔：已到/超过预计回收章仍未收（Crucible 的 payoff 追踪落成硬告警）。 */
export function overdueForeshadows(list, currentChapter) {
    if (!Number.isInteger(currentChapter)) return [];
    return openForeshadows(list)
        .filter((f) => Number.isInteger(f.plan) && currentChapter > f.plan)
        .sort((a, b) => a.plan - b.plan);
}

export function foreshadowDigest(list, limit = 8, currentChapter) {
    // 超期优先，其次按预计回收章、埋设章排序——先还旧账再开新账。
    const rows = openForeshadows(list).sort((a, b) => {
        const pa = Number.isInteger(a.plan) ? a.plan : Number.POSITIVE_INFINITY;
        const pb = Number.isInteger(b.plan) ? b.plan : Number.POSITIVE_INFINITY;
        return (pa - pb) || (a.chapter - b.chapter);
    });
    return rows.slice(0, limit).map((f) => {
        const planTxt = Number.isInteger(f.plan) ? `，预计第${f.plan}章收` : '';
        const overdue = currentChapter !== undefined && Number.isInteger(f.plan) && currentChapter > f.plan ? '，⚠已超期' : '';
        return `${f.id}·未回收（第${f.chapter}章埋${planTxt}${overdue}）: ${f.setup}`;
    });
}
