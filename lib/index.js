// lib/index.js — dsh-novel-forge Node 半入口（cordis 插件）。
//
// 装载即做三件事：
//   ① 注册 25 个 novel_* 工具（一致性/门禁/审计的硬约束全在工具层）；
//   ② 注入一段系统提示：写作纪律 + 工具链路（提示词只是补充，不是防线）；
//   ③ 幂等部署 agent 预设到 ~/.dsh/.agent-presets/novel-forge/（可关）。
//
// 宿主契约（与 dsh-files 0.5.x 同款）：export name 与 cordis.patch.yml 行 id 一致；
// Config 走 schemastery；apply 里 fail-fast 校验配置。

// 依赖口径（外部缺陷报告修复，勿回退）：schemastery 是 peerDependency，独立
// MCP 通道（无宿主环境）里不存在——顶层静态 import 会炸死进程启动。而 Config
// 只被**宿主装配**评估（lib 内从不调用它，MCP 通道更不会），缺席时用一个
// 「只支持构建、不支持求值」的构造壳顶住模块顶层的 z.object(...) 构建即可；
// 支持的子集 = 本文件实际用到的 API（object/string/number/boolean/const/union/array/default）。
// ⚠️ 这个支持面没有任何测试可以直测（宿主内永远走真 schemastery，壳是死代码）——
// test/mcp.test.mjs 的「壳支持面 = z 调用全集」自检钉住它：给 Config 新增字段用了
// 新 API 时必须同步补壳，否则宿主外通道（MCP/npx 直跑）在模块求值期就崩
// （v1.6.0 加 allowedHosts 用 z.array 漏补壳，1.7.1 的 npx 直跑实崩 z.array is not a function）。
// 宿主内走真 schemastery，契约不变。
let z;
try {
    z = (await import('@deepseek-ai/schemastery')).default;
} catch {
    const node = () => {
        const n = {};
        n.default = () => n;
        return n;
    };
    z = {
        object: () => node(),
        string: () => node(),
        number: () => node(),
        boolean: () => node(),
        const: () => node(),
        union: () => node(),
        array: () => node(),
    };
}

import { defineProjectTool, defineOutlineTool, defineCharacterTool, defineWorldbookTool } from './tools/project-tools.js';
import { defineSceneTool } from './tools/scene-tools.js';
import { defineBriefingTool, defineWriteChapterTool } from './tools/writing-tools.js';
import { defineLedgerTool, defineNoaiScanTool, defineAuditTool, defineStyleTool, defineQualityTool } from './tools/quality-tools.js';
import { defineRelationTool } from './tools/relation-tool.js';
import { defineArcTool } from './tools/arc-tool.js';
import { defineProposeTool } from './tools/propose-tools.js';
import { defineImportTool, defineExportTool, defineGlossaryTool, defineCloneTool } from './tools/asset-tools.js';
import { defineDiagnoseTool, definePolishTool } from './tools/review-tools.js';
import { defineSearchTool } from './tools/search-tools.js';
import { defineLibraryTool } from './tools/library-tools.js';
import { defineExtractionTool } from './tools/extraction-tool.js';
import { defineCharsTool } from './tools/chars-tool.js';
import { deployPreset, probePresetShadow } from './preset-deploy.js';
import { renderDiscipline } from './discipline.js';
import { registerServerApi } from './server-api.js';
import { derivedWriteDenial } from './derive-guard.js';
// 宿主会话/工作区控制器的真名（探测契约与这里共用同一组常量，别再各写一份字面量）
import { SESSION_CONTROLLER_NAME, WORKSPACE_CONTROLLER_NAME } from './server-routes/session.js';
import { createEngine } from './engine.js';
import { embeddingsEndpoint, chatEndpoint } from './engine-http.js';
import { NovelSkillPlugin } from './skill-registration.js';

/** Cordis 插件名——必须与 cordis.patch.yml 的行 id 一致。 */
export const name = 'dsh-novel-forge';

/** 依赖的宿主服务：工具注册表、受沙箱的文件系统、系统提示、HTTP 服务。
 *  `subagents` 与 `agents` 都必须显式声明：cordis 只把**声明过的**服务物化到插件
 *  ctx 上——不声明的话引擎的 readService 探测永远落空（服务在进程里存在也拿不到，
 *  mnemon 的 inject 同时声明 agents+subagents 是对照组铁证）。
 * 0.13.2 复诊：补了 subagents 漏了 agents → get/resume/currentInitiator 三路
 *  全空，面板润色报 NO_PARENT_AGENT。故意**不声明 llm**：web profile 根 fiber 上没有
 *  它，声明了可能让插件 mount 被无限推迟。
 *  `sessions`：REST 面板扫书根要用——live session 的 header.cwd 是会话工作区的
 *  一手来源（Windows 的 D:\ 工作区靠它才能进扫描根；sessions.list() 在服务缺席
 *  时由调用方可选链降级，不会因声明而阻断 mount）。 */
