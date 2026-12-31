// lib/rollback-tx.js — 回退事务的纯逻辑（计划 / 简报 / 事务行 / 回读校验，零 io、零依赖）。
//
// 借鉴 dsh-novel-beat 的成对回退事务（先写日志与快照、再改、回读 hash 验证、失败即隔离），
// 语义按本仓模型重写——正文是**逐章多版本文件（永不删除）**、账本是 **append-only 行日志
// （不删行）**，所以不搬「截断单文档 + 回退单账本」，而是：
//
//   回退 = 非破坏性归档：把 to+1..M 章标记进 novel.archivedChapters（正文文件、版本历史、
//   账本行**全保留**），rollbackPoint 锚定到 to（写章链的账本「当前值」上界随它收到 to）。
//   可再撤销：事务日志（.novel/rollback-journal.json，append-only）每行带执行前 novel.json
//   全文快照 + FNV hash；rollback_cancel 从最近一行快照恢复。
//
// 纪律（与 canon-locks / consistency-metrics 同档）：
//   · 纯函数（now/id 由调用方传，不变量 2）；hash 用 FNV-1a（纯 JS、确定性、零依赖——
//     不引 node:crypto，store.js 同一条「浏览器半可共用」的约束）；
//   · 快照校验（verifyReadback）是**事务完成的硬条件**：回读不一致 = 本次回退无效，
//     调用方拒绝落标并 fail-loud（fail-loud 对齐拍板「恢复失败会隔离」，我们落在回执上）；
//   · 简报（rollbackBrief）是纯文本段落——「改动 / 失效事实 / 仍有效设定 / 续写位置」四段，
//     只列事实不代写正文（拍板同口径：它是写作简报，不是正文生成器）。

import { latestFactRows } from './ledger.js';
import { isArchivedRow } from './ledger-core.js';

/** FNV-1a 32 位（hex 8 位）——快照完整性回读用。纯确定性，零依赖。 */
export function fnvHash(text) {
    let h = 0x811c9dc5;
    const s = String(text ?? '');
    for (let i = 0; i < s.length; i += 1) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16).padStart(8, '0');
}

/** 章号 → 是否归档（novel.archivedChapters 容错读）。 */
export function isArchivedChapter(novel, n) {
    const arr = novel?.archivedChapters;
    return Array.isArray(arr) && arr.includes(n);
}

/** 归档章集合（容错读：非数组 / 坏项 → 不算）。 */
export function archivedChaptersOf(novel) {
    const arr = novel?.archivedChapters;
    if (!Array.isArray(arr)) return [];
    return arr.filter((n) => Number.isInteger(n) && n >= 1);
}

/**
 * 现行线的章号（升序）：回退后「这本书有哪些章」的遍历一律走它。
 * 归档章的索引记录还留在 novel.chapters 里（非破坏性回退），但它们是旧线——
 * 不算这本书的正文：导出、检索、驾驶舱、简报窗口都不该把它们当现存章。
 */
export function liveChapterKeys(novel) {
    const archived = new Set(archivedChaptersOf(novel));
    return Object.keys(novel?.chapters ?? {})
        .map(Number).filter((k) => Number.isInteger(k) && k >= 1 && !archived.has(k))
        .sort((a, b) => a - b);
}

/**
 * 现行线的章节索引（去掉归档旧线章）副本：beat 统计 / 卷末检查这类
 * 「按章号读记录」的纯函数直接吃它，不自己再办一套 archivedChapters 过滤。
 */
export function liveChaptersOf(novel) {
    const archived = new Set(archivedChaptersOf(novel));
    const out = {};
    for (const [k, v] of Object.entries(novel?.chapters ?? {})) {
        if (archived.has(Number(k))) continue;
        out[k] = v;
    }
    return out;
}

