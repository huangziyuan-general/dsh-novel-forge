// lib/writing-rules.js — 书级写法规则台账（纯函数，零 token）。
//
// 八维判据词库是**全局静态**的——作者没法给「自己的书」定写法规矩（「本书绝不用
// 『嘴角勾起』」「鼓励短句节奏」这类书级纪律没有落点）。本模块补这个缺口：每本书
// 一份规则台账（设定/写法规则.json，与 facts 同构），作者登记「禁止/风险/鼓励」三类
// 规则；检测面是**确定性计数**（规则自带检测词，纯本地，口径同八维——不进八维分），
// 注入面把规则的修正方向进写章简报当「写法规则（本书纪律）」段，判定面进内容门禁⑭维：
// forbidden 命中 ≥1 → blocking 拒稿（force 放行→审计+hard 债 write-rule-forced），
// risk 成片 ≥2 → warning + 近 3 章 ≥2 章批次债（write-rule-risk），encourage 只进简报推荐位。
//
// 纪律（与 style-whitelist 同源）：
//   · 台账按书隔离（不跨书继承），逐字匹配（检测词不模糊）；
//   · 判定单一实现在本模块（writingRulesGateHits / writingRulesRiskDebtItems），
//     content-gate 与提交链只消费不抄——拦截语义经 content-gate ⑭维落地；
//   · 规则行是结构化的（名称|类型|严重度|检测词|修正方向），不是自由文本——
//     解析失败响亮报错，不静默吞行。

import { nextSuffixedId } from './versioning.js';
// 词面计数单一实现（noai.js 的 countAll = indexOf 非重叠）——
// 「全项目单一计数器」纪律；本文件此前抄的第二份已删。
import { countAll } from './noai.js';

/** 规则三态：禁止（命中进⑭维 blocking 拒稿）/ 风险（成片进 warning + 批次债）/ 鼓励（只计数与注入，不罚缺失）。 */
export const RULE_TYPES = Object.freeze(['forbidden', 'risk', 'encourage']);

/** 严重度（报告口径排序用；不改拦不拦——拦截语义永远归门禁）。 */
export const RULE_SEVERITIES = Object.freeze(['low', 'medium', 'high']);

/** 台账行形状（落盘 JSON 数组元素）。id 自增 R1/R2…；name 是唯一业务键。 */
export function validRuleRow(r) {
    return r !== null && typeof r === 'object'
        && typeof r.id === 'string' && r.id !== ''
        && typeof r.name === 'string' && r.name.trim() !== ''
        && RULE_TYPES.includes(r.type)
        && RULE_SEVERITIES.includes(r.severity)
        && Array.isArray(r.patterns);
}

/**
 * 解析多行规则文本（rules_add 的 text 参数）。
 * 行式：`名称|类型|严重度|检测词1,检测词2|修正方向`——竖线分五段，检测词逗号/顿号分隔，
 * 后两段可缺省（类型默认 risk、严重度默认 medium、修正方向默认空）。
 * 检测词：forbidden/risk 必须至少一个（确定性计数靠它）；encourage 可不填（鼓励类
 * 是纯文字纪律，只走注入面不罚命中，缺检测词合法）。
 * @returns {{ rules: object[], errors: string[] }}（逐行校验，坏行进 errors 不炸整批）
 */
export function parseWritingRulesText(raw) {
    const lines = String(raw ?? '').split(/\r?\n/).map((l) => l.trim());
    const rules = [];
    const errors = [];
    lines.forEach((line, i) => {
        if (line === '' || line.startsWith('#')) return;
        const parts = line.split('|').map((s) => s.trim());
        const [name, typeRaw, severityRaw, patternsRaw, instruction] = parts;
        if (!name) { errors.push(`第${i + 1}行缺名称：${line.slice(0, 40)}`); return; }
        const type = typeRaw || 'risk';
        if (!RULE_TYPES.includes(type)) { errors.push(`第${i + 1}行类型「${typeRaw}」无效（限 ${RULE_TYPES.join('/')}）`); return; }
        const severity = severityRaw || 'medium';
        if (!RULE_SEVERITIES.includes(severity)) { errors.push(`第${i + 1}行严重度「${severityRaw}」无效（限 ${RULE_SEVERITIES.join('/')}）`); return; }
        const patterns = String(patternsRaw ?? '')
            .split(/[,，、]/).map((s) => s.trim()).filter((s) => s !== '');
        if (type !== 'encourage' && patterns.length === 0) {
            errors.push(`第${i + 1}行「${name}」（${type}）没给检测词——确定性检测需要至少一个词`);
            return;
        }
        rules.push({
            name, type, severity, patterns,
            instruction: String(instruction ?? '').trim(),
        });
    });
    return { rules, errors };
}

