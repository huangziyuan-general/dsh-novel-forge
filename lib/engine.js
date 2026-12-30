// lib/engine.js — D1 · 旁路直调引擎。
//
// 面板的「一键润色 / 一键校对」今天返 501（需要模型参与，请在聊天里调）。这条链路的
// 真实代价不是「没法做」，而是**内部工序反噬主对话**：校对往返把会话窗口塞满、烧主额度、
// 还把创作主线淹没在「这里改成 X」的噪音里。引擎就是把这个回路从会话里搬出来。
//
// 三条边界（都是核过宿主接口后的结论，不是推测）：
//   ① **dsh 内不需要配 key**。宿主已把模型开成服务：`ctx.llm.stream(options)`（waterfall
//      可拦截），`ctx.agentDefaultModel` 给出用户已配好的路由。MCP 独立模式（无宿主）才需要
//      真·独立 key + 裸 HTTP —— 那是后端 B，本文件只实现后端 A，接口留好。
//   ② **不注入 `llm` 服务**。cordis 的 `inject` 只有必选没有可选（对象形态是拦截配置，不是
//      {required, optional}），注进去等于「宿主缺 llm 就整个插件不加载」。这里改为**调用时自检**
//      + 优雅降级，插件在无宿主环境下依然能装能跑其它工具。
//   ③ **宿主不给旁路调用重试**。`dsh-llm-retry` 挂在 agent loop 的请求恢复点上，手搓的调用
//      不吃这套 → 超时 / 退避重试 / 取消 / 按 finish.kind 分流全得自带。
//
// 本文件刻意**零宿主依赖**（不 import @deepseek-ai/dsh-llm）：消息字面量自己拼、流式自己累加。
// 这样它在纯 node 下可单测，也不会因为宿主包不在 node_modules 里而加载失败。

import {
	MAX_TIMER_DELAY_MS, CHANNEL_NAMES, PARENT_RETRY_DELAY_MS,
	CHANNEL_DEFAULTS, DEFAULT_RETRIES, CHANNEL_LABELS, RETRYABLE_FAILURE_CODES,
	deadline, StreamCollector, classifyFinish, retryDelayMs, buildUserMessage, describeEngineError,
} from './engine-core.js';
import { runHttpChat } from './engine-http.js';

// 纯逻辑区（常量 / 流收集 / 结束原因判定 / 错误人话）落在 engine-core.js 便于单测；
// 这里原样重导出，保持 engine.js 的对外导出面不变（RETRYABLE_FAILURE_CODES 仅内部用）。
export {
	MAX_TIMER_DELAY_MS, CHANNEL_NAMES, PARENT_RETRY_DELAY_MS,
	CHANNEL_DEFAULTS, DEFAULT_RETRIES, CHANNEL_LABELS,
	deadline, StreamCollector, classifyFinish, retryDelayMs, buildUserMessage, describeEngineError,
} from './engine-core.js';

// ── 引擎实例 ────────────────────────────────────────────────────────────────

/**
 * 建引擎。ctx 缺 llm 服务时**不抛错**，只标记不可用——插件的其它 20 个工具照常用。
 *
 * @param ctx        cordis 上下文（只读 ctx.llm / ctx.agentDefaultModel）
 * @param config     插件配置（config.engine.channels / retries / attachSession）
 * @param logger     可选 logger
 * @param sleep      可注入（测试里跳过真实等待）
 * @param rand       可注入（测试里去掉抖动随机性）
 */