/**
 * 书当前有效进度（「写到第几章」的口径）。
 * 超期伏笔 / 弧线停走 / 契约到期这些「相对当前进度」的判据要用它，别用裸最大章号——
 * 回退到第 N 章后，第 N+1..M 章是旧线，不算「已推进」。
 *
 * 口径以**归档集**为准：有效进度 = 第一个仍未重写的归档章之前。提交链重写第 n 章时会把 n
 * 移出归档集（unarchiveChapter），所以新线一路写过去进度跟着前移；归档集清空 = 这本书
 * 回到「没有回退」的常态。旧口径（只看 rollbackPoint）在这里永久卡死在回退点——归档章
 * 永远留在 novel.chapters 里，「回退点 < 最大章号」恒真，新线写到第 80 章也还是 40。
 * 没有 archivedChapters 数组的旧书（极早期 / 手工改坏）退回 rollbackPoint 口径兜底。
 * 纯函数，不碰 novel。
 * @returns {number} 有效最大章号（无章时 0）
 */
export function progressOf(novel) {
    const all = Object.keys(novel?.chapters ?? {})
        .map(Number).filter((v) => Number.isInteger(v) && v >= 1);
    const maxAll = all.reduce((a, b) => Math.max(a, b), 0);
    if (Array.isArray(novel?.archivedChapters)) {
        const pending = archivedChaptersOf(novel).filter((n) => all.includes(n));
        if (pending.length > 0) return Math.max(0, Math.min(...pending) - 1);
        return maxAll;
    }
    const rp = Number(novel?.rollbackPoint);
    if (Number.isInteger(rp) && rp >= 0 && rp < maxAll) return rp;
    return maxAll;
}

/**
 * 提交链重写第 n 章后的归档收敛：把 n 移出归档集（新线已经覆盖这个章号，它不再是旧线）；
 * 归档集清空 = 回退事务自然结束，rollbackPoint 一并撤掉。
 * 就地修改（调用方既拿它改内存对象、也拿它改 updateJson mutator 里的 latest），返回是否变更。
 */
export function unarchiveChapter(novel, n) {
    if (novel === null || typeof novel !== 'object') return false;
    const arr = novel.archivedChapters;
    if (!Array.isArray(arr) || !arr.includes(n)) return false;
    const rest = arr.filter((x) => x !== n);
    if (rest.length === 0) {
        delete novel.archivedChapters;
        delete novel.rollbackPoint;
    } else {
        novel.archivedChapters = rest;
    }
    return true;
}

/**
 * 旧线账本行打标（行**不删**——非破坏性回退，novel_ledger timeline 传 includeArchived 仍可查旧线）：
 * 章号落在归档区间（> above）的行盖上 `archived: <事务id>`，此后所有时点读取
 * （ledger-core 的 timeline/latestRows、各账本行守卫）跳过它，新线时点推演不再吃旧线行。
 * 幂等：已打标的行原样保留。`chapterOf` 由调用方给（不同账本行的章号字段可能不同）。
 * @returns { rows, tagged }（rows 是新数组；tagged === 0 时调用方可跳过写盘）
 */
export function markRowsArchivedAbove(rows, above, txId, chapterOf = (r) => r?.chapter) {
    const list = Array.isArray(rows) ? rows : [];
    let tagged = 0;
    const out = list.map((r) => {
        if (r === null || typeof r !== 'object' || isArchivedRow(r)) return r;
        const ch = chapterOf(r);
        if (!Number.isInteger(ch) || ch <= above) return r;
        tagged += 1;
        return { ...r, archived: txId };
    });
    return { rows: out, tagged };
}

/**
 * 撤销回退：摘掉**本次事务**打的旧线标记（按事务 id，不碰更早回退留下的标记）。
 * @returns { rows, changed }
 */
export function unmarkRowsArchived(rows, txId) {
    const list = Array.isArray(rows) ? rows : [];
    let changed = 0;
    const out = list.map((r) => {
        if (r === null || typeof r !== 'object' || r.archived !== txId) return r;
        changed += 1;
        const { archived: _drop, ...rest } = r;
        return rest;
    });
    return { rows: out, changed };
}

/**
 * 伏笔台账专用打标：埋设章（chapter）落在归档区间 → 整行归档；
 * 埋设章仍在现线、但回收章落在旧线（payoffChapter > above）→ 回收作废（payoffChapter
 * 清空、旧值存进 payoffArchived），这条伏笔在新线重新成为「未回收」，由作者决定还账或弃掉。
 * @returns { rows, tagged, unpayoffed }
 */
