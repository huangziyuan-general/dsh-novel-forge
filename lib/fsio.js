// lib/fsio.js — 全插件唯一的书稿 io 收口。
//
// 硬性约定（AGENTS.md 不变量 1）：工作区内的一切读写都走 ctx.fs，
// 让宿主的沙箱、审批与 fs 观测策略像内置工具一样生效。本文件是唯一
// 允许出现 ctx.fs 调用的地方（工具层只 import 这里的工厂）。
//
// 路径全部使用工作区相对 POSIX 路径（如 `我的书/账本/facts.json`），
// resolve 时把会话 cwd 交给宿主后端——与 dsh-files 的做法一致。
import path from 'node:path';
import { canHardDelete } from './retention.js';

/** 会话 cwd（dsh-files 同款解析）；headless 等无 cwd 场景回退进程 cwd。 */
export function sessionCwd(exec) {
    return exec?.agent?.session?.header?.cwd ?? process.cwd();
}

/**
 * 会话 id（`SessionHeader.id`，见 @deepseek-ai/dsh-session 的 SessionHeader）。
 * 工具层用它做「书 → 会话」归属，让面板按会话过滤项目列表；取不到就返回 null。
 */
export function sessionIdOf(exec) {
    const id = exec?.agent?.session?.header?.id;
    return typeof id === 'string' && id !== '' ? id : null;
}

/** 书目目录名合法性：禁路径分隔符与前导点，防穿越。 */
export function assertBookName(book) {
    if (typeof book !== 'string' || book.trim().length === 0) {
        throw new Error('book（书目名）不能为空');
    }
    const name = book.trim();
    if (name.length > 64 || /[\\/]/.test(name) || name.startsWith('.')) {
        throw new Error(`book 名不合法：「${name}」（长度≤64，不含 / \\ 与 . 前缀）`);
    }
    return name;
}

/** 工作区相对路径拼接：book 目录 + 库内相对路径。 */
export function bookPath(cwd, book, ...rest) {
    return path.join(cwd, assertBookName(book), ...rest);
}

/**
 * 会话 scoped 的沙箱策略（与内置 fs 工具同界）。
 *
 * 宿主内置写路径（dsh-tool-fs）会把按 exec 解析出的 sandboxPolicy 作为第 5 参
 * 传给 ctx.fs.writeText；插件此前不传，宿主在 checkedTarget 里兜底
 * `sandboxPolicy.resolve()`——**无 session**，workspaceRoot 回落 web 进程 cwd。
 * 会话工作区 ≠ 进程 cwd 的部署（典型：Windows 上 dsh web 从家目录启动、会话
 * 开在 D:\某目录）会把工作区内的正常写判成越界：FS_SANDBOX_DENIED。
 * 这里把 exec 的 session 显式交给策略服务，让插件的写界与内置工具对齐。
 *
 * 双路探测沿用 engine.js 的 readService 惯例（ctx[prop] 优先、ctx.get 兜底，
 * 未注册即抛——视为缺失）；服务缺失或 resolve 异常一律返回 undefined，
 * 第 5 参缺省 = 宿主自己兜底，与旧行为完全一致，绝不放大故障。
 *
 * REST 面（createServerFsio）没有 exec，fsio 绑定的是所操作书根的 cwd——
 * 外部审计)的日期同族问题：resolve({}) 无 session → workspaceRoot
 * 回落 web 进程 cwd，「书在非 web-cwd 工作区」的部署下面板写盘仍会被拒。宿主
 * resolve 只认 {session, mode}、无显式 root 入口。曾考虑按绑定 cwd 匹配 live 会话
 * 线程其策略，复核源码后放弃：sessions 服务虽在宿主 base 层装载（dsh-base/
 * cordis.patch.yml L34，SessionStore list() 在 L1562 可调），但 store 由创建 fiber
 * 持有（create() doc L1327）——会话只在 fiber 驻留窗口在册，store 空置期命中≈0；
 * 且把会话的 model 侧 mode 覆盖带进用户面板动作是错误语义，伪造会话壳还会撞
 * sessionProjections.stateOf 对未知会话的抛错。终态：REST 面保持 resolve({})
 * （mode 全权由 resolver 判定），fsio 用绑定的书根**只覆盖 workspaceRoot**——
 * 确定、最小、空闲期同样生效。
 */
