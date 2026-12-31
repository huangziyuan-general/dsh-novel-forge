// lib/knobs.js — 可控旋钮家底表（单一事实源，纯函数，零 IO、零模型调用）。
//
// 存在理由（2026-12 用户点破）：这批可控项「没人知道存在、知道也不知道怎么改、知道也不知道
// 何时该改」——22 本书实测 preferences 0 本用过、requireHuman* 0 开、宿主 config 连开发者
// 都没碰过，旋钮全成了摆设。病根不是「没有面板」，是**痛信号与旋钮之间没有线**：字数不够时
// 不知道区间可调、无效重写时不知道改输入。本模块把「旋钮 + 何时该动 + 在哪改」收成一份，
// 喂三处消费面（痛信号文案 / status 回执 / 设置页），不抄第二份（同 ⑭ writing-rules 的
// 「判定单一实现、消费面只读」纪律）。
//
// 分层（AGENTS 不变量 2 的纯函数纪律）：
//   · 本文件**只定义旋钮目录 + 读当前值**，不写任何 io、不取钟；
//   · book 级旋钮的值从 `novel` 对象读（调用方已 requireBook），host 级从 `config` 读；
//   · 消费面（audit 文案 / status 回执 / 面板）各自 import，不各自维护一份 key 清单。

import { charLimitsOf, charConfigSourceLabel, effectiveCharConfig, platformOf, PLATFORM_IDS } from './store.js';

/**
 * 旋钮目录：scope 决定值从哪读、在哪改。**这是「有哪些旋钮」的单一事实源**——
 * 三处消费面都遍历它，新增旋钮只在这里加一行，痛信号/回执/面板自动跟上。
 *
 *   key        旋钮（host 级走 config，book 级走 novel）
 *   scope      'host'（cordis.patch.yml，浏览器半够不着，只经 REST 端点喂面板）| 'book'（novel.json，面板可直接读写）
 *   label      人话名
 *   atDefault  判断当前值是否为缺省（host 级；book 级用 hasValue）
 *   hint       一句话「什么时候该动它」
 *   where      一句话「在哪改」
 *   type       host 级控件的渲染/校验类型（bool | int | enum）；面板据此出控件，
 *              服务端据此校验写回值——两处共用一份，不各写一遍类型表。
 *   options    type=enum 时的合法取值；min/max 为 type=int 的边界（缺省 1）。
 */
