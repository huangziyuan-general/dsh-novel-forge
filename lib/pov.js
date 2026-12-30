// lib/pov.js — 叙述视角判据（纯函数，零 token）。
//
// 要消灭的故障（真机实测，第 2 章）：第一人称稿里，叙述写进了**别人**的心里——
//   「他没点灯——他大概以为这屋里没人」「他以为是查夜」
// 而插件的确定性判据**全绿**：内容门禁 14 维 0 finding、去 AI 味 3/100「清爽」、
// 文风六维 3 章全部 in_band。门禁原本只有「人称混用」一维（第一/第三人称并存），
// 看不见「叙述越权」——用户抱怨的「上帝视角」正落在这条盲区里。
//
// 口径（刻意保守，宁漏不误——误报会把作者推向「删掉正确的写法」）：
//   · 只判**叙述**（引号台词剥离；台词里的合法用法不算）；
//   · 只在**能确定视角**时判：第一人称（正文里「我」是叙述者），
//     或**声明了视角人物**的第三人称（契约 pov 字段 / novel.json 主角字段）；
//   · 句子里出现「我」的一律不报——「我猜他大概不知道」是叙述者的推测，
//     限知视角下合法；「他大概以为这屋里没人」才是越权；
//   · 否定式（不知道/没想过）不报：网文里「他不知道的是……」是有意的旁白装置。
//
// 纯函数（AGENTS.md 不变量 2）：零 IO、零取钟。

import { maskQuotedText } from './quotes.js';

/** 人称代词（句边界补 ASCII !?）——与内容门禁的「人称混用」维度同源，单一实现。 */
export const FIRST_PERSON_RE = /(?:^|[。！？…!?\n])\s*我(?!们)/;
export const THIRD_PERSON_RE = /(?:^|[。！？…!?\n])\s*(?:他|她)(?!们)/;

/** 叙述里「断言他人内心」的动词（认知/情感类）。 */
export const MENTAL_VERBS = [
    '知道', '以为', '觉得', '明白', '记得', '想起', '琢磨', '怀疑', '相信',
    '希望', '盘算', '笃定', '确信', '担心', '舍不得', '惦记', '后悔', '庆幸',
    '意识到', '察觉', '打算', '决定', '寻思', '猜到', '料到', '深知', '以为自己',
];

/** 否定前缀：否定式不判（见文件头口径）。 */
const NEGATION_CHARS = new Set(['不', '没', '未', '甭', '莫']);

/**
 * 本章的视角（纯函数）。
 *
 * 口径按「越可靠越靠前」取：
 *   ① 契约的**数据字段** pov / povMode（作者显式声明，代码可查）；
 *   ② 契约 notes 里的人称声明（「第一人称视角锁定主角名」——插件自己的 skill 要求
 *      模型这么写，但它仍是自由文本，只能当兜底）；
 *   ③ novel.json 的主角字段；
 *   ④ 正文兜底：叙述里出现「我」≥3 次 → 第一人称。
 *
 * @param inputs { content, contract, castNames, protagonist }
 *   content     —— 本章正文
 *   contract    —— 本章场景契约（可带 pov / povMode 字段，notes 是自由文本）
 *   castNames   —— 本章出场人物名（用于推断叙述者）
 *   protagonist —— novel.json 的主角/视角人物（protagonistNameOf 的产物）
 * @returns {{mode:string, narrator:string, source:string}}
 *   mode    —— 'first' | 'third'
 *   narrator—— 视角人物名（空串＝不知道；第一人称下推断不出就不豁免、不判越权）
 *   source  —— 'contract' | 'notes' | 'novel' | 'inferred' | ''（怎么知道的，给作者看）
 */
export function povOf({ content = '', contract = null, castNames = [], protagonist = null } = {}) {
    const text = String(content ?? '');
    const narration = maskQuotedText(text);
    const notes = String(contract?.notes ?? '');
    const declaredName = String(contract?.pov ?? '').trim();
    const declaredMode = contract?.povMode === 'third' ? 'third'
        : (contract?.povMode === 'first' ? 'first' : '');
    let mode = declaredMode;
    let source = declaredName !== '' ? 'contract' : '';
    if (mode === '') {
        if (/第一人称|一人称|1人称/.test(notes)) mode = 'first';
        else if (/第三人称|三视角/.test(notes)) mode = 'third';
        else {
            const first = (narration.match(/我(?!们)/g) ?? []).length;
            mode = first >= 3 ? 'first' : 'third';
        }
        // 注意：这里的 mode 是**推断/notes 得出**，不代表 narrator 的来源——
        // 不能把 `source`（上文按 declaredName 记的 'contract'）清掉。
    }
    let narrator = declaredName;
    if (narrator === '' && notes !== '') {
        // 人称声明**紧邻**的人物名才算视角人物（「第一人称视角锁定主角名」）——
        // notes 里别处提到的人（被隐藏的人物、对手）不算数。
        const at = notes.search(/第一人称|一人称|第三人称/);
        if (at >= 0) {
            const win = notes.slice(at, at + 16);
            const hit = (castNames ?? []).find((n) => {
                const t = String(n ?? '').trim();
                return t !== '' && win.includes(t);
            });
            if (hit !== undefined) {
                narrator = String(hit).trim();
                source = 'notes';
            }
        }
    }
    if (narrator === '' && protagonist !== null && protagonist !== undefined) {
        narrator = String(protagonist).trim();
        if (narrator !== '') source = 'novel';
    }
    // 第一人称且没人声明视角人物：从「本章出场人物里唯一没在正文出现过的名字」推断——
    // 第一人称稿里叙述者用「我」，本名自然不出现（真机第 3 章：主角名 0 次）。
    if (narrator === '' && mode === 'first') {
        const absent = (castNames ?? []).filter((n) => String(n ?? '').trim() !== '' && !text.includes(String(n).trim()));
        if (absent.length === 1) {
            narrator = String(absent[0]).trim();
            source = 'inferred';
        }
    }
    return { mode, narrator, source };
}

