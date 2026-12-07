// lib/host-config.js — 把面板上改的宿主旋钮写回 dsh profile patch（HMR 自动重载）。
//
// 为什么不用 YAML parse/stringify：profile patch 里混着 `!!js process.env...` 表达式、
// 注释、多行块和精确的缩进/顺序。一次往返序列化会把它们全洗掉——用户手写的 sandbox
// 注释、free-router 的 baseURL 都会变样，diff 一大片，还不一定语义等价。这里按**行**
// 定位 `dsh-novel-forge` 那一条 patch，只替换它的 config 块，其余逐字保留。
//
// 缩进纪律（2026-12 真 patch 核实）：宿主 dsh dump 的条目是**顶层** `- id: x`（0 列）+
// 4 空格键；`- insert:` 嵌套形态（Agent HUD 那种 4 列 id 行）键缩进宿主未公开——
// 猜错就是坏 YAML。所以本模块只认顶层条目；发现 dsh-novel-forge 条目缩进非 0 列
// （被裹进 `- insert:` 等外层），**拒写并点名**（fail-loud），不赌宿主序列化形状。
//
// 基座纪律（2026-12 修静默丢键事故）：写回的 config 由三类拼成——
//   · **自有键**（基础键 + 旋钮）：基座是 `currentConfig`（apply 收到的活配置，宿主经
//     schemastery 装配、默认值已填，是运行态事实），本次 values 覆盖在最上；
//   · **旋钮顶层键在 patch 里是嵌套块**（`pacing:` 等，面板上一轮写的点号旋钮渲染出来
//     的）：未被本次改动触碰时**逐字保留原文行**（不赌 HMR 已重载完——窗口里活值还
//     是旧档，写活值会把手改的文本洗掉）；被触碰时以活配置的整个子对象为基座叠加新值；
//   · **面板建模不了的非自有键**（`!!js` 表达式 / 数组 / 无引号标量 / 嵌套块）：
//     逐字保留原文行（用户资产不动最安全）——保留行原样拼回，不做值重写。
// 语义要点（dsh 0.2.2-rc.5 实测）：profile patch 对同名 id 的 `config` 是**整体替换**，
// 不是逐键 merge。所以写回必须把自有键写全，apply() 才不会 fail-fast。
//
// 分层纪律：纯文本变换（校验 / 构建 / 保留行探测 / 段落替换）零 IO、可单测；
// IO 走注入的 fs（node:fs，宿主通道例外见 AGENTS.md 不变量 1 的登记），tmp + rename
// 原子写，写前备份 .bak-<timestamp>（保留最近 5 份）。

import { KNOB_CATALOG } from './knobs.js';

/** 插件 id —— 与 cordis.patch.yml 的行 id、lib/index.js 的导出名一致。 */
export const PLUGIN_ID = 'dsh-novel-forge';

/**
 * 宿主旋钮的合法 key（单一事实源：knobs.js 目录里 scope=host 的那些）。
 * 点号键（pacing.brake 等）在面板经 `data-field` 的**属性值**传（值里的点原样保留，
 * dataset 规则只转属性**名**里的点）；渲染成 patch 时 setPath 写成嵌套块。
 */
export const HOST_KNOB_KEYS = KNOB_CATALOG.filter((k) => k.scope === 'host').map((k) => k.key);

/**
 * 「写回必须显式带全」的基础键（bundle 必需项）。缺省值与 lib/index.js 的
 * Config schema `.default` 同值——test/knobs.test.mjs 的 HOST_DEFAULTS 全量对钉
 * 逐项防漂移；本表只作「活配置/文本都缺时」的最后兜底。
 */
export const BASE_KEYS = {
    minChapterChars: 2000,
    maxChapterChars: 4000,
    contextBudgetChars: 6000,
    scanTopK: 8,
    repetitionWindow: 10,
    noaiCrossWindow: 20,
    quoteStyle: 'block',
    skipPresetDeploy: false,
};