export const KNOB_CATALOG = [
    // ── 书级（面板能直接读写，value 从 novel 读）─────────────────────────
    {
        key: 'charLimits', scope: 'book', label: '每章字数区间',
        hint: '字数反复不够/太长时先看它——区间设窄了模型只能在那窄里打转；设宽了又贴顶线伤完读率',
        where: '面板「本章字数」输入框，或 novel_project action=chars',
    },
    {
        key: 'platform', scope: 'book', label: '投放平台',
        hint: '换了投放平台（起点/番茄/晋江…）就改它——字数口径与审稿表跟着平台走',
        where: 'novel_project action=platform',
    },
    {
        key: 'preferences', scope: 'book', label: '本书作者偏好',
        hint: '有跨章稳定的写法倾向（文风/节奏/禁忌）时登记——每次写前简报都会带出来；只记「明确确认」的偏好，不能借它削弱硬约束',
        where: 'novel_project action=preference',
    },
    // ── 宿主级（cordis.patch.yml，浏览器半够不着）──────────────────────
    // 文案纪律（2026-12 用户点破「描述不清晰」）：label 不出现闸门 B/C 这类
    // 内部编号，hint 一句话说清「什么症状才动它」，where 指到具体键名——
    // 只写「cordis.patch.yml」等于没说（11 项全一样，还是不知道改哪行）。
    {
        key: 'requireHumanApprove', scope: 'host', group: 'gates', label: '细纲必须人工批准',
        type: 'bool', hint: '默认开：细纲只能由你在面板批准。想全自动无人值守时关掉（模型可自批）。',
        where: 'cordis.patch.yml · requireHumanApprove',
    },
    {
        key: 'requireHumanProject', scope: 'host', group: 'gates', label: '阶段改动必须人工',
        type: 'bool', hint: '默认开：阶段重置、覆盖承诺书/已批准蓝图只能由你操作。想全自动时关掉。',
        where: 'cordis.patch.yml · requireHumanProject',
    },
    {
        key: 'strategyGate', scope: 'host', group: 'gates', label: '战略蓝图门禁',
        type: 'enum', options: ['block', 'warn', 'off'],
        hint: 'block=新书无完整已批准蓝图不许开写（存量书只记债）；warn=只警告；off=关闭战略层。',
        where: 'cordis.patch.yml · strategyGate',
    },
    {
        key: 'contextBudgetChars', scope: 'host', group: 'detection', label: '简报上下文预算',
        type: 'int', min: 1000, max: 100000, hint: '人物卡、世界书被裁掉才调大；更费 token。',
        where: 'cordis.patch.yml · contextBudgetChars',
    },
    {
        key: 'repetitionWindow', scope: 'host', group: 'detection', label: '跨章重复回看范围',
        type: 'int', min: 1, max: 200, hint: '长篇复读没抓到才调大；过大误伤正常回指。',
        where: 'cordis.patch.yml · repetitionWindow',
    },
    {
        key: 'noaiCrossWindow', scope: 'host', group: 'detection', label: '跨章 AI 味回看范围',
        type: 'int', min: 1, max: 500, hint: '同一动作全书重复没抓到才调大。',
        where: 'cordis.patch.yml · noaiCrossWindow',
    },
    {
        key: 'quoteStyle', scope: 'host', group: 'detection', label: '直角引号判定',
        type: 'enum', options: ['block', 'warn', 'off'], hint: '存量书要用「」竖排引号才改 warn 或 off。',
        where: 'cordis.patch.yml · quoteStyle',
    },
    {
        key: 'pacing.brake', scope: 'host', group: 'detection', label: '节奏刹车档位',
        type: 'enum', options: ['blocking', 'warning', 'off'], hint: '翻底牌被挡太紧就降 warning；太松就 blocking。',
        where: 'cordis.patch.yml · pacing.brake',
    },
    {
        key: 'consistencyReview.enabled', scope: 'host', group: 'engines', label: '人设一致性复核',
        type: 'bool', hint: '每章多一次模型调用核设定；默认关，零额外成本。',
        where: 'cordis.patch.yml · consistencyReview.enabled',
    },
    {
        key: 'draftRepair.enabled', scope: 'host', group: 'engines', label: '批量起草自动修复',
        type: 'bool', hint: '被门禁拒的章自动重写再交；默认关，留候选手动续。',
        where: 'cordis.patch.yml · draftRepair.enabled',
    },
    {
        key: 'ledgerExtract.enabled', scope: 'host', group: 'engines', label: '落盘后自动抽账本',
        type: 'bool', hint: '批量/面板/提案三条路径的账本盲区靠它补；默认开，想省 token 可关（关了会记 batch-no-ledger 债）。',
        where: 'cordis.patch.yml · ledgerExtract.enabled',
    },
    {
        key: 'search.autoAnnotate', scope: 'host', group: 'engines', label: '写章后自动补检索标签',
        type: 'bool', hint: '想省 token 可关，检索会少一层语义增强。',
        where: 'cordis.patch.yml · search.autoAnnotate',
    },
];

/** host 级旋钮的缺省值（与 lib/index.js 的 zod .default 对齐——改默认值两处都要动；
 *  test/knobs.test.mjs 有逐项对钉，漂移即红。requireHuman* 已登记进 Config
 *  schema（此前靠宿主透传 schema 外字段，剥离时人工闸静默失效）。 */
export const HOST_DEFAULTS = {
    requireHumanApprove: true,
    requireHumanProject: true,
    strategyGate: 'block',
    contextBudgetChars: 6000,
    repetitionWindow: 10,
    noaiCrossWindow: 20,
    quoteStyle: 'block',
    'pacing.brake': 'blocking',
    'consistencyReview.enabled': false,
    'draftRepair.enabled': false,
    'ledgerExtract.enabled': true,
    'search.autoAnnotate': true,
};

/** 按点号路径从 config 取值（pacing.brake / consistencyReview.enabled 等嵌套键）。
 *  导出：host-config.js 的「活值兜底探测」共用这一份，不抄第二份 reduce。 */