/**
 * 台账合并（reconcile）：existing 数组 + add 行 + remove 名称集 → 新数组。
 * add 按 name 去重 upsert（同名覆盖：改检测词/修正方向就该改那条，不并影子行）；
 * 新行 id 走 nextSuffixedId 取**现存**最大序号 +1（gap 位置可重用——规则 id 只在台账内
 * 唯一、无跨文档引用，删掉 R2 后新行拿回 R2 无历史包袱）；remove 按 name 删。
 * @returns { rules: object[], added: string[], removed: string[] }
 */
export function reconcileWritingRules(existing, addRules = [], removeNames = []) {
    const current = (Array.isArray(existing) ? existing : []).filter(validRuleRow);
    const byName = new Map(current.map((r) => [r.name, r]));
    const nextId = () => nextSuffixedId([...byName.values()].map((r) => r.id), 'R');
    const added = [];
    for (const r of addRules ?? []) {
        const prev = byName.get(r.name);
        byName.set(r.name, {
            id: prev?.id ?? nextId(),
            name: r.name, type: r.type, severity: r.severity,
            patterns: [...r.patterns], instruction: r.instruction ?? '',
        });
        added.push(prev ? `${r.name}（更新）` : r.name);
    }
    const removed = [];
    for (const n of removeNames ?? []) {
        if (byName.delete(n)) removed.push(n);
    }
    return { rules: [...byName.values()], added, removed };
}

/**
 * 新书种子台账（novel_project init 时落 设定/写法规则.json 的默认纪律，2026-12-04 钦定）：
 * 把「格言式聊天 / 播音腔 / 低级语病」这类 AI 高频病句从**书级自觉**升级成**全局默认**——
 * 每本新书 init 自带这份台账，⑭ 维（提交链门禁）对新书即生效，不用逐书手工登记。
 *
 * 词表纪律（宁精勿广——种子是每本新书的默认，误伤面比书级台账大一个量级）：
 *   · forbidden 只钉「100% 是病句」的词面（同义反复死词、格言宣告套语、实犯的近义词错配）；
 *   · 常见但有争议的词（听天由命/稀罕物 等）一律不钉——那是书级作者自己判断的事；
 *   · 高频 AI 腔词只做 risk（≥2 成片才报 + 批次债），不 forbidden（散文里出现 1 次很正常）。
 * 种子行是**可删改的默认值**（同 guardrail-seed 纪律）：作者 rules_remove 删了就是删了，
 * 插件升级不回填（台账在书目录里，随书走）。
 */