function sandboxPolicyOf(ctx, exec, rootOverride) {
    // cordis 对未在顶层 inject 声明的 ctx 属性，直接访问会抛
    // "cannot get property X without inject"（可选链防不住 getter 内部 throw），
    // 与下方 ctx.get 未注册抛错同语义 —— 一律视为缺失。
    let svc;
    try {
        svc = ctx?.sandboxPolicy;
    } catch { /* 视为缺失，走 ctx.get 双路探测 */ }
    if (svc === undefined || svc === null) {
        try {
            if (typeof ctx?.get === 'function') svc = ctx.get('sandboxPolicy');
        } catch { /* cordis：未注册服务的获取会抛 —— 视为缺失 */ }
    }
    if (svc === undefined || svc === null || typeof svc.resolve !== 'function') return undefined;
    const session = exec?.agent?.session;
    try {
        const policy = svc.resolve(session === undefined ? {} : { session });
        // 只覆无 session 形态的根：有 session 时 workspaceRoot 已是会话自己的 header.cwd，
        // 插件不得擅改 resolver 判出的写界；覆根同样只在 rootOverride 给准时生效。
        if (session === undefined && typeof rootOverride === 'string' && rootOverride !== '') {
            return { ...policy, workspaceRoot: path.resolve(rootOverride) };
        }
        return policy;
    } catch {
        return undefined;
    }
}

/**
 * 带策略线程的守卫写：policy 存在时作为第 5 参传给宿主（与 dsh-tool-fs 同参位，
 * 沙箱后端 `writeText(target, content, expected, signal, sandboxPolicy)`）；
 * 裸后端对多余的第 5 参视而不见，无回归。rootOverride = REST 面绑定的书工作区根
 * （无 exec 时覆盖策略的 workspaceRoot，见 sandboxPolicyOf）。FS_SANDBOX_DENIED 在此改写为
 * 可行动提示（保留宿主原文），其余错误原样上抛。宿主拒绝错误是 FsError 带 code
 * （dsh-fs-sandbox L157/164），识别优先匹配 code、文案包含只作旧宿主兜底——
 * 宿主文案一改不至于让提示静默失效（外部审计指出）。
 *
 * 提示分三段（评审 2026-09-20：同一文案两场合用，REST 场景「切会话策略」治标不治本）：
 * - policy 未线程成功（服务缺席/resolve 抛错）：宿主兜底 resolve() 无 session——mode=部署默认、
 *   根=web 启动目录，此时**连工具面**切会话策略也无效；只能动部署默认 mode 或换启动目录。
 * - policy 线程成功 + 有会话：resolve({session}) 认会话级 mode 覆盖，切 danger-full-access 有效。
 * - policy 线程成功 + 无会话（REST）：mode 取部署默认（宿主判定链 request.mode ?? 会话覆盖 ??
 *   默认，session 缺席时连 overrideOf 都不问）——切会话策略无效，该动部署默认；mode 从宿主
 *   文案解析（read-only = mode 级拒绝；workspace-write 还拒 = 意外态，请反馈）。
 */
async function writeGuarded(ctx, exec, target, text, intent, sig, rootOverride, write = null) {
    const policy = sandboxPolicyOf(ctx, exec, rootOverride);
    const doWrite = write === null
        ? async (payload) => (policy === undefined
            ? await ctx.fs.writeText(target, payload, intent, sig)
            : await ctx.fs.writeText(target, payload, intent, sig, policy))
        : async (payload) => write(target, payload, intent, sig, policy);
    try {
        return await doWrite(text);
    } catch (error) {
        if (error?.code === 'FS_SANDBOX_DENIED' || (error instanceof Error && error.message.includes('file access denied under'))) {
            const mode = /file access denied under (\S+) mode/.exec(error?.message ?? '')?.[1];
            const hint = policy === undefined
                ? (mode === 'read-only'
                    ? '宿主策略服务未命中，写界回落宿主兜底（mode=部署默认、根=web 启动目录），切会话策略无效——解法：①把部署默认文件策略（sandboxPolicy.mode 配置）调成 workspace-write；②从书/会话所在工作区目录启动 dsh web。）'
                    : '沙箱写界回落 web 启动目录（宿主策略服务未命中），把工作区内的写判了越界——解法：从书/会话所在工作区目录启动 dsh web，或更新宿主/插件恢复策略线程。）')
                : exec?.agent?.session !== undefined
                    ? '会话路径解法任选：①把该会话的文件策略切到 danger-full-access；②更新本插件（写盘调用已线程会话策略）。）'
                    : (mode === 'read-only'
                        ? '面板路径 mode 取的是部署默认（不读会话级覆盖——把该会话切 danger-full-access 无效），把部署默认文件策略（sandboxPolicy.mode 配置）调成 workspace-write。）'
                        : '面板路径写界已线程到书工作区仍被拒——请更新宿主/插件，若仍复现请带此文案反馈。）');
            throw new Error(`${error.message}（dsh-novel-forge：这是文件沙箱策略拒绝，不是磁盘权限问题。${hint}`);
        }
        throw error;
    }
}