export function dotGet(obj, path) {
    return path.split('.').reduce((o, k) => (o === null || o === undefined ? undefined : o[k]), obj ?? {});
}

/**
 * 旋钮当前读数（纯函数）：把目录里每个旋钮的「当前值 / 是否缺省 / 有没有值」算出来，
 * 供 status 回执、设置页、痛信号文案共享。
 *
 * @param config 宿主配置（apply 后的完整对象；MCP/测试通道可能缺字段，按缺省读）
 * @param novel  本书 novel.json（charLimits / platform 挂在 novel 上，从这里读）
 * @param extra  调用方补的 io 侧读数（纯函数不碰 io）：`preferenceCount`＝本书偏好条数
 *               （preferences 是独立台账文件 `.novel/preferences.json`，不在 novel 上；
 *                status/REST 侧 readJson 后传入。缺省 0＝未读，别把「没读」当「没设」）
 * @returns {Array<{key,scope,label,current,atDefault,hasValue,hint,where}>}
 */
export function readKnobs(config = {}, novel = null, extra = {}) {
    return KNOB_CATALOG.map((k) => {
        const base = {
            key: k.key, scope: k.scope, ...(k.group ? { group: k.group } : {}),
            label: k.label, hint: k.hint, where: k.where,
            ...(k.type ? { type: k.type } : {}),
            ...(k.options ? { options: k.options } : {}),
            ...(k.min !== undefined ? { min: k.min } : {}),
            ...(k.max !== undefined ? { max: k.max } : {}),
        };
        if (k.scope === 'host') {
            const current = dotGet(config, k.key);
            // 未设时 current 键**省略**（不写 undefined）：宿主工具回执走 lossless
            // JSON 校验——undefined 值序列化后键消失，往返不一致，整条旋钮被判
            // 「must be a lossless JSON object」。（读取侧 key 缺失 === undefined，语义不变）
            return {
                ...base,
                ...(current === undefined ? {} : { current }),
                atDefault: current === undefined || current === HOST_DEFAULTS[k.key],
                hasValue: current !== undefined,
            };
        }
        // book 级：值从 novel 读
        if (k.key === 'charLimits') {
            const { config: eff, source } = effectiveCharConfig(config, novel);
            const custom = charLimitsOf(novel);
            return {
                ...base,
                current: custom ? `${custom.min}-${custom.max}` : '',
                atDefault: source === 'config',
                hasValue: custom !== null,
                source: charConfigSourceLabel(source, novel),
                effective: `${eff.minChapterChars}–${eff.maxChapterChars}`,
            };
        }
        if (k.key === 'platform') {
            const p = platformOf(novel);
            return { ...base, current: p || '', atDefault: p === '', hasValue: p !== '' };
        }
        if (k.key === 'preferences') {
            // 条数由调用方从台账文件传入（纯函数不读 io）；extra.preferenceCount === undefined
            // 表示「调用方没读」，此时如实标 unknown，不当成 0（避免面板误报「未设」）。
            // 未读时 atDefault/hasValue 省略（不写 null）——null 进 host 校验器要 oneOf 兜，
            // 直接省略更干净；known:false 就是「未读」的信号，消费面只看 known。
            const count = extra.preferenceCount;
            if (count === undefined) {
                return { ...base, current: '（未读）', known: false };
            }
            return { ...base, current: `${count} 条`, atDefault: count === 0, hasValue: count > 0, known: true };
        }
        return { ...base, current: '', atDefault: true, hasValue: false };
    });
}

/** 平台可选清单（设置页「投放平台」那格要显示可选项）。 */
export function platformOptions() {
    return PLATFORM_IDS;
}

/**
 * 「痛信号 → 旋钮」焊线文案（单一事实源）：字数类痛（下限没过 / 超上限 / 贴线没达标）
 * 出现时，跟着指到能解决它的那个旋钮（charLimits，本书可改）。消费面（audit 驳回文案、
 * 面板字数卡）都引这个常量，不各抄一遍。
 */
export const CHAR_PIN = '本书每章字数区间可在「面板 · 本章字数」或 novel_project action=chars 调整（自定义优先于平台口径）';
