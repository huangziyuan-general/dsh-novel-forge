// lib/promise-state.js — 承诺书条目状态机（纯函数，零 IO、零模型调用）。
//
// 存在理由：承诺书此前只有「整段硬注入」一种状态——故事已经收束了，承诺书里
// 「两章之内查清某件旧案真相」还在每章简报里硬注入，与新剧情互相矛盾
// （真机实测：第 3 章续写时这句话和新线打架）。插件当时只有 promise_review（要
// 有人主动调），没有状态机——承诺兑现与否，全靠人记得去勾。
//
// 口径（三态，机器可判）：
//   · fulfilled（已兑现）：作者在承诺条目上**显式标记**（行首 `[x]`/`[✓]`，或行尾
//     「（已兑现）」「（已收束）」）→ 该条**不再硬注入**（已完成的承诺不约束新章）。
//   · overdue（逾期未兑现）：条目自带期限（「N 章之内」「前 N 章」「N 章前」），
//     写第 N 章时期限已过且**没有**兑现标记 → 机器点名：要么补标记，要么它就是欠账。
//   · pending（待兑现）：其余。
//
// 为什么「兑现」要作者标记而不是机器判定：机器判不出「这一章算不算查清了真相」
// （那是语义判断，词频判定会把同名同姓的字当兑现）。机器只判**期限**这类硬事实，
// 兑现与否归作者——与 canon-locks 同一条纪律：作者主权。
//
// 纯函数（AGENTS.md 不变量 2）：输入输出皆数据。

/** 已兑现标记（行首勾选或行尾括注）。 */
const FULFILLED_MARKERS = [
    /^\s*\[[xX✓√]\]/,
    /[（(]\s*已兑现\s*[）)]/,
    /[（(]\s*已收束\s*[）)]/,
    /[（(]\s*已完成\s*[）)]/,
];

/** 期限写法：「N 章之内」「N章以内」「前 N 章」「N 章前」「N 章内」。 */
const DEADLINE_RE = /(?:(?:前\s*)(\d+|[一二三四五六七八九十百千零〇两]+)\s*章|(\d+|[一二三四五六七八九十百千零〇两]+)\s*章\s*(?:之内|以内|内|前))/;

/** 中文数字字符表（到千位；期限够用）。 */
const CN_DIGITS = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const CN_UNITS = { 十: 10, 百: 100, 千: 1000 };
/** 中文数字 → 阿拉伯数字（只覆盖 1–9999，够期限用）。 */
export function cnToNumber(s) {
    const t = String(s ?? '').trim();
    if (t === '') return null;
    if (/^\d+$/.test(t)) return Number.parseInt(t, 10);
    let total = 0;
    let num = 0;
    let seen = false;
    for (const ch of t) {
        if (CN_DIGITS[ch] !== undefined) {
            num = CN_DIGITS[ch];
            seen = true;
        } else if (CN_UNITS[ch] !== undefined) {
            // 单独「十」= 10（「十二」= 12）；其余「三十」= 3×10
            total += (num === 0 ? 1 : num) * CN_UNITS[ch];
            num = 0;
            seen = true;
        } else {
            return null;
        }
    }
    const n = total + num;
    return seen && n >= 1 ? n : null;
}

/** 一条承诺是否被标记为已兑现（纯函数）。 */
export function isFulfilledMarked(text) {
    return FULFILLED_MARKERS.some((re) => re.test(String(text ?? '')));
}

/** 一条承诺的期限章号（没写期限 → null；纯函数）。 */
export function deadlineChapterOf(text) {
    const m = DEADLINE_RE.exec(String(text ?? ''));
    if (m === null) return null;
    const n = cnToNumber(m[1] ?? m[2]);
    return n !== null && n >= 1 ? n : null;
}

/**
 * 解析承诺书里的**条目**（承诺清单/自由散文段落都算条目）。
 *
 * 解析口径：Markdown 标题分段；标题下的列表项（- / * / 1.）各自成条；
 * 标题下的连续非空段落各自成条（一句一条）。
 * @returns [{ text, heading, line, fulfilled, deadline }]
 */
export function parsePromiseClauses(markdown) {
    const lines = String(markdown ?? '').split(/\r?\n/);
    const clauses = [];
    let heading = '';
    let buffer = [];
    const flush = () => {
        const t = buffer.join(' ').trim();
        buffer = [];
        if (t === '') return;
        clauses.push({
            text: t,
            heading,
            line: -1, // 非列表段落没有单行归属（渲染时按整段处理）
            fulfilled: isFulfilledMarked(t),
            deadline: deadlineChapterOf(t),
        });
    };
    lines.forEach((raw, idx) => {
        const line = raw.trim();
        if (line === '') { flush(); return; }
        if (/^#{1,6}\s/.test(line)) { flush(); heading = line.replace(/^#{1,6}\s*/, '').trim(); return; }
        const m = /^(?:[-*+]|\d+[.、])\s+(.*)$/.exec(line);
        if (m !== null) {
            flush();
            const text = m[1].trim();
            clauses.push({
                text,
                heading,
                line: idx,
                fulfilled: isFulfilledMarked(text),
                deadline: deadlineChapterOf(text),
            });
            return;
        }
        buffer.push(line);
    });
    flush();
    return clauses;
}

/**
 * 状态机：给每条承诺算当前状态。
 * @param clauses parsePromiseClauses 的结果
 * @param chapter 当前章号（判定「期限已过」用）
 * @returns [{ text, heading, fulfilled, deadline, status }] status ∈ fulfilled|overdue|pending
 */
export function promiseClauseStates(clauses, { chapter = 0 } = {}) {
    const c = Number.isInteger(chapter) ? chapter : 0;
    return (Array.isArray(clauses) ? clauses : []).map((cl) => {
        const deadline = Number.isInteger(cl?.deadline) ? cl.deadline : null;
        let status = 'pending';
        if (cl?.fulfilled === true) status = 'fulfilled';
        else if (deadline !== null && c > deadline) status = 'overdue';
        return { ...cl, status };
    });
}

/**
 * 渲染给写前简报硬注入的承诺书正文：**已兑现的条目撤下**（不再约束新章）。
 *
 * 撤下的方式：按行号过滤（列表项撤整行；段落条目撤整段——段落以整块文本登记，
 * line=-1 时按文本匹配撤掉）。其余原样保留（承诺书是作者文档，插件不改写它）。
 *
 * @returns { text, withdrawn:[{text,status}] } withdrawn = 被撤下的条目（供告警/留痕）
 */
export function renderPromiseForInjection(markdown, states) {
    const raw = String(markdown ?? '');
    const list = Array.isArray(states) ? states : [];
    const done = list.filter((s) => s?.status === 'fulfilled');
    if (done.length === 0) return { text: raw, withdrawn: [] };
    const doneTexts = new Set(done.map((s) => String(s.text ?? '')));
    const lines = raw.split(/\r?\n/);
    const kept = lines.filter((ln, idx) => {
        const t = ln.trim();
        if (t === '') return true;
        const m = /^(?:[-*+]|\d+[.、])\s+(.*)$/.exec(t);
        if (m !== null) return !doneTexts.has(m[1].trim());
        return !doneTexts.has(t);
    });
    // 段落条目（line=-1）：整段文本可能跨行——按整块匹配撤掉
    let text = kept.join('\n');
    for (const s of done) {
        if (s.line === -1) {
            const t = String(s.text ?? '').trim();
            if (t !== '') text = text.split(t).join('');
        }
    }
    text = text.replace(/\n{3,}/g, '\n\n').trim();
    return { text, withdrawn: done };
}
