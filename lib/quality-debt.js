// lib/quality-debt.js — 质量债分级：局部问题不阻塞全书（纯函数，零 IO、零模型调用）。
//
// 补的是本项目门禁体系的一个**视角缺口**：门禁只有 blocking/warnings 两档 +
// 章级熔断。熔断是章级的（同章驳回 3 次锁死）——没问题。但缺**书级视角**：
// 第 30 章有个非致命瑕疵，不该让作者觉得整本书写不下去了；`noai` 扣分、
// 平台审稿的警告项，本质上就该是「记着的债」，而不是「必须当场清零的失败」。
//
// 三级（defer_and_continue / stop_for_replan / hard_gate），**口径按
// 本项目改写**：C 的三级决定「这章能不能落盘」，本项目的落盘口径是既有门禁
// （blocking 拒稿 / warnings 放行），一个字都不许动。本模块只做一件事：
//
//   **把「提示」升级成「带账本的状态」**——每个警告项落成一条**质量债**（有级别、
//   有来源代码、有章号），全书的质量债汇总成一张书级视图。
//
// 级别语义（与 C 同名同义）：
//   minor  质量债       defer_and_continue —— 局部瑕疵，正文保留，继续写下一章
//   major  需重规划     stop_for_replan    —— 影响后续章节的结构，建议停下调整
//   hard   硬门禁放行   hard_gate          —— 本该拒稿、被 force 放行，必须回头核对
//
// 为什么要把 hard 单列一档：force 放行是**人为越过硬约束**，不是瑕疵。它和
// minor 完全不是一回事——minor 可以攒，hard 攒不得。
//
// 纯函数（AGENTS.md 不变量 2）：不碰 io、不取钟、不写文件（时间戳由调用方给）。

/**
 * 三级质量债。
 *
 * `action` 是 C 那套三级动作名，保留是为了口径可对照；本项目**不据此改落盘口径**
 * （那是既有门禁的事），它只决定这条债在书级视图里怎么被对待。
 */
export const DEBT_LEVELS = {
    minor: {
        id: 'minor',
        name: '质量债',
        action: 'defer_and_continue',
        desc: '局部瑕疵——正文保留，记着账，可以继续写下一章。',
    },
    major: {
        id: 'major',
        name: '需重规划',
        action: 'stop_for_replan',
        desc: '影响后续章节的结构（节奏冲突、简报过期）——建议停下调整后再往下写。',
    },
    hard: {
        id: 'hard',
        name: '硬门禁放行',
        action: 'hard_gate',
        desc: '本该拒稿、被 force 放行——这不是瑕疵，是人为越过了硬约束，必须回头核对。',
    },
};

/**
 * 债目代码 → 级别（**单一真相表**）。
 *
 * 为什么集中在一张表：级别散在各调用点写，早晚会出现同一个 code 在两处被标成
 * 不同级别——那书级视图就成了薛定谔的债。本项目在 noai 八维与机审重复检测上
 * 都吃过「同一算式抄两份」的亏，这张表是同一个教训的补丁。
 */