export function markForeshadowsArchivedAbove(rows, above, txId) {
    const list = Array.isArray(rows) ? rows : [];
    let tagged = 0;
    let unpayoffed = 0;
    const out = list.map((r) => {
        if (r === null || typeof r !== 'object' || isArchivedRow(r)) return r;
        const setup = r.chapter;
        const payoff = r.payoffChapter;
        if (Number.isInteger(setup) && setup > above) {
            tagged += 1;
            return { ...r, archived: txId };
        }
        if (Number.isInteger(payoff) && payoff > above) {
            unpayoffed += 1;
            // payoffArchivedBy 记事务 id：取消回退只还原**本次**作废的回收——
            // 嵌套回退（A 回退作废回收 → B 再回退 → 撤销 B）时不能把 A 作废的回收复活。
            return { ...r, payoffChapter: null, payoffArchived: payoff, payoffArchivedBy: txId };
        }
        return r;
    });
    return { rows: out, tagged, unpayoffed };
}

/** 伏笔台账专用摘标：只还原被**本次**回退作废的回收（payoffArchivedBy === txId）。 */
export function unmarkForeshadows(rows, txId) {
    const list = Array.isArray(rows) ? rows : [];
    let changed = 0;
    const out = list.map((r) => {
        if (r === null || typeof r !== 'object') return r;
        if (r.archived === txId) {
            changed += 1;
            const { archived: _drop, ...rest } = r;
            return rest;
        }
        if (r.payoffArchived !== undefined && r.payoffArchivedBy === txId) {
            changed += 1;
            const { payoffArchived: _drop2, payoffArchivedBy: _dropBy, ...rest } = r;
            return { ...rest, payoffChapter: r.payoffArchived };
        }
        return r;
    });
    return { rows: out, changed };
}

/**
 * 回退计划 + 回退简报（纯函数，不落盘）。
 * @param {object} args { novel, to（回退到第 N 章，含）, facts, foreshadows, now }
 * @returns 计划（ok:false 带 reason；ok:true 带影响面 + 简报段落）：
 *   { ok, reason?, archived: [N+1..M], staleLines: {facts, foreshadows, total},
 *     validAt: [{entity,key,value,chapter}…](≤40), openForeshadows: [id…],
 *     resumeAt: N+1, brief: string[] }
 */
export function planRollback({ novel, to, facts = [], foreshadows = [] } = {}) {
    const m = Object.keys(novel?.chapters ?? {})
        .map(Number).filter((v) => Number.isInteger(v) && v >= 1)
        .reduce((a, b) => Math.max(a, b), 0);
    if (!Number.isInteger(to) || to < 1) return { ok: false, reason: 'to 须为正整数章号（回退到哪一章）' };
    if (m === 0) return { ok: false, reason: '这本书还没有已写章节，无从回退' };
    if (to >= m) return { ok: false, reason: `已写最大章是第${m}章——回退目标 to 必须 < ${m}（回到更靠前的一章）` };
    const archived = [];
    for (let c = to + 1; c <= m; c += 1) archived.push(c);

    // 失效账本行：chapter > to 的行不会进 upTo 语义的「当前值」，但台账里仍留着（可查旧线）。
    // 伏笔行形 {id,setup,chapter(埋设章),plan,payoffChapter}——埋设章或回收章落在 to 之后都算。
    // 已归档（更早回退留下的旧线行）不再计入本次影响面：它们本来就不在当前值里。
    const foList = Array.isArray(foreshadows) ? foreshadows : [];
    const staleFacts = (Array.isArray(facts) ? facts : []).filter((f) => f !== null && typeof f === 'object'
        && !isArchivedRow(f) && Number.isInteger(f.chapter) && f.chapter > to).length;
    const staleForeshadows = foList.filter((f) => f !== null && typeof f === 'object'
        && !isArchivedRow(f)
        && ((Number.isInteger(f.chapter) && f.chapter > to) || (Number.isInteger(f.payoffChapter) && f.payoffChapter > to))).length;

    // 仍有效设定：facts 截至 to 的时点快照（latestFactRows upTo 语义，单一实现）
    const validAt = [...latestFactRows(Array.isArray(facts) ? facts : [], { upTo: to }).values()]
        .map(({ f }) => ({ entity: f.entity, key: f.key, value: String(f.value ?? ''), chapter: f.chapter }))
        .sort((a, b) => a.entity.localeCompare(b.entity) || a.key.localeCompare(b.key))
        .slice(0, 40);
    const openForeshadows = foList
        .filter((f) => f !== null && typeof f === 'object' && !isArchivedRow(f) && f.payoffChapter === null
            && (!Number.isInteger(f.chapter) || f.chapter <= to))
        .map((f) => f.id).sort();

    return {
        ok: true,
        archived,
        staleLines: { facts: staleFacts, foreshadows: staleForeshadows, total: staleFacts + staleForeshadows },
        validAt,
        openForeshadows,
        resumeAt: to + 1,
        brief: rollbackBrief({ to, m, archived, staleLines: { facts: staleFacts, foreshadows: staleForeshadows }, validAt, openForeshadows }),
    };
}

