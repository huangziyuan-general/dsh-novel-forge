// lib/waivers.js — 门禁豁免台账（纯函数，零 io，零模型调用）。
//
// 借鉴两家同时指出的缺口：dsh-novel-fanfic 的 deltas suppress（作者声明过某类
// finding，同类不再按原著报错）与 story-skills 的 continuity/exemptions.md
// （「Jonas 真遇见了鬼 → 记例外，checker 不再报」）。本仓对应形态：
//
// 写章链 12 维内容门禁的 warning 类 finding 此前**没有豁免通道**——同一处「有意为之」
// 的结构性写法（角色真失忆、某场景刻意不用称谓、欠账章过渡期）每章都被点名，
// 作者只能改稿或忍着。豁免 = 作者显式登记的「这条信号我知道、我接受，别再重复报」，
// 是**数据不是自觉**：可审计（行内带理由+生效章+来源码）、有界（每维度上限）、
// 默认不存在（没登记 = 门禁行为与旧版完全一致，旧书零回归）。
//
// 纪律（与 canon-locks 同档）：
//   - 只豁免 **warning** 类；blocking 永远不接受豁免（拦就是拦，要放行走既有 force
//     通道——那留审计+hard 债，与本台账不同源）；
//   - 一行一个 (维度 code, 指纹 fingerprint)，作用域=全书（暂不做按章范围——
//     按章豁免的判据需要正文定位，收益配不上复杂度）；
//   - 指纹由登记者给（warning 的确定性键，如 stale-state 的「实体·键」、
//     debt-unanswered 的伏笔 id）——不发明第二套自动指纹算法，登记即作者的责任。

import { normEvidence } from './ledger.js';

/** 消息归一（空白全删、取前 60 字）——指纹的「其它 code」兜底档与隐式匹配共用。 */
const norm = (s) => normEvidence(String(s ?? '')).slice(0, 60);

export const WAIVER_STATUSES = ['active'];

/** 每维度豁免行上限（防台账变垃圾桶：同类 finding 反复登记 = 判据有问题，该修判据）。 */
export const WAIVERS_PER_CODE_LIMIT = 8;
/** 总行数上限。 */
export const WAIVERS_TOTAL_LIMIT = 40;

/**
 * 解析多行豁免文本：行式「code|fingerprint|理由」（理由可省，code/fingerprint 必填；
 * code 是内容门禁的 finding code，如 stale-state / debt-unanswered / hidden-character-leaked）。
 * @returns { waivers: Array<{code, fingerprint, reason}>, errors: string[] }
 *   坏行进 errors 不炸整批（同 canon-locks 台账口径）。
 */
export function parseWaiverLines(text) {
    const lines = String(text ?? '').split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l !== '' && !l.startsWith('#'));
    const waivers = [];
    const errors = [];
    for (const line of lines) {
        const parts = line.split('|').map((s) => s.trim());
        const [code, fingerprint, reason = ''] = parts;
        if (code === undefined || code === '' || fingerprint === undefined || fingerprint === '') {
            errors.push(`行不完整（code|fingerprint 两段必填）：${line.slice(0, 40)}`);
            continue;
        }
        waivers.push({ code, fingerprint, reason });
    }
    return { waivers, errors };
}

/** 台账合并（add + remove 共用，同 canon-locks 的 reconcile 纪律）。 */
export function reconcileWaivers(existing, addText, removeText) {
    const base = Array.isArray(existing)
        ? existing.filter((w) => w !== null && typeof w === 'object' && typeof w.code === 'string' && typeof w.fingerprint === 'string')
        : [];
    const { waivers: added, errors: addErrors } = parseWaiverLines(addText);
    const { waivers: removedKeys, errors: removeErrors } = parseWaiverLines(removeText ?? '');
    const removeSet = new Set(removedKeys.map((w) => `${w.code}\u0000${w.fingerprint}`));
    const out = [];
    const seen = new Map();
    for (const w of base) {
        const k = `${w.code}\u0000${w.fingerprint}`;
        if (removeSet.has(k)) continue;
        if (!seen.has(k)) out.push(w);
        seen.set(k, true);
    }
    for (const w of added) {
        const k = `${w.code}\u0000${w.fingerprint}`;
        if (removeSet.has(k)) continue;
        if (seen.has(k)) continue; // 已存在 = 幂等
        out.push(w);
        seen.set(k, true);
    }
    // added 语义 = 真正新增的键（existing 里已存在的同键不算——台账幂等口径，同 canon-locks）。
    const baseKeys = new Set(base.map((w) => `${w.code}\u0000${w.fingerprint}`));
    const addedCount = added.filter((w) => !baseKeys.has(`${w.code}\u0000${w.fingerprint}`)).length;
    const errors = [...addErrors, ...removeErrors];
    if (out.length > WAIVERS_TOTAL_LIMIT) {
        errors.push(`豁免总数 ${out.length} 超过 ${WAIVERS_TOTAL_LIMIT} 行上限——豁免不是垃圾桶，先清掉一批旧的再登记`);
    }
    // 每维度上限
    const perCode = new Map();
    for (const w of out) perCode.set(w.code, (perCode.get(w.code) ?? 0) + 1);
    for (const [code, n] of perCode) {
        if (n > WAIVERS_PER_CODE_LIMIT) errors.push(`维度 ${code} 已有 ${n} 条豁免（上限 ${WAIVERS_PER_CODE_LIMIT}）——同类反复豁免说明判据本身有问题，先修判据`);
    }
    return { waivers: out, added: addedCount, removed: removeSet.size, errors };
}

