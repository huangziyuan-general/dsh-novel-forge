// lib/commit-journal.js — 写章提交事务日志（io 编排层）。
//
// 提交链落盘顺序：正文版本文件 + novel.json 索引（同一 updateJson 重放）→
// facts 账本 → 认知账本。崩溃窗口在 novel.json 之后、账本之前：正文已保存，
// 账本增量静默丢失，下一章门禁只能按缺失的账本行拦矛盾（事后发现、手工对齐）。
// 本日志把「意图」前置：落 novel.json 之前先写 pending 意图（本章账本增量），
// 账本全部落盘后清除；下次 commitChapter / applyProposal 开头先恢复——
//   · 章已进 novel.json 索引 → 幂等重放账本增量（applyFactUpdates 同值跳过、
//     认知按完整行键去重），成功后清日志；
//   · 章不在索引（真崩溃在 novel.json 之前）→ 意图作废丢弃（正文孤儿文件走既有
//     跳号认领纪律，账本不许先于正文落账）；
//   · 重放冲突（并发新值）→ 记 hard 债 + 审计 + 清日志，作者核对后结清（**不锁死
//     全书**：机器通道被 hard 债挡住，人工通道照旧，账目在复核清单里可见）。
//
// ⚠️ 三条曾经踩过的坑（现在由本文件的口径兜住）：
//   ① 「章不在索引 → 丢弃」把**并发在飞**的提交误判成崩溃 → 那笔账本增量静默丢失。
//     意图现在带写入者身份（pid + 写入时刻），恢复按「写入者还活着吗」判定：
//     活着 = 在飞 → 响亮失败，不许作废；死了/陈旧 = 真崩溃 → 丢弃（留审计）。
//   ② 恢复判定「章是否入索引」曾信**调用方的内存快照**（批量路径同一本 novel 贯穿
//     整批，快照可能比盘上旧）→ 现在一律**重读盘上 novel.json**。
//   ③ 日志读不出来（损坏/空文件）曾被 `.catch(() => null)` 吞成「没有意图」→
//     崩溃窗口那笔增量永久静默丢失。现在读不出来必须响亮失败并给出处置路径。
//
// 日志本身是机器状态（.novel/commit-journal.json），单行 pending（提交串行，
// 同一本书同一时刻至多一笔在飞提交）——串行由 writeCommitIntent 的写入互斥强制，
// 不只靠调用方自觉；前提违约必须响亮失败，不许靠「窗口很小」赌。

import { applyFactUpdates } from './ledger.js';
import { updateJson } from './fsio.js';
import { audit } from './tools/common.js';
import { makeDebt, accumulateDebt } from './quality-debt.js';

/** 陈旧窗口：写入者进程还活着、但意图放了这么久（10 分钟）→ 按死单处理（兜底）。 */
const STALE_MS = 10 * 60 * 1000;

/**
 * 本进程内**在飞的提交**（按书）：写意图时登记，清意图或提交结束时摘掉。
 *
 * 恢复判「在飞」还是「已死」用这张表：
 *   · 同一进程里这本书还有在飞提交 → 盘上那份意图就是它的 → **不许作废**
 *     （作废 = 并发在飞的账本增量被静默丢掉）；
 *   · 同一进程里没有在飞提交 → 写入者已经结束（崩了或抛错了没清）→ 意图可作废。
 * 跨进程（另一个进程在写）用 pid 判据：进程还在 = 在飞。
 */
const inFlight = new Map();   // book → { chapter, at, owner, expiresAt }

/** 在飞登记的最长有效期（兜底）：提交路径漏了 releaseCommitIntent 时不至于永久占位。 */
const IN_FLIGHT_TTL_MS = 5 * 60 * 1000;

/** 摘掉本书的在飞登记（提交结束时调用；意图可能仍留在盘上等下次恢复重放）。 */
export function releaseCommitIntent(book) {
    if (typeof book === 'string' && book !== '') inFlight.delete(book);
}

/**
 * 写入者进程还活着吗（跨进程判据）。
 * EPERM = 进程在、只是不属于我们 → 仍当「活着」（保守方向：不作废在飞意图）。
 * ESRCH = 进程没了 → 真崩溃。
 */