export const DEBT_CODES = {
    // ── minor：局部瑕疵，可欠着 ──────────────────────────────────────────
    'quote-normalized': 'minor',      // 直角引号已自动转（已修，只是提醒）
    'cast-not-in-contract': 'minor',  // 出场人物没写进场景契约（配置项）
    'scene-not-covered': 'minor',      // 细纲必写场景没覆盖到
    'outline-overlap': 'minor',        // 正文与同章细纲长段逐字重合（仅供人工复核）
    'pacing-check': 'minor',           // 节奏体检（事件冷却 / 档位配额）
    'cross-check': 'minor',            // 跨章体检（重复小动作 / 撞场等）
    // ⚠ 刻意**不在表内**的两个码（别加回来）：
    //   · noai          —— 去 AI 味扣分是每章独立评语、没有累积语义，且在落盘**之后**
    //                      才扫（提前扫会把「扫描抛错」变成整章不落盘）。它的结论走写章
    //                      回执的 noai.topIssues，不落债表（lib/chapter-commit.js 有注释钉）。
    //   · platform-review —— 平台审稿是 report-only 建议（五平台口味表），落债会变成噪音。
    'ledger-pending': 'minor',         // 账本待复核项
    'voice-check': 'minor',            // (遗留) 1.6.x 语言基因体检统一码；1.7 起透传具体码
    'voice-taboo': 'minor',            // 语言基因：禁忌词命中（说错话——声明过的「绝不说」）
    'voice-tics-missing': 'minor',     // 语言基因：有台词却零口头禅命中
    'voice-card-unusable': 'minor',    // 语言基因：口头禅全不可匹配（卡需要修）
    'voice-no-card': 'minor',          // 语言基因：本章真开口但没有语言基因卡
    'style-drift': 'minor',            // 文风基线体检的偏差项（句法复杂度/抽象度出带）
                                       // （「style-check」已废：基线未建/样本不足是说明不是债，
                                       //   1.7 起只进写章回执不记债——避免结清没欠过的账）
    'short-paragraph': 'minor',        // 碎句体检（一句一段占比超阈，noai.js 判据）
    'promise-term-below': 'minor',     // 题材承诺条款连续脱靶（近 3 章 ≥2 章任一条词频未达标）
                                       // ——「报信号不判死刑」的记账档：信号攒够才成债，
                                       //   单章脱靶只走内容门禁第⑩维 warning，不落债
    'promise-term-over': 'minor',      // 题材承诺条款连续超上限（近 3 章 ≥2 章任一条词频写穿上限）
                                       // ——below 的镜像（「别太多」型承诺被往多写穿），单章超限只走
                                       //   内容门禁第⑩维 warning，信号攒够才成债
    'ledger-flavor': 'minor',         // 记账体批次债：近 3 章 ≥2 章「面板念账、没人接数值」
                                       // ——量出账本味的同时给出人感处方（改对话/接活人反应），
                                       //   单章信号只走内容门禁第⑫维 warning，不落债
    'write-rule-risk': 'minor',       // 写法规则 risk 类批次债：近 3 章 ≥2 章「书级风险写法成片命中 ≥2」
                                       // ——与 ⑫/⑬ 同窗口纪律，单章成片只走内容门禁⑭维 warning，不落债
    'rewrite-ineffective': 'minor',   // 无效重写：同章新提交与当前最新版实质句子零增零删（句重叠 ≥0.98）
                                       // ——「换版本号但没换稿」（31 章事故的补丁从提案面扩到写章面），
                                       //   报信号不拦（重写是主权动作），下一章正常改稿即清账
    'dialogue-stiff': 'minor',        // 对白机械批次债：近 3 章 ≥2 章「对白零摩擦/带格言」（像交接任务、说明书）
                                       // ——量出机械度的同时给出人味处方（加口语毛边/换具体质疑），
                                       //   单章信号只走内容门禁第⑬维 warning，不落债（与 ledger-flavor 同档同窗口）
    // ── major：结构性问题，建议停下重规划 ───────────────────────────────
    'pacing-brake-warn': 'major',      // 反向刹车（warning 档）：这章动了太多长线
    'basis-stale': 'major',            // 简报已过期（依据被改过；模型面提交会被拒，force 放行记 hard 档）
    'chapter-gap': 'major',            // 章号跳跃：前面有未写的章（缺口会让摘要/伏笔/导出对现行线理解不一致）
    'chapter-gap-forced': 'hard',      // 跳章被 force 放行（模型面默认拒写，force 才落盘）
    'commit-journal-conflict': 'hard',  // 提交事务日志恢复重放时账本冲突（待落账增量与现值不同）
    'briefing-hard-truncated': 'major', // 简报硬约束块被预算截断/挤掉（模型按残缺依据写的）
    'briefing-outline-dropped': 'hard', // 本章细纲整块被简报预算挤掉（模型没看见细纲就写了）
    'strategy-gap': 'major',           // 战略蓝图缺失/不完整/未批准就写章（存量书降级记债；新书 strategyGate=block 直接拒写）
    'climax-gap': 'major',             // 连续非高潮章超蓝图 rhythm.maxFlatRun（节奏塌陷的机器信号）
    'volume-overrun': 'major',         // 写超预计总章数/卷末高潮未兑现就过卷（盘子与实际脱钩）
    'strategy-review-overdue': 'major', // 距上次战略复盘超 30 章（偏差不复盘会一直滚）
    'ledger-extract-failed': 'major',  // 面板/提案路径账本抽取失败或部分落账（盲区未关）
    'arc-stalled': 'major',            // 弧线停走（人物弧光结构债，v1.4.0 主线1）
    'batch-no-ledger': 'major',        // 批量起草章未落账：无 facts_updates / 无伏笔登记通道，
                                       // 状态变化与开钩没进账本——后续章节的内容门禁看不见它，
                                       // 需人工回头补 novel_ledger；补录后由作者在面板/REST 结清
                                       // （模型面 settle 只结 minor 债）
    'no-ledger-suspect': 'major',      // 单章链漏账嫌疑：updates 空但正文断言了已落定属性的**新值**
                                       // ——同 batch-no-ledger 的病（正文变化没落账），单章链首次可见；
                                       // novel_ledger 补录后请作者在面板/REST 结清（模型面 settle 只结 minor 债）
    'character-inconsistency': 'major', // 人设一致性复核（engine 语义级，consistencyReview.enabled
                                       // 可选开关）：行为/说话与设定卡矛盾——人设崩坏影响后续章节
                                       // 结构，与 arc-stalled 同级；改正文或修卡后请作者核对结清
    'promise-drift': 'major',          // 批次漂移：题材承诺条款覆盖率时间线「起步强、收尾塌」
                                       // ——温水式换轨的机器信号（116 章事故在第 2-3 批就该亮灯），
                                       // 落 major（需重规划：回头核对承诺书/大纲/题材）
    'signature-action-declining': 'major', // 招牌动作衰减（密度滑到基线 1/20 以下的近零形态）：
                                       // 本书自己的招牌动作密度近零——「词没换、心死了」，影响后续结构
                                       // （该停下调大纲/承诺书把招牌动作拉回必写场景），10 章批界落 major
    'signature-action-below-floor': 'minor', // 招牌动作低于作者声明的密度下限（承诺书「## 招牌动作」
                                       // 第 3 格）——局部信号可欠着，回头把招牌动作拉回必写场景或改声明口径
    'xray-density-collapsed': 'minor',     // 题材词密度明显变淡（可核验条款词在最近 10 章段跌破前段基线 50%）：
                                       // 局部信号可欠着（题材词可以阶段性回落）；跨段「换味」由
                                       // 横断面（check --fullscan 的 xray）与承诺条款漂移债管，
                                       // 批界面只报「最新章节段里题材词没了」
    // ── hard：本该拒稿，被 force 放行 ──────────────────────────────────
    'outline-banned-forced': 'hard',   // 细纲禁项被 force 放行
    'pacing-brake-forced': 'hard',     // 节奏刹车被 force 放行
    'content-gate-forced': 'hard',     // 内容门禁被 force 放行
    'write-rule-forced': 'hard',       // 书级写法规则 forbidden 命中被 force 放行
    // ⚠ 'machine-audit-forced' **不在表内**：机审（字数上下限/与前文重复率/要素缺失）是
    //   **不可 force 的硬闸**——作者在面板「仍要保存」也照样被它拦下（test/smoke.test.mjs
    //   「force 放行但被机审拒绝的调用不应留下任何正文文件」钉死）。既然不存在这条放行路径，
    //   就不该在表里挂一个永远产不出的码。
    'canon-lock-forced': 'hard',       // canon 锁定（作者钉死的设定）被 force 放行
    'stage-gate-forced': 'hard',       // 细纲未批准被 force 放行（阶段门禁越过）
    'basis-stale-forced': 'hard',      // 简报已过期被 force 放行（按旧依据落盘）
    'strategy-forced': 'hard',         // 无完整已批准蓝图被 force 放行写新书（战略层被人为绕过）
};