/** 台账读面（容错，同 canonLocksOf 口径）。 */
export function waiversOf(raw) {
    const list = Array.isArray(raw) ? raw : [];
    const valid = list.filter((w) => w !== null && typeof w === 'object' && typeof w.code === 'string' && typeof w.fingerprint === 'string');
    return { waivers: valid, corrupted: list.length - valid.length };
}

/**
 * 豁免过滤（写章链 contentGate 返回后、warnings 进 softWarnings 前调用）：
 * warning finding 的 code + 指纹命中 active 豁免 → 从 warnings 里拿掉，返回
 * { warnings: 过滤后, waived: 被豁免的条数, waivedItems: [{code, fingerprint}] }。
 *
 * 指纹匹配口径（按 code 分档，各档取 finding 行里**确定性的稳定键**）：
 *   · stale-state           → 「entity·key」
 *   · debt-unanswered       → 命中的伏笔 id 列表（全命中才算豁免——部分命中仍报）
 *   · hidden-character-*    → 人物名
 *   · 其它 code             → 豁免行的 fingerprint 直接匹配 finding 的 message 前 60 字归一
 *     （宽兜底档：没单独写判据的维度靠登记者把指纹写成 message 里的稳定词组）
 *
 * blocking 项**永不**进这个通道（调用方只传 cgate.warnings，纪律写死在调用点）。
 */
export function applyWaivers(warnings, waivers, ctx = {}) {
    const byCode = new Map();
    for (const w of waivers) {
        if (!byCode.has(w.code)) byCode.set(w.code, new Set());
        byCode.get(w.code).add(w.fingerprint);
    }
    const kept = [];
    const waivedItems = [];
    for (const w of warnings ?? []) {
        const fp = waiverFingerprintOf(w, ctx);
        const codes = byCode.has(w.code) ? [w.code] : [];
        const hit = codes.length > 0 && codes.some((c) => {
            const set = byCode.get(c);
            // 全命中语义：finding 指纹是数组（debt-unanswered 的多伏笔）时须全在集合里
            if (Array.isArray(fp)) return fp.every((x) => set.has(x));
            return set.has(fp);
        });
        if (hit) waivedItems.push({ code: w.code, fingerprint: Array.isArray(fp) ? fp.join(',') : fp });
        else kept.push(w);
    }
    return { warnings: kept, waived: waivedItems.length, waivedItems };
}

/** 找单条 warning 的指纹（供 applyWaivers）。ctx.facts 用于 stale-state 的 entity·key。 */
function waiverFingerprintOf(w, ctx) {
    switch (w.code) {
        case 'stale-state': {
            // 指纹 = 展示形「实体·键」（与 finding 消息同形）——作者登记 waiver 时写
            // 「沈九·境界」即可命中；若写成了内部分隔 \u0000 也归一回展示形再比。
            const m = /「(.+?)·(.+?)」的旧值/.exec(w.message ?? '');
            const raw = m ? `${m[1]}\u0000${m[2]}` : norm(w.message);
            return String(raw).replace(/\u0000/g, '·');
        }
        case 'debt-unanswered': {
            // 消息格式（content-gate.js 单一来源）：「第F1、F2号伏笔已到期未回收……」
            // ——顿号枚举 + 末尾一个「号伏笔」。抓「第…号伏笔」之间的全部 id。
            const msg = w.message ?? '';
            const m = /第(.+?)号伏笔/.exec(msg);
            if (m) return m[1].split(/[,、]/).map((s) => s.trim()).filter((s) => s !== '');
            return norm(msg);
        }
        case 'hidden-character-single-name': {
            // 注意：hidden-character-leaked（多字名泄底）是 **blocking**——拦项不走豁免
            // 通道（要放行用 force+审计，且先把人物移出 hidden）。这里只有单字名
            // 人工复核档（warning）可被豁免。
            const m = /「(.+?)」/.exec(w.message ?? '');
            return m ? m[1] : norm(w.message);
        }
        default:
            return norm(w.message);
    }
}
