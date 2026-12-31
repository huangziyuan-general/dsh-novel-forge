// lib/mcp-policy.js — MCP 通道的权限策略（纯函数，零 IO）。
//
// 借鉴催更姬「按模块三级权限 + 按作品授权 + 调用审计」的协作模型，口径按本插件的
// 工具面落地：25 个 novel_* 工具归 8 个模块，每模块三档 none / ro / rw；
// 另可按作品白名单收窄（NOVEL_FORGE_BOOKS）。
//
// 判定全部集中在 moduleOfTool / isWriteCall / checkCallAllowed 三处——mcp-standalone 的
// tools/list 过滤与 tools/call 拦截共用同一份，server.mjs 只负责读环境变量并 fail-fast。
// 新增工具时**必须**在 TOOL_MODULE 与（有动作的）READ_ACTIONS 补齐：缺 READ_ACTIONS 的
// 工具按「写」算（ro 下拒），缺 TOOL_MODULE 的工具一律拒绝（fail-closed——漏登记
// 就不受约束，等于新工具默认全权，权限策略形同虚设）。

export const MCP_MODULES = ['project', 'planning', 'settings', 'ledger', 'chapters', 'search', 'quality', 'library'];
export const MCP_LEVELS = ['none', 'ro', 'rw'];

/** 工具 → 模块。未登记的工具 moduleOfTool 返回 null（调用与列表一律拒绝，fail-closed）。 */
export const TOOL_MODULE = {
    novel_project: 'project',
    novel_outline: 'planning',
    novel_briefing: 'planning',
    novel_scene: 'planning',
    novel_chars: 'planning',
    novel_character: 'settings',
    novel_worldbook: 'settings',
    novel_glossary: 'settings',
    novel_ledger: 'ledger',
    novel_relation: 'ledger',
    novel_arc: 'ledger',
    novel_write_chapter: 'chapters',
    novel_search: 'search',
    novel_audit: 'quality',
    novel_noai_scan: 'quality',
    novel_quality: 'quality',
    novel_style: 'quality',
    novel_propose: 'quality',
    novel_polish: 'quality',
    novel_extract: 'quality',
    novel_diagnose: 'quality',
    novel_export: 'library',
    novel_import: 'library',
    novel_library: 'library',
    novel_clone_project: 'project',
};

/**
 * 无 action 参数、纯只读（不写任何文件）的工具（ro 下允许调用且保留在 tools/list）。
 * novel_export 会写 导出/ 文件，不属于纯只读（ro 下列表不出现、调用被拒）。
 */
export const READ_ONLY_TOOLS = new Set([
    'novel_briefing', 'novel_chars', 'novel_audit', 'novel_noai_scan', 'novel_diagnose',
]);

/** 带 action 参数的工具：这里列出的 action 视为只读，其余（含未知/缺省）一律按写处理。 */
export const READ_ACTIONS = {
    novel_project: ['status', 'check', 'phase', 'promise', 'preference', 'promise_revisions', 'promise_review', 'backups', 'trash'],
    novel_outline: ['align', 'outline_revisions', 'outline_log'],
    novel_character: ['list'],
    novel_worldbook: ['list', 'export', 'rules', 'rules_check'],
    novel_scene: ['get', 'list'],
    novel_ledger: [
        'query', 'status_at', 'timeline', 'list', 'pledge_list', 'sample_list', 'sample_prompt',
        'beat_list', 'ladder_check', 'ladder_list', 'canon_list', 'waiver_list',
    ],
    novel_search: ['query', 'status'],
    novel_quality: ['view', 'check'],
    novel_style: ['check', 'whitelist', 'rules'],
    novel_propose: ['list'],
    novel_polish: ['analyze'],
    // semantic 会写语义拆书报告，按写处理（不在只读清单里）；list/read/analyze 不落盘
    novel_library: ['list', 'read', 'analyze'],
    novel_import: ['preview'],
    novel_glossary: ['list'],
    novel_relation: ['query', 'status_at', 'timeline'],
    novel_arc: ['query', 'status_at', 'diagnose'],
};

/**
 * 解析 NOVEL_FORGE_MODULES：`chapters=ro,settings=none`（也接受 `:` 分隔与 read/write 别名）。
 * 未列出的模块默认 rw（缺省行为不变）。任何一项非法 → fail-fast（ok:false）。
 * @returns {{ok:boolean, permissions:object, error?:string}}
 */