/**
 * 真删（带策略线程）：与 writeGuarded 同参位——沙箱后端
 * `deleteFile(target, expected, signal, sandboxPolicy)`；裸后端忽略多余参数。
 * expected 形如 `{version}`（来自读时捕获）：**不要**省略——无条件删会删掉
 * 竞态窗口里刚被重写的新文件。
 */
async function deleteGuarded(ctx, exec, target, expected, rootOverride) {
    const policy = sandboxPolicyOf(ctx, exec, rootOverride);
    const signal = exec?.signal;
    return policy === undefined
        ? await ctx.fs.deleteFile(target, expected, signal)
        : await ctx.fs.deleteFile(target, expected, signal, policy);
}

/** 宿主是否提供真删能力：探测唯一定义在 lib/retention.js 的 canHardDelete（两个调用方共用）。 */
export function hostSupportsDelete(ctx) {
    return canHardDelete(ctx?.fs);
}


/**
 * 日志追加的冲突重试：audit.jsonl 是**整本书共用的一条追加链**，同一次面板存章里
 * 可能同时有后台账本抽取（ledger/extract）与 REST 存章（rest/chapter_save）两条写者——
 * 真机证据：单次 「stat→守卫写」窗口就撞 FS_STALE_VERSION，整章保存 500 IO_FAILURE。
 * 日志行彼此独立、追加幂等，冲突时重读最新内容重放本次追加即可（与 updateJson 同纪律）；
 * 不重试等于把并发窗口丢给用户手动重试。
 */
const APPEND_RETRY_ATTEMPTS = 6;

/**
 * 同进程内的追加串行化（按**解析后的目标绝对路径**分键）：
 * 乐观重试只解决跨进程/宿主锁外的窗口；同进程两条 append 同时重试会同步退避、
 * 反复对撞（替身测试可复现 livelock）。先排队再重试，两个写者就不会互相踩版本。
 */
const appendQueues = new Map();
function serializeAppend(key, fn) {
    const prev = appendQueues.get(key) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    const settled = run.then(() => undefined, () => undefined);
    appendQueues.set(key, settled);
    settled.then(() => {
        if (appendQueues.get(key) === settled) appendQueues.delete(key);
    });
    return run;
}

function appendKey(target) {
    // 优先 targetKey（绝对路径）：displayPath 是相对显示名——多根工作区里两本同名书的
    // audit.jsonl 会共享同一个 displayPath，被误串行（跨书互斥是性能问题不是正确性问题，
    // 但跨根的锁本来就不该共享）。
    if (typeof target === 'string') return target;
    return String(target?.targetKey ?? target?.displayPath ?? target?.path ?? target);
}

async function retryOnVersionConflict(fn, attempts = APPEND_RETRY_ATTEMPTS) {
    let lastError = null;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
        try {
            return await fn(attempt);
        } catch (error) {
            if (!isVersionConflict(error)) throw error;
            lastError = error;
            await new Promise((resolve) => setTimeout(resolve, 2 * (attempt + 1)));
        }
    }
    throw lastError;
}

/**
 * 一次工具执行内的 io 适配器。所有方法接受「工作区相对」路径。
 * mode 语义：
 *   'create'  → createIfAbsent（目标已存在则 FS_NOT_OBSERVED）——版本文件用，永不覆盖；
 *   'replace' → 无条件 create-or-overwrite；
 *   'auto'    → stat 出 version 就 replaceIfVersion 守卫写，否则新建——状态文件用。
 */