/** 某个债目代码的级别；未知代码按 minor（最宽松的一档——别把没登记的东西算成大事）。 */
export function debtLevelOf(code) {
    const lv = DEBT_CODES[code];
    return typeof lv === 'string' && DEBT_LEVELS[lv] !== undefined ? lv : 'minor';
}

/**
 * 造一条质量债。
 *
 * @param code    债目代码（见 DEBT_CODES）
 * @param message 人话说明（**原样保留**：这条债是给人看的，模型下次能看到它）
 * @param chapter 章号
 * @param ts      时间戳（由调用方给——纯函数不取钟）
 * @returns {{code,level,levelName,message,chapter,ts}}
 */
export function makeDebt({ code, message = '', chapter = 0, ts = '' } = {}) {
    const level = debtLevelOf(code);
    return {
        code: String(code ?? ''),
        level,
        levelName: DEBT_LEVELS[level].name,
        message: String(message ?? ''),
        chapter: Number(chapter) || 0,
        ts: String(ts ?? ''),
    };
}

/**
 * 债目入库（**唯一一份**「本章债目落进债表」的实现；两处生产写法都走它）。
 *
 * 形状：`{ [章号]: 债目[] }`——按章号覆盖，不做计数算术（同 pacing 状态表的
 * 纪律：并发写同书时计数键最容易算错）。
 *
 * ⚠️ **空账目也必须覆盖**（1.3.3）：1.3.2 修「重写干净后旧账必须清零」时改的是两处生产
 * 写法，这个自称「增量合入用的纯函数版本」的实现还留着「空列表就不写键」——
 * 一旦被接上，刚修的清零立刻回归。清零和记账是同一条规则的两面，只能有一份实现。
 *
 * @param debts  现有债表
 * @param chapter 章号
 * @param items  本章债目（空数组 = 本章不欠账，旧账一并清掉）
 * @returns 新的债表（不修改入参）
 */
