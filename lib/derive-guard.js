// lib/derive-guard.js — 派生面直写守卫（⑥，宿主 tools 服务 guard 通道）。
//
// 存在理由：不变量 1「所有书稿文件读写必须走 ctx.fs」是**开发纪律**，不是**运行期强制**——
// 模型仍可用宿主工具（bash / write / edit）直写书数据文件，绕过版本守卫、台账一致性
// 与审计。事后漂移对账（health.js → novel_project check drift）只能把绕过**显形**，
// 拦不住。本模块在 tools 执行管线的前置层拦：宿主 ToolsService.guard 是**单调拒认**
// （只有拒认、没有放行结果，监听顺序翻不回许可）——非 novel_* 工具对书数据文件的
// 写入被直接拒绝，写派生面的唯一通道回到工具链。
//
import * as storeApi from './store.js';

// 纯函数（本模块纪律）：判定函数只吃 ToolExecution、返回「拒/放」数据；注册与卸载
// 在 apply 一行（ctx.effect 登记 guard 的 disposer，插件卸载自动注销）。宿主无
// guard 通道时（MCP/测试/旧宿主）apply 跳过注册，降级为事后漂移检测，不牵连 mount。

/**
 * 书数据面提示词清单（与 store.js `pathsFor` 对账——**由 pathsFor 派生**，不再手抄字面量；
 * 目录改名时只改 pathsFor，守卫跟着走）。目标串里出现即视为书数据文件写入；
 * 目录提示带尾 `/`，文件提示是裸文件名（**cd 进目录后的相对写也拦到**）。
 * 覆盖：`.novel/` `账本/` + 书稿正文 `正文/` + 设定/人物 `设定/` `人物/` + 大纲 `大纲/` `细纲/` +
 * 承诺书 + `novel.json` + `facts.json` + `伏笔.json` …
 */
export const DERIVE_HINTS = deriveHints();

/** 从 `store.pathsFor` 派生书数据面提示词（纯函数；只加导出不改 store 行为）。 */
export function deriveHints(store = storeApi) {
    const probe = '__nf_probe__';
    const P = store.pathsFor(probe);
    const strip = (x) => String(x ?? '').replace(new RegExp(`^${probe}/`), '').replace(/^\/+/, '');
    const dirOf = (x) => { const t = strip(x); return t === '' ? '' : `${t.replace(/\/+$/, '')}/`; };
    const parentDirOf = (x) => dirOf(strip(x).split('/').slice(0, -1).join('/'));
    const base = (x) => strip(x).split('/').pop() ?? '';
    const ledgerBase = dirOf(P.ledgerDir);          // 账本/
    const novelDir = parentDirOf(P.audit);          // .novel/（audit/proposals/… 都在其下）
    const charDir = parentDirOf(P.character ? P.character('x') : `${probe}/人物/x.md`); // 人物/
    const settingDir = parentDirOf(P.worldbook);    // 设定/
    const outlineDir = parentDirOf(P.bookOutline);  // 大纲/
    const hints = [
        dirOf(P.chaptersDir),                       // 正文/
        ledgerBase,                                 // 账本/
        novelDir || '.novel/',                      // .novel/
        outlineDir,                                 // 大纲/
        charDir,                                    // 人物/
        settingDir,                                 // 设定/
        base(P.meta) || 'novel.json',               // novel.json
        base(P.facts) || 'facts.json',              // facts.json
        base(P.foreshadows) || '伏笔.json',         // 伏笔.json
        '承诺书',                                    // 设定/故事承诺书.md 等承诺书
    ];
    return [...new Set(hints.filter((h) => h !== ''))];
}

function writeTargetOf(exec) {
    if (exec?.name === 'bash') return String(exec.arguments?.command ?? '');
    if (exec?.name === 'write' || exec?.name === 'edit') return String(exec.arguments?.file_path ?? '');
    return '';
}

/**
 * 派生面直写拒认判定（ToolGuard 本体，纯函数可直测）。
 * @param exec ToolExecution（name + arguments，宿主管线在 dispatch 前传入）
 * @returns undefined = 放行；{ reason } = 拒认（宿主把 reason 作为该调用的报错文案给模型）
 */