export function createFsio(ctx, exec, cwd) {
    const signal = exec.signal;

    async function resolvePath(p) {
        return ctx.fs.resolve(p, { cwd, signal });
    }

    const api = {
        cwd,
        /** 本次执行所属会话（工具层用它补录书目归属；无会话时为 null）。 */
        sessionId: sessionIdOf(exec),
        /** 只读装配（MCP NOVEL_FORGE_READONLY=1 的 fs 后端）：sqlite 索引等绕过
         *  fs 写守卫的直写通道按它降级。宿主后端没有该标记 → false，行为不变。 */
        readonly: ctx.fs?.readonly === true,

        /** stat；不存在返回 null。 */
        async stat(p) {
            const target = await resolvePath(p);
            const info = await ctx.fs.stat(target, signal);
            return info === undefined ? null : { target, info };
        },

        /** 解析成宿主视角的绝对路径（不 stat，允许目标尚不存在）。
         *  派生索引（sqlite 索引文件）这类需要真实磁盘路径的场景用它。 */
        async abs(p) {
            return resolvePath(p);
        },

        /** 存在且是文件则返回文本，否则 null。 */
        async readText(p) {
            const f = await api.stat(p);
            if (f === null || f.info.type !== 'file') return null;
            return ctx.fs.readText(f.target, signal);
        },

        /** 存在且是文件则返回原始字节（超过 maxBytes 宿主侧拒绝），否则 null。
         *  docx 这类二进制导入源用——文本通道（readText）会把二进制解坏。 */
        async readBytes(p, maxBytes = 64 * 1024 * 1024) {
            const f = await api.stat(p);
            if (f === null || f.info.type !== 'file') return null;
            return ctx.fs.readBytes(f.target, signal, maxBytes);
        },

        /** 读文本 + **读取时**的版本（乐观并发的读侧）。不存在 → {text:null, version:null}。 */
        async readTextWithVersion(p) {
            const f = await api.stat(p);
            if (f === null || f.info.type !== 'file') return { text: null, version: null };
            return { text: await ctx.fs.readText(f.target, signal), version: f.info.version };
        },

        /** readJson + 基线版本：`{value, version}`；文件不存在时两者均为 null。 */
        async readJsonWithVersion(p) {
            const { text, version } = await api.readTextWithVersion(p);
            if (text === null) return { value: null, version: null };
            if (text.trim() === '') {
                throw new Error(`${p} 是空文件（可能被面板软删除或手工清空过）——novel.json 的话重新 init 可重建，其余文件请确认后重写`);
            }
            try {
                return { value: JSON.parse(text), version };
            } catch (error) {
                throw new Error(`${p} 不是合法 JSON（可能被手工改坏）：${error.message}`);
            }
        },

        async readJson(p) {
            const text = await api.readText(p);
            if (text === null) return null;
            if (text.trim() === '') {
                throw new Error(`${p} 是空文件（可能被面板软删除或手工清空过）——novel.json 的话重新 init 可重建，其余文件请确认后重写`);
            }
            try {
                return JSON.parse(text);
            } catch (error) {
                throw new Error(`${p} 不是合法 JSON（可能被手工改坏）：${error.message}`);
            }
        },

        async readJsonl(p) {
            const text = await api.readText(p);
            if (text === null) return [];
            return text.split('\n').filter((l) => l.trim() !== '').map((l) => JSON.parse(l));
        },

        async writeText(p, text, mode = 'auto') {
            const target = await resolvePath(p);
            let intent;
            if (mode === 'create') {
                intent = { kind: 'createIfAbsent' };
            } else if (mode === 'replace') {
                intent = undefined;
            } else {
                const f = await api.stat(p);
                intent = f === null ? { kind: 'createIfAbsent' } : { kind: 'replaceIfVersion', version: f.info.version };
            }
            const out = await writeGuarded(ctx, exec, target, text, intent, signal);
            ctx.emit('fs/observed', target, { kind: 'present', version: out.version }, exec);
            return out;
        },

        /**
         * 写二进制（docx / epub 导出用）。
         *
         * 为什么不 base64 成文本走 writeText：那会把 8 位字节塞进 UTF-8 通道，解回来必然
         * 损坏，且体积膨胀 33%。宿主 `FileSystem` 有 `writeFile`（AGENTS 记录的同一条口子），
         * 守卫语义（replaceIfVersion / createIfAbsent）与 writeText 完全同构。
         */
        async writeBytes(p, bytes, mode = 'auto') {
            if (typeof ctx.fs?.writeFile !== 'function') {
                throw new Error('当前宿主的 FileSystem 没有 writeFile，无法导出二进制格式（docx/epub）——请改用 format:md/txt，或升级宿主');
            }
            const target = await resolvePath(p);
            let intent;
            if (mode === 'create') {
                intent = { kind: 'createIfAbsent' };
            } else if (mode === 'replace') {
                intent = undefined;
            } else {
                const f = await api.stat(p);
                intent = f === null ? { kind: 'createIfAbsent' } : { kind: 'replaceIfVersion', version: f.info.version };
            }
            const out = await writeGuarded(ctx, exec, target, bytes, intent, signal, undefined,
                async (t, payload, it, sig, policy) => (policy === undefined
                    ? await ctx.fs.writeFile(t, payload, it, sig)
                    : await ctx.fs.writeFile(t, payload, it, sig, policy)));
            ctx.emit('fs/observed', target, { kind: 'present', version: out.version }, exec);
            return out;
        },

        /**
         * 守卫写（乐观并发的写侧）：按**调用方读取时**捕获的 version 做 replaceIfVersion。
         *
         * 与 'auto' 的差别是这件事的本质：'auto' 是「stat 完立刻写」，守卫窗口只有
         * 毫秒级，对「读→改→写」的竞态形同虚设（H2 的根因）——基线版本必须来自读
         * 的那一刻，冲突才判得出来。version === null = 当时不存在 → createIfAbsent
         * （期间被人建了就该响亮失败，而不是把别人的成果覆盖掉）。
         */
        async writeTextAtVersion(p, text, version) {
            const target = await resolvePath(p);
            const intent = version === null || version === undefined
                ? { kind: 'createIfAbsent' }
                : { kind: 'replaceIfVersion', version };
            const out = await writeGuarded(ctx, exec, target, text, intent, signal);
            ctx.emit('fs/observed', target, { kind: 'present', version: out.version }, exec);
            return out;
        },

        async writeJsonAtVersion(p, value, version) {
            return api.writeTextAtVersion(p, `${JSON.stringify(value, null, 2)}\n`, version);
        },

        async writeJson(p, value, mode = 'auto') {
            return api.writeText(p, `${JSON.stringify(value, null, 2)}\n`, mode);
        },

        /** 列目录内文件名（不存在/非目录返回 []）；listDir 只读元数据不读内容。 */
        async listNames(p) {
            const f = await api.stat(p);
            if (f === null || f.info.type !== 'directory') return [];
            const entries = await ctx.fs.listDir(f.target, signal);
            return entries.filter((e) => e.type === 'file').map((e) => e.name);
        },

        /** 尾部追加（读-改-写 + 版本守卫；audit.jsonl 用）。 */
        async appendLine(p, line) {
      // backend 原生追加（锁内原子）优先——竞态实证：本适配器的
            // 「stat→create / read+replace」分支在并发下撞 FS_NOT_OBSERVED/FS_STALE_VERSION。
            // 宿主后端没有 appendLine 方法 → 照走原逻辑，行为不变。
            // 同进程按目标串行 + 跨进程冲突重试：同一本书的 audit 追加可能同时有
            // 引擎后台抽取（ledger/extract）与 REST 存章（rest/chapter_save）两个写者。
            const target = await resolvePath(p);
            return serializeAppend(appendKey(target), () => retryOnVersionConflict(async () => {
                if (typeof ctx.fs.appendLine === 'function') return ctx.fs.appendLine(p, line);
                const f = await api.stat(p);
                if (f === null) {
                    await api.writeText(p, `${line}\n`, 'create');
                    return;
                }
                const cur = await ctx.fs.readText(f.target, signal);
                const base = cur === '' || cur.endsWith('\n') ? cur : `${cur}\n`;
                await writeGuarded(
                    ctx,
                    exec,
                    f.target,
                    `${base}${line}\n`,
                    { kind: 'replaceIfVersion', version: f.info.version },
                    signal
                );
            }));
        },
    };

    // 真删：老宿主（peerDependencies 是 `*`）可能没有 deleteFile——**不挂**本方法，
    // 调用方用 retention.canHardDelete(io) 探测，探测不到就回退墓碑。删除成功后
    // emit `fs/observed` absent，与内置 fs 工具及本文件的 present 记录对齐。
    // expected 必须是读时捕获的 `{version}`：无条件删会删掉竞态窗口里刚写回的新文件。
    if (hostSupportsDelete(ctx)) {
        api.deleteFile = async (p, expected) => {
            const target = await resolvePath(p);
            const out = await deleteGuarded(ctx, exec, target, expected, undefined);
            ctx.emit('fs/observed', target, { kind: 'absent' }, exec);
            return out;
        };
    }

    return api;
}