export function parsePermissionSpec(raw) {
    const text = typeof raw === 'string' ? raw.trim() : '';
    if (text === '') return { ok: true, permissions: {} };
    const permissions = {};
    for (const part of text.split(/[,，\s]+/).filter(Boolean)) {
        const m = /^([a-z]+)\s*[=:]\s*([a-z]+)$/i.exec(part);
        if (m === null) {
            return { ok: false, permissions: {}, error: `NOVEL_FORGE_MODULES 项格式不对：「${part}」——每项形如 模块=级别（级别 none/ro/rw）；可用模块：${MCP_MODULES.join('/')}` };
        }
        const mod = m[1].toLowerCase();
        const rawLevel = m[2].toLowerCase();
        const level = rawLevel === 'ro' || rawLevel === 'read' || rawLevel === 'readonly' || rawLevel === 'r'
            ? 'ro'
            : rawLevel === 'write' || rawLevel === 'rw' || rawLevel === 'w'
                ? 'rw'
                : rawLevel === 'none' || rawLevel === 'deny' || rawLevel === 'off'
                    ? 'none'
                    : null;
        if (!MCP_MODULES.includes(mod)) {
            return { ok: false, permissions: {}, error: `NOVEL_FORGE_MODULES 模块名不认识：「${mod}」；可用模块：${MCP_MODULES.join('/')}` };
        }
        if (level === null) {
            return { ok: false, permissions: {}, error: `NOVEL_FORGE_MODULES 级别不认识：「${m[2]}」——只能是 none / ro / rw` };
        }
        permissions[mod] = level;
    }
    return { ok: true, permissions };
}

/** 解析 NOVEL_FORGE_BOOKS：`甲书,乙书` → 书名数组；空串 = 不收窄（null）。 */
export function parseBookScope(raw) {
    const text = typeof raw === 'string' ? raw.trim() : '';
    if (text === '') return { ok: true, books: null };
    const books = [];
    for (const part of text.split(/[,，、\n]+/).map((x) => x.trim()).filter(Boolean)) {
        // 与 assertBookName 同口径（不允许 / \ .. 控制字符）
        if (part === '.' || part === '..' || /[\/\\\0]/.test(part) || part.length > 80) {
            return { ok: false, books: null, error: `NOVEL_FORGE_BOOKS 里的书名非法：「${part}」` };
        }
        if (!books.includes(part)) books.push(part);
    }
    return { ok: true, books: books.length > 0 ? books : null };
}

export function parseMaxResultChars(raw) {
    const text = typeof raw === 'string' ? raw.trim() : '';
    if (text === '') return { ok: true, maxResultChars: null };
    const n = Number(text);
    if (!Number.isInteger(n) || n < 100) {
        return { ok: false, maxResultChars: null, error: `NOVEL_FORGE_MAX_RESULT_CHARS 必须是 ≥100 的整数（当前「${text}」）` };
    }
    return { ok: true, maxResultChars: n };
}

export function moduleOfTool(name) {
    return typeof name === 'string' && Object.prototype.hasOwnProperty.call(TOOL_MODULE, name)
        ? TOOL_MODULE[name]
        : null;
}

/** 这个调用是否写操作（按工具 + action 判）。未登记的工具按写处理（保守）。 */
export function isWriteCall(name, args = {}) {
    if (READ_ONLY_TOOLS.has(name)) return false;
    const read = READ_ACTIONS[name];
    if (Array.isArray(read)) {
        const action = typeof args?.action === 'string' ? args.action : '';
        if (!read.includes(action)) return true;
        // 少数「同名动作既读又写」的按参数细分
        if (name === 'novel_project') {
            if (action === 'phase' && args.stage !== undefined) return true;
            if (action === 'promise' && typeof args.promise === 'string') return true;
            if (action === 'preference' && (args.preference !== undefined || args.preferenceId !== undefined)) return true;
        }
        return false;
    }
    return true;
}

/** 某工具在 ro 授权下是否仍可见（有读动作或纯只读）。 */
export function toolHasReadCapability(name) {
    if (READ_ONLY_TOOLS.has(name)) return true;
    return Array.isArray(READ_ACTIONS[name]) && READ_ACTIONS[name].length > 0;
}

/** tools/list 过滤：none 模块的工具不列出；ro 模块只列有读能力的工具；未配权限原样返回。 */
export function filterToolsForPolicy(tools, permissions = {}) {
    const list = Array.isArray(tools) ? tools : [];
    if (permissions === null || typeof permissions !== 'object' || Object.keys(permissions).length === 0) return list;
    return list.filter((t) => {
        const mod = moduleOfTool(t?.name);
        if (mod === null) return false; // 未登记工具不出现在列表里（fail-closed）
        const level = permissions[mod] ?? 'rw';
        if (level === 'none') return false;
        if (level === 'ro') return toolHasReadCapability(t.name);
        return true;
    });
}

/**
 * 调用放行判定：返回 null = 放行；否则返回可读拒绝原因（前缀 CAPABILITY_DENIED）。
 */
export function checkCallAllowed(name, args = {}, permissions = {}) {
    const mod = moduleOfTool(name);
    if (mod === null) {
        return `CAPABILITY_DENIED: 工具「${name}」未登记模块授权（lib/mcp-policy.js 的 TOOL_MODULE）`
            + '——未登记工具默认拒绝（fail-closed），登记模块后重启通道再用。';
    }
    const level = permissions?.[mod] ?? 'rw';
    if (level === 'rw') return null;
    if (level === 'none') {
        return `CAPABILITY_DENIED: 模块「${mod}」在本 MCP 连接未授权（none）——${name} 被拒绝。`
            + `需要时在连接配置的 NOVEL_FORGE_MODULES 里把它改为 ro 或 rw（如 ${mod}=ro）后重启通道。`;
    }
    if (isWriteCall(name, args)) {
        return `CAPABILITY_DENIED: 模块「${mod}」在本 MCP 连接是只读授权（ro）——${name} 的写动作被拒绝。`
            + `要写入请把 ${mod} 提到 rw 后重启通道；只读查询不受影响。`;
    }
    return null;
}