/** 校验单个旋钮值。合法返回 null，非法返回人话错误。 */
export function validateKnobValue(key, value) {
    const knob = KNOB_CATALOG.find((k) => k.key === key && k.scope === 'host');
    if (!knob) return `未知旋钮：${key}`;
    if (knob.type === 'bool') {
        return typeof value === 'boolean' ? null : `${key} 必须是开关（true/false）`;
    }
    if (knob.type === 'int') {
        if (typeof value !== 'number' || !Number.isInteger(value)) return `${key} 必须是整数`;
        if (knob.min !== undefined && value < knob.min) return `${key} 不能小于 ${knob.min}`;
        if (knob.max !== undefined && value > knob.max) return `${key} 不能大于 ${knob.max}`;
        return null;
    }
    if (knob.type === 'enum') {
        return knob.options.includes(value) ? null : `${key} 必须是 ${knob.options.join(' / ')} 之一`;
    }
    return `旋钮 ${key} 没有声明可编辑类型`;
}

/**
 * 校验整批值（{ key: value }），只接受白名单 key。合法返回 null，非法返回第一个错误。
 */
export function validateKnobValues(values) {
    if (values === null || typeof values !== 'object' || Array.isArray(values)) return 'values 必须是对象';
    const keys = Object.keys(values);
    if (keys.length === 0) return '没有要保存的改动';
    for (const key of keys) {
        if (!HOST_KNOB_KEYS.includes(key)) return `未知旋钮：${key}`;
        const err = validateKnobValue(key, values[key]);
        if (err) return err;
    }
    return null;
}

/** 点号路径的顶层键（pacing.brake → pacing；扁平键原样）。 */
function topOf(dotPath) {
    const i = dotPath.indexOf('.');
    return i === -1 ? dotPath : dotPath.slice(0, i);
}

/** 某顶层键是否旋钮键的顶层（pacing / consistencyReview / draftRepair / ledgerExtract / search）。 */
function isKnobTop(key) {
    return HOST_KNOB_KEYS.some((k) => topOf(k) === key);
}

/** 把点号路径写成嵌套对象（pacing.brake → { pacing: { brake } }），深合并到 out。 */
function setPath(out, path, value) {
    const parts = path.split('.');
    let cur = out;
    for (let i = 0; i + 1 < parts.length; i += 1) {
        const part = parts[i];
        if (cur[part] === null || typeof cur[part] !== 'object' || Array.isArray(cur[part])) cur[part] = {};
        cur = cur[part];
    }
    cur[parts[parts.length - 1]] = value;
}