/** 回退简报四段（②）：改动 / 失效事实 / 仍有效设定 / 续写位置。只列事实，不代写正文。 */
export function rollbackBrief({ to, m, archived, staleLines, validAt, openForeshadows }) {
    const paras = [];
    paras.push(`【改动】第${archived[0]}–${archived[archived.length - 1]}章已归档为旧线（${archived.length} 章）——正文全部版本文件与账本行**保留不删**（repair 对账认它们，不会报孤儿）；回退前 novel.json 已快照进事务日志，可撤销。`);
    const staleNote = (staleLines.facts > 0 || staleLines.foreshadows > 0)
        ? `【失效事实】${staleLines.facts} 条事实行 / ${staleLines.foreshadows} 条伏笔行落在第${to}章之后——它们已不进「当前值」与写前简报（时点推演按第${to}章截止），但 timeline 仍可查旧线。`
        : '【失效事实】第' + to + '章之后没有账本行——旧线没记账（正常：没写就没账），失效面为零。';
    paras.push(staleNote);
    paras.push(validAt.length > 0
        ? `【仍有效设定】截至第${to}章：${validAt.slice(0, 12).map((v) => `${v.entity}·${v.key}=${v.value}`).join('；')}${validAt.length > 12 ? `（共 ${validAt.length} 条，novel_ledger query 可查全）` : ''}——新方向在这份设定上续。`
        : `【仍有效设定】截至第${to}章没有 facts 账本记录（早期章或未开账）——续写时靠细纲与世界书对齐。`);
    paras.push(`【续写位置】从第${to + 1}章接：先对旧线核对一遍「哪些还成立」（novel_outline align 第${to + 1}章），再重批本章细纲。`
        + (openForeshadows.length > 0 ? `活跃伏笔未回收：${openForeshadows.join('、')}——新方向里要么回收、要么明确弃掉。` : ''));
    return paras;
}

/**
 * 事务日志行（append-only，.novel/rollback-journal.json）。
 * snapshot = 执行前 novel.json 全文（cancel 的还原源）；novelHash 是它的 FNV——
 * 回读校验比对「写进 journal 的 snapshot」与「当时 novel.json 实际内容」，不符 = 事务失败。
 */
export function rollbackJournalRow({ id, at, kind, to, from, archived, novel, note = '', via = 'tool', restores = null }) {
    return {
        id, at, kind, to: to ?? null, from: from ?? null,
        archived: archived ?? [],
        ...(note ? { note } : {}),
        ...(typeof restores === 'string' && restores !== '' ? { restores } : {}),
        via,
        novelHash: fnvHash(JSON.stringify(novel)),
        snapshot: novel,
    };
}

/**
 * journal 行内部一致性校验（纯函数）：persisted 行里的 snapshot 字节，重算 hash 必须
 * 等于行上记录的 novelHash——不等 = journal 被写坏/截断，cancel 不能拿它还原（fail-loud）。
 * 只校验「快照自己完好」，不跨内存/磁盘比（那条由工具层读盘后写 journal 天然满足）。
 * @returns { ok, mismatch: string[] }
 */
export function verifySnapshotIntegrity(row) {
    if (!row || typeof row !== 'object' || row.snapshot === undefined || row.snapshot === null) {
        return { ok: false, mismatch: ['journal 行缺 snapshot——无法还原'] };
    }
    const h = fnvHash(JSON.stringify(row.snapshot));
    return { ok: h === row.novelHash, mismatch: h === row.novelHash ? [] : ['snapshot 字节与记录 hash 不符（journal 损坏）——拒绝按此还原'] };
}