export function createEngine({ ctx, config = {}, logger = null, sleep = null, rand = Math.random, fetchImpl = null } = {}) {
    const cfg = config.engine ?? {};
    const channels = cfg.channels ?? {};
    const globalRetries = Number.isInteger(cfg.retries) && cfg.retries >= 0 ? cfg.retries : DEFAULT_RETRIES;
    const attachSession = cfg.attachSession === true;
    const wait = sleep ?? ((ms) => new Promise((resolve) => { setTimeout(resolve, ms); }));

    // ── 第三传输：BYO 直连 HTTP（MCP 独立模式的引擎来源）────────────────────
    // 仅当宿主 llm / subagents 都不可用时启用——宿主通道永远优先（零配置不变）。
    // baseUrl+model 必须成对（fail-fast）；apiKey 可选（本地 ollama 不需要）。
    // fetchImpl 可注入（测试替身）；缺省用全局 fetch（能力探针：宿主进程无沙箱、
    // Node 22+ 全局可用，2026-12-25 源码级核实）。
    const httpCfg = cfg.http ?? {};
    const httpBaseSet = typeof httpCfg.baseUrl === 'string' && httpCfg.baseUrl.trim() !== '';
    const httpModelSet = typeof httpCfg.model === 'string' && httpCfg.model.trim() !== '';
    if (httpBaseSet !== httpModelSet) {
        throw new Error('dsh-novel-forge: engine.http 需要 baseUrl 与 model 同时配置（apiKey 可选；MCP 通道对应环境变量 NOVEL_FORGE_API_BASE / NOVEL_FORGE_MODEL）');
    }
    const httpReady = httpBaseSet && httpModelSet;

    /**
     * cordis 读服务：服务**已注册**（在任何可达 fiber 的 store 里）即可解析，无需 inject；
     * **未注册时属性访问直接抛错**（"cannot get property X without inject"）——
     * 装配期（boot）宿主大多还没注册，所以这里必须捕获并把抛错当作「暂时缺失」。
     * 可用性的判定因此天然是**调用时**的：boot 时探测会得到 false，跑起来后就是真值。
     *
     * 两路**必须各自独立 try**：cordis 的属性访问在「服务已注册但未列入本 fiber 的
     * inject」时**也会抛错**（desktop profile 实证，issue #10 根因之一）——第一路
     * 抛错绝不能吞掉第二路 ctx.get() 的机会。单 try 包双路的旧写法在 desktop
     * profile 上把 llm 服务整体探测成缺失（ctx.llm 抛错 → 短路 → get 不执行），
     * 面板旁路引擎在 Desktop 上恒 503。
     */
    const readService = (prop) => {
        try {
            const direct = ctx?.[prop];
            if (direct !== undefined) return direct;
        } catch { /* cordis: 未 inject 的属性访问抛错 —— 直接走 get 分支 */ }
        try {
            if (typeof ctx?.get === 'function') return ctx.get(prop);
        } catch { /* cordis: 服务未注册 */ }
        return undefined;
    };

    /** 宿主 LLM 服务。取不到（未注册/无此服务）就当没有。 */
    const llmService = () => {
        const direct = readService('llm');
        if (direct !== undefined && direct !== null && typeof direct.stream === 'function') return direct;
        return null;
    };

    /**
     * 备用传输：subagents 服务（dsh-subagent）。
     *
   * 0.13.1 实测：web profile 里 `llm` 服务不在根 fiber（第三方插件无一例外全走
     * subagents——mnemon 的 inject 就是证据），novel-forge 挂在根上，`ctx.llm` 永远解析
     * 不到 → 润色/校对恒 ENGINE_UNAVAILABLE。subagents 才是根级服务，子代理的
     * `result.output` 给最终助手文本，agentOptions 可带 provider/model/maxTokens。
     * 这里做**特征探测**，缺服务时照样优雅降级。
     *
     * 特征方法按 0.2.x 实测校准（issue #10 根因之二）：0.2.x 的 SubagentService
     * 公开面是 `startActivation(spec)`（跑本地子代理）——旧特征 `start` 在 0.2.x
     * 上恒 false（desktop profile engine-diag 方法表实证），所以双特征并存：
     * `start`（旧宿主）或 `startActivation`（0.2.x+）任一在场即视为可用。
     */
    const subagentService = () => {
        try {
            // 走 readService（属性 + ctx.get 双路各自独立 try）：inject 声明让宿主把
            // 服务物化到插件 ctx；个别宿主版本只把服务挂作用域链——get() 才解析得到。
            const s = readService('subagents');
            if (s !== undefined && s !== null
                && (typeof s.start === 'function' || typeof s.startActivation === 'function')) return s;
        } catch { /* cordis：未注册服务的属性访问会抛 —— 视为缺失 */ }
        return null;
    };

    const unavailableReason = () => {
        // 文案按真实探测状态区分：两个服务都缺 ≠ 服务在但备用通道调用面未适配。
        if (llmService() === null) {
            const subagents = subagentService();
            if (subagents === null) {
                return '宿主未提供模型服务（ctx.llm 与 subagents 都不可用）——MCP 独立模式、引擎未就绪，或宿主发行面漂移（新版宿主改了服务名/签名）。主对话通道的写章/批量起草不受影响；升级到带引擎自诊断的插件版本后，访问 /api/novel-forge/engine-diag 把返回贴给维护者即可定位漂移点。'
                    + (httpReady ? '' : ' 无宿主环境想让引擎可用：配置 BYO 直连 HTTP——MCP 通道设环境变量 NOVEL_FORGE_API_BASE 与 NOVEL_FORGE_MODEL（NOVEL_FORGE_API_KEY 可选），或插件配置 engine.http。');
            }
            if (typeof subagents.start !== 'function') {
                return '宿主 subagents 服务在，但其公开面是 startActivation（0.2.x 服务面），本版备用通道尚未适配该签名，而 llm 直连也未命中。升级插件版本后重试；若仍复现，访问 /api/novel-forge/engine-diag 把返回贴给维护者。';
            }
        }
        return null;
    };

    /** 从子代理结果里抽最终文本（output / lastAssistantMessage 是 content-block 数组）。 */
    const subagentText = (result) => {
        const out = result?.output ?? result?.lastAssistantMessage;
        if (Array.isArray(out)) return out.map((b) => (typeof b === 'string' ? b : b?.text ?? '')).join('');
        if (typeof out === 'string') return out;
        return '';
    };

    /**
     * 经 subagents 跑一次调用。start(provider, opts) → run；run.result →
     * { stopReason, output? }。'completed' 即成功。特征探测失败或 API 变形
     * 都返回**结构化失败**（面板展示人话），绝不抛。
     */
    /** 候选会话 id 链：显式 sessionId（面板当前会话）优先，其后是书归属会话等候选（去重、剔空）。 */
    function candidatesOf(sessionId, sessionIds) {
        return [typeof sessionId === 'string' ? sessionId : '', ...(Array.isArray(sessionIds) ? sessionIds : [])]
            .filter((id, i, arr) => typeof id === 'string' && id !== '' && arr.indexOf(id) === i);
    }

    /**
     * NO_PARENT_AGENT 结构化错误：报错必须自己说清「哪一层没通过」——否则每轮排查
   * 都要重新猜（0.13.2 两轮复诊的教训：静默吞掉的 resume 异常让根因晚现一轮）。
     */
    function noParentError(candidates, diag, lastResumeError) {
        const d = [...diag];
        if (lastResumeError !== '') d.push('resume 失败：' + lastResumeError);
        const suffix = d.length > 0 ? '（诊断：' + d.join('；') + '）' : '';
        const got = candidates.length > 0
            ? '试过 ' + candidates.length + ' 个会话 id（' + candidates.map((s) => s.slice(0, 16)).join('、') + '…），注册表查询与按需物化（resume）都未拿到活动 agent'
            : '没拿到任何可锚定的会话 id';
        return { code: 'NO_PARENT_AGENT', message: '模型调用需要锚定一个父会话（子代理要从父会话继承工作区与谱系）：' + got + '，当前也不在任何会话的执行边界里。' + suffix, advice: '按「诊断」段处理：agents 不可解析→重启 dsh 并确认插件版本；resume 失败→把报错原样发给维护者。' };
    }

    /**
     * 父 agent 锚定（候选链 + 懒注册等待重试），runViaSubagent 与批量起草共用。
     * 候选链语义：
     *   ① 显式 sessionId（面板当前会话，REST 层穿进来）
     *   ② sessionIds 候选（书自己的归属会话——创建它的会话 agent 大概率活着，
     *      且其工作区必然是书所在工作区，语义上比「当前会话」更正确）
     *   ③ **按需物化**：候选会话没驻留时 agents.resume({resumeSessionId}) 把
     *      持久化会话的 agent 拉起来（等价于 web 应用后台打开这条会话），返回的
   *   handle 直接当 parent。0.13.2 复诊：测试会话存在、agent 不在册
     *      ——get 永远落空；面板旁路调用不能指望用户恰好开着书所在会话。
     *   ④ currentInitiator()（会话内工具路径：打标/检索处在宿主的发起边界里；
     *      REST 处理器不在任何发起边界，这里天然 undefined，不会误挂别人的会话）
   * ⚠️ 注册表是**懒注册 + 会退出**的（实测：重启后 agent 逐个出现、
     * 会话关闭即消失）——整链落空时等 2 秒把 get/resume 再走一轮。
     * ⚠️ 批量起草并发>1 时**只调一次**、结果经 run({ parent }) 传下去——多章
     * 并发各自 agents.resume 同一持久化会话有撞宿主持久化写锁的风险（0.13.3 复盘）。
     * @returns {{ ok: true, parent: object } | { ok: false, error: NO_PARENT_AGENT }}
     */
    async function anchorParent({ channel = 'anchor', sessionId, sessionIds, signal } = {}) {
        const agents = readService('agents');
        const candidates = candidatesOf(sessionId, sessionIds);
        const diag = [];
        if (typeof agents?.get !== 'function' && typeof agents?.resume !== 'function') {
            diag.push('agents 服务不可解析（readService 落空）——检查插件 inject 是否声明 agents');
        }
        let lastResumeError = '';
        const tryGet = (id) => {
            try { return typeof agents?.get === 'function' ? (agents.get(id) ?? null) : null; } catch { return null; }
        };
        const tryResume = async (id) => {
            try {
                if (typeof agents?.resume !== 'function') return null;
                const h = await agents.resume({ resumeSessionId: id, ...(signal ? { signal } : {}) });
                if (h === null || h === undefined) return null;
                // 宿主契约（dsh-api-session-controller 实证：`(await agents.resume(...)).agent`）：
                // resume 返回的是发布句柄 {agent, signal, publish, dispose}，Agent 本体在 .agent 上。
                // subagents.start('spawn', {parent}) 直读 parent.session / parent.options——
                // 把句柄当 parent 传，宿主在 delegationDepthOf 里对 handle.options 取值即 TypeError。
                // 拿不到 .agent 的（个别宿主版本直接返回 Agent）按原样放行，兼容不猜版本。
                return (typeof h === 'object' && h.agent != null) ? h.agent : h;
            } catch (e) {
                lastResumeError = String(e?.message ?? e).slice(0, 160);
                return null;
            }
        };
        const anchorChain = async () => {
            for (const id of candidates) {
                const a = tryGet(id);
                if (a !== null) return a;
            }
            for (const id of candidates) {
                const h = await tryResume(id);
                if (h !== null) {
                    try { logger?.info?.(`[novel-forge] ${channel} 父 agent 按需物化：${id.slice(0, 16)}…`); } catch { /* 日志失败不影响主流程 */ }
                    return h;
                }
            }
            try { return typeof agents?.currentInitiator === 'function' ? (agents.currentInitiator() ?? null) : null; } catch { return null; }
        };
        let parent = await anchorChain();
        if (parent === null && candidates.length > 0) {
            await wait(PARENT_RETRY_DELAY_MS);
            if (signal?.aborted === true) { // 用户已取消就别再白等一轮（审计 L5）
                return { ok: false, error: Object.assign(new Error('调用被中断'), { name: 'AbortError' }) };
            }
            parent = await anchorChain();
        }
        if (parent === null) return { ok: false, error: noParentError(candidates, diag, lastResumeError) };
        return { ok: true, parent };
    }

    async function runViaSubagent(channel, subagents, { system, prompt, maxTokens, timeoutMs, signal, sessionId, sessionIds, sharedParent }) {
        const budget = budgetFor(channel);
        const tokenCap = Number.isInteger(maxTokens) && maxTokens > 0 ? maxTokens : budget.maxTokens;
        const limitMs = Number.isInteger(timeoutMs) && timeoutMs > 0 ? timeoutMs : budget.timeoutMs;
        // 通道显式配了 provider+model 就带给子代理；没配就让子代理继承宿主默认路由
        // （父 agent 解析后优先按其当前会话选择传给子代理，保证与主对话同一模型）。
        // 错误路径先给一个不含会话查询的 routeView；父 agent 解析后再精确解析 route。
        let route = routeFor(channel, { skipSessionLookup: true });
        let routeView = route ?? { provider: '(inherited)', model: '(inherited)', source: 'subagent' };
        // M7 修复：attempts 此前恒为 1——engine.retries 只对直连路径生效，子代理路径
        //（web profile 的主路径）一次瞬时故障就整章报废。接上与 run() 同款的重试循环：
        // 只重试瞬时码（SUBAGENT_FAILED / EMPTY_RESPONSE），超时/截断/取消不重试。
        const maxRetries = Number.isInteger(budget.retries) && budget.retries >= 0 ? budget.retries : 0;
        let attempts = 0;
        // parent 锚定语义（候选链/懒注册/按需物化）见 anchorParent() 注释。
        // sharedParent 由批量起草预解析传入（并发>1 只锚定一次，防多章并发
        // resume 同一会话）；null = 调用方已锚定失败——快速报错，不再逐章
        // 各等 2 秒、各 resume 一遍。
        let parent;
        if (sharedParent !== undefined) {
            parent = sharedParent;
            if (parent === null) {
                return { ok: false, attempts, route: routeView, error: noParentError(candidatesOf(sessionId, sessionIds), ['父锚定由调用方（批量起草）预解析且未成功——完整诊断见首次锚定的报错'], '') };
            }
        } else {
            const a = await anchorParent({ channel, sessionId, sessionIds, signal });
            if (!a.ok) return { ok: false, attempts, route: routeView, error: a.error };
            parent = a.parent;
        }
        route = routeFor(channel, { parent, skipSessionLookup: true });
        routeView = route ?? { provider: '(inherited)', model: '(inherited)', source: 'subagent' };
        try {
            let lastFailure = null;
            for (let attempt = 1; attempt <= maxRetries + 1; attempt += 1) {
                attempts = attempt;
                const call = deadline(signal, limitMs, 'ENGINE_TIMEOUT');
                const aborted = new Promise((resolve) => {
                    if (call.signal.aborted === true) resolve('__abort__');
                    else call.signal.addEventListener('abort', () => resolve('__abort__'), { once: true });
                });
                let result;
                try {
                    // 必须 awaited：start() 会做能力校验/发布，任何 rejection 都要进下面的
                    // catch 变结构化失败——裸调不 await 的 rejection 是 unhandled，宿主进程直接退。
                    const handle = await subagents.start('spawn', {
                        label: `novel-forge:${channel}`,
                        parent,
                        prompt: [{ type: 'text', text: prompt }],
                        ...(system ? { persona: system } : {}),
                        maxDepth: 1,
                        toolFilter: { allow: [] },   // 纯文本任务：子代理不带任何工具
                        signal: call.signal,
                        agentOptions: {
                            // tokenCap=0 时不传 maxTokens：继承宿主按模型校准的默认上限
                            //（推理模型的思考 token 也占输出额度，插件猜数只会截断）
                            ...(tokenCap > 0 ? { maxTokens: tokenCap } : {}),
                            ...(route !== null ? {
                                provider: route.provider, model: route.model,
                                ...(typeof route.reasoningEffort === 'string' && route.reasoningEffort !== '' ? { reasoningEffort: route.reasoningEffort } : {}),
                            } : {}),
                        },
                    });
                    result = await Promise.race([handle.result, aborted]);
                } finally {
                    call.dispose();
                }
                if (result === '__abort__' || call.signal.aborted === true) {
                    const code = signal?.aborted === true ? 'ABORTED' : 'ENGINE_TIMEOUT';
                    return { ok: false, attempts, route: routeView, error: { code, message: code === 'ABORTED' ? '用户取消了本次调用' : `子代理调用超时（${Math.round(limitMs / 1000)}s）`, advice: code === 'ABORTED' ? '重新发起即可' : '在插件配置里调大该通道 timeoutMs' } };
                }
                if (result?.stopReason === 'max-tokens') {
                    return { ok: false, attempts, route: routeView, error: { code: 'OUTPUT_TRUNCATED', message: tokenCap > 0
                        ? `子代理在 ${tokenCap} 输出 token 内没写完（stopReason=max-tokens）——整章重写 + 模型思考都占输出额度`
                        : '子代理没写完就到了输出上限（stopReason=max-tokens；当前继承宿主默认上限）——整章重写 + 模型思考都占输出额度',
                        advice: tokenCap > 0
                            ? `在插件配置 engine.channels.${channel}.maxTokens 调大（当前 ${tokenCap}），或删掉让它继承宿主默认；或换非长思考模型。重试无效，别白烧。`
                            : `在插件配置 engine.channels.${channel}.maxTokens 显式设一个大值（如 32768）覆盖宿主默认；或换非长思考模型。重试无效，别白烧。` } };
                }
                if (result?.stopReason !== 'completed') {
                    lastFailure = { code: 'SUBAGENT_FAILED', message: `子代理未完成（stopReason=${String(result?.stopReason ?? 'unknown')}）`, advice: '重发一次；若稳定复现，看 dsh 日志里该 run 的报错' };
                } else {
                    const text = subagentText(result);
                    if (text.trim() !== '') {
                        return { ok: true, text, finishKind: 'stop', usage: null, attempts, route: routeView };
                    }
                    lastFailure = { code: 'EMPTY_RESPONSE', message: '子代理返回了空内容', advice: '重发一次；若稳定复现，缩短提示词' };
                }
                // 瞬时故障还有重试额度 → 退避后重来（超时/截断/取消不走这里）
                if (attempt <= maxRetries) {
                    await wait(retryDelayMs(attempt));
                }
            }
            return { ok: false, attempts, route: routeView, error: lastFailure };
        } catch (error) {
            if (signal?.aborted === true) {
                return { ok: false, attempts, route: routeView, error: { code: 'ABORTED', message: '用户取消了本次调用', advice: '重新发起即可' } };
            }
            return { ok: false, attempts, route: routeView, error: describeEngineError(error) };
        }
    }

    /** 通道预算：通道覆写 > 通道默认；重试次数走全局值，通道可单独覆写。 */
    function budgetFor(channel) {
        const over = channels[channel] ?? {};
        const base = CHANNEL_DEFAULTS[channel] ?? CHANNEL_DEFAULTS.polish;
        // maxTokens：0 = **不设限**（子代理路径不传 → 继承宿主按模型校准的默认；
        // directHttp 路径不传 → provider 用自己的默认）。显式配置正整数才设限。
        const capOf = (v) => (Number.isInteger(v) && v > 0 ? v : 0);
        return {
            maxTokens: over.maxTokens === undefined ? capOf(base.maxTokens) : capOf(over.maxTokens),
            timeoutMs: Number.isInteger(over.timeoutMs) && over.timeoutMs > 0 ? over.timeoutMs : base.timeoutMs,
            retries: Number.isInteger(over.retries) && over.retries >= 0 ? over.retries : globalRetries,
        };
    }

    /** 把宿主给出的选择对象（{provider, model, reasoningEffort?}）规范成路由；不合法返回 null。 */
    const selectionRoute = (sel, source) => {
        if (sel === null || typeof sel !== 'object') return null;
        if (typeof sel.provider !== 'string' || sel.provider === ''
            || typeof sel.model !== 'string' || sel.model === '') return null;
        const route = { provider: sel.provider, model: sel.model, source };
        if (typeof sel.reasoningEffort === 'string' && sel.reasoningEffort !== '') route.reasoningEffort = sel.reasoningEffort;
        return route;
    };

    /**
     * 路由解析：通道显式配了 provider+model 就用它；否则用 DSH 当前选中的模型。
     * 顺序：① 当前会话 agent 的当前选择（agent.model.current()，用户在本会话里选的模型，
     * 未持久化为默认时也能用）→ ② 宿主默认模型服务（agentDefaultModel）：
     * DSH 0.4 起它是 Service 类，路由只能经 `currentSelection()` 取（没有 .provider/.model
     * 属性，旧实现读属性恒落空 → 直连润色报 NO_ROUTE）；同时兼容旧宿主/测试替身的 plain
     * 对象 `{provider, model}`。默认继承是刻意选择——保持零配置，想给润色换便宜模型的人
     * 自己配一行。
     */
    function routeFor(channel, { sessionId, sessionIds, parent = undefined, skipSessionLookup = false } = {}) {
        const over = channels[channel] ?? {};
        if (typeof over.provider === 'string' && over.provider !== ''
            && typeof over.model === 'string' && over.model !== '') {
            return { provider: over.provider, model: over.model, source: 'channel' };
        }
        // ① 已锚定的父 agent 的当前会话选择（子代理路径：不查注册表，直接读父的模型状态）。
        if (parent !== null && parent !== undefined) {
            let cur = null;
            try { cur = parent.model?.current; } catch { cur = null; }
            if (typeof cur === 'function') {
                try {
                    const route = selectionRoute(cur.call(parent.model), 'session');
                    if (route !== null) return route;
                } catch { /* 父模型状态不可读 → 继续回落 */ }
            }
        }
        // ① 当前会话的模型选择：只查已在册的 agent（不触发 resume）。
        const agents = skipSessionLookup ? null : readService('agents');
        if (agents !== null && agents !== undefined && typeof agents.get === 'function') {
            const ids = candidatesOf(sessionId, sessionIds);
            for (const id of ids) {
                try {
                    const agent = agents.get(id);
                    const cur = agent?.model?.current;
                    if (typeof cur === 'function') {
                        const route = selectionRoute(cur.call(agent.model), 'session');
                        if (route !== null) return route;
                    }
                } catch { /* 会话不在册/模型状态不可读 → 继续下一个候选 */ }
            }
        }
        // ② 宿主默认模型服务。
        const def = readService('agentDefaultModel');
        if (def !== undefined && def !== null) {
            if (typeof def.currentSelection === 'function') {
                try {
                    const route = selectionRoute(def.currentSelection(), 'default');
                    if (route !== null) return route;
                } catch { /* 服务内部异常 → 退回 plain 属性探测 */ }
            }
            const plain = selectionRoute(def, 'default');
            if (plain !== null) return plain;
        }
        return null;
    }

    /**
     * 跑一次调用。返回**不抛**——失败也是一种结果（面板要能展示人话错误）。
     * @returns {ok, text, finishKind, usage, attempts, route, error?}
     */
    async function run(channel, {
        system, prompt, maxTokens, timeoutMs, retries, signal, sessionId, sessionIds, onDelta, parent,
    } = {}) {
        if (!CHANNEL_NAMES.includes(channel)) {
            return { ok: false, attempts: 0, route: null, error: { code: 'UNKNOWN_CHANNEL', message: `未知通道「${channel}」`, advice: `可用通道：${CHANNEL_NAMES.join('、')}` } };
        }
        const llm = llmService();
        if (llm === null) {
            // 直连不可用 → 试 subagents 备用传输（web profile 里 llm 不在根 fiber，这是主路径）。
            // 调用侧仍要求 start：特征放宽到 startActivation 只为让诊断面（isAvailable /
            // engine-diag）如实反映服务存在；调用面尚未适配 0.2.x 的 startActivation 签名。
            const subagents = subagentService();
            if (subagents !== null && typeof subagents.start === 'function') {
                return runViaSubagent(channel, subagents, { system, prompt, maxTokens, timeoutMs, signal, sessionId, sessionIds, sharedParent: parent });
            }
            // 两个宿主服务都缺席（MCP 独立模式）→ 第三传输：BYO 直连 HTTP。
            // 优先级刻意垫底：宿主有 llm 时永远走宿主路由，HTTP 只是无宿主环境的兜底。
            // onDelta 在 HTTP 传输下是**可选**回调——支持了就在完整文本返回后补发
            // 一次（调用方若挂了逐字 UI 也不会崩），不支持就静默忽略（结果一次性返回，
            // 与 StreamCollector 的增量语义相比是已知退化，文档已写清）。
            if (httpReady) {
                return runHttpChat({
                    channel,
                    config: httpCfg,
                    budget: budgetFor(channel),
                    system, prompt, maxTokens, timeoutMs, retries, signal,
                    fetchImpl: fetchImpl ?? globalThis.fetch,
                    sleep: wait,
                    rand,
                    onDelta,
                });
            }
            return { ok: false, attempts: 0, route: null, error: { code: 'ENGINE_UNAVAILABLE', message: unavailableReason(), advice: '这不是错误路径的失败，而是本环境没有模型服务' } };
        }
        const route = routeFor(channel, { sessionId, sessionIds });
        if (route === null) {
            return { ok: false, attempts: 0, route: null, error: { code: 'NO_ROUTE', message: '没有可用的 provider/model 路由', advice: '先在 dsh 里选定模型；或在本插件配置里为该通道显式指定 provider + model' } };
        }
        const budget = budgetFor(channel);
        const tokenCap = Number.isInteger(maxTokens) && maxTokens > 0 ? maxTokens : budget.maxTokens;
        const limitMs = Number.isInteger(timeoutMs) && timeoutMs > 0 ? timeoutMs : budget.timeoutMs;
        const maxRetries = Number.isInteger(retries) && retries >= 0 ? retries : budget.retries;

        const messages = [buildUserMessage(prompt)];
        let attempts = 0;
        let lastError = null;

        for (let attempt = 1; attempt <= maxRetries + 1; attempt += 1) {
            attempts = attempt;
            if (signal?.aborted === true) {
                return { ok: false, attempts, route, error: { code: 'ABORTED', message: '调用前已被取消', advice: '重新发起即可' } };
            }
            const call = deadline(signal, limitMs, 'ENGINE_TIMEOUT');
            const collector = new StreamCollector();
            const options = {
                provider: route.provider,
                model: route.model,
                messages,
                system,
                // tokenCap=0 时不传 max_tokens：provider 用自己的模型默认上限
                ...(tokenCap > 0 ? { maxTokens: tokenCap } : {}),
                ...(typeof route.reasoningEffort === 'string' && route.reasoningEffort !== '' ? { reasoningEffort: route.reasoningEffort } : {}),
                signal: call.signal,
                // 会话归属默认关闭：带 sessionId 会把请求写进会话日志，正是 D1 要消灭的那种污染。
                ...(attachSession && sessionId !== undefined ? { sessionId } : {}),
            };
            let thrown = null;
            try {
                // 消费流时与中断信号**竞速**：只靠 for await 的话，一个不理会 signal 的适配器
                // 会把我们挂到天荒地老（实测：60ms 超时等了 502ms 才回来）。
                const iterator = llm.stream(options)[Symbol.asyncIterator]();
                const aborted = new Promise((resolve) => {
                    if (call.signal.aborted === true) resolve('__abort__');
                    else call.signal.addEventListener('abort', () => resolve('__abort__'), { once: true });
                });
                for (;;) {
                    // pending 的 next() 必须接住 rejection（外部审计 ）：
                    // abort 赢得 race 后它还在挂起——适配器随后报错时无人 await 就是
                    // unhandledRejection，宿主把它当 fatal 会带崩整个进程（本文件 230 行
                    // 「裸 rejection 是 unhandled」的同一条纪律）。
                    const pending = iterator.next();
                    pending.catch(() => {});
                    const step = await Promise.race([pending, aborted]);
                    if (step === '__abort__') {
                        // 不能 await return()：生成器体若正卡在一次不可中断的 await 上，
                        // return() 会跟着卡住，超时就白设了。让它自生自灭（signal 已经发出）。
                        void Promise.resolve(iterator.return?.()).catch(() => {});
                        thrown = call.signal.reason ?? Object.assign(new Error('调用被中断'), { name: 'AbortError' });
                        break;
                    }
                    if (step.done === true) break;
                    collector.push(step.value);
                    if (typeof onDelta === 'function') await onDelta(step.value, { attempt, text: collector.text });
                }
            } catch (error) {
                thrown = error;
            } finally {
                call.dispose();
            }

            // 无异常但信号已中断（例如流自己在超时后正常结束）：同样按中断处理
            if (thrown === null && call.signal.aborted === true) {
                thrown = call.signal.reason ?? Object.assign(new Error('调用被中断'), { name: 'AbortError' });
            }

            if (thrown !== null) {
                // 用户取消（上游 signal）不重试
                if (signal?.aborted === true) {
                    return { ok: false, attempts, route, partialText: collector.text, usage: collector.usage, error: { code: 'ABORTED', message: '用户取消了本次调用', advice: '重新发起即可' } };
                }
                const verdict = describeEngineError(thrown);
                lastError = verdict;
                const retryable = RETRYABLE_FAILURE_CODES.has(verdict.code) || verdict.code === 'ENGINE_TIMEOUT';
                if (!retryable || attempt > maxRetries) return { ok: false, attempts, route, partialText: collector.text, usage: collector.usage, error: verdict };
                logger?.warn?.(`[novel-forge] 通道 ${channel} 第 ${attempt} 次失败（${verdict.code}），退避重试`);
                await wait(retryDelayMs(attempt, { rand }));
                continue;
            }

            const cls = classifyFinish(collector.finish);
            if (!cls.ok) {
                const error = { code: cls.code, message: cls.message, advice: cls.advice };
                if (!cls.retryable || attempt > maxRetries) return { ok: false, attempts, route, partialText: collector.text, usage: collector.usage, error };
                lastError = error;
                await wait(retryDelayMs(attempt, { rand }));
                continue;
            }

            const text = collector.text;
            if (text.trim() === '') {
                const error = { code: 'EMPTY_RESPONSE', message: '模型返回了空内容', advice: '重发一次；若稳定复现，缩短提示词或换模型' };
                if (attempt > maxRetries) return { ok: false, attempts, route, error };
                lastError = error;
                await wait(retryDelayMs(attempt, { rand }));
                continue;
            }

            return {
                ok: true, text, finishKind: collector.finish.kind,
                usage: collector.usage, attempts, route,
            };
        }

        return { ok: false, attempts, route, error: lastError ?? { code: 'ENGINE_FAILURE', message: '未预期的失败', advice: '' } };
    }

    return {
        channels,
        budgetFor,
        routeFor,
        run,
        /** 父 agent 锚定（批量起草并发前只调一次，结果经 run({ parent }) 传下去）。 */
        anchor: anchorParent,
        /** 是否具备模型能力（面板据此决定按钮可用性）：直连 llm 或 subagents 任一可用即可；
         *  两者都缺席时 BYO HTTP 传输（engine.http / MCP 环境变量）也算可用。 */
        isAvailable: () => llmService() !== null || subagentService() !== null || httpReady,
        unavailableReason,
    };
}