// 宿主会话/工作区控制器的**真名**（typert.host.js 元数据实证 2026-10-08）**不进这里**：
// cordis 的数组 inject 没有可选语义——名字缺席，整个插件就永远 pending
// （宿主报 warning: 1 entry did not activate / pending (waiting for services: …)，
// 工具与面板整块消失）。真名改由 apply() 里的数组形式
// `ctx.inject(names, cb)` 取（独立 fiber：服务缺席只有那条回调永不触发，父插件照常 mount），
// 与 'skills' 同一课（详见 skill-registration.js 注释）。
// 'sessions' 留在这里：REST 扫书根要读它的 header.cwd，且它在这些 profile 里确实存在
// （缺席的只是两个控制器）。注意它**不能**当轮换能力——那是浏览器面假体（create 建内存
// session-N，宿主面板可见但磁盘无目录），能力一律走下面的 fiber。
export const inject = ['tools', 'fs', 'systemPrompt', 'subagents', 'agents', 'sessions'];

/** D1 引擎的单通道覆写：provider+model 一起给才生效，否则继承当前会话路由。 */
const EngineChannelConfig = z.object({
    provider: z.string(),
    model: z.string(),
    maxTokens: z.number(),
    timeoutMs: z.number(),
    retries: z.number(),
});

export const Config = z.object({
    /** 单章字数下限（机审拒绝线）。正常网文连载单章 2000 字起步，低于此直接退稿。 */
    minChapterChars: z.number().default(2000),
    /** 单章字数上限（起点标准 2000–4000；超过提示拆章——超长章订阅吃亏且稀释章末钩子）。 */
    maxChapterChars: z.number().default(4000),
    /** 写前简报上下文包预算（字符）。 */
    contextBudgetChars: z.number().default(6000),
    /** 扫描报告每维最多列出的问题条数。 */
    scanTopK: z.number().default(8),
    /** 跨章重复检测的滑动窗口（与前 N 章比对）。 */
    repetitionWindow: z.number().default(10),
    /**
     * 跨章 AI 味频次判据的回看窗口（章）。
     * noai 的八维全是「本章内」判据——「同一动作全书 ≤8 次」「重复桥段全书 ≤2 次」
     * 这类跨章病它一条都看不见。这里多回看 N 章来查这类病（默认 20 章）。
     * 机审的重复检测口径**不受影响**（仍看 repetitionWindow 章）——两条判据分开。
     */
    noaiCrossWindow: z.number().default(20),
    /**
     * 直角引号「『』」判定策略（0.19.2，引号规范）。
     * 横排小说合规引号是中文双引号 “…”；直角引号只用于竖排版，且是很多 AI 检测工具
     * 常用的「生成残留」判据（直角引号出现率），出现了会被判「疑似 AI 创作」。
     * · 'block'（默认）：正文出现直角引号 → 机审阻断（可自救：全局替换成 “” 即过）；
     * · 'warn'：只提示不阻断；
     * · 'off'：不判（存量书确要保留竖排引号时显式关）。
     * apply() 里 fail-fast 校验取值合法。
     */
    quoteStyle: z.union([z.const('block'), z.const('warn'), z.const('off')]).default('block'),
    /** 跳过预设部署。 */
    skipPresetDeploy: z.boolean().default(false),
    /** 工作区根目录（REST API 用；默认当前目录）。 */
    workspaceRoot: z.string().default(''),

    /**
     * 面板 REST 的额外 Host 白名单（issue #7）。
     *
     * 缺省空数组 = 只允许本机回环（localhost / 127.0.0.1 / [::1] / ::1），行为与
     * 历史版本逐字一致。把 DSH web 经自有域名 / 反向代理**合法暴露**的用户在这里
     * 加自己的主机名（裸主机名，不带端口与路径；Origin 校验共用同一集合）。
     * apply() 里 fail-fast 校验形状：通配符 / 路径 / 端口 / 空白一律拒绝——
     * 通配符等于把 DNS rebinding 防线整体拆掉，而 fence header 挡不住 rebinding。
     * fence 头校验不受本配置影响（它仍是普通跨域的第一道防线）。
     */
    allowedHosts: z.array(z.string()).default([]),

    /**
     * 页面加载时自动打开锻炉 tab（issue #8）。
     * 缺省 true = 行为不变；设 false 只关「自动打开」这一个动作——tab 注册
     * 仍无条件常驻（入口永远在右侧栏，guide 页胶囊也不动）。
     * 客户端经只读端点 /panel-config 取本值；服务不可达按 true 兜底。
     */
    autoOpenPanel: z.boolean().default(true),

    /**
     * 人工闸（闸门收紧 B/C）。**必须在 schema 里登记**：此前这两个键只在
     * apply() 里读 config、靠宿主透传 schema 外字段——宿主若剥离未登记字段，
     * 人工闸在真机上根本开不起来（配了等于没配，且无任何报错）。
     * · requireHumanApprove：true = 细纲批准只剩面板/REST 人工通道，
     *   模型工具面 approve 与导入补批被拒。
     * · requireHumanProject：true = 阶段重置/force 越级/承诺书覆盖/伏笔回收
     *   force/已批准战略蓝图覆盖等项目面松动入口只剩人工通道。
     * 默认 **true**（作者主权是产品主张，默认就该与文案对齐）；面板设置页
     * 「人工闸门」组有开关，用户可自行关掉换全自动。MCP 独立通道不读宿主
     * 默认（走环境变量），无人面板不会被锁死。
     */
    requireHumanApprove: z.boolean().default(true),
    requireHumanProject: z.boolean().default(true),

    /**
     * 战略蓝图门禁（长线战略层）：新书开写前须有完整且已批准的战略蓝图
     * （卷表覆盖全书/弧线终点/节奏参数，判定 lib/strategy.js）。
     * · 'block'（默认）：还没写过正文的新书无蓝图/不完整/未批准 → 拒写；
     *   存量书（已有正文）降级警告 + major 债，不卡死中途升级。
     * · 'warn'：只警告记债不拒写（快速开书）。
     * · 'off'：战略层整体关闭（简报也不出战略位置段）。
     * 直传部分配置的通道（测试/MCP）给 undefined 时按 'off' 处置，不误伤；
     * 面板设置页「人工闸门」组可改。
     */
    strategyGate: z.union([z.const('block'), z.const('warn'), z.const('off')]).default('block'),

    /**
     * D1 旁路直调引擎（面板的「一键润色 / 一键校对」用它，不占主对话）。
     *
     * 通道默认**继承用户当前路由**——保持零配置；想让润色走便宜模型的，在这里给
     * polish 通道显式指定 provider + model 即可。attachSession 默认 false：
     * 带上 sessionId 会让请求出现在会话日志里，那正是 D1 要消灭的污染。
     */
    engine: z.object({
        channels: z.object({
            polish: EngineChannelConfig,
            proofread: EngineChannelConfig,
            annotate: EngineChannelConfig,
            expand: EngineChannelConfig,
            draft: EngineChannelConfig,
            // ledger 与 consistency 是**短输出任务通道**（0.11.0 / 0.22.0 注册时漏进
            // 这张表，键透传能用但没有 schema 约束面）——补上保持与 CHANNEL_NAMES 同步；
            // 缺省时 schemastery 填 {}，routeFor/budgetFor 对未覆写通道走默认路由与预算。
            ledger: EngineChannelConfig,
            consistency: EngineChannelConfig,
        }),
        retries: z.number().default(2),
        attachSession: z.boolean().default(false),
        /**
         * 第三传输：BYO 直连 HTTP（OpenAI 兼容 /chat/completions）。
         * 仅当宿主 llm / subagents 都不可用（MCP 独立模式）时启用——宿主通道永远优先，
         * 零配置不变。baseUrl 含版本段（如 https://api.deepseek.com/v1）；apiKey 可选
         * （本地 ollama 不需要）。MCP 通道对应环境变量 NOVEL_FORGE_API_BASE/KEY/MODEL。
         */
        http: z.object({
            baseUrl: z.string().default(''),
            apiKey: z.string().default(''),
            model: z.string().default(''),
        }).default({}),
    }).default({}),
    // G1 检索语义层：写章落盘后对新块后台补语义标签（annotate 通道），
    // 让「标签增强检索」不再是纯手动动作。默认开；介意 token 成本的可关
    // （每章封顶 4 块、连续失败即停，成本有个明确的顶）。
    search: z.object({
        autoAnnotate: z.boolean().default(true),
        /**
         * 检索向量层（embedding，第三传输的兄弟端点 /v1/embeddings）：build 时对索引块
         * 做嵌入，Float32 存 index.db 的 vec 表（键 = 内容指纹，重建按 fp 回填零成本复用）。
         * 默认关——嵌入是检索基建不是工序，不占 engine 七通道；baseUrl 含版本段
         * （如 https://api.deepseek.com/v1），apiKey 可选，dims>0 时预先校验维度
         * （=0 以响应为准）。MCP 通道对应 NOVEL_FORGE_EMBED_BASE/KEY/MODEL。
         * 失败永不阻断：单块跳过、整体不可用回落词法档（notes 显形）。
         */
        embedding: z.object({
            enabled: z.boolean().default(false),
            baseUrl: z.string().default(''),
            apiKey: z.string().default(''),
            model: z.string().default(''),
            dims: z.number().default(0),
        }).default({}),
    }).default({}),
    /**
     * 账本自动抽取（lib/ledger-extract.js）——批量起草、面板保存、提案应用三条路径共用。
     *
     * 这三条路径都**不经过** write_chapter 的 facts_updates 通道：正文落盘了但状态变化没进
     * 事实账本（账本盲区）。强方案＝落盘后加一次独立 `ledger` 通道小调用，把「正文里确实写出
     * 的状态变化」抽成结构化账本行（带逐字正文证据），经现成校验链落账，让盲区变可见。
     *
     * · enabled：默认**开**（P3「三条写入路径同步账本」修复）。默认关等于「加速器一开，
     *   记忆链就断」——批量写 20 章就是 20 章的记忆空白，代价比每章多一次短调用大得多。
     *   关了回落记账债档（每章记 batch-no-ledger 债，可见可结清，零模型成本）。
     * · maxLines：每章抽取行数封顶（防模型一次性灌爆账本）。超限部分不收、回落债。
     * · 抽出的行一律 status=pending（待复核）——不进内容门禁硬判，novel_ledger 可见可改 confirmed。
     * · 抽取失败/证据不足 → 回落 batch-no-ledger 债并带原因（不静默、不伪造落账）。
     */
    ledgerExtract: z.object({
        enabled: z.boolean().default(true),
        maxLines: z.number().default(8),
    }).default({}),
    /**
     * 宿主缺陷补偿纪律（P4 收敛后的开关）。
     *
     * `lib/discipline.js` 里标了 `compensation` 的条目（present 交付退化、回合输出预算），
     * 本质是宿主/协议问题的转嫁，不是创作纪律——默认**不下发**，省下每回合的常驻 token。
     * 旧宿主仍会撞「收尾死锁 / 前置说明挤爆输出」这两个形状时打开，行为回到 1.15.x。
     */
    includeHostCompensation: z.boolean().default(false),
    /**
     * 人设一致性复核（engine 语义级，report-only——lib/consistency-review.js）。
     *
     * 写章判定段对「设定卡 vs 本章行为」调一次模型找矛盾（行为规则这类语义约束词表
     * 判不了），命中进 warning + character-inconsistency major 债，**永不阻断**。
     * 默认关：每章多一次调用的成本，由用户自己决定要不要花；开启后 engine 不可用
     * 或调用失败静默跳过（不降级成阻断）。
     */
    consistencyReview: z.object({
        enabled: z.boolean().default(false),
    }).default({}),
    /**
     * 批量起草的**有界修复回环**（lib/batch-draft.js 提交阶段）。
     *
     * 提交被门禁拒（机审/内容门禁/细纲禁项/字数）时，把拒绝原因喂回模型重写整章再交
     * 门禁，最多 rounds 轮；仍拒则该章落 needs-attention 终态（检查点记录 repairRounds，
     * 断点续跑时该章不再自动重试——修复预算是一次性的，不烧无限 token）。
     *
     * · enabled：默认**关**。关了走原行为（被拒章记 failed + 恢复候选，手动 resume/重写）；
     *   开了每章被拒时 +1 次 draft 通道调用（每轮修复一次）。
     * · rounds：修复轮数封顶（默认 2，上限 3——同章第 3 次驳回就触发熔断（连续驳回阈值 3），
     *   再多轮也只会撞上「熔断：」拒稿（不可修复类），纯烧调用）。
     * · 只对**正文级**拒稿生效：阶段门禁/细纲缺失/熔断/账本类是结构级，重写正文救不了
     *   （该改细纲或场景契约），第一轮就直落终态。
     */
    draftRepair: z.object({
        enabled: z.boolean().default(false),
        rounds: z.number().default(2),
    }).default({}),
    /**
     * 跨章叙事配额与节奏状态机（lib/pacing.js）。
     *
     * 这一段管的是**跨章**——本项目的门禁此前全是单章判定，「一章把长线的底牌
     * 全翻了」这种塌陷没有任何一道闸拦得住（靠的是 contextpack 里那段纯文本，
     * 而纯文本靠模型自觉）。
     *
     * · brake：反向刹车的档位。blocking（默认）= 解决类信号 + ≥N 组配额信号同时
     *   命中即拒稿（force 可放行）；warning = 只提示；off = 不判。
     * · 其余阈值见 lib/pacing.js 的 PACING_DEFAULTS（事件冷却、节奏档位配额）。
     */
    pacing: z.object({
        enabled: z.boolean().default(true),
        brake: z.union([z.const('blocking'), z.const('warning'), z.const('off')]).default('blocking'),
        brakeGroups: z.number().default(2),
        maxConsecutiveFast: z.number().default(1),
        maxFastPerVolume: z.number().default(3),
        volumeChapters: z.number().default(20),
        slowWindow: z.number().default(4),
        maxSlowPerWindow: z.number().default(2),
    }).default({}),
});

