// lib/derive-guard.js — 派生面直写守卫（⑥，宿主 tools 服务 guard 通道）。
//
// 存在理由：不变量 1「所有书稿文件读写必须走 ctx.fs」是**开发纪律**，不是**运行期强制**——
// 模型仍可用宿主工具（bash / write / edit）直写书数据文件，绕过版本守卫、台账一致性
// 与审计。事后漂移对账（health.js → novel_project check drift）只能把绕过**显形**，
// 拦不住。本模块在 tools 执行管线的前置层拦：宿主 ToolsService.guard 是**单调拒认**
// （只有拒认、没有放行结果，监听顺序翻不回许可）——非 novel_* 工具对书数据文件的
// 写入被直接拒绝，写派生面的唯一通道回到工具链。
//
// 已知边界（有意不做）：本守卫只看工具入参的**字面串**，拿不到 cwd 与真实路径——
// 非字面寻址（通配符 `cp x.md */*5章*.md`、变量拼接、`patch -p1 -i p.diff` / `git apply`、
// `cd */ && rm -rf *`）从原理上就挡不住。拦这类得靠宿主在执行层解析真实路径（guard 拿到
// ToolExecution 只有 name+arguments），或事后完整性对账。这里守住的是「模型无意绕过」
// 的主路径：命令串里看得见书数据面、且命令有写能力。刻意绕过的兜底是 novel_project
// check 的漂移显形与审计行。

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

/**
 * 写目标串：按宿主真实注册的工具名取「可能包含书数据面路径的入参」。
 * 宿主 DSH 0.3.0-rc.4 的 dsh-tool-fs 注册 write / edit / read / read_image / **apply_patch**，
 * 且 apply_patch 在 Web 的 standard / ptc / cordis preset 默认提供（宿主文档原文：
 * 「未设置时跟随 edit」）、工具引导写明「跨文件修改优先用 apply_patch」——不认它就是
 * 给绕过留正门。另有可组合的 str_replace_editor（参数 path）与 Windows 的 pwsh。
 * **宿主升级时对着 dsh-tool-fs / dsh-tool-str-replace-editor / dsh-tool-bash 的注册表复核**
 * （test/derive-guard.test.mjs 的工具名覆盖清单用例是提醒，不是自动发现）。
 */
/**
 * apply_patch 的写目标只能取补丁头的文件路径——入参 input 是整段补丁正文，
 * 把正文当目标会让「改了含 novel.json / 承诺书 字样的源码或文档」也被整段误拒
 * （2026-12-24 实测：编辑本插件文档/测试时被自己的守卫拦下）。
 */
function applyPatchTargets(input) {
    const paths = [];
    const re = /^\*\*\*\s+(?:Add File|Update File|Delete File|Move to):\s*(.+?)\s*$/gm;
    let m;
    while ((m = re.exec(String(input ?? ''))) !== null) paths.push(m[1]);
    return paths.join('\n');
}

function writeTargetOf(exec) {
    if (exec?.name === 'bash' || exec?.name === 'pwsh') return String(exec.arguments?.command ?? '');
    if (exec?.name === 'apply_patch') return applyPatchTargets(exec.arguments?.input ?? '');
    if (exec?.name === 'str_replace_editor') {
        const a = exec.arguments ?? {};
        // create/str_replace/insert 都带 path；view 只读，但也一并判——命中提示词才拒，
        // 读正文（path 含 正文/）本就命中提示词……所以 view 必须豁免。
        if (a.command === 'view') return '';
        return String(a.path ?? '');
    }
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
    // bash / pwsh 只读命令（cat/grep/ls/… 读书稿，不写）不在「写派生面拒认」面；
    // 否则 `cat 正文/…`、`grep novel.json` 也会被拒。只要命令里没有写操作就放行。
    if (exec.name === 'bash' && isReadOnlyBash(target)) return undefined;
    if (exec.name === 'pwsh' && isReadOnlyPwsh(target)) return undefined;
    const normalized = target.replace(/\\/g, '/');
    // cat/tee 的**带引号定界符** heredoc 正文是纯字面数据（如写提示词文件），
    // 正文里出现「账本 人物 大纲」这类自然词不代表在写书数据面——先掩掉正文再扫路径；
    // 重定向目标/命令本身保留，`cat <<'EOF' > 某书/novel.json` 仍按提示词命中拒绝。
    const scanTarget = exec.name === 'bash' ? maskLiteralHeredocBodies(normalized) : normalized;
    if (!DERIVE_HINTS.some((h) => hintMatches(scanTarget, h))) return undefined;
    return {
        reason: '书的数据文件（.novel/、账本/、正文/、设定/、人物/、大纲/、novel.json 等）由 novel_* 工具维护——版本守卫、'
            + '台账一致性与审计都在工具链内，直接写会绕过它们并造成派生面漂移。'
            + '读取与写入都请改走工具：设定/场景契约.json → novel_scene get/list；账本/伏笔.json 与事实账本 → novel_ledger list/query、'
            + 'novel_relation、novel_arc；设定/故事承诺书.md → novel_project promise；世界书 → novel_worldbook list；'
            + '人物 → novel_character list；大纲/细纲 → novel_outline；正文 → novel_write_chapter / novel_propose；'
            + '检索索引 novel_search build；体检/对账 novel_project check/repair。'
            + '守卫只拒不放行，确需直写须先卸载本插件。',
    };
}

/**
 * 提示词命中判定：目录提示带尾 `/`（如 `人物/`），但 `cd 某书/人物 && rm x` 这类
 * 进入目录后的相对写里目录名没有尾斜杠——只按 `includes('人物/')` 会漏拦。
 * 目录提示按路径段边界匹配（前：行首/斜杠/空白/引号/等号/括号；后：斜杠/空白/引号/右括号/结尾）。
 * 文件提示（novel.json / 承诺书…）仍按子串匹配。
 */