/**
 * 审计行（append-only）。
 *
 * `actor` 记录**是谁做的这个动作**——这是「批准钥匙在谁手里」的唯一证据：
 *   user   → 用户从面板/REST 触发（如 apply 提案）
 *   agent  → 模型调工具触发（默认）
 *   system → 插件自动推进（如机审、自动归档）
 * 放在展开之后，保证业务 detail 无法覆盖它。
 */
export function auditLine(action, detail, actor = 'agent', session) {
    return JSON.stringify({
        ts: new Date().toISOString(), action, ...detail, actor,
        // 会话标记（0.15.1 起）：会话疲劳检测按它聚合每章首稿字数；
        // 历史行没有此字段——统计只覆盖本版本之后的行，属预期。
        ...(typeof session === 'string' && session !== '' ? { session } : {}),
    });
}

/**
 * 轻量级 fsio 适配器——不需要 exec/signal，供 REST API 等无宿主 exec 场景使用。
 *
 * 与 createFsio() **接口同构**（readJson/writeJson/appendLine 一应俱全），
 * 这样「提案应用」「审计写入」这类逻辑可以写一份、工具层与 REST 层共用
 * （见 lib/proposals.js），不必两边各写一遍 JSON 解析与路径拼接。
 *
 * 差异：无 exec，故无 signal 传递；writeText/writeJson 支持 createFsio 的
 * create/replace/auto 三种 mode（0.13.6 起，此前 mode 被静默丢弃）。
 */