function pidAlive(pid) {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    try { process.kill(pid, 0); return true; } catch (error) { return error?.code === 'EPERM'; }
}

/** pending 增量的可读摘要（债目/审计/回执都用它，作者看得懂该补什么）。 */
function summarizeUpdates(groundedUpdates = []) {
    const rows = groundedUpdates
        .map((u) => `${u?.entity ?? '?'}|${u?.key ?? '?'}|${u?.value ?? ''}`)
        .filter((s) => s !== '?|?|');
    if (rows.length === 0) return '（无账本增量）';
    const shown = rows.slice(0, 5);
    return shown.join('；') + (rows.length > shown.length ? `；…共 ${rows.length} 条` : '');
}

/**
 * 写 pending 意图。无账本增量时不写（零增量提交没有崩溃窗口）。
 *
 * 并发互斥（不变量 8 同族：前提违约必须响亮，不许靠「窗口很小」赌）：
 *   · recover 成功后文件必为空——读到**别人的**意图 = 同书另一笔提交在飞
 *     （面板应用提案 × 模型/批量写章），响亮失败而不是互相覆盖；
 *   · 读到**自己的同一笔**意图 = 合法重入：提案应用的意图写在 updateJson 重放内，
 *     版本冲突重放会再走一遍——幂等认下，不报错；
 *   · 再用读时版本守卫写（writeJsonAtVersion）：双方同时读到空也只有一个落盘。
 *
 * 意图里带 **pid + at**：恢复据此判断「写入者是否还活着」，避免把在飞提交
 * 误判成崩溃后作废（那会让账本增量静默丢失）。
 */
export async function writeCommitIntent(io, p, { book = null, chapter, groundedUpdates = [], cognitions = [], now, minVersion = null }) {
    if (groundedUpdates.length === 0 && cognitions.length === 0) return false;
    const mine = {
        chapter,
        ...(Number.isInteger(minVersion) ? { minVersion } : {}),
        groundedUpdates, cognitions,
    };
    const { value: cur, version } = await io.readJsonWithVersion(p.commitJournal);
    if (cur !== null) {
        if (typeof cur !== 'object' || Array.isArray(cur) || !Number.isInteger(cur.chapter)
            || (cur.groundedUpdates !== undefined && !Array.isArray(cur.groundedUpdates))
            || (cur.cognitions !== undefined && !Array.isArray(cur.cognitions))) {
            throw new Error(
                `提交事务日志形状损坏（${p.commitJournal}）：内容不是有效的提交意图（缺 chapter 等字段）——`
                + '请人工核对该文件：确认无用后删掉它再继续；不确定就留着（下次提交仍会响亮提示，不会静默覆盖）。',
            );
        }
        const same = cur.chapter === mine.chapter
            && (cur.minVersion ?? null) === (mine.minVersion ?? null)
            && JSON.stringify(cur.groundedUpdates ?? []) === JSON.stringify(mine.groundedUpdates ?? [])
            && JSON.stringify(cur.cognitions ?? []) === JSON.stringify(mine.cognitions ?? []);
        if (same) return true;   // 重放重入：意图已在盘上且就是这一笔
        throw new Error(
            `同书已有在飞提交意图（第${cur.chapter}章）——并发写章/提案同时提交了：`
            + '先核对账本再重试，不要在别人提交中途插队',
        );
    }
    try {
        await io.writeJsonAtVersion(p.commitJournal, {
            chapter, at: now, groundedUpdates, cognitions,
            pid: process.pid,
            ...(Number.isInteger(minVersion) ? { minVersion } : {}),
        }, version);
    } catch (error) {
        throw new Error(`提交意图落盘冲突（同书并发提交？）：${String(error?.message ?? error)}——先核对账本再重试`);
    }
    // 登记在飞（写盘成功之后才登记：盘上没有意图就不该占位）。
    if (typeof book === 'string' && book !== '') {
        // expiresAt 是兜底：提交路径万一漏了 releaseCommitIntent，在飞登记也不会
        // 永久占位（5 分钟后按「已死」处理）——否则一次异常就把书写死。
        inFlight.set(book, {
            chapter, at: now, owner: `pid${process.pid}`,
            expiresAt: Date.now() + IN_FLIGHT_TTL_MS,
        });
    }
    return true;
}