function hintMatches(normalized, hint) {
    if (!hint.endsWith('/')) return normalized.includes(hint);
    const name = hint.slice(0, -1).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // 目录提示只按**路径邻接**匹配（2026-12-25 审计补，2027-01 真机误拒收窄）：
    //   · `账本/…` / `大纲/细纲`：目录名后面直接跟 `/`（前边界可为行首/空白/引号/`/` 等）；
    //   · `某书/人物` / `某书/人物&&rm`：目录名前面是 `/`，后面是路径结尾或命令分隔符；
    // 普通空白分隔的自然语（提示词正文里的「迷雾 账本 沈砚」）不再算命中——
    // 之前前/后边界都收空白，任何含目录名的文字都会被拒。
    const afterSlash = new RegExp(`(?:^|[\\s/'"=:(])${name}/`).test(normalized);
    const precededSlash = new RegExp(`/${name}(?=$|[\\s'")=:,&;|])`).test(normalized);
    return afterSlash || precededSlash;
}

/**
 * 掩掉 `cat`/`tee` 带引号定界符 heredoc 的正文（保留行长度与换行）。
 * 定界符加引号 → shell 不展开正文（纯数据，不是可执行脚本/命令替换），
 * 只有这类正文可以安全地从路径提示扫描里隐藏；未加引号的 heredoc 仍原样参与检测。
 */