export function accumulateDebt(debts, chapter, items) {
    const base = (debts !== null && typeof debts === 'object' && !Array.isArray(debts)) ? { ...debts } : {};
    const list = Array.isArray(items) ? items.filter((x) => x !== null && typeof x === 'object') : [];
    base[String(chapter)] = list;
    return base;
}

/**
 * 未结债清单（按级别）：读 novel.quality.debts，返回该级别的全部条目。
 *
 * 为什么放这里（单一真相）：「未结 hard 债」与「未结 major 债」是**同一张表**的两种筛法，
 * 两处各写一遍遍历逻辑，早晚漂移（一个按 it.level、一个按 debtLevelOf(code) 回退，
 * 差一个旧账条目就报不准）。级别口径只认本文件的 DEBT_LEVELS + debtLevelOf。
 *
 * @param novel novel.json
 * @param level 'minor' | 'major' | 'hard'
 * @returns {Array<{chapter:number, code:string, message:string}>} 按章号升序
 */
/** 旧线（回退归档）章谓语：归档章的债属于被放弃的剧情线——不进判定面与视图，
 *  否则回退放弃旧线后，旧线的 hard 债会永久拦住新线（重写该章时由提交链覆盖清零；
 *  撤销归档由 rollback_cancel 摘标，债随归档恢复参与判定）。 */
function isArchivedChapterNo(novel, n) {
    const arr = novel?.archivedChapters;
    return Array.isArray(arr) && arr.includes(n);
}

export function pendingDebts(novel, level) {
    const debts = novel?.quality?.debts;
    const rows = [];
    if (debts === null || typeof debts !== 'object' || Array.isArray(debts)) return rows;
    for (const [key, items] of Object.entries(debts)) {
        const chapter = Number(key);
        if (!Number.isInteger(chapter) || chapter <= 0) continue;
        if (isArchivedChapterNo(novel, chapter)) continue;
        for (const it of (Array.isArray(items) ? items : [])) {
            if (it === null || typeof it !== 'object') continue;
            const lv = DEBT_LEVELS[it.level] !== undefined ? it.level : debtLevelOf(it.code);
            if (lv !== level) continue;
            rows.push({ chapter, code: String(it.code ?? ''), message: String(it.message ?? '') });
        }
    }
    rows.sort((a, b) => a.chapter - b.chapter || a.code.localeCompare(b.code));
    return rows;
}

/**
 * 书级质量视图：这本书欠了多少债、最严重的是哪章、现在该怎么办。
 *
 * 这是本模块真正要回答的问题——**「第 30 章有个非致命瑕疵，不该让作者觉得整本书
 * 写不下去了」**。视图给出的是「继续写 / 停下重规划 / 回头核对硬门禁」三选一，
 * 而不是把一堆警告糊在作者脸上。
 *
 * @param novel novel.json（读 quality.debts）
 * @returns {{total, byLevel, chapters, worst, actionable}}
 */