const ID_RE = /^\s*-\s+id:\s*['"]?dsh-novel-forge['"]?\s*$/;

/** 条目起始行号（- id: dsh-novel-forge，允许前后空白与引号）；没有返回 -1。 */
function entryStart(lines) {
    return lines.findIndex((l) => ID_RE.test(l));
}

/**
 * 文本层安全网：扫 dsh-novel-forge 段，把 config 块内的顶层键分三档——
 *   · modeled：简单标量（true/false/整数/单引号串），可建模成值；
 *   · kept   ：建模不了（嵌套块 / `!!js` 表达式 / 数组 / 无引号标量），需要逐字保留的原始行。
 * 面板自生成的旋钮块也落在 kept（粗解析不下探嵌套），由调用方决定保留还是重渲染。
 *
 * @returns {{ mode:'absent'|'top'|'nested', modeled:Object, keptLines:Array<{key:string, lines:string[]}> }}
 *   mode：'absent' 无该条目；'top' 顶层 `- id:`（0 列，可写）；'nested' 条目缩进非 0
 *   （被裹进 `- insert:` 等外层——宿主序列化形状未知，调用方必须拒写，不得猜）。
 */
export function probeUnmodeled(text) {
    const src = String(text ?? '');
    const lines = src.split('\n');
    const start = entryStart(lines);
    const out = { mode: 'absent', modeled: {}, keptLines: [] };
    if (start < 0) return out;
    const pad = (lines[start].match(/^ */)[0]).length;
    out.mode = pad === 0 ? 'top' : 'nested';
    if (out.mode === 'nested') return out; // 形状未知不解析——调用方拒写
    let inConfig = false;
    for (let i = start + 1; i < lines.length; i += 1) {
        const l = lines[i];
        // 条目边界只认**0 列** `- `：config 块里的 `- item`（≥6 空格缩进的 YAML 列表项）
        // 是块内容不是边界。旧写法 /^\s*-\s+\S/ 会在块列表处提前收束探测——列表之后的
        // 键既进不了 modeled 也进不了 keptLines，applyPatchText 的替换区把它们整段丢掉
        // （静默丢配置；applyPatchText 自己的边界一直是 /^- \S/，两处必须同口径）。
        if (/^- \S/.test(l) || /^#\s*==/.test(l)) break;
        if (/^\s{2}config:\s*$/.test(l)) { inConfig = true; continue; }
        if (!inConfig) continue;
        // config 块内的 4 空格注释：建模不了但属于用户手写资产，收进 keptLines 原样拼回
        // （顺序会漂到块尾，内容不丢；per-key 注释随该键的 kept 块一起保留）。
        if (/^\s{4}#/.test(l)) {
            out.keptLines.push({ key: `#comment:${i}`, lines: [l] });
            continue;
        }
        const m = l.match(/^\s{4}([\w.]+):\s*(.*)$/);
        if (!m) continue;
        const [, key, raw] = m;
        if (raw === 'true' || raw === 'false' || /^-?\d+$/.test(raw)
            || (raw.startsWith("'") && raw.endsWith("'") && raw.length >= 2)) {
            out.modeled[key] = raw === 'true' ? true : raw === 'false' ? false
                : /^-?\d+$/.test(raw) ? Number(raw) : raw.slice(1, -1).replace(/''/g, "'");
            continue;
        }
        // 建模不了：记录原始行（嵌套块收它的后续深缩进行），逐字保留
        const block = [l];
        if (raw === '') {
            let j = i + 1;
            // 只收「后续仍有深缩进非空行」的空白行——尾部/夹缝空行不入 block（入 block
            // 会破坏幂等判断：renderConfigBlock 拼回时空行位置与原文不一致，每次 save 都
            // 写盘 + 备份，profile 目录 .bak-* 无界增长）。
            while (j < lines.length) {
                const blank = lines[j].trim() === '';
                const deepIndent = /^\s{6,}\S/.test(lines[j]);
                if (!blank && !deepIndent) break;
                if (blank) {
                    // 前瞻：后续是否还有深缩进非空行？没有 → 这段空行是块尾，不收。
                    let lookahead = j + 1;
                    while (lookahead < lines.length && lines[lookahead].trim() === '') lookahead += 1;
                    const hasMoreDeep = lookahead < lines.length && /^\s{6,}\S/.test(lines[lookahead]);
                    if (!hasMoreDeep) break; // 尾部空行，停
                    block.push(lines[j]); // 中间空行（前后都有深缩进行），收
                } else {
                    block.push(lines[j]);
                }
                j += 1;
            }
        }
        out.keptLines.push({ key, lines: block });
    }
    return out;
}

/** 旧读法（建模键 → 对象）——保留导出供测试对账；写回主链路已改走活配置基座。 */
export function readExistingConfig(text) {
    return probeUnmodeled(text).modeled;
}

/**
 * 合并出要写回的完整 config：
 *   ① 基础键：活配置值 > 已建模的既有文本值 > BASE_KEYS 缺省；
 *   ② 已建模既有值兜底（活配置没有、文本层又能解析的简单键）；
 *   ③ 本次改的旋钮（最后写，确保用户这次的输入胜出）——点号旋钮以活配置的整个
 *      子对象为基座（zod 保证是对象，缺省 {}），避免「只写本轮值、丢同段其它子键」。
 * 文本里建模不了的键（`!!js` / 数组 / 无引号标量 / 嵌套块）一律走**逐字保留原文行**
 * 通道（调用方经 skipTops 拦掉它们的渲染）——**绝不**拿活配置的解值去重渲染：
 * 宿主把 `!!js process.env.X` 读成普通值后，写回成标量就丢了表达式语义
 * （模块头注释的「不碰 !!js」在这一步兑现）。skipTops 的顶层键不进任何渲染通道。
 *
 * @param {object} currentConfig 活配置（apply 收到的完整对象）
 * @param {object} values        本次改的旋钮 { key: value }
 * @param {object} [existing]    既有 patch 文本里建模出的简单键（probeUnmodeled().modeled）
 * @param {Set<string>} [skipTops]  走保留行的顶层键（不渲染）
 */
export function buildConfig(currentConfig = {}, values = {}, existing = {}, skipTops = new Set()) {
    const live = currentConfig ?? {};
    const out = {};
    for (const key of Object.keys(BASE_KEYS)) {
        if (skipTops.has(key)) continue; // 该键走「逐字保留原文行」通道——再渲染一次会双头坏 YAML
        const v = live[key] !== undefined ? live[key]
            : existing[key] !== undefined ? existing[key]
                : BASE_KEYS[key];
        out[key] = v;
    }
    // ② 已建模既有值兜底（活配置没读到、文本层又能解析的简单键）
    for (const [key, v] of Object.entries(existing)) {
        if (key in out || skipTops.has(key) || isKnobTop(key)) continue;
        out[key] = v;
    }
    // ③ 本次改动覆盖（旋钮顶层若被 skipTops 拦着——未触碰块逐字保留——本轮没改它，跳过）
    for (const [key, v] of Object.entries(values)) {
        const top = topOf(key);
        if (skipTops.has(top)) continue;
        if (key !== top) {
            // 嵌套旋钮：活配置的整个子对象为基座（含该段其它子键），再叠本轮值
            if (out[top] === undefined || out[top] === null || typeof out[top] !== 'object') {
                out[top] = (typeof live[top] === 'object' && live[top] !== null && !Array.isArray(live[top]))
                    ? { ...live[top] }
                    : {};
            }
        }
        setPath(out, key, v);
    }
    return out;
}

/** YAML 标量序列化：只写我们生成的简单值（bool / int / 单引号字符串），不碰 `!!js`。 */
function yamlScalar(v) {
    if (typeof v === 'boolean') return v ? 'true' : 'false';
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
    if (v === null || v === undefined) return "''";
    return `'${String(v).replace(/'/g, "''")}'`;
}

/**
 * 把 config 对象渲染成 profile patch 的 config 块（缩进与 dsh dump 一致：2 列 name /
 * 4 空格键 / 嵌套 6/8 空格）。`kept`（probeUnmodeled 的 keptLines）原样拼在生成行之后
 * ——保留的是面板/用户写下的**原文**，重排一次就多一次漂移机会。
 */
export function renderConfigBlock(config, kept = []) {
    const lines = [];
    for (const [key, v] of Object.entries(config)) {
        if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
            lines.push(`    ${key}:`);
            for (const [sub, sv] of Object.entries(v)) {
                if (sv !== null && typeof sv === 'object' && !Array.isArray(sv)) {
                    lines.push(`      ${sub}:`);
                    for (const [deep, dv] of Object.entries(sv)) lines.push(`        ${deep}: ${yamlScalar(dv)}`);
                } else if (Array.isArray(sv)) {
                    lines.push(`      ${sub}: [${sv.map(yamlScalar).join(', ')}]`);
                } else {
                    lines.push(`      ${sub}: ${yamlScalar(sv)}`);
                }
            }
        } else if (Array.isArray(v)) {
            lines.push(`    ${key}: [${v.map(yamlScalar).join(', ')}]`);
        } else {
            lines.push(`    ${key}: ${yamlScalar(v)}`);
        }
    }
    for (const { lines: keep } of kept) {
        for (const row of keep) lines.push(row);
    }
    return lines;
}

/**
 * 在 profile patch 文本里替换/插入 dsh-novel-forge 条目，返回新文本（纯函数）。
 *
 * 定位规则：顶层行 `- id: dsh-novel-forge`（允许前后空白与引号）；该条目的 config 块
 * 从 `  config:` 起到下一个顶层 `- ` 或 `# ==` 或 EOF 为止。只动这一段，其余逐字保留。
 * 条目级 2 列行（`name:` 及其引号/注释变体、`group:` / `inject:` / `disabled:`、条目内注释）
 * 逐字保留——只重写 `config:` 段，不替用户改别的配置；`name:` 缺失才补。
 */
export function applyPatchText(text, config, kept = []) {
    const src = String(text ?? '');
    const lines = src.split('\n');
    const start = entryStart(lines);
    const isBoundary = (l) => /^- \S/.test(l) || /^#\s*==/.test(l);
    const isConfigHead = (l) => /^\s{2}config:/.test(l);

    // 条目级行（2 列、非 config）逐字保留：name / group / inject / disabled / 注释。
    // 旧写法只留 id 与紧邻的 name，`disabled: true` 之类会被静默洗掉——等于替用户
    // 改配置（把停用的插件重新启用），与模块头「绝不静默洗」的承诺相悖。
    const entryHead = [];   // id 行 → config 行之间
    const entryTail = [];   // config 块之后、下一个顶层条目之前（2 列行）
    if (start >= 0) {
        let i = start + 1;
        while (i < lines.length && !isBoundary(lines[i]) && !isConfigHead(lines[i])) {
            entryHead.push(lines[i]);
            i += 1;
        }
    }
    const head = [...(start >= 0 ? [lines[start]] : [`- id: ${PLUGIN_ID}`, `  name: ${PLUGIN_ID}`])];
    if (start >= 0) {
        if (!entryHead.some((l) => /^\s{2}name:\s/.test(l))) head.push(`  name: ${PLUGIN_ID}`);
        head.push(...entryHead);
    }
    if (start < 0) {
        // 没有该条目：追加到末尾（保留原文件末尾换行习惯）
        const trailing = src.endsWith('\n') ? '' : '\n';
        const block = [...head, '  config:', ...renderConfigBlock(config, kept)];
        return `${src}${trailing}${block.join('\n')}\n`;
    }
    let end = start + 1;
    let seenConfig = false;
    while (end < lines.length) {
        const l = lines[end];
        // 条目边界 = 下一个**顶层**条目：0 列 `- id:` 或 0 列 `# ===` 分隔符。
        // 嵌套旋钮块（pacing: / consistencyReview:）里 4/6 空格缩进的 `- key: value`
        // 是列表项不是条目边界——旧写法 /^\s*-\s+\S/ 把它们误判成边界，截断 config 块。
        if (isBoundary(l)) break;
        if (isConfigHead(l)) seenConfig = true;
        else if (seenConfig && /^ {2}[^\s]/.test(l)) entryTail.push(l);
        end += 1;
    }
    const newBlock = [
        ...head,
        '  config:',
        ...renderConfigBlock(config, kept),
        ...entryTail,
    ];
    const tail = lines.slice(end);
    // 原文以换行结尾时 split 会留下一个空串；若该条目在文件末尾（tail 为空），
    // 必须把它带回去，否则每次写都少一个结尾换行 → 幂等判断永远为 false。
    if (src.endsWith('\n') && tail.length === 0) tail.push('');
    const out = [...lines.slice(0, start), ...newBlock, ...tail];
    return out.join('\n');
}

/**
 * 写回 profile patch（IO 边界）。fs 注入便于测试；缺省拒绝（不在纯模块里藏 node:fs，
 * 宿主通道的注入点见 lib/server-api.js 的 writeHostConfig）。
 *
 * 拒写条件（fail-loud，宁不可编辑不静默洗）：
 *   · 条目是嵌套形态（被裹进 `- insert:` 等外层，缩进非 0 列）——宿主序列化形状未知，
 *     写出去可能是坏 YAML；
 *   · 面板建模不了、且活配置里也读不到值的非自有键（`!!js` / 数组 / 无引号标量 / 嵌套块）
 *     ——写回会把它们洗掉。
 *
 * @param {object} opts
 * @param {string} opts.patchPath     profile patch 绝对路径（ctx.profileContext.patchPath）
 * @param {object} opts.currentConfig 当前生效 config（apply 收到的完整对象）
 * @param {object} opts.values        本次改的旋钮
 * @param {object} [opts.fs]          注入的 fs（需有 readFileSync/writeFileSync/renameSync/copyFileSync/existsSync/readdirSync/unlinkSync）
 * @param {Function} [opts.now]       注入的时钟（测试用）
 * @returns {{patchPath:string, backup:string|null, changed:string[], config:object}}
 */
export function writeHostConfig({ patchPath, currentConfig = {}, values = {}, fs: fsImpl, now = () => new Date() } = {}) {
    const err = validateKnobValues(values);
    if (err) throw new Error(err);
    if (typeof patchPath !== 'string' || patchPath === '') throw new Error('没有可用的 profile patch 路径');
    if (!fsImpl) throw new Error('writeHostConfig 需要 fs 参数（node:fs，宿主通道注入）');
    const live = currentConfig ?? {};
    const existingText = fsImpl.existsSync(patchPath) ? fsImpl.readFileSync(patchPath, 'utf8') : '';
    const probe = probeUnmodeled(existingText);
    if (probe.mode === 'nested') {
        throw new Error('无法保存：dsh-novel-forge 条目被裹在 - insert: 等外层（缩进非顶层）——面板只能重写顶层条目的 config 块，嵌套形态的宿主序列化形状未知，为避免写出坏 YAML 而拒写。请先手工核对该段。');
    }
    const touched = new Set(Object.keys(values).map(topOf));
    // 保留行：① 未被本次触碰的旋钮嵌套块（逐字保留，不赌 HMR 已重载完）
    const kept = probe.keptLines.filter((k) => isKnobTop(k.key) && !touched.has(k.key));
    const skipTops = new Set(kept.map((k) => k.key));
    // ② 非自有的建模不了键：逐字保留原文行（活值兜底——保留行拼回后活配置里没有的
    //    同名键不渲染，宿主重载时读原文行，行为不回退）
    const foreign = probe.keptLines.filter((k) => !isKnobTop(k.key));
    for (const k of foreign) skipTops.add(k.key);
    kept.push(...foreign);

    const config = buildConfig(live, values, probe.modeled, skipTops);
    const next = applyPatchText(existingText, config, kept);

    // 幂等：内容没变就不写盘、不备份、不触发 HMR
    if (next === existingText) return { patchPath, backup: null, changed: [], config };

    let backup = null;
    if (fsImpl.existsSync(patchPath)) {
        const ts = now().toISOString().replace(/[:.]/g, '-');
        backup = `${patchPath}.bak-${ts}`;
        fsImpl.copyFileSync(patchPath, backup);
        pruneBackups(fsImpl, patchPath);
    }
    const tmp = `${patchPath}.tmp-${process.pid}-${Date.now()}`;
    fsImpl.writeFileSync(tmp, next, 'utf8');
    fsImpl.renameSync(tmp, patchPath);
    return { patchPath, backup, changed: Object.keys(values), config };
}

/** 只保留最近 5 份备份，避免长期把 profile 目录塞满。 */
function pruneBackups(f, patchPath) {
    try {
        // 兼容 Windows 分隔符：只认 '/' 时 dir 会成空串（readdirSync('') 抛错、被 catch
        // 吞掉 → 备份永不清理）。路径来自宿主 profileContext，可能出现在任一平台。
        const cut = Math.max(patchPath.lastIndexOf('/'), patchPath.lastIndexOf('\\'));
        const dir = patchPath.slice(0, cut);
        const base = patchPath.slice(cut + 1);
        const names = f.readdirSync(dir)
            .filter((n) => n.startsWith(`${base}.bak-`))
            .sort();
        for (const n of names.slice(0, -5)) f.unlinkSync(`${dir}/${n}`);
    } catch { /* 备份清理失败不影响主流程 */ }
}

/** 需要**手动重启**（HMR 覆盖不了）的旋钮 key——当前为空，留作显式钩子。 */
export const RESTART_KEYS = [];

/** 更新后是否必须重启（HMR 覆盖不了的变化；旋钮类目前都不需要）。 */
export function needsRestart(values) {
    return Object.keys(values ?? {}).some((k) => RESTART_KEYS.includes(k));
}