function assertPositiveInt(label, value) {
    if (!Number.isInteger(value) || value < 1) {
        throw new Error(`dsh-novel-forge: ${label} 必须是正整数（当前 ${value}）`);
    }
}

/**
 * 面板安全/体验配置校验（issue #7 / #8；纯函数，apply() 里 fail-fast 调用，
 * 导出供测试直测）。
 *
 * · allowedHosts：字符串数组，每项必须是裸主机名或方括号 IPv6——
 *   `*`、`/`、空白、空串、端口后缀（`host:8443` 永远匹配不上：入口比较前
 *   端口已被剥掉）都直接拒绝，宁可 fail-fast 也不让用户配出一个「看起来生效
 *   实际被白名单静默拒绝」的值。
 * · autoOpenPanel：布尔值；undefined（MCP/测试通道直传部分配置）按默认放行。
 */
export function validatePanelSecurityConfig(config = {}) {
    if (config.allowedHosts !== undefined && !Array.isArray(config.allowedHosts)) {
        throw new Error('dsh-novel-forge: allowedHosts 必须是字符串数组（裸主机名，如 ["dsh.example.cn"]）');
    }
    for (const raw of config.allowedHosts ?? []) {
        const host = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
        if (!/^(?:(?=[a-z0-9._-]*[a-z0-9])[a-z0-9._-]+|\[(?=[0-9a-f:.]*[0-9a-f])[0-9a-f:.]+\])$/.test(host)) {
            throw new Error(
                `dsh-novel-forge: allowedHosts 项必须是裸主机名（不带端口/路径/通配符/空白，IPv6 用方括号形式），收到 ${JSON.stringify(raw)}`,
            );
        }
    }
    if (config.autoOpenPanel !== undefined && typeof config.autoOpenPanel !== 'boolean') {
        throw new Error(`dsh-novel-forge: autoOpenPanel 必须是布尔值（当前 ${JSON.stringify(config.autoOpenPanel)}）`);
    }
    return config;
}