export function defaultWritingRulesSeed() {
    return [
        {
            id: 'R1', name: '废话句·同义反复', type: 'forbidden', severity: 'high',
            patterns: ['死者生前都活着', '死者还活着', '死前都活着', '活着的死者'],
            instruction: '同义反复是废话（死者＝已死，「生前都活着」＝关机前一直开机）：把状态词拆干净重写',
        },
        {
            id: 'R2', name: '格言式宣告', type: 'forbidden', severity: 'high',
            // 「规矩是给人定的」是钦定错例原串，钉死合理；「不在此列」是常用成语
            // （叙述里合法使用率高，如列举排除），钉成全书 forbidden 会误伤——
            // 已摘出种子（⑬ 维对白内格言信号仍认它，report-only 不拦；persona 禁例保留）。
            patterns: ['规矩是给人定的'],
            instruction: '对白里的规则/总结换成具体质疑与动作（挑事、较劲）——别替读者升华',
        },
        {
            id: 'R3', name: '近义词错配（稀奇/稀罕）', type: 'risk', severity: 'medium',
            // 「算不上稀罕」在「不看重它」的语境里是合法中文，forbidden 会误伤合法表达
            // ——降 risk（成片 ≥2 才 warning，不拒稿），保留词义澄清的修正方向。
            patterns: ['算不上稀罕'],
            instruction: '稀奇＝少见新鲜（客观形容事物）；稀罕＝看重喜爱（主观，可作动词，「稀罕物/稀罕事」是正确搭配）。说「少见」用稀奇',
        },
        {
            id: 'R4', name: 'AI 腔套话', type: 'risk', severity: 'medium',
            // 词面只收「自然文本里真会出现的串」：曾有「不仅…而且」（字面省略号）——
            // countAll 是逐字 indexOf（非重叠），自然文本永不匹配，是死检测词，已摘除。
            patterns: ['事实上', '可想而知', '不言而喻', '不可避免地'],
            instruction: 'AI 高频连接词成片＝模板腔：换成具体动作与口语；单章 ≥2 处就要回头改写',
        },
        {
            id: 'R5', name: '说教腔', type: 'risk', severity: 'low',
            patterns: ['先记一条规矩', '记住三点'],
            instruction: '上帝视角条列式交代是讲义不是小说：背景融进动作、上下文与角色互动',
        },
        {
            id: 'R6', name: '对白加毛边', type: 'encourage', severity: 'low',
            patterns: [],
            instruction: '对白加口语摩擦（让步/语气词/打断/自我修正）；拒绝是带场景的指令，不是完整礼貌的陈述句',
        },
    ];
}

/**
 * 确定性检测（report-only）：逐规则数检测词命中。
 * 报告阈值：forbidden 命中 ≥1 即报；risk ≥2 成片才报（单词正常，成片才是风格信号）；
 * encourage 只计数不报（鼓励项不罚缺失，命中多少都是好事）。
 * @returns {{ counts: Array<{name, type, severity, hits}>, issues: string[] }}
 */
export function scanWritingRules(text, rules) {
    const src = String(text ?? '');
    const rows = (Array.isArray(rules) ? rules : []).filter(validRuleRow);
    const counts = [];
    const issues = [];
    for (const r of rows) {
        const hits = r.patterns.reduce((sum, p) => sum + countAll(src, p), 0);
        counts.push({ name: r.name, type: r.type, severity: r.severity, hits });
        const fix = r.instruction !== '' ? `——${r.instruction}` : '';
        if (r.type === 'forbidden' && hits > 0) {
            issues.push(`本书禁用「${r.patterns.join('、')}」（规则 ${r.name}）出现 ${hits} 次${fix}`);
        } else if (r.type === 'risk' && hits >= 2) {
            issues.push(`本书风险写法「${r.patterns.join('、')}」（规则 ${r.name}）成片出现 ${hits} 次${fix}`);
        }
    }
    return { counts, issues };
}

/**
 * 内容门禁⑭维（写法规则命中）：把本书台账里的 forbidden/risk 词面命中升级成
 * blocking/warning 证据（encourage 类不罚缺失，不进门禁——只走简报推荐位）。
 *
 * 分档语义（与 noai-scan 的 report-only 口径不同——这是**提交链**，作者钦定 2026-12-04）：
 *   · forbidden 命中 ≥1 → blocking（code: write-rule-forbidden）：错了就是错（近义词误用、
 *     金句腔病句），模型看到拒绝理由+修正方向改写；人可 force 放行（审计+hard 债）。
 *   · risk 成片命中 ≥2 → warning（code: write-rule-risk）：风格信号不判死刑；近 3 章
 *     ≥2 章落批次债（见 writingRulesRiskDebtItems，同 ⑫/⑬ 窗口纪律）。
 * @returns {{ blocking: Array<{code, message, rule, patterns, hits}>,
 *              warnings: Array<{code, message, rule, patterns, hits}> }}
 */