/**
 * 服务面自诊断（issue #10：DSH 44.x Desktop 上 llm/subagents 双双探测落空——
 * 本机没有该发行面可复现，把探测细节原样吐给用户，贴回 issue 即可定位漂移点）。
 * 只收集「存在性 + 方法名集合」，绝不输出服务属性值（无凭据/配置泄漏面）；
 * 方法名沿原型链收 3 层、去重排序、封顶 40 个——足够识别「服务在但特征方法改名」。
 */
export function probeServices(ctx, names = ['llm', 'subagents', 'agents', 'agentDefaultModel', 'sessions', 'systemPrompt', 'tools', 'fs']) {
    const describe = (v) => {
        if (v === null) return 'null';
        const t = typeof v;
        if (t !== 'object' && t !== 'function') return t;
        const methods = new Set();
        let o = v;
        for (let depth = 0; depth < 3 && o; depth += 1) {
            for (const k of Object.getOwnPropertyNames(o)) {
                try { if (typeof v[k] === 'function') methods.add(k); } catch { /* 访问器抛错即跳过 */ }
            }
            o = Object.getPrototypeOf(o);
        }
        return { type: t, methods: [...methods].sort().slice(0, 40) };
    };
    const services = {};
    for (const name of names) {
        const entry = {};
        try {
            const d = ctx?.[name];
            if (d !== undefined) { entry.direct = true; entry.value = describe(d); }
        } catch (e) { entry.directError = String(e?.message ?? e).slice(0, 160); }
        if (!entry.value && typeof ctx?.get === 'function') {
            try {
                const g = ctx.get(name);
                if (g !== undefined) { entry.viaGet = true; entry.value = describe(g); }
            } catch (e) { entry.getError = String(e?.message ?? e).slice(0, 160); }
        }
        services[name] = entry;
    }
    let ctxKeys = null;
    try { ctxKeys = Object.keys(ctx ?? {}).sort(); } catch { ctxKeys = null; }
    return { services, ctxKeys };
}