export function apply(ctx, config) {
    // 面板安全/体验配置（issue #7/#8）先于一切 fail-fast：形状错误的白名单会在
    // server-api 侧静默缩回回环集——在入口拦住它，而不是让它悄悄不生效。
    validatePanelSecurityConfig(config);
    assertPositiveInt('minChapterChars', config.minChapterChars);
    assertPositiveInt('maxChapterChars', config.maxChapterChars);
    if (config.maxChapterChars <= config.minChapterChars) {
        throw new Error('dsh-novel-forge: maxChapterChars 必须大于 minChapterChars');
    }
    assertPositiveInt('contextBudgetChars', config.contextBudgetChars);
    assertPositiveInt('scanTopK', config.scanTopK);
    assertPositiveInt('repetitionWindow', config.repetitionWindow);
    // noaiCrossWindow 缺省视为默认（宿主装配时 zod .default 已填；直传部分配置的场景
    // ——测试/MCP 通道/脚本——给 undefined 也按默认放行，与 quoteStyle 同一处置，
    // 不让它误 fail-fast。运行期另有兜底：不是正整数就按 20 章算）。
    if (config.noaiCrossWindow !== undefined) {
        assertPositiveInt('noaiCrossWindow', config.noaiCrossWindow);
    }
    // quoteStyle 缺省视为 'block'（宿主装配时 schemastery .default('block') 已填充；
    // 直传部分配置的场景（测试/MCP 通道）给 undefined 也按默认放行，不让它误 fail-fast）。
    if (config.quoteStyle !== undefined && !['block', 'warn', 'off'].includes(config.quoteStyle)) {
        throw new Error(`dsh-novel-forge: quoteStyle 必须是 block/warn/off（当前 ${config.quoteStyle}）`);
    }
    // 闸门收紧 B（细纲批准通道）：requireHumanApprove=true 时，模型工具面的
    // novel_outline approve 与 novel_import backfill approve 拒绝——细纲批准只能走面板/REST
    // 人通道（outlineVia='panel'）。宿主默认 true；直传配置给 undefined 按关处置（测试/MCP）。
    if (config.requireHumanApprove !== undefined && typeof config.requireHumanApprove !== 'boolean') {
        throw new Error(`dsh-novel-forge: requireHumanApprove 必须是布尔值（当前 ${JSON.stringify(config.requireHumanApprove)}）`);
    }
    // 闸门收紧 C（项目面松动闸门一族）：requireHumanProject=true 时，模型工具面的
    // 「绕过/覆盖/豁免」半——novel_project set_stage（重置）、phase 带 force（绕过入场条件）、
    // promise_template 带 force（覆盖承诺书）、novel_ledger foreshadow_payoff 带 force（豁免证据校验）
    // 拒绝——只能走面板/REST 人通道。宿主默认 true；直传配置给 undefined 按关处置（测试/MCP）。
    if (config.requireHumanProject !== undefined && typeof config.requireHumanProject !== 'boolean') {
        throw new Error(`dsh-novel-forge: requireHumanProject 必须是布尔值（当前 ${JSON.stringify(config.requireHumanProject)}）`);
    }
    if (config.strategyGate !== undefined && !['block', 'warn', 'off'].includes(config.strategyGate)) {
        throw new Error(`dsh-novel-forge: strategyGate 必须是 block/warn/off（当前 ${config.strategyGate}）`);
    }
    // pacing 段：缺省视为默认（宿主装配时 zod .default 已填；直传部分配置的场景
    // ——测试/MCP 通道/脚本——给 undefined 也按默认放行，不让它误 fail-fast）。
    const pacing = config.pacing ?? {};
    if (pacing.enabled !== undefined) {
        if (typeof pacing.enabled !== 'boolean') throw new Error('dsh-novel-forge: pacing.enabled 必须是布尔值');
    }
    if (pacing.brake !== undefined && !['blocking', 'warning', 'off'].includes(pacing.brake)) {
        throw new Error(`dsh-novel-forge: pacing.brake 必须是 blocking/warning/off（当前 ${pacing.brake}）`);
    }
    if (pacing.brakeGroups !== undefined) assertPositiveInt('pacing.brakeGroups', pacing.brakeGroups);
    if (pacing.maxConsecutiveFast !== undefined) assertPositiveInt('pacing.maxConsecutiveFast', pacing.maxConsecutiveFast);
    if (pacing.maxFastPerVolume !== undefined) assertPositiveInt('pacing.maxFastPerVolume', pacing.maxFastPerVolume);
    if (pacing.volumeChapters !== undefined) assertPositiveInt('pacing.volumeChapters', pacing.volumeChapters);
    if (pacing.slowWindow !== undefined) assertPositiveInt('pacing.slowWindow', pacing.slowWindow);
    if (pacing.maxSlowPerWindow !== undefined) assertPositiveInt('pacing.maxSlowPerWindow', pacing.maxSlowPerWindow);
    // ledgerExtract 段：缺省视为默认（宿主装配时 zod .default 已填；直传部分配置的场景
    // ——测试/MCP 通道/脚本——给 undefined 也按默认放行，与 pacing 段同一处置）。
    const ledgerExtract = config.ledgerExtract ?? {};
    if (ledgerExtract.enabled !== undefined && typeof ledgerExtract.enabled !== 'boolean') {
        throw new Error('dsh-novel-forge: ledgerExtract.enabled 必须是布尔值');
    }
    if (ledgerExtract.maxLines !== undefined) assertPositiveInt('ledgerExtract.maxLines', ledgerExtract.maxLines);
    // consistencyReview 段：缺省视为默认（同 ledgerExtract 处置——直传部分配置的场景给
    // undefined 也按默认放行）。enabled 必须是布尔：它是「每章要不要多一次模型调用」的
    // 成本开关，写成字符串 "false" 会 truthy 地静默开启——成本类开关不容忍这种歧义。
    const consistencyReview = config.consistencyReview ?? {};
    if (consistencyReview.enabled !== undefined && typeof consistencyReview.enabled !== 'boolean') {
        throw new Error('dsh-novel-forge: consistencyReview.enabled 必须是布尔值');
    }
    // engine.http 段（BYO 直连 HTTP，第三传输）：baseUrl **协议**在装配期校验——与
    // search.embedding 同一条 fail-fast 纪律（半配/坏协议把「引擎为什么不可用」变成一轮
    // 排障）。baseUrl+model 成对性由 createEngine 在这里同样装配期校验；协议此前要等
    // 第一次旁路工序调用才炸（runHttpChat 里 chatEndpoint 抛），坏地址 boot 期就该拒。
    const engineHttpCfg = config.engine?.http ?? {};
    if (engineHttpCfg.baseUrl !== undefined && String(engineHttpCfg.baseUrl).trim() !== '') {
        try {
            chatEndpoint(String(engineHttpCfg.baseUrl));
        } catch (error) {
            throw new Error(`dsh-novel-forge: ${String(error.message ?? error)}`);
        }
    }
    // search.embedding 段（检索向量层）：enabled 开了就得给全 baseUrl + model（同 engine.http
    // 的 fail-fast 纪律——半配的旋钮把「为什么没生效」变成一轮排障）；baseUrl 协议在装配期
    // 校验，别等第一次 build 才炸；dims 必须是非负整数（0 = 以嵌入响应为准）。
    const embedding = config.search?.embedding ?? {};
    if (embedding.enabled !== undefined && typeof embedding.enabled !== 'boolean') {
        throw new Error('dsh-novel-forge: search.embedding.enabled 必须是布尔值');
    }
    if (embedding.enabled === true) {
        const baseUrl = String(embedding.baseUrl ?? '').trim();
        const model = String(embedding.model ?? '').trim();
        if (baseUrl === '' || model === '') {
            throw new Error('dsh-novel-forge: search.embedding.enabled=true 需要 baseUrl 与 model 配套（apiKey 可选）');
        }
    }
    if (embedding.baseUrl !== undefined && String(embedding.baseUrl).trim() !== '') {
        try {
            embeddingsEndpoint(embedding.baseUrl);
        } catch (error) {
            throw new Error(`dsh-novel-forge: search.embedding.${String(error.message ?? error)}`);
        }
    }
    if (embedding.dims !== undefined && !(Number.isInteger(embedding.dims) && embedding.dims >= 0)) {
        throw new Error(`dsh-novel-forge: search.embedding.dims 必须是非负整数（0 = 以嵌入响应为准；当前 ${JSON.stringify(embedding.dims)}）`);
    }
    // dims=0 的静默错检索护栏：0 表示「以响应为准」，但旧缓存里存的向量是**上一次
    // 嵌入模型**的维度（换模型后维度恰好相同的情况最危险——新旧向量混在一张表里
    // 算余弦，没有任何提示）。装配期把这条边界写进 logger，让作者在开库时就知道
    // 当前维度校验是关着的，别等到检索结果诡异才想起来。
    if (embedding.enabled === true && (embedding.dims === 0 || embedding.dims === undefined)) {
        ctx.logger?.warn?.(
            '[dsh-novel-forge] search.embedding.dims=0：不预先校验维度。'
            + '若更换过嵌入模型且新旧维度恰好相同，旧缓存向量会与新查询向量混算余弦'
            + '（静默错检索）。建议填正数 dims 锁住坐标系；或删掉 书/.novel/index.db 重跑 build。',
        );
    }
    // draftRepair 段（有界修复回环）：缺省视为默认；rounds 有上限 3（同章第 3 次驳回即熔断，
    // 再多轮只会撞「熔断：」不可修复拒稿，纯烧调用）。
    const draftRepair = config.draftRepair ?? {};
    if (draftRepair.enabled !== undefined && typeof draftRepair.enabled !== 'boolean') {
        throw new Error('dsh-novel-forge: draftRepair.enabled 必须是布尔值');
    }
    if (draftRepair.rounds !== undefined) {
        if (!Number.isInteger(draftRepair.rounds) || draftRepair.rounds < 1 || draftRepair.rounds > 3) {
            throw new Error('dsh-novel-forge: draftRepair.rounds 必须是 1–3 的整数（第 3 次驳回即触发熔断，上限 3）');
        }
    }

    // Star 轻提示**不在 boot 时打**（0.21.x）：每次启动都往 stderr 刷一行，是纯噪声
    // （插件这轮压根没被用到也照刷）。改为**第一次真正写章时**打一次
    // （lib/tools/common.js 的 starHintOnce）——那时它才打扰得到真在用的人。

    ctx.systemPrompt.section({
        name: 'tool:novel-forge',
        order: 110,
        // 纪律正文的**单一来源**是 lib/discipline.js（SKILL.md / persona 只留指针，不再抄第二份）。
        // 补偿类条目（present 交付退化、回合输出预算）默认不下发：它们是宿主/协议缺陷的转嫁，
        // 不是创作纪律；旧宿主仍会撞形状时用 includeHostCompensation 一键开回来。
        text: renderDiscipline({ includeCompensation: config.includeHostCompensation === true }),
    });

    // 旁路引擎（D1）：面板的润色/校对、检索打标、批量起草都走它，独立于会话主链路。
    // 宿主缺 llm 服务时不抛错，只标记不可用 —— 其它工具照常工作（G1 检索照样能建索引与查询）。
    // ⚠️ 不要在装配期调 engine.isAvailable() 下结论：boot 时宿主服务大多还没注册，
    // cordis 对未注册服务的属性访问会**直接抛错**（旧版这里炸过整个 boot）。
    // 可用性在每次请求时判定（isAvailable / run 内部自检），面板拿到的错误是人话。
    const engine = createEngine({ ctx, config, logger: ctx.logger });
    ctx.logger?.info?.('[dsh-novel-forge] 旁路引擎已挂载（可用性在首次调用时探测，装配期不判定）');

    ctx.tools.register(defineProjectTool(ctx, config, { engine }));
    ctx.tools.register(defineOutlineTool(ctx, config));
    ctx.tools.register(defineCharacterTool(ctx, config));
    ctx.tools.register(defineWorldbookTool(ctx, config));
    ctx.tools.register(defineSceneTool(ctx, config));
    ctx.tools.register(defineBriefingTool(ctx, config));
    ctx.tools.register(defineWriteChapterTool(ctx, config, { engine }));
    ctx.tools.register(defineLedgerTool(ctx, config));
    ctx.tools.register(defineRelationTool(ctx, config));
    ctx.tools.register(defineArcTool(ctx, config));
    ctx.tools.register(defineQualityTool(ctx, config));
    ctx.tools.register(defineNoaiScanTool(ctx, config));
    ctx.tools.register(defineAuditTool(ctx, config));
    ctx.tools.register(defineStyleTool(ctx, config));
    ctx.tools.register(defineProposeTool(ctx, config));
    ctx.tools.register(defineImportTool(ctx, config));
    ctx.tools.register(defineExportTool(ctx, config));
    ctx.tools.register(defineGlossaryTool(ctx, config));
    ctx.tools.register(defineCloneTool(ctx, config));
    ctx.tools.register(defineDiagnoseTool(ctx, config));
    ctx.tools.register(definePolishTool(ctx, config));
    ctx.tools.register(defineSearchTool(ctx, config, { engine }));
    ctx.tools.register(defineLibraryTool(ctx, config, { engine }));
    ctx.tools.register(defineExtractionTool(ctx, config, { engine }));
    // 字数预检（0.21.x）：模型提交前问机器字数，别自己数字数、更别拿 shell 数（真机最大隐性成本）
    ctx.tools.register(defineCharsTool(ctx, config));

    // ── 派生面直写守卫（宿主 tools 服务 guard 通道）────────────────────────
    // 宿主写工具（bash/write/edit）直写书数据文件会绕过工具链的版本守卫、台账一致性与
    // 审计。guard 是**单调拒认**层（只有拒、没有放行结果），disposer 经 ctx.effect 登记为
    // 清理函数——插件卸载时自动注销，不留悬挂守卫。宿主无 guard 通道（MCP/测试/旧宿主）
    // 时跳过注册，降级为 novel_project check drift 的事后显形，不牵连 mount。
    if (typeof ctx.tools?.guard === 'function' && typeof ctx.effect === 'function') {
        ctx.effect(() => ctx.tools.guard(derivedWriteDenial), 'dsh-novel-forge: 派生面直写守卫');
    }

    // ── 会话/工作区控制器：各建一条独立 fiber，缺席不牵连主插件 mount ──────
    // 两条分开声明（不是一条数组要两个名字）：宿主哪天只提供其中之一，能力就点亮一半
    // ——轮换面本来就是「开新会话」与「归档旧会话」各自尽力、独立报错。
    // holder 由 fiber 回调写、REST 逐请求重读：服务晚加载也拾得到，与旧的直读探测同性质。
    const sessionServices = {
        [SESSION_CONTROLLER_NAME]: null,
        [WORKSPACE_CONTROLLER_NAME]: null,
        probeError: null,
    };
    const claimController = (name) => {
        if (typeof ctx.inject !== 'function') {
            sessionServices.probeError = '本宿主 ctx.inject 不可用';
            return;
        }
        try {
            ctx.inject([name], (sctx) => { sessionServices[name] = sctx?.[name] ?? null; });
        } catch (error) {
            // 声明失败不是致命错：轮换退回 501 + 复制交接摘要，工具与面板照常。
            sessionServices.probeError = String(error?.message ?? error);
            ctx.logger?.warn?.(`[dsh-novel-forge] 会话控制器 fiber 声明失败（轮换退回 501）：${sessionServices.probeError}`);
        }
    };
    claimController(SESSION_CONTROLLER_NAME);
    claimController(WORKSPACE_CONTROLLER_NAME);

    // 注册 REST API 路由（抽屉 UI 的数据面）
    registerServerApi(ctx, config, { engine, sessionServices });

    // novel skill 注册进宿主技能目录：嵌套子插件独立声明 ['skills']，
    // 宿主没有该服务时只有子 fiber 静默 pending，绝不牵连主插件（详见 skill-registration.js）。
    if (typeof ctx.plugin === 'function') ctx.plugin(NovelSkillPlugin);


    if (config.skipPresetDeploy !== true) {
        const result = deployPreset({
            logger: (msg) => ctx.logger?.info?.(`[dsh-novel-forge] ${msg}`),
        });
        ctx.logger?.info?.(`[dsh-novel-forge] 预设部署：${result.deployed ? '完成' : '跳过'}（${result.reason}）→ ${result.target}`);

        // 预设遮蔽探测（0.24.x）：部署后核对「宿主实际会装载的纪律来源」——
        // ① 部署物 digest vs .deploy.json 清单（被手工改过/来源不明）；
        // ② 用户 profile composition 里是否声明了同名 preset 行（按 scope 压过
        //    插件 roster，模型与用户都看不见）。发现只报不动，修复留给用户。
        // node:fs 收口在 preset-deploy.js（node:fs 白名单例外），这里不碰盘、只读 ~/.dsh。
        try {
            const shadow = probePresetShadow();
            if (shadow.ok) {
                ctx.logger?.info?.(`[dsh-novel-forge] ${shadow.message}`);
            } else {
                for (const f of shadow.findings) {
                    ctx.logger?.warn?.(`[dsh-novel-forge] 预设探测：${f.detail}（${f.path}）——修复：改 profile 的 preset 行 / 删手工目录 / DSH_NOVEL_FORGE_REDEPLOY=1 重新部署`);
                }
            }
        } catch (error) {
            // 探测是旁证，异常不阻断插件装载（与部署失败同一处置）
            ctx.logger?.warn?.(`[dsh-novel-forge] 预设探测失败（不阻断）：${String(error?.message ?? error)}`);
        }
    }
}