/**
 * 清意图（账本全部落盘后）。
 * ⚠️ 无版本守卫的写：并发下可能覆盖掉另一笔尚未清的意图——这是**已知残留风险**，
 *    后果只是「多一次幂等重放」（恢复时同值跳过），不丢数据。
 */
export async function clearCommitIntent(io, p) {
    await io.writeJson(p.commitJournal, null);
}

/**
 * 清意图但**不许抛**：清失败绝不能把「正文/账本都已落盘」的成功报成失败。
 * 残留的意图下一次恢复会幂等清掉（applyFactUpdates 同值跳过、认知按行键去重）。
 * @returns {boolean} true = 清掉了；false = 清失败（已留审计行）
 */
export async function safeClearCommitIntent(io, p, { book = null, chapter = null, note = '' } = {}) {
    try {
        await clearCommitIntent(io, p);
        if (typeof book === 'string' && book !== '') inFlight.delete(book);
        return true;
    } catch (error) {
        // 旁证：清不掉不是静默——审计行 + 提示都在，残留意图下次提交会被幂等清掉。
        try {
            await audit(io, p, 'commit-journal/clear_failed', { chapter, error: String(error?.message ?? error) });
        } catch { /* 旁证失败也不掩盖主问题 */ }
        return false;
    }
}

/** 把一笔 pending 增量记成 hard 债（冲突时用：账目可见，作者核对后结清）。 */
async function recordConflictDebt(io, p, chapter, message) {
    const debt = makeDebt({
        code: 'commit-journal-conflict',
        message,
        chapter,
        ts: new Date().toISOString(),
    });
    await updateJson(io, p.meta, (cur) => {
        if (cur === undefined || cur === null || typeof cur !== 'object') return undefined;
        const latest = cur;
        const key = String(chapter);
        const existing = Array.isArray(latest.quality?.debts?.[key]) ? latest.quality.debts[key] : [];
        // 同章同码只留一条（重复恢复不许把债表堆成山）
        const merged = [...existing.filter((d) => d?.code !== debt.code), debt];
        latest.quality = {
            ...(latest.quality ?? {}),
            debts: accumulateDebt(latest.quality?.debts, chapter, merged),
        };
        latest.updatedAt = new Date().toISOString();
        return { value: latest, result: latest };
    });
}

/**
 * 恢复未完成的提交意图。返回显形说明数组（空 = 无事发生）。
 *
 * 章是否入索引一律**重读盘上 novel.json**（不信调用方快照——批量路径同一本 novel
 * 贯穿整批，快照可能比盘上旧，会把「已落盘」误判成「崩溃在落盘前」）。
 */