/** 句子里最早出现的「内心断言」动词（否定式不算；同位置取表中先出现的词）。 */
function findMentalVerb(clause) {
    let best = null;
    for (const verb of MENTAL_VERBS) {
        let from = 0;
        while (from <= clause.length) {
            const at = clause.indexOf(verb, from);
            if (at < 0) break;
            // 否定判据看动词前 3 个字（「不会知道」「并没有意识到」里否定词不在紧邻一位）
            const before = clause.slice(Math.max(0, at - 3), at);
            if (![...before].some((ch) => NEGATION_CHARS.has(ch))) {
                if (best === null || at < best.index) best = { verb, index: at };
                break;
            }
            from = at + 1;
        }
    }
    return best;
}

/** 动词之前最近的主体（自己 / 人名 / 代词）。 */
function nearestSubject(before, castNames, narrator) {
    const cands = [];
    const self = String(narrator ?? '').trim();
    if (self !== '') cands.push({ text: self, kind: 'self', at: before.lastIndexOf(self) });
    for (const n of castNames ?? []) {
        const t = String(n ?? '').trim();
        if (t === '' || t === self) continue;
        cands.push({ text: t, kind: 'name', at: before.lastIndexOf(t) });
    }
    for (const p of ['他', '她']) cands.push({ text: p, kind: 'pronoun', at: before.lastIndexOf(p) });
    const hit = cands.filter((c) => c.at >= 0).sort((a, b) => b.at - a.at)[0];
    return hit ?? null;
}

/**
 * 叙述越权清单（纯函数）：叙述里断言了**非视角人物**的内心。
 *
 * @param inputs { content, pov, castNames }
 * @returns {Array<{subject,verb,clause,line}>}
 */
export function povIntrusions({ content = '', pov = null, castNames = [] } = {}) {
    if (pov === null) return [];
    const mode = String(pov.mode ?? '');
    const narrator = String(pov.narrator ?? '').trim();
    // 第三人称且没声明视角人物：代词无法归属，判了必误报 → 不判。
    if (mode !== 'first' && narrator === '') return [];
    const out = [];
    const lines = String(content ?? '').split('\n');
    for (let li = 0; li < lines.length; li += 1) {
        const narration = maskQuotedText(lines[li]);
        const clauses = narration.split(/[，。！？；：\n、]/).map((s) => s.trim()).filter((s) => s !== '');
        for (const cl of clauses) {
            if (cl.includes('我')) continue;            // 叙述者自己参与 → 合法推测
            const v = findMentalVerb(cl);
            if (v === null) continue;
            const subject = nearestSubject(cl.slice(0, v.index), castNames, narrator);
            if (subject === null) continue;
            if (subject.kind === 'self') continue;        // 视角人物自己的内心 → 合法
            if (subject.kind === 'pronoun' && mode !== 'first') continue;
            out.push({ subject: subject.text, verb: v.verb, clause: cl, line: li + 1 });
        }
    }
    return out;
}

/**
 * 视角豁免的覆盖率要素（纯函数）。
 *
 * 第一人称章里，**叙述者本人**的名字不该被要求逐字出现在正文里——第一人称写的是
 * 「我」，把本名塞进正文反而破坏视角。真机实测：第 3 章正文里「主角名」0 次，
 * 门禁却报「细纲声明的要素字面未逐字出现：主角名、某地名」——前者是假阳性，
 * 而按告警去「补上主角名」会把第一人称稿改成第三人称。
 *
 * @returns {{terms:string[], exempt:string[]}}
 */
export function povCoverageExempt({ terms = [], pov = null } = {}) {
    const narrator = String(pov?.narrator ?? '').trim();
    if (pov === null || pov.mode !== 'first' || narrator === '') {
        return { terms: [...terms], exempt: [] };
    }
    const exempt = terms.filter((t) => t === narrator);
    return { terms: terms.filter((t) => t !== narrator), exempt };
}