function maskLiteralHeredocBodies(command) {
    const lines = String(command ?? '').split('\n');
    const out = [];
    let i = 0;
    while (i < lines.length) {
        const line = lines[i];
        out.push(line);
        const hm = /^(\s*(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*)(?:cat|tee)\s+[^\n]*?<<-?\s*(['"])([A-Za-z_][A-Za-z0-9_]*)\2/.exec(line);
        if (!hm) { i += 1; continue; }
        const delim = hm[3];
        let j = i + 1;
        while (j < lines.length && lines[j].trim() !== delim) j += 1;
        if (j >= lines.length) { i += 1; continue; } // 未闭合不掩码，交给常规 fail-closed 判定
        for (let k = i + 1; k < j; k += 1) out.push(' '.repeat(lines[k].length));
        out.push(lines[j]);
        i = j + 1;
    }
    return out.join('\n');
}

// PowerShell 的只读判定：写指示符清单（引号外）+ 重定向。比 bash 的白名单粗——
// Windows 是次要平台，目标是「看得见的写拦得住、看得见的读放得过」。
// 2026-12-25 全量审计补齐：cmdlet 别名（sc/ac/ri/copy/ren/ni/del…）与 .NET 文件写 API
// 都属常见写通道，此前只列长名，别名与 [IO.File]::WriteAllText 直接漏拦。
// 别名表含 PowerShell 里常见的 `rm`/`cp`/`mv`（Remove-/Copy-/Move-Item 的别名，与 bash
// 同名但在 PowerShell 里都是写操作）——旧表只列了 ri/cpi/mi 长别名，漏了这三个短别名。
const PWSH_WRITE_RE = /(^|[\n;|&({])\s*(?:Set-Content|Add-Content|Out-File|Remove-Item|Copy-Item|Move-Item|Rename-Item|New-Item|Clear-Content|Tee-Object|Export-Csv|Export-Clixml|Compress-Archive|Expand-Archive|Set-ItemProperty|Invoke-Expression|Invoke-Command|Start-Process|Set-Acl|Set-Item|sc|ac|clc|ri|del|erase|rd|rmdir|rm|cp|mv|copy|cpi|mi|move|ren|rni|ni|tee|iex|icm)\b/i;
const PWSH_DOTNET_WRITE_RE = /\[(?:System\.)?IO\.(?:File|Directory)\]::(?:Write|Append|Delete|Copy|Move|Create|Replace|Open)\w*/i;
function isReadOnlyPwsh(command) {
    // 单/双引号内容掩掉（PowerShell 字符串里的 > 与 cmdlet 名不算）
    const masked = String(command ?? '')
        .replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"/g, (m) => ' '.repeat(m.length))
        .replace(/2>&1/g, '     ');           // stderr 合并不是写（与 bash 的 2>/dev/null 同一豁免）
    if (/>>?/.test(masked)) return false;      // 存在重定向即非只读
    if (PWSH_WRITE_RE.test(masked)) return false;
    return !PWSH_DOTNET_WRITE_RE.test(masked);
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

// 只读 git 子命令白名单（2027-01 真机误拒：会话里 git status/diff/log 被拒）。
// 只收纯查询子命令；带 `--output` 写文件的选项单独拒（写盘不属只读）。
const READ_ONLY_GIT_SUBCOMMANDS = new Set([
    'status', 'diff', 'log', 'show', 'blame', 'rev-parse', 'rev-list', 'ls-files', 'ls-tree',
    'describe', 'grep', 'shortlog', 'whatchanged', 'name-rev', 'merge-base', 'cat-file',
    'count-objects', 'check-ignore', 'check-attr', 'var', 'version',
]);
function gitIsReadOnly(rawSeg) {
    const tokens = shellTokens(rawSeg);
    let i = 1;
    while (i < tokens.length) {
        const t = tokens[i];
        if (t === '-C' || t === '--git-dir' || t === '--work-tree') { i += 2; continue; }
        if (t.startsWith('--git-dir=') || t.startsWith('--work-tree=')) { i += 1; continue; }
        if (['--no-pager', '--bare', '--no-replace-objects', '--literal-pathspecs', '--glob-pathspecs',
            '--noglob-pathspecs', '--icase-pathspecs', '--no-optional-locks', '--version', '--help'].includes(t)) {
            i += 1;
            continue;
        }
        break;
    }
    if (i >= tokens.length) return false;
    const sub = tokens[i];
    if (!READ_ONLY_GIT_SUBCOMMANDS.has(sub)) return false;
    for (let k = i + 1; k < tokens.length; k += 1) {
        const t = tokens[k];
        if (t === '--output' || t.startsWith('--output=')) return false;
        if (sub === 'grep' && (t === '--open-files-in-pager' || t.startsWith('--open-files-in-pager='))) return false;
    }
    return true;
}

// 命令替换校验通过后的占位 token：它在段里可以当只读命令/赋值右值看。
const READONLY_SUB_MARK = '__NF_RO_SUB__';
// 赋值时禁止改写的危险环境变量（改 PATH/IFS 等可让后续白名单命令跑成任意程序）。
const UNSAFE_ASSIGN = new Set([
    'PATH','IFS','LD_PRELOAD','LD_LIBRARY_PATH','BASH_ENV','ENV','CDPATH',
    'SHELLOPTS','BASHOPTS','PS4','PROMPT_COMMAND','GLOBIGNORE','HOME','TMPDIR',
]);

/**
 * 扫描命令串里的命令替换：`$( ... )`、反引号 `` ` ... ` `` 与算术 `$(( ... ))`。
 * 单引号内是字面量不执行；双引号内照常执行（要抽出来验）。
 * 返回 { text: 用占位 token 替换后的串, subs: 待递归校验的子命令 }；
 * 括号/引号不闭合等无法确定边界的情形返回 null（上层按非只读拒，fail-closed）。
 */
function extractCommandSubs(input) {
    const subs = [];
    // 从 start（指向 `(` 或反引号后的首字符）读到配对收尾；respectQuotes 时跳过引号内容。
    const readParen = (s, openIdx) => {
        // s[openIdx] === '('，depth 从 1 起
        let depth = 1;
        let i = openIdx + 1;
        let quote = null;
        while (i < s.length) {
            const c = s[i];
            if (c === '\\') { i += 2; continue; }
            if (quote) {
                if (c === quote) quote = null;
                i++;
                continue;
            }
            if (c === "'" || c === '"') { quote = c; i++; continue; }
            if (c === '(') depth++;
            else if (c === ')') {
                depth--;
                if (depth === 0) return { inner: s.slice(openIdx + 1, i), end: i + 1 };
            }
            i++;
        }
        return null;
    };
    const readBacktick = (s, openIdx) => {
        let i = openIdx + 1;
        let inner = '';
        while (i < s.length) {
            const c = s[i];
            if (c === '\\') { inner += s.slice(i, i + 2); i += 2; continue; }
            if (c === '`') return { inner, end: i + 1 };
            inner += c;
            i++;
        }
        return null;
    };
    const readArith = (s, openIdx) => {
        // s[openIdx] === '(' 且前一个是 '$'；要求形如 $(( ... ))
        if (s[openIdx + 1] !== '(') return null;
        let depth = 0;
        let i = openIdx + 2;
        while (i < s.length) {
            const c = s[i];
            if (c === '(') depth++;
            else if (c === ')') {
                if (depth === 0) {
                    if (s[i + 1] !== ')') return null;
                    return { inner: s.slice(openIdx + 2, i), end: i + 2 };
                }
                depth--;
            }
            i++;
        }
        return null;
    };
    let out = '';
    let i = 0;
    while (i < input.length) {
        const ch = input[i];
        if (ch === '\\') { out += input.slice(i, i + 2); i += 2; continue; }
        if (ch === "'") {
            // 单引号原样拷贝（含未闭合 → fail-closed）
            let j = i + 1;
            while (j < input.length && input[j] !== "'") j++;
            if (j >= input.length) return null;
            out += input.slice(i, j + 1);
            i = j + 1;
            continue;
        }
        if (ch === '"') {
            // 双引号：逐字符拷，内部仍要抽命令替换
            let j = i + 1;
            let buf = '"';
            let closed = false;
            while (j < input.length) {
                const c = input[j];
                if (c === '\\') { buf += input.slice(j, j + 2); j += 2; continue; }
                if (c === '"') { buf += '"'; j++; closed = true; break; }
                if (c === '$' && input[j + 1] === '(') {
                    if (input[j + 2] === '(') {
                        const a = readArith(input, j + 1);
                        if (!a) return null;
                        if (/\$\(|`/.test(a.inner)) return null;
                        buf += ` ${READONLY_SUB_MARK} `;
                        j = a.end;
                        continue;
                    }
                    const p = readParen(input, j + 1);
                    if (!p) return null;
                    subs.push(p.inner);
                    buf += ` ${READONLY_SUB_MARK} `;
                    j = p.end;
                    continue;
                }
                if (c === '`') {
                    const b = readBacktick(input, j);
                    if (!b) return null;
                    subs.push(b.inner);
                    buf += ` ${READONLY_SUB_MARK} `;
                    j = b.end;
                    continue;
                }
                buf += c;
                j++;
            }
            if (!closed) return null;
            out += buf;
            i = j;
            continue;
        }
        // 进程替换 <(cmd) / >(cmd)：引号外才生效；内层命令同样必须只读
        if ((ch === '<' || ch === '>') && input[i + 1] === '(') {
            const p = readParen(input, i + 1);
            if (!p) return null;
            subs.push(p.inner);
            out += ` ${READONLY_SUB_MARK} `;
            i = p.end;
            continue;
        }
        if (ch === '$' && input[i + 1] === '(') {
            if (input[i + 2] === '(') {
                const a = readArith(input, i + 1);
                if (!a) return null;
                if (/\$\(|`/.test(a.inner)) return null;
                out += ` ${READONLY_SUB_MARK} `;
                i = a.end;
                continue;
            }
            const p = readParen(input, i + 1);
            if (!p) return null;
            subs.push(p.inner);
            out += ` ${READONLY_SUB_MARK} `;
            i = p.end;
            continue;
        }
        if (ch === '`') {
            const b = readBacktick(input, i);
            if (!b) return null;
            subs.push(b.inner);
            out += ` ${READONLY_SUB_MARK} `;
            i = b.end;
            continue;
        }
        out += ch;
        i++;
    }
    return { text: out, subs };
}

/**
 * 白名单命令自带的**原地写能力**（引号掩码后按 token 扫描）：
 *   · sed：任一短 flag 簇含小写 i（-Ei / -ni / -i / -i.bak），或 --in-place[=后缀]。
 *     旧判据只认「sed 紧跟 -i」，`sed -Ei 's/旧/新/' 正文/…` 这类**最自然的写法**全被放行。
 *   · awk / gawk：-i（inplace 扩展）、--include=inplace。
 *   · find 的 -exec / -execdir / -ok / -okdir / -fprint* / -fls / -fprintf（任意执行/落盘）。
 * 扫描必须在**引号掩码后**做：脚本正文里的 `-i`（如 sed 's/a-i/b/'）不是 flag。
 * 只对 sed/awk/gawk 做「命令名之后的 flag 序列」扫描——全局扫会把 `grep -i`（大小写
 * 开关，极常用的只读参数）误杀；find 的写特征 token 全仓独一份，可以全局扫。
 */
const SED_INPLACE_TOKEN = /^-[A-Za-z]*i[A-Za-z.]*$|^--in-place(?:=|$)/;
const AWK_INPLACE_TOKEN = /^-i$|^--include(?:=|$)/;
const FIND_WRITE_TOKEN = /(?:^|\s)-(?:exec|execdir|ok|okdir|fprint|fprint0|fls|fprintf)(?:\s|=|$)/;
// sed/awk 脚本按「脚本参数」解析（不是拿整条命令串正则碰运气）：
//   · sed：s 命令的 w/W/e/E flag、命令位的 w/W/e/E、-f/--file 脚本文件（不可验，按有写能力拒）
//   · awk：system()、print/printf 在括号深度 0 处的 > / >> / | 重定向、-f 程序文件
// 引号里的文件名/替换文本不再被误当命令（旧实现 `sed 's/a/w b/'`、`awk '{print ($1 > 5)}'` 会误拒）。
function shellTokens(raw) {
    const s = String(raw ?? '');
    const tokens = [];
    let cur = '';
    let quote = null;
    let has = false;
    for (let i = 0; i < s.length; i += 1) {
        const c = s[i];
        if (quote) {
            if (c === '\\' && quote === '"' && i + 1 < s.length) { cur += s[i + 1]; i += 1; continue; }
            if (c === quote) { quote = null; continue; }
            cur += c;
            continue;
        }
        if (c === "'" || c === '"') { quote = c; has = true; continue; }
        if (c === '\\' && i + 1 < s.length) { cur += s[i + 1]; i += 1; has = true; continue; }
        if (/\s/.test(c)) {
            if (has) { tokens.push(cur); cur = ''; has = false; }
            continue;
        }
        cur += c;
        has = true;
    }
    if (has) tokens.push(cur);
    return tokens;
}

function sedScriptHasWrite(script) {
    const n = script.length;
    let i = 0;
    while (i < n) {
        const c = script[i];
        if (c === '\n' || c === ';' || c === '}' || /\s/.test(c)) { i += 1; continue; }
        if (c === '#') { while (i < n && script[i] !== '\n') i += 1; continue; }
        // 地址：行号 / $ / 正则地址 /.../ / 步进地址 first~step / +N / ~N，可带 ! 取反
        let progressed = true;
        while (progressed && i < n) {
            progressed = false;
            if (script[i] === '!') { i += 1; progressed = true; continue; }
            if (script[i] === '$') { i += 1; progressed = true; continue; }
            if (/[0-9]/.test(script[i]) || script[i] === '+' || script[i] === '~') {
                while (i < n && /[0-9+~]/.test(script[i])) i += 1;
                progressed = true;
                continue;
            }
            if (script[i] === '/') {
                i += 1;
                while (i < n) {
                    if (script[i] === '\\') { i += 2; continue; }
                    if (script[i] === '/') { i += 1; break; }
                    i += 1;
                }
                progressed = true;
                continue;
            }
            if (script[i] === '\\' && i + 1 < n) {
                const d = script[i + 1];
                i += 2;
                while (i < n) {
                    if (script[i] === '\\') { i += 2; continue; }
                    if (script[i] === d) { i += 1; break; }
                    i += 1;
                }
                progressed = true;
                continue;
            }
        }
        if (i >= n) break;
        if (/\s/.test(script[i])) { i += 1; continue; }
        const cmd = script[i];
        if (cmd === 's') {
            if (i + 1 >= n) return true;
            const d = script[i + 1];
            let j = i + 2;
            for (let k = 0; k < 2 && j < n; k += 1) {
                while (j < n) {
                    if (script[j] === '\\') { j += 2; continue; }
                    if (script[j] === d) { j += 1; break; }
                    j += 1;
                }
            }
            let f = j;
            while (f < n && /[A-Za-z0-9]/.test(script[f])) f += 1;
            if (/[wWeE]/.test(script.slice(j, f))) return true;
            i = f;
            continue;
        }
        if (cmd === 'y') {
            if (i + 1 >= n) return true;
            const d = script[i + 1];
            let j = i + 2;
            for (let k = 0; k < 2 && j < n; k += 1) {
                while (j < n) {
                    if (script[j] === '\\') { j += 2; continue; }
                    if (script[j] === d) { j += 1; break; }
                    j += 1;
                }
            }
            i = j;
            continue;
        }
        if (cmd === 'w' || cmd === 'W' || cmd === 'e' || cmd === 'E') return true;
        if (cmd === 'r' || cmd === 'R' || cmd === 'b' || cmd === 't' || cmd === 'T' || cmd === ':') {
            while (i < n && script[i] !== '\n' && script[i] !== ';') i += 1;
            continue;
        }
        i += 1;
        if (cmd === 'a' || cmd === 'i' || cmd === 'c') {
            while (i < n && script[i] !== '\n') i += 1;
        }
    }
    return false;
}

function awkScriptHasWrite(script) {
    if (/\bsystem\s*\(/.test(script)) return true;
    if (/@load\b/.test(script)) return true; // gawk @load 加载扩展 = 任意代码
    const re = /\b(?:print|printf)\b/g;
    let m;
    while ((m = re.exec(script)) !== null) {
        let depth = 0;
        let i = m.index + m[0].length;
        while (i < script.length) {
            const c = script[i];
            if (c === '"') {
                i += 1;
                while (i < script.length) {
                    if (script[i] === '\\') { i += 2; continue; }
                    if (script[i] === '"') { i += 1; break; }
                    i += 1;
                }
                continue;
            }
            if (c === '(') { depth += 1; i += 1; continue; }
            if (c === ')') { if (depth === 0) break; depth -= 1; i += 1; continue; }
            if (depth === 0 && (c === ';' || c === '}' || c === '\n')) break;
            if (depth === 0 && (c === '>' || c === '|')) return true;
            i += 1;
        }
    }
    return false;
}

function awkSedWriteCapability(rawSeg, cmd) {
    const tokens = shellTokens(rawSeg);
    const isSed = cmd === 'sed';
    const scripts = [];
    let scriptFile = false;
    let sawScript = false;
    for (let i = 1; i < tokens.length; i += 1) {
        const t = tokens[i];
        if (t === '--') break;
        if (isSed) {
            if (t === '-e' || t === '--expression') { if (tokens[i + 1] !== undefined) { scripts.push(tokens[++i]); sawScript = true; } continue; }
            if (t.startsWith('--expression=')) { scripts.push(t.slice('--expression='.length)); sawScript = true; continue; }
            if (t === '-f' || t === '--file' || t.startsWith('--file=')) { scriptFile = true; continue; }
            if (t.startsWith('-')) {
                if (/^-[A-Za-z]*e/.test(t)) { if (tokens[i + 1] !== undefined) { scripts.push(tokens[++i]); sawScript = true; } }
                continue;
            }
            if (!sawScript) { scripts.push(t); sawScript = true; }
            // 不 break：GNU sed 的 getopt 会排列参数，脚本之后仍可能跟 `-e '…w out'`
            continue;
        }
        // awk / gawk
        if (t === '-v' || t === '-F' || t === '--field-separator' || t === '--assign') { i += 1; continue; }
        if (t === '-e' || t === '--source') { if (tokens[i + 1] !== undefined) { scripts.push(tokens[++i]); sawScript = true; } continue; }
        if (t.startsWith('--source=')) { scripts.push(t.slice('--source='.length)); sawScript = true; continue; }
        if (t === '-f' || t === '--file' || t.startsWith('--file=')) { scriptFile = true; continue; }
        if (t.startsWith('-')) continue;
        if (!sawScript) { scripts.push(t); sawScript = true; }
        // 不 break：gawk 允许多个 -e 程序段，后续段同样要查
    }
    if (scriptFile) return true; // 程序文件内容不可验，按有写能力拒（宁拒勿漏）
    return scripts.some((sc) => (isSed ? sedScriptHasWrite(sc) : awkScriptHasWrite(sc)));
}

function hiddenWriteCapability(masked, raw = '') {
    const tokens = masked.split(/\s+/).filter(Boolean);
    for (let i = 0; i < tokens.length; i += 1) {
        const cmd = tokens[i].replace(/^.*\//, '');
        if (cmd === 'sed' || cmd === 'awk' || cmd === 'gawk') {
            const inPlaceToken = cmd === 'sed' ? SED_INPLACE_TOKEN : AWK_INPLACE_TOKEN;
            for (let j = i + 1; j < tokens.length; j += 1) {
                const tok = tokens[j];
                if (!tok.startsWith('-')) break;   // flag 序列结束（后面是脚本/文件名）
                if (inPlaceToken.test(tok)) return true;
            }
        }
    }
    if (/\bsort\b[^\n]*\s(?:-o\S*|--output(?:=|\s)\S+)/.test(masked)) return true; // sort -o / -oFILE / --output
    if (/\bsort\b[^\n]*\s(?:--compress-program(?:=|\s)|-T\S*|--temporary-directory(?:=|\s))/.test(masked)) return true; // 外部压缩程序 / 临时目录落书目录
    if (/\brg\b[^\n]*\s--pre(?:\s|=)/.test(masked)) return true; // ripgrep --pre 每文件执行外部预处理命令
    if (/\bless\b[^\n]*\s(?:\+!|-o\S*|-O\S*|--log-file(?:=|\s))/i.test(masked)) return true; // less 写日志 / 启动即执行 shell
    if (/\bless\b[^\n]*\s['"]?\+!/.test(raw)) return true; // `less '+!cmd'`：+! 引号内被掩码，按原串查
    if (/\bfind\b[^\n]*\s-delete\b/.test(masked)) return true;
    return FIND_WRITE_TOKEN.test(masked);
}

/** 引号掩码（shell 语义）：单引号内无转义；双引号内 \ 转义下一字符；未闭合则把余下全部掩掉。 */
function maskShellQuotes(input) {
    const s = String(input ?? '');
    let out = '';
    let i = 0;
    while (i < s.length) {
        const c = s[i];
        if (c === "'") {
            out += ' ';
            i += 1;
            while (i < s.length && s[i] !== "'") { out += ' '; i += 1; }
            if (i < s.length) { out += ' '; i += 1; }
            continue;
        }
        if (c === '"') {
            out += ' ';
            i += 1;
            while (i < s.length) {
                if (s[i] === '\\' && i + 1 < s.length) { out += '  '; i += 2; continue; }
                if (s[i] === '"') { out += ' '; i += 1; break; }
                out += ' '; i += 1;
            }
            continue;
        }
        out += c;
        i += 1;
    }
    return out;
}

/**
 * 段首环境变量前缀（`LC_ALL=C python3 -c ...` / `FOO="bar" node -e ...`）：
 * 只有「安全名 + 无路径/无引号嵌套的简单值」才剥；遇到危险变量或路径值原样返回 null，
 * 交给后面的常规赋值检查（PATH=/tmp 仍拒）。返回剥离后的剩余命令串。
 */
function stripSafeEnvPrefix(seg) {
    let s = String(seg ?? '').trim();
    for (let i = 0; i < 16; i += 1) {
        const m = /^([A-Za-z_][A-Za-z0-9_]*)=(?:"([^"\\]*)"|'([^'\\]*)'|([^\s'"\\/]+))\s+/.exec(s);
        if (!m) return s === String(seg ?? '').trim() ? null : s;
        const name = m[1];
        const val = m[2] ?? m[3] ?? m[4] ?? '';
        if (UNSAFE_ASSIGN.has(name) || val.includes('/') || val.includes('\\')) return null;
        s = s.slice(m[0].length).trimStart();
    }
    return null;
}

/** uniq 的第二个位置参数是输出文件（`uniq in out`）：算写，不当只读放行。按 shellTokens
 * 解析（不能用引号掩码后的串——`uniq in "out.txt"` 被掩掉后只剩一个位置参数会漏拦）。 */
function uniqWritesFile(rawSeg) {
    const tokens = shellTokens(rawSeg).slice(1);
    const withArg = new Set(['-f', '-s', '-w', '--skip-fields', '--skip-chars', '--check-chars']);
    let positional = 0;
    let endOpts = false;
    for (let i = 0; i < tokens.length; i += 1) {
        const tok = tokens[i];
        if (!endOpts && tok === '--') { endOpts = true; continue; }
        if (!endOpts && tok.startsWith('-') && tok !== '-') {
            if (withArg.has(tok)) i += 1;
            continue;
        }
        positional += 1;
    }
    return positional >= 2;
}

// 内联脚本（python -c / node -e）与 heredoc 脚本的写特征：命中即不当只读放行。
// 只收「明确的写/执行能力」——读法（json.load(open(path))、require、print）不在内，
// 避免把最常见的只读 JSON 查看误判成写（2026-12-24 线上四次误拦的真实写法）。
const SCRIPT_WRITE_RE = /(?:writeFile|writeFileSync|writeTextFile|appendFile|appendFileSync|createWriteStream|write_text|write_bytes|writelines|unlinkSync|renameSync|rmSync|rmdirSync|mkdirSync|copyFileSync|chmodSync|truncateSync|writeSync|writevSync|\bBun\.write\b|\bexecSync\b|\bexec\s*\(|\beval\s*\(|\bspawn\(|\bfork\(|child_process|\bsubprocess\b|os\.system|os\.popen|os\.exec\w*|os\.spawn\w*|os\.remove|os\.unlink|os\.rename|os\.replace|os\.mkdir|os\.makedirs|os\.rmdir|os\.symlink|os\.link|os\.truncate|os\.ftruncate|os\.chmod|os\.chown|os\.lchown|os\.utime|shutil\.|\.rmtree\s*\(|json\.dump\s*\(|open\s*\([^)]*,\s*(?:mode\s*=\s*)?['"][^'"]*[wax+][^'"]*['"]|openSync\s*\([^)]*['"][^'"]*[wax+][^'"]*['"]|O_WRONLY|O_RDWR|O_CREAT|O_TRUNC|\.unlink\s*\(|\.mkdir\s*\(|\.touch\s*\(|\.rename\s*\(|fs\.write\b|fs\.writev\b|fs\.rm\b|fs\.mkdir\b|fs\.rename\b|fs\.copyFile\b|fs\.cp\b|fs\.symlink\b|fs\.link\b|fs\.chmod\b|fs\.truncate\b|fs\.utimes\b|fs\.appendFile\b|\bpromises\.(?:rm|rmdir|rename|mkdir|copyFile|cp|chmod|truncate|appendFile|unlink)\b|__import__\s*\(\s*['"](?:os|subprocess|shutil)['"])/i;

/** shell 单/双引号参数读取：返回 { text, end }；不闭合返回 null（fail-closed）。 */
function readShellQuoted(s, start) {
    let i = start;
    while (s[i] === ' ' || s[i] === '\t') i += 1;
    const q = s[i];
    if (q !== '"' && q !== "'") return null;
    if (q === "'") {
        const j = s.indexOf("'", i + 1);
        if (j < 0) return null;
        return { text: s.slice(i + 1, j), end: j + 1 };
    }
    let text = '';
    let j = i + 1;
    while (j < s.length) {
        const c = s[j];
        if (c === '\\') { text += s.slice(j, j + 2); j += 2; continue; }
        if (c === '"') return { text, end: j + 1 };
        text += c;
        j += 1;
    }
    return null;
}

/** 脚本之后的尾巴只允许「管道接只读过滤命令」或空；出现 ; && & 换行 等一律拒。 */
function restIsReadOnlyPipeline(rest, depth = 0) {
    const r = String(rest ?? '').trim();
    if (r === '') return true;
    if (!r.startsWith('|')) return false;
    if (r.startsWith('||')) return false;
    const segs = splitTopLevelSegments(r.slice(1));
    if (segs === null || segs.length === 0) return false;
    for (const raw of segs) {
        const seg = raw.trim();
        if (seg === '') return false;
        if (!segmentIsReadOnly(seg, depth + 1)) return false;
    }
    return true;
}

/**
 * 整条命令是否「只读脚本运行」：python -c "..." / node -e|-p "..." / python|node <<'EOF'…EOF，
 * 前面允许 `cd 路径 &&|;`，后面允许接只读管道（| head / | jq 等）。
 * 脚本正文必须不含写/执行特征——`node -e "fs.writeFileSync(...)"` 仍拒。
 */
function isReadOnlyScriptCommand(command, depth = 0) {
    let s = String(command ?? '').trim();
    const cd = /^cd\s+(?:"[^"]*"|'[^']*'|[^\s;&|]+)\s*(?:&&|;)\s*/.exec(s);
    if (cd) s = s.slice(cd[0].length).trimStart();
    // heredoc：首行是 `python3 - <<'PY'` / `node <<'JS'`，正文到定界行
    const firstNl = s.indexOf('\n');
    const firstLine = firstNl < 0 ? s : s.slice(0, firstNl);
    const hm = /^(python[0-9.]*|node)\s+(?:-\s+)?<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\2\s*$/.exec(firstLine);
    if (hm) {
        if (firstNl < 0) return false;
        const delim = hm[3];
        const lines = s.slice(firstNl + 1).split('\n');
        const end = lines.findIndex((ln) => ln.trim() === delim);
        if (end < 0) return false;
        const body = lines.slice(0, end).join('\n');
        const after = lines.slice(end + 1).join('\n');
        if (SCRIPT_WRITE_RE.test(body)) return false;
        return restIsReadOnlyPipeline(after, depth);
    }
    // 内联：python [-BuvEIsSO] -c "..." / python -m json.tool（--outfile 会写文件，拒）
    const jt = /^python[0-9.]*\s+(?:(?:-[BuvEIsSO]+|-[XW]\s+\S+)\s+)*-m\s+json\.tool(?:\s|$)/.exec(s);
    if (jt) return !/--outfile(?:=|\s)/.test(s);
    const py = /^python[0-9.]*\s+(?:(?:-[BuvEIsSO]+|-[XW]\s+\S+)\s+)*-c\s+/.exec(s);
    const nd = /^node\s+(?:(?:--[A-Za-z][A-Za-z0-9-]*(?:=\S+)?|-[A-Za-z]+)\s+)*(?:-e|--eval|-p|--print)\s+/.exec(s);
    const im = py ?? nd;
    if (!im) return false;
    const q = readShellQuoted(s, im[0].length);
    if (!q) return false;
    if (SCRIPT_WRITE_RE.test(q.text)) return false;
    return restIsReadOnlyPipeline(s.slice(q.end), depth);
}

// heredoc 脚本段（python/node <<'EOF'…EOF）验证通过后留在命令链里的占位 token。
const READONLY_SCRIPT_MARK = '__NF_RO_SCRIPT__';

/**
 * 把只读 heredoc 脚本从命令链里摘出来：校验正文不含写特征，首行命令替换成占位 token；
 * 其余命令原样保留给外层按段验证。非 python/node 的 heredoc（cat <<EOF 等）、
 * 未闭合的 heredoc、正文命中写特征 → 返回 null（拒认）。
 * 真实误拦案例（2026-12-25 线上）：
 *   cd "…/人物" && ls -1 && echo '--- voice' && python3 - <<'EOF'
 *   import json; print(json.dumps(json.load(open('../设定/语言基因.json')), …))
 *   EOF
 */
function stripReadonlyHeredocs(command) {
    const lines = String(command ?? '').split('\n');
    const out = [];
    let i = 0;
    while (i < lines.length) {
        const line = lines[i];
        // 命令与 `<<` 之间允许参数（`cat 文件 <<'EOF'` / `python3 - <<'PY'`）；`[^<\n]*?`
        // 不跨 `<` 也不跨行，避免把引号里的字面量误当 opener（前缀边界检查再兜一道）。
        const hm = /^(.*?)((?:python[0-9.]*|node|cat)\s[^<\n]*?<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\3)([^\n]*)$/.exec(line);
        if (!hm) {
            out.push(line);
            i += 1;
            continue;
        }
        const prefix = hm[1].trim();
        // 只在命令边界识别 opener：echo "python3 - <<'EOF'" 这类引号内字面量不是 heredoc
        if (prefix !== '' && !/(?:&&|\|\||;|\||\bthen|\bdo|\belse)$/.test(prefix)) {
            out.push(line);
            i += 1;
            continue;
        }
        const opener = hm[2];
        const isScript = /^(?:python[0-9.]*|node)\s/.test(opener);
        // 非脚本 heredoc 若命令自身带重定向（`cat > 某书/novel.json <<'EOF'`），
        // 不能当只读处理——摘出来换成占位符会把重定向目标一并抹掉（旧实现漏拦写书稿）。
        if (!isScript) {
            const beforeHeredoc = opener.replace(/<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1\s*$/, '');
            if (/>>?/.test(maskShellQuotes(beforeHeredoc))) return null;
        }
        const delim = hm[4];
        const suffix = hm[5].trim();
        if (suffix !== '' && !restIsReadOnlyPipeline(suffix)) return null;
        let j = i + 1;
        while (j < lines.length && lines[j].trim() !== delim) j += 1;
        if (j >= lines.length) return null; // 未闭合
        const body = lines.slice(i + 1, j).join('\n');
        if (isScript && SCRIPT_WRITE_RE.test(body)) return null;
        // 未加引号的定界符：shell 会展开正文里的 $(...) / 反引号——内层命令同样必须只读
        if (hm[3] === '') {
            const ex = extractCommandSubs(body);
            if (ex === null) return null;
            for (const sub of ex.subs) {
                if (!isReadOnlyBash(sub)) return null;
            }
        }
        out.push(`${hm[1]}${READONLY_SCRIPT_MARK}`);
        i = j + 1;
    }
    return out.join('\n');
}

/**
 * 引号感知的顶层命令链拆分：只在引号外按 && || ; 换行 | 切段。
 * 脚本段（python -c "…"）必须保留引号原文给 SCRIPT_WRITE_RE 检查，不能先掩码。
 */
function splitTopLevelSegments(input) {
    const s = String(input ?? '');
    const segments = [];
    let buf = '';
    let quote = null;
    const push = () => { if (buf.trim() !== '') segments.push(buf.trim()); buf = ''; };
    for (let i = 0; i < s.length; i += 1) {
        const c = s[i];
        if (quote) {
            buf += c;
            if (c === '\\' && quote === '"' && i + 1 < s.length) { buf += s[i + 1]; i += 1; continue; }
            if (c === quote) quote = null;
            continue;
        }
        if (c === "'" || c === '"') { quote = c; buf += c; continue; }
        if (c === '\\' && i + 1 < s.length) { buf += c + s[i + 1]; i += 1; continue; }
        if (c === '&' && s[i + 1] === '&') { push(); i += 1; continue; }
        if (c === '|' && s[i + 1] === '|') { push(); i += 1; continue; }
        if (c === '&') {
            // 重定向 `>&2` / `&>file` 不拆段（是否写由重定向检查兜底）；单 & 是后台分隔符
            if (s[i - 1] === '>' || s[i - 1] === '<' || s[i + 1] === '>') { buf += c; continue; }
            push();
            continue;
        }
        if (c === ';' || c === '\n' || c === '|') { push(); continue; }
        buf += c;
    }
    if (quote) return null;
    push();
    return segments;
}

/** 单段只读判定：供顶层拆段与脚本管道尾巴共用（段内不再含顶层 && || ; 换行 |）。 */
function segmentIsReadOnly(rawSeg, depth = 0) {
    let seg = String(rawSeg ?? '').trim();
    if (seg === '') return false;
    if (seg === READONLY_SCRIPT_MARK) return true;
    // 段首安全环境变量前缀：`LC_ALL=C python3 -c "…"` / `FOO=bar grep …`
    const envRest = stripSafeEnvPrefix(seg);
    if (envRest !== null) {
        if (/^(?:python[0-9.]*|node)(?:\s|$)/.test(envRest)) {
            return isReadOnlyScriptCommand(envRest, depth);
        }
        seg = envRest;
    }
    const maskedSeg = maskShellQuotes(seg);
    if (/(>>|>|<<)/.test(maskedSeg)) return false;
    if (hiddenWriteCapability(maskedSeg, seg)) return false;
    let s = maskedSeg.trim();
    // 脚本段（python/node）：只接受只读内联形式，正文命中写特征仍拒
    if (/^(?:python[0-9.]*|node)(?:\s|$)/.test(s)) {
        return isReadOnlyScriptCommand(seg, depth);
    }
    // for 循环骨架：`for VAR in <字面量列表>` / `do` / `done` 不是命令，但体内每段仍逐段验过
    if (/^for\s+[A-Za-z_][A-Za-z0-9_]*\s+in(?:\s|$)/.test(s)) return true;
    if (/^done$/.test(s)) return true;
    if (/^do(?:\s|$)/.test(s)) {
        s = s.replace(/^do(?:\s+|$)/, '').trim();
        if (s === '') return true;
    }
    // 段首变量赋值（`f=$(...)` / `x=1` / `f="路径"`）：只允许安全名 + 占位右值或纯字面量
    let guardLoop = 0;
    while (/^[A-Za-z_][A-Za-z0-9_]*=/.test(s) && guardLoop++ < 16) {
        const m = /^([A-Za-z_][A-Za-z0-9_]*)=(\S*)/.exec(s);
        if (!m) break;
        const name = m[1];
        const val = m[2];
        if (UNSAFE_ASSIGN.has(name)) return false;
        if (val.includes('/') || val.includes('\\')) return false; // 路径型字面量右值不认（宁拒勿漏）
        // 右值必须是占位 token、空（引号内容已被掩掉）或纯标识符字面量
        if (val !== '' && val !== READONLY_SUB_MARK && !/^[A-Za-z0-9_.:-]+$/.test(val)) return false;
        s = s.slice(m[0].length).trim();
    }
    if (s === '') return true; // 纯赋值段（如 for 循环体里 `f=...`）
    const first = s.split(/\s+/)[0]?.replace(/^.*\//, '');
    if (first === READONLY_SUB_MARK) return true;
    // git 只读子命令（status/diff/log/…）走独立白名单；写子命令/`--output` 不在此列，
    // 后面仍按路径提示判定是否碰了书数据面。
    if (first === 'git') return gitIsReadOnly(s);
    if (!READ_ONLY_BASH.has(first)) return false;
    if ((first === 'sed' || first === 'awk' || first === 'gawk') && awkSedWriteCapability(seg, first)) return false;
    if (first === 'uniq' && uniqWritesFile(seg)) return false;
    return true;
}

function isReadOnlyBash(command, depth = 0) {
    if (depth > 4) return false; // 嵌套过深直接拒（fail-closed）
    let t = String(command ?? '').trim();
    if (t === '') return false;
    // 无害重定向先掩掉再判写：`2>/dev/null` / `2>&1` / `>/dev/null` 并不写书数据面
    // （真实误拦案例：`cat 细纲/第16章.md 2>/dev/null | head -60` 被出错的 stderr 重定向判成写）。
    t = t.replace(/(\d?>>?\s*\/dev\/null|2>&1)/g, (m) => ' '.repeat(m.length));
    // 只读 heredoc 脚本先摘出校验正文并替换成占位 token（命令链可混用 ls/echo/heredoc）
    const noHeredoc = stripReadonlyHeredocs(t);
    if (noHeredoc === null) return false;
    t = noHeredoc;
    // 命令替换 `$(...)` / 反引号 / 进程替换：内层命令先递归验只读（必须在脚本段早退之前，
    // 防 `python3 -c "$(rm 账本/facts.json)"` 借脚本外壳绕过），再以占位 token 参与外层拆段。
    const extracted = extractCommandSubs(t);
    if (extracted === null) return false;
    for (const sub of extracted.subs) {
        if (!isReadOnlyBash(sub, depth + 1)) return false;
    }
    t = extracted.text;
    // 引号感知拆段：脚本段保留引号原文，其余段掩码后判写；引号内的 > 是数据不是重定向
    const segments = splitTopLevelSegments(t);
    if (segments === null || segments.length === 0) return false;
    for (const rawSeg of segments) {
        if (!segmentIsReadOnly(rawSeg, depth)) return false;
    }
    return true;
}