export async function recoverCommitJournal({ io, p, book = null }) {
    let intent = null;
    try {
        intent = await io.readJson(p.commitJournal);
    } catch (error) {
        // 读不出来 ≠ 没有意图：损坏/空文件必须响亮失败。吞成 null = 崩溃窗口里
        // 那笔账本增量永久静默丢失——正是本机制存在的理由。
        throw new Error(
            `提交事务日志读不出来（${p.commitJournal}）：${String(error?.message ?? error)}——`
            + '它记着上次没落盘的账本增量。请人工核对该文件：确认无用后删掉它再继续；'
            + '不确定就留着（下次提交仍会响亮提示，不会静默跳过）。',
        );
    }
    if (intent === null) return [];
    if (typeof intent !== 'object' || Array.isArray(intent) || !Number.isInteger(intent.chapter)
        || (intent.groundedUpdates !== undefined && !Array.isArray(intent.groundedUpdates))
        || (intent.cognitions !== undefined && !Array.isArray(intent.cognitions))) {
        throw new Error(
            `提交事务日志形状损坏（${p.commitJournal}）：内容不是有效的提交意图（缺 chapter 等字段）——`
            + '请人工核对该文件：确认无用后删掉它再继续；不确定就留着（下次提交仍会响亮提示，不会静默跳过）。',
        );
    }
    const { chapter, groundedUpdates = [], cognitions = [], at: now } = intent;

    // 章是否入索引：读**盘上** novel.json（调用方的快照不作数）。
    const diskNovel = await io.readJson(p.meta).catch(() => null);
    const rec = diskNovel?.chapters?.[String(chapter)];
    // 提案应用的意图带 minVersion：新版本没落索引 = 正文还是旧稿，账本不许先行。
    const indexed = rec !== undefined
        && !(Number.isInteger(intent.minVersion) && (rec.latest ?? 0) < intent.minVersion);

    if (!indexed) {
        // 「章不在索引」有两种可能：真崩溃（该丢弃）或**另一笔提交正在飞**（丢弃=静默丢账本）。
        // 判据：同一进程看「在飞登记表」，跨进程看「写入者进程是否还活着」。
        const mine = intent.pid === process.pid;
        const entry = (typeof book === 'string' && book !== '') ? inFlight.get(book) : undefined;
        const alive = mine
            ? (entry !== undefined && (entry.expiresAt ?? 0) > Date.now())
            : pidAlive(intent.pid);
        const age = Date.now() - (Date.parse(String(intent.at ?? '')) || 0);
        if (alive && (age < STALE_MS || age < 0)) {
            throw new Error(
                `第${chapter}章的提交事务日志还在——${mine ? '本书还有一笔提交在本进程内进行中' : `写入它的进程（pid ${intent.pid}）仍活着`}，`
                + '多半是另一笔写章/提案应用正在飞。等它结束再提交；'
                + '若确认那个提交已经没了，删掉 ' + p.commitJournal + ' 再重试。',
            );
        }
        // 真崩溃（写入者进程已死，或意图已陈旧）→ 作废：账本不许先于正文落账。
        await safeClearCommitIntent(io, p, { chapter });
        await audit(io, p, 'commit-journal/discarded', { chapter, pid: intent.pid ?? null });
        return [`发现第${chapter}章未完成的提交意图，但该章未入索引（上次提交崩溃在落盘前）——意图已作废，账本未动`];
    }

    try {
        if (groundedUpdates.length > 0) {
            await updateJson(io, p.facts, (cur) => {
                const re = applyFactUpdates(Array.isArray(cur) ? cur : [], groundedUpdates, { chapter, now });
                if (re.conflicts.length > 0) throw new Error(re.conflicts.map((c) => c.reason).join('；'));
                return re.added.length > 0 ? { value: re.facts } : undefined;
            });
        }
        if (cognitions.length > 0) {
            await updateJson(io, p.cognition, (cur) => {
                const base = Array.isArray(cur) ? cur : [];
                const seen = new Set(base.map((r) => [r?.subject, r?.verb, r?.info, r?.chapter].join('\u0000')));
                const fresh = cognitions.map((r) => ({ chapter, ts: now, ...r })).filter((r) => {
                    const k = [r.subject, r.verb, r.info, r.chapter].join('\u0000');
                    if (seen.has(k)) return false;
                    seen.add(k);
                    return true;
                });
                return fresh.length > 0 ? { value: [...base, ...fresh] } : undefined;
            });
        }
    } catch (error) {
        // 冲突**不锁死全书**：把 pending 增量转成一条 hard 债（人工复核清单置顶）+
        // 审计行，然后清日志。机器通道会被 hard 债挡住（这是 hard 档的语义），
        // 人工保存通道照旧——书继续写得动，账目也看得见。
        const pending = summarizeUpdates(groundedUpdates);
        const reason = String(error?.message ?? error);
        await recordConflictDebt(io, p, chapter,
            `第${chapter}章的待落账增量与账本现值冲突（提交事务日志恢复重放时命中）：${reason}`
            + `——待落账：${pending}。请核对正文后决定：接受账本现值（面板「已核对，结清」）或手工补录（novel_ledger update / 直接改账本）。`);
        await audit(io, p, 'commit-journal/conflict', { chapter, pending, reason });
        await safeClearCommitIntent(io, p, { chapter });
        return [`第${chapter}章的待落账增量与账本现值冲突，已记一条 hard 债并清掉事务日志——请在锻炉面板核对后结清`];
    }
    await safeClearCommitIntent(io, p, { chapter });
    await audit(io, p, 'commit-journal/recovered', { chapter });
    return [`已恢复第${chapter}章上次提交未落盘的账本增量（提交事务日志重放）`];
}