export function createServerFsio(ctx, cwd) {
    async function resolvePath(p) {
        return ctx.fs.resolve(p, { cwd });
    }
    const api = {
        cwd,
        /** 只读装配标记（同 createFsio；REST 通道的宿主后端恒无此标记 → false）。 */
        readonly: ctx.fs?.readonly === true,
        async stat(p) {
            const target = await resolvePath(p);
            const info = await ctx.fs.stat(target);
            return info === undefined ? null : { target, info };
        },
        /** 解析成宿主视角的绝对路径（不 stat）。派生索引（sqlite 文件）用。 */
        async abs(p) {
            return resolvePath(p);
        },
        async readText(p) {
            const f = await api.stat(p);
            if (f === null || f.info.type !== 'file') return null;
            return ctx.fs.readText(f.target);
        },
        async readJson(p) {
            const text = await api.readText(p);
            if (text === null) return null;
            if (text.trim() === '') {
                throw new Error(`${p} 是空文件（可能被面板软删除或手工清空过）——novel.json 的话重新 init 可重建，其余文件请确认后重写`);
            }
            try {
                return JSON.parse(text);
            } catch (error) {
                throw new Error(`${p} 不是合法 JSON（可能被手工改坏）：${error.message}`);
            }
        },
        async readJsonl(p) {
            const text = await api.readText(p);
            if (text === null) return [];
            return text.split('\n').filter((l) => l.trim() !== '').map((l) => JSON.parse(l));
        },
        /** 读文本 + **读取时**的版本（与 createFsio 同名同义）。 */
        async readTextWithVersion(p) {
            const f = await api.stat(p);
            if (f === null || f.info.type !== 'file') return { text: null, version: null };
            return { text: await ctx.fs.readText(f.target), version: f.info.version };
        },
        /** readJson + 基线版本：`{value, version}`；文件不存在时两者均为 null。 */
        async readJsonWithVersion(p) {
            const { text, version } = await api.readTextWithVersion(p);
            if (text === null) return { value: null, version: null };
            if (text.trim() === '') {
                throw new Error(`${p} 是空文件（可能被面板软删除或手工清空过）——novel.json 的话重新 init 可重建，其余文件请确认后重写`);
            }
            try {
                return { value: JSON.parse(text), version };
            } catch (error) {
                throw new Error(`${p} 不是合法 JSON（可能被手工改坏）：${error.message}`);
            }
        },
        /** 与 createFsio 的 writeText 同构（H1 修复）：mode 此前被静默丢弃，工具面
         *  'create'（存在即失败）的语义在 REST 路径变成了无条件覆盖。缺省 'auto'
         *  = stat 到版本就 replaceIfVersion 守卫写，否则新建。 */
        async writeText(p, text, mode = 'auto') {
            const target = await resolvePath(p);
            let intent;
            if (mode === 'create') {
                intent = { kind: 'createIfAbsent' };
            } else if (mode === 'replace') {
                intent = undefined;
            } else {
                const f = await api.stat(p);
                intent = f === null ? { kind: 'createIfAbsent' } : { kind: 'replaceIfVersion', version: f.info.version };
            }
            return writeGuarded(ctx, undefined, target, text, intent, undefined, cwd);
        },
        async writeJson(p, value, mode = 'auto') {
            return api.writeText(p, `${JSON.stringify(value, null, 2)}\n`, mode);
        },
        /** 写二进制（与 createFsio 的同名方法同构；docx/epub 导出用）。 */
        async writeBytes(p, bytes, mode = 'auto') {
            if (typeof ctx.fs?.writeFile !== 'function') {
                throw new Error('当前宿主的 FileSystem 没有 writeFile，无法导出二进制格式（docx/epub）——请改用 format:md/txt，或升级宿主');
            }
            const target = await resolvePath(p);
            let intent;
            if (mode === 'create') {
                intent = { kind: 'createIfAbsent' };
            } else if (mode === 'replace') {
                intent = undefined;
            } else {
                const f = await api.stat(p);
                intent = f === null ? { kind: 'createIfAbsent' } : { kind: 'replaceIfVersion', version: f.info.version };
            }
            return writeGuarded(ctx, undefined, target, bytes, intent, undefined, cwd,
                async (t, payload, it, sig, policy) => (policy === undefined
                    ? await ctx.fs.writeFile(t, payload, it, sig)
                    : await ctx.fs.writeFile(t, payload, it, sig, policy)));
        },
        /**
         * 守卫写：按**调用方读取时**捕获的 version 做 replaceIfVersion（与 createFsio 同名同义）。
         *
         * 取代原先的 writeTextIfVersion —— 那个方法是「写前一刻自己 stat」，版本永远
         * 匹配，对「读→改→写」的竞态毫无约束力（H2 的根因），留着只会给人一种已经
         * 守卫过的错觉。守卫基线必须由调用方从读取那一刻带进来。
         * version === null = 当时不存在 → createIfAbsent（期间被人建了就响亮失败）。
         */
        async writeTextAtVersion(p, text, version) {
            const target = await resolvePath(p);
            const intent = version === null || version === undefined
                ? { kind: 'createIfAbsent' }
                : { kind: 'replaceIfVersion', version };
            return writeGuarded(ctx, undefined, target, text, intent, undefined, cwd);
        },
        async writeJsonAtVersion(p, value, version) {
            return api.writeTextAtVersion(p, `${JSON.stringify(value, null, 2)}\n`, version);
        },
        /** 列目录下子目录名（不存在/非目录返回 []）。scanBooks 按工作区根扫书用。 */
        async listDirs(p) {
            const f = await api.stat(p);
            if (f === null || f.info.type !== 'directory') return [];
            const entries = await ctx.fs.listDir(f.target);
            return entries.filter((e) => e.type === 'directory').map((e) => e.name);
        },
        /** 列目录下全部条目（含文件）——listNames 只回目录，列角色卡等 .md 文件用它。 */
        async listEntries(p) {
            const f = await api.stat(p);
            if (f === null || f.info.type !== 'directory') return [];
            const entries = await ctx.fs.listDir(f.target);
            return entries.map((e) => ({ name: e.name, type: e.type }));
        },
        /** 列目录内**文件名**（不存在/非目录返回 []）——克隆细纲目录用（与 createFsio.listNames 同名同义）。 */
        async listNames(p) {
            const entries = await api.listEntries(p);
            return entries.filter((e) => e.type === 'file').map((e) => e.name);
        },
        /** 尾部追加（读-改-写 + 版本守卫）；audit.jsonl 用。 */
        async appendLine(p, line) {
      // backend 原生追加（锁内原子）优先——竞态实证：REST 面板并发
            // 双存同章时，本适配器「stat→create / read+replace」两个分支都撞并发窗口
            //（FS_NOT_OBSERVED / FS_STALE_VERSION）。node:fs 后端有原生锁内追加即委托；
            // 宿主后端没有 appendLine 方法 → 照走原逻辑，行为不变。
            // 同进程按目标串行 + 跨进程冲突重试：同一本书的 audit 追加可能同时有
            // 引擎后台抽取（ledger/extract）与 REST 存章（rest/chapter_save）两个写者。
            const target = await resolvePath(p);
            return serializeAppend(appendKey(target), () => retryOnVersionConflict(async () => {
                if (typeof ctx.fs.appendLine === 'function') return ctx.fs.appendLine(p, line);
                const f = await api.stat(p);
                if (f === null) {
                    await api.writeText(p, `${line}\n`);
                    return;
                }
                const cur = await ctx.fs.readText(f.target);
                const base = cur === '' || cur.endsWith('\n') ? cur : `${cur}\n`;
                await writeGuarded(
                    ctx,
                    undefined,
                    target,
                    `${base}${line}\n`,
                    { kind: 'replaceIfVersion', version: f.info.version },
                    undefined,
                    cwd            // REST 面审计追加同样覆根——漏了它，存章成功后的 audit 写会最先撞非 cwd 工作区拒绝
                );
            }));
        },
    };
    // 真删（与 createFsio 同名同义）。REST 面无 exec：不带 signal、不 emit 观测事件
    // （与本类其余写方法一致——观测事件只属于工具执行会话）。
    if (hostSupportsDelete(ctx)) {
        api.deleteFile = async (p, expected) => {
            const target = await resolvePath(p);
            return deleteGuarded(ctx, undefined, target, expected, cwd);
        };
    }
    return api;
}