/** 参数里表示「哪本书」的键：不止 book——clone 的 from_book/new_book、
 *  library analyze 的 compare_book 同样是跨书访问面，只查 book 可被绕过。 */
export const BOOK_ARG_KEYS = ['book', 'from_book', 'new_book', 'compare_book'];

/**
 * 作品白名单判定（整组参数）：任一书目参数不在白名单 → 拒。
 * 另管文件路径面：novel_import 的 file / novel_library 的 path 读的是工作区
 * 任意文本——白名单开着时，路径首段必须是已授权书目目录（否则可借导入之名
 * 读别书正文）。松散素材文件请移进已授权书目目录，或改用 content/text 粘贴。
 */
export function checkBooksAllowed(name, args = {}, books) {
    if (!Array.isArray(books) || books.length === 0) return null;
    const src = args !== null && typeof args === 'object' ? args : {};
    for (const key of BOOK_ARG_KEYS) {
        const denied = checkBookAllowed(src[key], books);
        if (denied !== null) return denied;
    }
    const fileArg = name === 'novel_import' ? src.file : name === 'novel_library' ? src.path : undefined;
    if (typeof fileArg === 'string' && fileArg.trim() !== '') {
        const rel = fileArg.trim().replace(/\\/g, '/');
        const first = rel.split('/')[0];
        if (rel.startsWith('/') || rel.split('/').includes('..') || !books.includes(first)) {
            return `BOOK_SCOPE_DENIED: 本 MCP 连接只授权作品 [${books.join('、')}]，文件路径「${fileArg}」不在已授权书目目录内。`
                + '把素材移进已授权书目目录再导入，或改用 content/text 直接粘贴全文。';
        }
    }
    return null;
}

/** 作品白名单判定（单个书名不在白名单 → 拒）。 */
export function checkBookAllowed(book, books) {
    if (!Array.isArray(books) || books.length === 0) return null;
    if (typeof book !== 'string' || book.trim() === '') return null; // 缺 book 由工具自身参数校验报错
    if (books.includes(book)) return null;
    return `BOOK_SCOPE_DENIED: 本 MCP 连接只授权作品 [${books.join('、')}]，当前请求的书「${book}」不在其中。`
        + '要访问别的书，在连接配置的 NOVEL_FORGE_BOOKS 里加上它后重启通道。';
}

/** 审计记录里允许出现的参数键（白名单）：只记定位信息，绝不记正文/设定/账本内容。 */
const AUDIT_ARG_KEYS = ['action', 'book', 'chapter', 'name', 'id', 'from', 'to', 'v', 'term', 'tag', 'platform', 'backupId'];

/** 抽取可安全写进审计的参数摘要（白名单键 + 原参数键数/字符量，不含内容值）。 */
export function sanitizeAuditArgs(args) {
    const src = args !== null && typeof args === 'object' && !Array.isArray(args) ? args : {};
    const safe = {};
    for (const key of AUDIT_ARG_KEYS) {
        if (src[key] === undefined) continue;
        const value = src[key];
        if (typeof value === 'string') safe[key] = value.slice(0, 80);
        else if (typeof value === 'number' || typeof value === 'boolean') safe[key] = value;
    }
    let chars = 0;
    for (const value of Object.values(src)) {
        if (typeof value === 'string') chars += value.length;
    }
    return { args: safe, argKeys: Object.keys(src), argChars: chars };
}

/** 一条审计记录（JSONL 一行）：动作/对象/结果/耗时/返回字符数，不存正文。 */
export function summarizeAuditEntry({ ts, tool, args, ok, ms, resultChars, error, denied = false }) {
    const safe = sanitizeAuditArgs(args);
    const entry = {
        ts: typeof ts === 'string' ? ts : new Date().toISOString(),
        tool: String(tool ?? ''),
        ok: ok === true,
        ms: Number.isFinite(ms) ? Math.round(ms) : 0,
        resultChars: Number.isInteger(resultChars) ? resultChars : 0,
        ...safe,
    };
    if (denied === true) entry.denied = true;
    if (!entry.ok && typeof error === 'string' && error !== '') entry.error = error.slice(0, 200);
    return entry;
}

/** 返回文本截断（可选读预算）：原文不超上限原样返回；超出截断并附可读提示。 */
export function truncateResultText(text, maxResultChars) {
    const source = String(text ?? '');
    if (!Number.isInteger(maxResultChars) || maxResultChars <= 0 || source.length <= maxResultChars) {
        return { text: source, truncated: false, originalChars: source.length };
    }
    return {
        text: `${source.slice(0, maxResultChars)}\n…（已按 NOVEL_FORGE_MAX_RESULT_CHARS=${maxResultChars} 截断，原始 ${source.length} 字符；需要完整结果请分章节/分实体查询）`,
        truncated: true,
        originalChars: source.length,
    };
}