export function writingRulesGateHits(text, rules) {
    const rows = (Array.isArray(rules) ? rules : []).filter(validRuleRow);
    const blocking = [];
    const warnings = [];
    for (const r of rows) {
        if (r.type === 'encourage') continue; // 鼓励类不罚：命中是好事，缺失不拦
        const hits = r.patterns.reduce((sum, p) => sum + countAll(text, p), 0);
        if (r.type === 'forbidden' && hits > 0) {
            const fix = r.instruction !== '' ? `——${r.instruction}` : '';
            blocking.push({
                code: 'write-rule-forbidden',
                message: `本书禁用「${r.patterns.join('、')}」（规则 ${r.name}）出现 ${hits} 次${fix}`,
                rule: r.name, patterns: [...r.patterns], hits,
            });
        } else if (r.type === 'risk' && hits >= 2) {
            const fix = r.instruction !== '' ? `——${r.instruction}` : '';
            warnings.push({
                code: 'write-rule-risk',
                message: `本书风险写法「${r.patterns.join('、')}」（规则 ${r.name}）成片出现 ${hits} 次${fix}`,
                rule: r.name, patterns: [...r.patterns], hits,
            });
        }
    }
    return { blocking, warnings };
}

/**
 * risk 批次债（与 ⑫ ledger-flavor / ⑬ dialogue-stiff 同窗口纪律）：近 3 章 ≥2 章
 * 「任一条 risk 规则成片命中 ≥2」才落 minor 债——单章成片只走⑭维 warning（报信号不判死刑）。
 * @returns {Array<{code, message}>}（近 2 章各扫一次 + 本章，纯函数）
 */
export function writingRulesRiskDebtItems({ content = '', chapter = 0, history = [], rules = [] } = {}) {
    if (!Number.isInteger(chapter) || chapter < 1) return [];
    const rows = (Array.isArray(rules) ? rules : []).filter(validRuleRow).filter((r) => r.type === 'risk');
    if (rows.length === 0) return [];
    const prevRows = (Array.isArray(history) ? history : [])
        .filter((h) => h && Number.isInteger(h.no) && h.no < chapter && typeof h.content === 'string')
        .sort((a, b) => a.no - b.no)
        .slice(-2);
    const risky = (text) => writingRulesGateHits(text, rows).warnings.length > 0;
    const riskyCount = [...prevRows.map((r) => risky(r.content)), risky(content)].filter(Boolean).length;
    if (riskyCount < 2) return [];
    const names = rows.map((r) => r.name).join('、');
    return [{
        code: 'write-rule-risk',
        message: `本书风险写法连续成片（近 3 章 ${riskyCount} 章命中「${names}」类规则 ≥2 次）——回头按台账修正方向改，或改规则词面；别攒成习惯。`,
    }];
}

/**
 * 简报注入段（写法规则=本书写作纪律位）：禁止/风险给修正方向，鼓励给推荐。
 * 追加段不吃 pack 预算，须自封顶（同样稿段先例）：最多 12 条、单条 200 字。
 * @returns string（无规则返回 ''，调用方跳过该段）
 */
export function renderWritingRulesSection(rules, { maxRules = 12, perRuleChars = 200 } = {}) {
    const rows = (Array.isArray(rules) ? rules : []).filter(validRuleRow).slice(0, maxRules);
    if (rows.length === 0) return '';
    const clip = (s) => (s.length > perRuleChars ? `${s.slice(0, perRuleChars - 1)}…` : s);
    const lines = rows.map((r) => {
        const body = r.instruction !== ''
            ? clip(r.instruction)
            : clip(`检测词：${r.patterns.join('、')}`);
        switch (r.type) {
            case 'forbidden': return `- 【禁用】${r.name}：${body}`;
            case 'encourage': return `- 【推荐】${r.name}：${body}`;
            default: return `- 【留意】${r.name}：${body}`;
        }
    });
    const capNote = (Array.isArray(rules) ? rules : []).filter(validRuleRow).length > maxRules
        ? `\n（仅列前 ${maxRules} 条）` : '';
    return '本书写法规则（作者定，正文按此执行；forbidden 命中进写章提交门禁拒稿、risk 成片报告+批次债）：\n' + lines.join('\n') + capNote;
}