/**
 * 宿主的「版本守卫写失败」判定。
 *
 * 两种都算冲突：replaceIfVersion 版本不符（FS_STALE_VERSION）、以及读时不存在、
 * 写时被别人先建了（createIfAbsent → FS_NOT_OBSERVED）。宿主把 code 放在
 * `error.code`，非宿主通道（mcp-standalone）报错时带同名前缀，两处都认。
 */
const CONFLICT_CODES = new Set(['FS_STALE_VERSION', 'FS_NOT_OBSERVED', 'FS_VERSION_CONFLICT']);
export function isVersionConflict(error) {
    if (CONFLICT_CODES.has(String(error?.code ?? ''))) return true;
    return /^FS_(STALE_VERSION|NOT_OBSERVED|VERSION_CONFLICT)\b/.test(String(error?.message ?? error ?? ''));
}

/**
 * 乐观并发地更新一个 JSON 文档：**读→捕获基线版本→改→守卫写**，冲突则重读重放。
 *
 * 为什么不是「冲突就报错让用户重试」：面板点「应用提案」与另一端润色登记提案撞车时，
 * 报 500 等于把工程问题丢回给人；而这里的改动（push 一条索引 / 改一个 status）
 * 都是幂等可重放的——重读最新内容再重放，两边的更新都留得下来。
 *
 * 为什么必须「读时捕获版本」：'auto' 是 stat 完立刻写，守卫窗口只有毫秒级，对
 * 读-改-写这种真正的竞态形同虚设 —— 0.13.6 那次「提案全链路版本守卫」就是这么个
 * 看着有、实际拦不住东西（H2 的根因）。
 *
 * @param mutator (current, attempt) => { value, result } | undefined
 *        current = 文档当前内容（文件不存在时为 undefined）；返回 undefined = 不改不写。
 * @returns {Promise<{written: boolean, result: *, attempts: number}>}
 */