export function derivedWriteDenial(exec) {
    // 插件自有工具豁免：novel_* 是写派生面的合法通道（工具链内部才带版本守卫/台账一致性/审计）。
    if (typeof exec?.name !== 'string' || exec.name.startsWith('novel_')) return undefined;
    const target = writeTargetOf(exec);
    if (target === '') return undefined;
    // bash 只读命令（cat/grep/ls/… 读书稿，不写）不在「写派生面拒认」面；
    // 否则 `cat 正文/…`、`grep novel.json` 也会被拒。只要命令里没有写操作就放行。
    if (exec.name === 'bash' && isReadOnlyBash(target)) return undefined;
    if (!DERIVE_HINTS.some((h) => target.includes(h))) return undefined;
    return {
        reason: '书的数据文件（.novel/、账本/、正文/、设定/、人物/、大纲/、novel.json 等）由 novel_* 工具维护——版本守卫、'
            + '台账一致性与审计都在工具链内，直接写会绕过它们并造成派生面漂移。'
            + '请改走工具：检索索引 novel_search build、账本 novel_ledger/novel_relation/novel_arc、'
            + '体检/对账 novel_project check/repair。守卫只拒不放行，确需直写须先卸载本插件。',
    };
}


/**
 * 纯读 bash 命令：按命令链分隔符（&&、||、;、换行、|）拆段，
 * 每段首 token 必须属于 READ_ONLY_BASH，任一段命中重定向或写工具即非只读。
 * `cd` 归入只读集合（`cd 目录 && ls` 放行；`cd 目录 && rm x` 仍拒）。
 */
const READ_ONLY_BASH = new Set([
    'cat','grep','egrep','fgrep','rg','head','tail','ls','find','wc','stat','file','more','less','sed','awk',
    'test','read','pwd','echo','printf','cd','true',
    // 纯读的文本处理/格式化工具（真实误拦案例：`ls | sort -V | tail` 整条被拒）
    'sort','uniq','cut','tr','nl','tac','rev','fold','comm','diff','cmp','column','paste','join','seq',
    'basename','dirname','realpath','readlink','jq','zcat','sha1sum','sha256sum','md5sum','md5',
]);
function isReadOnlyBash(command) {
    let t = String(command ?? '').trim();
    if (t === '') return false;
    // 无害重定向先掩掉再判写：`2>/dev/null` / `2>&1` / `>/dev/null` 并不写书数据面
    // （真实误拦案例：`cat 细纲/第16章.md 2>/dev/null | head -60` 被出错的 stderr 重定向判成写）。
    t = t.replace(/(\d?>>?\s*\/dev\/null|2>&1)/g, (m) => ' '.repeat(m.length));
    // 全局写特征（任一段出现即非只读）
    if (/(>>|>|<<)/.test(t)) return false;
    if (/\b(tee|cp|mv|rm|touch|mkdir|sed\s+-i|sed\s+--in-place|python\d*|node\s+-e|perl\s+-i|xargs|truncate|shred|unlink)\b/.test(t)) return false;
    if (/\bsort\b[^\n]*\s(?:-o|--output)\b/.test(t)) return false; // sort -o 是写文件，不是纯读
    if (/\bfind\b[^\n]*\s-delete\b/.test(t)) return false;
    // 引号里的 | ; && 是检索词不是命令分隔符（grep -E "第|章" 属只读）——
    // 拆段前先把引号内容掩成空白（写特征已在上面对原文判过，掩码不放松写拦截）。
    const masked = t.replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"/g, (m) => ' '.repeat(m.length));
    // 按段拆，每段首 token 必须只读
    const segments = masked.split(/&&|\|\||[;\n]|\|/).map(s => s.trim()).filter(s => s !== '');
    if (segments.length === 0) return false;
    for (const seg of segments) {
        const first = seg.split(/\s+/)[0]?.replace(/^.*\//, '');
        if (!READ_ONLY_BASH.has(first)) return false;
    }
    return true;
}