export function bookQualityView(novel) {
    const debts = novel?.quality?.debts;
    const rows = [];
    if (debts !== null && typeof debts === 'object' && !Array.isArray(debts)) {
        for (const [k, v] of Object.entries(debts)) {
            const chapter = Number(k);
            // 旧线（回退归档）章的债不进视图——与 pendingDebts 同一取舍（见该函数注释）
            if (!Number.isInteger(chapter) || chapter <= 0 || isArchivedChapterNo(novel, chapter)) continue;
            const items = Array.isArray(v) ? v : [];
            for (const it of items) {
                if (it === null || typeof it !== 'object') continue;
                const level = DEBT_LEVELS[it.level] !== undefined ? it.level : debtLevelOf(it.code);
                rows.push({
                    chapter,
                    code: String(it.code ?? ''),
                    level,
                    message: String(it.message ?? ''),
                    ts: String(it.ts ?? ''),
                });
            }
        }
    }
    rows.sort((a, b) => a.chapter - b.chapter || a.level.localeCompare(b.level));

    const byLevel = { minor: 0, major: 0, hard: 0 };
    for (const r of rows) byLevel[r.level] = (byLevel[r.level] ?? 0) + 1;

    const chapters = [];
    for (const r of rows) {
        const last = chapters[chapters.length - 1];
        if (last !== undefined && last.chapter === r.chapter) {
            last.items.push(r);
            if (levelRank(r.level) > levelRank(last.level)) last.level = r.level;
        } else {
            chapters.push({ chapter: r.chapter, level: r.level, items: [r] });
        }
    }

    const worst = chapters.length === 0
        ? null
        : chapters.reduce((acc, c) => (levelRank(c.level) > levelRank(acc.level) ? c : acc), chapters[0]);

    return {
        total: rows.length,
        byLevel,
        chapters,
        worst,
        actionable: actionableLine({ total: rows.length, byLevel, worst }),
    };
}

/** 级别严重度序（hard > major > minor）。 */
function levelRank(level) {
    if (level === 'hard') return 3;
    if (level === 'major') return 2;
    return 1;
}

/**
 * 一批债里最重的一档（'none' 表示没有债）。
 *
 * 写章回执要用它给模型一个**一眼能懂的总判**：「本章欠的债里最重的是什么」——
 * 比让模型自己扫一堆条目强。
 */
export function worstLevelOf(items = []) {
    let best = 'none';
    let rank = 0;
    for (const it of Array.isArray(items) ? items : []) {
        const lv = DEBT_LEVELS[it?.level] !== undefined ? it.level : debtLevelOf(it?.code);
        if (levelRank(lv) > rank) { best = lv; rank = levelRank(lv); }
    }
    return best;
}

/**
 * 书级行动建议（纯函数，直测口径）。
 *
 * 三选一，顺序即优先级：**硬门禁放行 > 需重规划 > 质量债**。
 * 措辞原则：说清「能不能继续写」，而不是把一堆警告糊上去——本模块存在的意义
 * 就是让「局部瑕疵」不再等于「这本书写不下去了」。
 */
export function actionableLine({ total = 0, byLevel = {}, worst = null } = {}) {
    if (total === 0) return '质量账干净：没有欠债，可以放心往下写。';
    const hard = byLevel?.hard ?? 0;
    const major = byLevel?.major ?? 0;
    const minor = byLevel?.minor ?? 0;
    const at = worst !== null && worst !== undefined ? `最重的一笔在第 ${worst.chapter} 章` : '';
    if (hard > 0) {
        return `有 ${hard} 处硬门禁被 force 放行（本该拒稿）——这不是瑕疵，必须回头核对那几章；`
            + `${at}。其余 ${major} 处需重规划、${minor} 处质量债可以先欠着。`;
    }
    if (major > 0) {
        return `有 ${major} 处需重规划的问题（影响后续章节的结构）${at ? `，${at}` : ''}——`
            + `建议先处理再往下写；另有 ${minor} 处局部质量债，记着账就行，不阻塞全书。`;
    }
    return `累计 ${minor} 处局部质量债${at ? `，${at}` : ''}——都是可以欠着的瑕疵，正文保留，`
        + '继续写下一章，**不阻塞全书**；但别攒成灾（同一类反复出现就该回头改了）。';
}