export async function updateJson(io, p, mutator, { attempts = 8 } = {}) {
    let lastError = null;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
        let next;
        let version;
        try {
            const current = await io.readJsonWithVersion(p);
            version = current.version;
            next = await mutator(current.value === null ? undefined : current.value, attempt);
        } catch (error) {
      // 竞态实证（2026-10-14）：mutator 内部的守卫写也会撞并发——REST 面板双开
            // 保存同一章，两边都从 latest=0 算出 v1，正文文件 create 撞 FS_NOT_OBSERVED。
            // 这同样是「别人先写了」：重读最新内容重放，mutator 幂等（重算 version 落到
            // 下一个空位）。非版本类错误照旧直接冒。
            if (isVersionConflict(error)) { lastError = error; await new Promise((resolve) => setTimeout(resolve, 2 * (attempt + 1))); continue; }
            throw error;
        }
        if (next === undefined || next === null) {
            return { written: false, result: undefined, attempts: attempt + 1 };
        }
        try {
            await io.writeJsonAtVersion(p, next.value, version);
            return { written: true, result: next.result, attempts: attempt + 1 };
        } catch (error) {
            if (!isVersionConflict(error)) throw error;
            lastError = error; // 别人先写了：下一轮重读最新内容再重放本次改动
            // 上限 3→8 并加微退避：两个并发写者持续互抢时 3 次可能全部落空（500）；
            // 假替身（同步 Map）测不出这个窗口，只有真异步后端会走到这里。
            await new Promise((resolve) => setTimeout(resolve, 2 * (attempt + 1)));
        }
    }
    throw lastError;
}
