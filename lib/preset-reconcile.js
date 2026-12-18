// lib/preset-reconcile.js — 预设引用的工具/动作 vs 源码真值对账（纯函数，零 io，可单测）。
//
// 为什么需要它（发行漂移对账）：预设（agent.cordis.yml）在 persona 里点名 `novel_*`
// 工具与动作，让模型照着调。工具或动作被改名/删除时，预设文案**不会报错**——模型
// 照着叫，工具找不到，或动作落进默认分支，表现为「模型说的动作没生效」。这与
// PLUGIN_VERSION 那条同类：源码改了但发行物没跟上，只能靠对账在 CI 期拦下。
//
// 单一实现纪律（AGENTS.md 不变量 1「禁止抄第二份」）：解析与判定逻辑只此一份，
// `scripts/audit-preset.mjs`（npm run audit 静态面）与 `test/preset-deploy.test.mjs`
// 都 import 本模块，各自只负责 io（读源码 / 读预设）。两处若各自写正则必漂移。
//
// 判据来源是**源码真值**（每个工具定义里的 name 与 action enum），不是手写清单。

/**
 * 从一个工具源文件解析出 { 工具名 → Set(动作名) }。
 * 按 `name: 'novel_` 切块（lookahead，每块含到下一块起点），块内取 action 的 enum。
 * @param {string} src 工具源文件全文
 * @returns {Map<string,Set<string>>}
 */
export function toolRegistryFromSource(src) {
    const map = new Map();
    for (const block of String(src ?? '').split(/(?=name:\s*'novel_)/)) {
        const nm = /name:\s*'(novel_[a-z_]+)'/.exec(block);
        if (!nm) continue;
        const actions = new Set();
        const m = /action:\s*\{[^}]*?enum:\s*\[([^\]]*)\]/s.exec(block);
        if (m) for (const a of m[1].matchAll(/'([^']+)'/g)) actions.add(a[1]);
        map.set(nm[1], actions);
    }
    return map;
}

/**
 * 对账：预设文本点名的工具/动作是否都真实存在于源码注册表。
 *
 * 两条判据（宁漏勿误报——只对「像命令」的词判，叙述/参数名不拦）：
 *   ① 工具名：预设里出现的 `novel_X` 必须在注册表里（否则模型照着叫会落空）；
 *   ② 动作名：`novel_X <word>` 里的 word 若命中「任意工具的动作名」，它就该属于 X
 *      （`voice`/`platform` 这类参数名不在任何动作集里，天然被跳过，不误杀）。
 *
 * @param {object} opts
 * @param {Map<string,Set<string>>} opts.registry  源码真值（toolRegistryFromSource 聚合）
 * @param {string} opts.presetText                 预设 yml 全文
 * @param {number} [opts.registerCount]            index.js 里 ctx.tools.register( 的计数
 * @param {number} [opts.minTools=20]             覆盖哨兵：注册表规模下限（防解析漏了变假绿）
 * @returns {{ ok:boolean, findings:string[] }}
 */
export function reconcilePreset({ registry, presetText, registerCount, minTools = 20 } = {}) {
    const findings = [];
    if (registry === undefined || registry === null) return { ok: false, findings: ['registry 缺失，无法对账'] };
    const text = String(presetText ?? '');

    // 覆盖哨兵：工具被漏注册/漏解析时，下面的子集断言会假绿——先钉住规模。
    if (Number.isInteger(registerCount)) {
        if (registry.size !== registerCount) {
            findings.push(`工具定义数（${registry.size}）与 index.js 注册数（${registerCount}）不符——有工具定义了没注册，或解析漏了`);
        }
    }
    if (registry.size < minTools) findings.push(`工具注册表规模异常：${registry.size}（< ${minTools}）`);

    const tokens = [...text.matchAll(/\b(novel_[a-z_]+)\b/g)].map((m) => m[1]);
    if (tokens.length === 0) {
        // 预设一个 novel_* 都没点名：对账空跑，不报错（可能合法），仅标记。
        return { ok: findings.length === 0, findings };
    }

    const unknown = [...new Set(tokens)].filter((t) => !registry.has(t));
    for (const t of unknown) findings.push(`预设点名了不存在的工具：${t}`);

    // 动作对账
    const allActions = new Set([...registry.values()].flatMap((s) => [...s]));
    const mismatches = [];
    for (const m of text.matchAll(/\b(novel_[a-z_]+)\s+([a-z_][a-z_0-9]*)/g)) {
        const [, tool, word] = m;
        if (!registry.has(tool)) continue;   // 工具名问题上面已单独报
        if (!allActions.has(word)) continue; // 不是动作词（叙述/参数名）
        if (!registry.get(tool).has(word)) {
            mismatches.push(`${tool} 无动作「${word}」（现有：${[...registry.get(tool)].join('/') || '无'}）`);
        }
    }
    for (const mm of [...new Set(mismatches)]) findings.push(`预设动作名与实际注册不符：${mm}`);

    return { ok: findings.length === 0, findings };
}