/**
 * 取消回退（cancel）的守卫：快照是**回退前**的 novel.json，回退执行后才把 archivedChapters
 * 写进现值，故现值比快照多这些键属正常。cancel 真正要防的是两件事：
 *   · 回退之后作者又新写了**章**（章节索引比快照多）——还原快照会把这些新章冲掉；
 *     判据 = 章节索引集合：现值 ⊆ 快照（多一个都不许），其余字段差异是回退自己的写入，
 *     还原本就是目的。
 *   · 回退之后产生了**新线账**（extra.rows 里有 chapter > to 且未打旧线标的行）——旧线行
 *     已按事务 id 打标，撤销归档会把旧线行复活成现行线，与新线行在同一章号上纠缠；
 *     先处理新线账（撤稿或接受现状不撤销）再 cancel。
 * @param extra { to, rows } 可选：to = 本次回退点，rows = 六本账本的全部行（扁平）
 * @returns { ok, mismatch: string[] }
 */
export function cancelRollbackGuard(snapshot, novelNow, extra = null) {
    const snapChapters = Object.keys(snapshot?.chapters ?? {});
    const nowChapters = Object.keys(novelNow?.chapters ?? {});
    const addedSince = nowChapters.filter((k) => !snapChapters.includes(k));
    if (addedSince.length > 0) {
        return { ok: false, mismatch: [`回退后新写了第${[...addedSince].sort((a, b) => Number(a) - Number(b)).join('、')}章——还原快照会冲掉它们；先把新章处理掉（撤稿或留线）再 cancel`] };
    }
    if (extra !== null && Number.isInteger(extra.to) && Array.isArray(extra.rows)) {
        const liveAhead = extra.rows.filter((r) => Number.isInteger(r?.chapter) && r.chapter > extra.to && !isArchivedRow(r));
        if (liveAhead.length > 0) {
            return { ok: false, mismatch: [`回退后已产生新线账（第${[...new Set(liveAhead.map((r) => r.chapter))].sort((a, b) => a - b).join('、')}章，共 ${liveAhead.length} 行未打旧线标）——撤销归档会让旧线行复活并与新线账纠缠；先处理新线账（novel_ledger 里核对），或接受现状不撤销`] };
        }
    }
    return { ok: true, mismatch: [] };
}

/** 事务日志容错读（坏行过滤，同 outlineLogRows 口径）。 */
export function rollbackJournalOf(raw) {
    const list = Array.isArray(raw) ? raw : [];
    const rows = list.filter((r) => r !== null && typeof r === 'object' && typeof r.id === 'string'
        && (r.kind === 'rollback' || r.kind === 'restore'));
    return { rows, corrupted: list.length - rows.length };
}

/**
 * 最近一次**尚未被撤销**的回退行（cancel 的目标）。
 *
 * 此前 cancel 无条件取最后一行 rollback：同一回退可被 cancel 两次（第二次把
 * 归档标记再还原一遍、账本标记再摘一遍），嵌套回退 A→B 撤销 B 后再 cancel
 * 仍撤销 B，A 永远够不着。restore 行以 `restores` 字段指明它撤销的事务 id
 * （旧日志没有这个字段，兼容解析 note 里的「撤销 <id>」）。
 * @returns rollback 行或 null（无可撤销记录）
 */
export function latestCancellableRollback(rows) {
    const list = Array.isArray(rows) ? rows : [];
    const restoredIds = new Set();
    for (const r of list) {
        if (r?.kind !== 'restore') continue;
        if (typeof r.restores === 'string' && r.restores !== '') restoredIds.add(r.restores);
        const m = /^撤销\s+(\S+)$/.exec(typeof r.note === 'string' ? r.note.trim() : '');
        if (m !== null) restoredIds.add(m[1]);
    }
    for (let i = list.length - 1; i >= 0; i -= 1) {
        const r = list[i];
        if (r?.kind === 'rollback' && !restoredIds.has(r.id)) return r;
    }
    return null;
}
