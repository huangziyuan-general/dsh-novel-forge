// lib/continuity.js — 一致性校验（纯函数，零模型调用，零 token）。
//
// 来源：novel-studio 的 validateContinuity。**适配而非照抄**——那一套建在
// characters/relations/scenes 的结构化模型上（我们的人物是 .md 卡 + cast 名单，
// 关系与场景没有独立实体），所以这里改写为本插件真实可判定的信号：
//
//   A. 死亡/退场实体：账本里记了「死」的实体，在死亡章之后又出现（闪回/梦境豁免）
//   B. 伏笔台账自洽：回收早于埋设、同 id 重复、超期未回收
//   C. 章节索引与文件：索引指向缺失文件、章号断档、缺摘要、版本号与文件不一致
//   D. 账本自身：章号超前（污染历史）、锚点章已不在索引里、同章同键两个值
//   E. 人物：cast 里的人没有人物卡、已写章节 cast 为空
//
// 为什么值得做：这些是长篇最常见的硬伤，且**有明确对错**——不需要 LLM 判断，
// 不花 token，能写单测。模型「记得住」是不可靠的，代码算得出来才是证据。

/** 判定「这个实体死了」的键名（账本 key）。 */
const DEATH_KEYS = ['状态', '生死', '存亡', '结局', '生命', '下落'];
/** 死亡词。注意「战死」与反例里的「死战」是不同串，互不干扰。 */
const DEATH_RE = /(阵亡|战死|身亡|身死|殒命|殒身|命殒|毙命|陨落|已逝|去世|牺牲|殉难|殉职|殉道|遇害|气绝|驾崩|道消|玉殒|死了|已死|死亡|殁)/;
/** 反例：这些词里有「死」但不是死亡。 */
const DEATH_NEG_RE = /(不死|未死|没死|未亡|复活|重生|诈死|假死|死里逃生|死战|死磕|死守|拼死|誓死|至死|生死|死寂|死穴|死角|死路|死气|死党|死忠|死士|绝处逢生)/;
/** 闪回/梦境叙事标记——出现在细纲或正文开头时，死亡实体再现可豁免。 */
// 导出：细纲一致性预检（outline-continuity）与正文扫描共用同一份豁免判据——
// 两处各写一份正则必然漂移（「闪回该豁免」只认一处，改词漏改另一处 = 口径分家）。
export const FLASHBACK_RE = /(闪回|回忆|倒叙|追忆|梦境|做梦|梦中|十年前|当年|年少时|往事|初见|昔日)/;
/** 闪回豁免只看正文开头这么长的窗口（避免全文命中一个「回忆」就豁免整章）。 */
/** 闪回豁免的正文开头窗口（字）：细纲或该窗口内出现回忆/梦境标记 → 降级 warning。 */
export const FLASHBACK_WINDOW = 400;

// v1.4.0 主线1/2：关系账本与弧线账本的一致性维度（纯函数，零 token）。
// 关系对归一与弧线停走判据只在 lib/relations.js / lib/arcs.js 各一份——这里只消费，
// 不抄第二份判据（抄出来的那份一定在某条保护上漂移）。
import { relationPair } from './relations.js';
import { diagnoseArcStall } from './arcs.js';
import { pledgeAudit } from './pledges.js';
import { isArchivedRow } from './ledger-core.js';
import { knownAddressCandidates } from './audit.js';

/**
 * 账本记录是否在宣告「该实体已死亡/退场」。
 * 键名命中 + 值命中死亡词 + 值不命中反例 → 判死。
 */
export function isDeathRecord(fact) {
    if (fact === null || typeof fact !== 'object') return false;
    const key = String(fact.key ?? '');
    const value = String(fact.value ?? '');
    if (!DEATH_KEYS.some((k) => key.includes(k))) return false;
    if (DEATH_NEG_RE.test(value)) return false;
    return DEATH_RE.test(value);
}

/**
 * 从账本推演「实体 → 死亡章号」。
 * 同一实体多条死亡记录取**最早**那条（第一死才算数；后文再记「尸骨被发现」不改变死亡时点）。
 * @returns Map<entity, {chapter, value, key, note}>
 */
export function deathTimeline(facts) {
    const out = new Map();
    for (const f of facts ?? []) {
        if (isArchivedRow(f)) continue;   // 旧线（回退归档）的死亡记录不算现线事实
        if (!isDeathRecord(f)) continue;
        const prev = out.get(f.entity);
        if (prev === undefined || f.chapter < prev.chapter) {
            out.set(f.entity, { chapter: f.chapter, value: f.value, key: f.key, note: f.note ?? '' });
        }
    }
    return out;
}

/**
 * 死亡实体在死亡章之后再现扫描。
 * @param deaths  deathTimeline 的输出
 * @param texts   { [chapter:number]: string } 已读正文
 * @param outlines { [chapter:number]: string } 细纲（闪回豁免判定优先用它，缺则看正文开头窗口）
 * @returns issues
 */
function scanDeadReappear(deaths, texts, outlines) {
    const issues = [];
    for (const [entity, d] of deaths) {
        if (typeof entity !== 'string' || entity.trim() === '') continue;
        const chapters = Object.keys(texts ?? {}).map(Number).filter((n) => n > d.chapter).sort((a, b) => a - b);
        for (const n of chapters) {
            const text = texts[n] ?? '';
            if (!text.includes(entity)) continue;
            const hay = (outlines?.[n] ?? '') + '\n' + text.slice(0, FLASHBACK_WINDOW);
            const exempt = FLASHBACK_RE.test(hay);
            issues.push({
                severity: exempt ? 'warning' : 'error',
                code: exempt ? 'dead-reappear-in-flashback' : 'dead-reappear',
                where: `第${n}章·${entity}`,
                message: exempt
                    ? `「${entity}」已在第${d.chapter}章${d.value}（${d.key}），第${n}章再次出现；该章有闪回/梦境标记，判定为豁免（请确认确为回忆而非复活）`
                    : `「${entity}」已在第${d.chapter}章${d.value}（${d.key}），第${n}章正文再次出现——死亡人物复活是最常见硬伤（若非复活剧情，请改稿；若确为闪回，请在细纲或开头写明「回忆/闪回/梦境」）`,
            });
            break; // 每个实体只报首次再现，避免 30 章连报刷屏
        }
    }
    return issues;
}

/**
 * 死后的**账本**状态变更（B2）。
 *
 * 与 {@link scanDeadReappear} 的分工——两者互补，不是重复：
 *   - scanDeadReappear 扫**正文里的实体名**，会误伤「有人提起亡者」「灵位/遗物」这类合法叙事；
 *   - 这里扫**模型主动落的账**（entity|key|value），语义明确、误报率低，
 *     且不依赖正文是否写了名字——「第 40 章断腿第 50 章还跑」这类**非死亡**的状态矛盾，
 *     只有账本推演能抓到。
 *
 * 判据保守：死亡章之后该实体仍有**非死亡类**新记录即提示（warning 而非 error），
 * 因为「遗物被发现」「传闻已死」本身也是合法记录。
 */
export function posthumousChanges(facts) {
    const deaths = deathTimeline(facts);
    const issues = [];
    for (const [entity, d] of deaths) {
        const later = (facts ?? []).filter((f) => f !== null && typeof f === 'object'
            && f.entity === entity && Number.isInteger(f.chapter)
            && f.chapter > d.chapter && !isDeathRecord(f));
        if (later.length === 0) continue;
        const first = later.reduce((m, f) => (f.chapter < m.chapter ? f : m));
        issues.push({
            severity: 'warning',
            code: 'posthumous-change',
            where: `第${first.chapter}章·${entity}`,
            message: `「${entity}」已在第${d.chapter}章${d.value}（${d.key}），第${first.chapter}章账本又记了新状态「${first.key}: ${first.value}」——`
                + '若确为遗物/传闻/闪回请忽略，否则是「死亡后仍在活动」的硬伤',
        });
    }
    return issues;
}

/** 伏笔台账自洽。 */
function checkForeshadows(foreshadows, maxWritten) {
    const issues = [];
    const seen = new Map();
    for (const f of foreshadows ?? []) {
        const id = f?.id ?? '(无 id)';
        if (seen.has(id)) {
            issues.push({
                severity: 'error', code: 'foreshadow-duplicate-id', where: `伏笔 ${id}`,
                message: `伏笔 id「${id}」重复登记——id 必须唯一，否则回收会打到错误条目`,
            });
        }
        seen.set(id, f);

        if (!Number.isInteger(f?.chapter)) {
            issues.push({
                severity: 'warning', code: 'foreshadow-no-chapter', where: `伏笔 ${id}`,
                message: `伏笔「${id}」缺埋设章号（chapter）——超期判定与顺序都依赖它`,
            });
            continue;
        }
        if (Number.isInteger(f.plan) && f.plan < f.chapter) {
            issues.push({
                severity: 'warning', code: 'foreshadow-plan-before-setup', where: `伏笔 ${id}`,
                message: `伏笔「${id}」预计回收章（第${f.plan}章）早于埋设章（第${f.chapter}章）——计划不成立`,
            });
        }
        if (Number.isInteger(f.payoffChapter)) {
            if (f.payoffChapter < f.chapter) {
                issues.push({
                    severity: 'error', code: 'foreshadow-payoff-before-setup', where: `伏笔 ${id}`,
                    message: `伏笔「${id}」回收章（第${f.payoffChapter}章）早于埋设章（第${f.chapter}章）——时间线倒挂`,
                });
            }
        } else if (Number.isInteger(f.plan) && f.plan >= f.chapter && Number.isInteger(maxWritten) && maxWritten > f.plan) {
            issues.push({
                severity: 'warning', code: 'foreshadow-overdue', where: `伏笔 ${id}`,
                message: `伏笔「${id}」预计第${f.plan}章回收，现已写到第${maxWritten}章仍未收——欠账未还，别让读者忘了`,
            });
        }
    }
    return issues;
}

/** 章节索引与文件。 */
function checkChapters(novel, existingFiles) {
    const issues = [];
    const chapters = novel?.chapters ?? {};
    const nums = Object.keys(chapters).map(Number).filter((n) => Number.isInteger(n) && n >= 1).sort((a, b) => a - b);

    for (const n of nums) {
        const rec = chapters[String(n)];
        if (typeof rec?.path !== 'string' || rec.path === '') {
            issues.push({
                severity: 'error', code: 'chapter-path-missing', where: `第${n}章`,
                message: `第${n}章索引没有正文路径——索引损坏，请用 novel_project repair 对账`,
            });
            continue;
        }
        if (existingFiles !== null && existingFiles !== undefined && !existingFiles.has(rec.path)) {
            issues.push({
                severity: 'error', code: 'chapter-file-missing', where: `第${n}章`,
                message: `第${n}章索引指向的文件不存在：${rec.path}——先 novel_project repair 对账，别继续往后写`,
            });
        }
        if (typeof rec.summary !== 'string' || rec.summary.trim() === '') {
            issues.push({
                severity: 'warning', code: 'chapter-summary-missing', where: `第${n}章`,
                message: `第${n}章缺 summary——写前简报的「前情提要」会缺这一章，后续章节容易接不上`,
            });
        }
        // 版本号 vs 文件列表：latest 应是 files 里的最大版本
        if (Array.isArray(rec.files) && Number.isInteger(rec.latest)) {
            const vers = rec.files.map((f) => Number(String(f?.file ?? '').match(/-v(\d+)\.md$/)?.[1])).filter((v) => Number.isInteger(v));
            const maxV = vers.length > 0 ? Math.max(...vers) : null;
            if (maxV !== null && maxV !== rec.latest) {
                issues.push({
                    severity: 'warning', code: 'chapter-version-mismatch', where: `第${n}章`,
                    message: `第${n}章索引 latest=${rec.latest}，但文件里最大版本是 v${maxV}——索引与磁盘不一致，读到的可能不是最新稿`,
                });
            }
        }
    }

    // 章号断档：只报首个缺口，避免长书刷屏
    if (nums.length > 1) {
        for (let i = 1; i < nums.length; i += 1) {
            if (nums[i] !== nums[i - 1] + 1) {
                issues.push({
                    severity: 'warning', code: 'chapter-gap', where: `第${nums[i - 1]}→${nums[i]}章`,
                    message: `第${nums[i - 1] + 1}～${nums[i] - 1}章缺号——写前简报的「上一章结尾」会跳过缺口`,
                });
                break;
            }
        }
    }
    return issues;
}

/** 账本自身：章号超前 + 锚点章不存在 + 同章同键冲突（历史数据复查）。 */
function checkFacts(facts, maxWritten, chapterNums = null) {
    const issues = [];
    const limit = maxWritten >= 1 ? maxWritten + 1 : 0;
    const seen = new Set();
    const ahead = new Set();
    const orphan = new Map();
    for (const f of facts ?? []) {
        if (isArchivedRow(f)) continue;   // 旧线行章号超前于新线进度是回退的常态，不是污染
        if (!Number.isInteger(f?.chapter)) continue;
        if (limit > 0 && f.chapter > limit && !ahead.has(f.entity)) {
            ahead.add(f.entity);
            issues.push({
                severity: 'error', code: 'ledger-chapter-ahead', where: `${f.entity}·${f.key}`,
                message: `账本记录章号第${f.chapter}章超前于已写进度（第${maxWritten}章）——历史被污染，先 novel_project repair 对账`,
            });
        }
        // 锚点章在「已写进度」之内、却不在章节索引里：删章/改章号后的旧记录仍在
        // 参与时点推演。只报 warning——导入书与手工补录可能没有完整章节索引。
        if (chapterNums !== null && f.chapter >= 1 && f.chapter <= maxWritten && !chapterNums.has(f.chapter)) {
            if (!orphan.has(f.chapter)) orphan.set(f.chapter, []);
            orphan.get(f.chapter).push(`${f.entity}.${f.key}`);
        }
        const k = `${f.entity}\u0000${f.key}\u0000${f.chapter}\u0000${f.value}`;
        if (seen.has(k)) {
            issues.push({
                severity: 'warning', code: 'ledger-duplicate-record', where: `${f.entity}·${f.key}`,
                message: `账本「${f.entity}.${f.key}」第${f.chapter}章有重复记录——冗余，建议清理`,
            });
        }
        seen.add(k);
    }
    for (const chapter of [...orphan.keys()].sort((a, b) => a - b)) {
        const keys = orphan.get(chapter);
        issues.push({
            severity: 'warning', code: 'ledger-orphan-chapter', where: `第${chapter}章`,
            message: `账本有 ${keys.length} 条记录锚在第${chapter}章，但章节索引里没有这一章（${keys.slice(0, 3).join('、')}${keys.length > 3 ? ' 等' : ''}）——删章或改章号后旧锚点仍在参与时点推演，请核对后修正账本，或用 novel_project repair 对账`,
        });
    }
    // 同章同键不同值（applyFactUpdates 会拦新写入，这里抓历史遗留；旧线行跳过——
    // 回退后同章号上新旧线各有一行属预期）
    const byKey = new Map();
    for (const f of facts ?? []) {
        if (isArchivedRow(f)) continue;
        if (!Number.isInteger(f?.chapter)) continue;
        const k = `${f.entity}\u0000${f.key}\u0000${f.chapter}`;
        if (!byKey.has(k)) byKey.set(k, new Set());
        byKey.get(k).add(String(f.value));
    }
    for (const [k, values] of byKey) {
        if (values.size <= 1) continue;
        const [entity, key, chapter] = k.split('\u0000');
        issues.push({
            severity: 'error', code: 'ledger-same-chapter-conflict', where: `${entity}·${key}`,
            message: `账本「${entity}.${key}」第${chapter}章同时存在 ${values.size} 个值（${[...values].join(' / ')}）——同章改值即冲突，必须人工裁定`,
        });
    }
    return issues;
}

/**
 * 数值口径漂移（0.19.0）：同一书稿内同一时间线前后章口径不一致（「十年 vs 十一年」形态），
 * 13 处在正文与账本两套并行（同一张爹的短笺 31 章「十年了」、41 章「十一年了」），而
 * ledger 的冲突检查只挡「同章同键改值」、continuity 无跨章数值比对——口径漂移对整套
 * 机制不可见。只对**短值**（≤12 字）做：长叙述值（facts 多为几十字的事件记录）
 * 没有分词器硬抽数词只会刷噪声；短值（「十年」「十六岁」「三个月」）恰是口径类字段
 * 的真实形态。数词含中文（十/十一/两/百…）与阿拉伯数字；「第X章」先剔除防序号误报。
 */
const NUMERIC_RUN = /[〇零一二两三四五六七八九十百千万半几\d]+/g;
// 只有「数量短语」才做口径比对（如「十年」「十一年」「十六岁」「三个月」「十年了」）。
// 含数词的短事件记录（「三更开锁查钟」「明早找人问一句真话」）只是普通进展，
// 不是同一数量口径的漂移——旧判据只按 ≤12 字截断，会把这类决定/动作值误报成冲突。
const NUMERIC_VALUE_RE = /^(?:大约|约莫|约|近|前后|快|逾|超过|不足|不到|最多|至少)?(?:数)?[〇零一二两三四五六七八九十百千万半几\d]+(?:[余多来])?(?:个)?(?:时辰|刻钟|炷香|周|旬|载|世|代|辈|天|日|夜|晚|年|岁|月|时|刻|分|秒|更|次|回|遍|度|成|倍|人|名|位|只|匹|根|斤|两|文|贯|石|升|斗|尺|寸|丈|里|步|条|张|页|章|段|句|声|下|口|件|卷|层|座|道|息)(?:[余多来]?(?:半|前后|左右|前|后)?)?(?:(?:之|以)?[内前后]|之久|之多|上下|开外)?(?:了)?$/;

export function normalizeQuantity(value) {
    const cleaned = String(value ?? '').replace(/第[〇零一二两三四五六七八九十百千万\d]+章/g, '');
    return cleaned.match(NUMERIC_RUN) ?? [];
}

function checkNumericDrift(facts) {
    const issues = [];
    const byKey = new Map();
    for (const f of facts ?? []) {
        if (isArchivedRow(f)) continue;   // 旧线行不进数值漂移线
        if (!Number.isInteger(f?.chapter)) continue;
        const value = String(f.value ?? '');
        const raw = value.replace(/\s/g, '');
        if (raw === '' || raw.length > 12) continue;
        if (!NUMERIC_VALUE_RE.test(raw)) continue;
        const q = normalizeQuantity(raw).join('·');
        if (q === '') continue;
        const k = `${f.entity}\u0000${f.key}`;
        if (!byKey.has(k)) byKey.set(k, []);
        byKey.get(k).push({ chapter: f.chapter, value: raw, q });
    }
    for (const [k, records] of byKey) {
        const distinct = new Set(records.map((r) => r.q));
        if (distinct.size <= 1) continue;
        const [entity, key] = k.split('\u0000');
        const shown = records.slice(0, 3).map((r) => `第${r.chapter}章「${r.value}」`).join('、');
        issues.push({
            severity: 'warning', code: 'numeric-drift', where: `${entity}·${key}`,
            message: `账本「${entity}.${key}」的数值口径不一致（${shown}${records.length > 3 ? ` 等 ${records.length} 处` : ''}）——全书纪年/年限/数量需统一口径（正文与账本两套并行是硬伤，裁定一个后全书校对）`,
        });
    }
    return issues;
}

/** 人物：cast 缺卡。 */
function checkCharacters(novel, castCards) {
    const issues = [];
    const cast = novel?.cast ?? [];
    if (castCards !== null && castCards !== undefined) {
        for (const name of cast) {
            if (castCards[name] === true) continue;
            issues.push({
                severity: 'warning', code: 'character-card-missing', where: `人物 ${name}`,
                message: `工程 cast 里的「${name}」没有人物卡——写前简报无法注入该角色（novel_character save 补建）`,
            });
        }
    }
    return issues;
}

/**
 * 叙事契约账本（Pledge/Deadline/SecretReveal 三类 + 逻辑审计 schema）。
 *
 * 与 fullscanThreads 的分工：fullscan 扫的是**既有**台账（关系/弧线/伏笔/质量债）的
 * 「线程」自洽；这里扫的是**新增**的契约账本（pledge/deadline/secret 三类），
 * 返回与 validateContinuity 同形态的 issues（多带 nodeIds/chapters 定位字段，面板可点跳）。
 */
function checkPledges(pledges, maxWritten) {
    return pledgeAudit(pledges, { maxWritten });
}

const SEVERITY_RANK = { error: 0, warning: 1, info: 2 };

/** 按「硬伤在前、同级按 where 稳定排序」整理 issue 列表（导出供 /continuity 合并体检项后复用）。 */
export function sortIssues(issues) {
    return [...issues].sort((a, b) => (SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]) || String(a.where).localeCompare(String(b.where)));
}

/**
 * 全书一致性校验（纯函数，零 token）。
 * 所有输入都是已加载的数据，本函数不碰 io —— 便于单测，也便于面板/REST 复用。
 *
 * @param inputs {
 *   novel,                      // novel.json（必有）
 *   facts = [],                 // 账本
 *   foreshadows = [],           // 伏笔台账
 *   texts = {},                 // { [chapter:n]: 正文 }（缺则跳过死亡再现扫描）
 *   outlines = {},              // { [chapter:n]: 细纲 }（闪回豁免判定）
 *   existingFiles = null,       // Set<string>：存在的相对路径；null=跳过文件存在性检查
 *   castCards = null,           // { [name]: true }：人物卡存在表；null=跳过
 * }
 * @returns { ok, issues, stats }
 */

/** 关系账本自身（v1.4.0 主线1）：畸形行 / 同章同对同维度双值（历史遗留；新写入被 applyRelationUpdates 拦）。 */
function checkRelations(relations, maxWritten) {
    const issues = [];
    const rows = (relations ?? []).filter((r) => r !== null && typeof r === 'object');
    // 同章同对同维度双值
    const byKey = new Map();
    for (const r of rows) {
        if (typeof r?.a !== 'string' || r.a === '' || typeof r?.b !== 'string' || r.b === '') continue;
        if (!Number.isInteger(r.chapter)) {
            issues.push({
                severity: 'warning', code: 'relation-no-chapter', where: `${r.a}↔${r.b}`,
                message: `关系账本「${r.a}↔${r.b}·${String(r.relation ?? '')}」缺章号——时点推演与超期判定都依赖它`,
            });
            continue;
        }
        let key;
        try { key = relationPair(r.a, r.b).key; } catch { continue; }
        const k = `${key}\u0000${r.relation}\u0000${r.chapter}`;
        if (!byKey.has(k)) byKey.set(k, new Set());
        byKey.get(k).add(String(r.value ?? ''));
    }
    for (const [k, values] of byKey) {
        if (values.size <= 1) continue;
        const [pairKey, dim, chapter] = k.split('\u0000');
        const [a, b] = pairKey.split('\u0000');
        issues.push({
            severity: 'error', code: 'relation-same-chapter-conflict', where: `${a}↔${b}·${dim}`,
            message: `关系账本「${a}↔${b}·${dim}」第${chapter}章同时存在 ${values.size} 个值（${[...values].join(' / ')}）——同章改值即冲突，必须人工裁定`,
        });
    }
    return issues;
}

/**
 * 全书深扫（v1.4.0 主线2，零 token）：跨全部台账（关系线 / 弧线 / 伏笔 / 质量债）的
 * 「线程」自洽——一条线程 = 一个被承诺过推进/回收的东西。这里**不读正文**
 * （正文读是一档独立的高成本体检，不在本版），只扫结构。
 * 返回与 validateContinuity 同形态的 issues，直接并入全书体检（面板 /continuity 与
 * novel_project check 共用——深扫唯一一份实现，不抄）。
 */
export function fullscanThreads({ relations = [], arcs = [], foreshadows = [], debts = {}, maxWritten = 0, facts = [], cast = [] } = {}) {
    const issues = [];
    const max = Number.isInteger(maxWritten) && maxWritten > 0 ? maxWritten : 0;
    // ① 关系线停走（最后推进距当前 >= 20 章；关系是软设定，warning 档）
    const relPairs = new Map();
    for (const r of relations ?? []) {
        if (r === null || typeof r !== 'object' || !Number.isInteger(r.chapter)) continue;
        let key;
        try { key = relationPair(r.a, r.b).key + '\u0000' + String(r.relation ?? ''); } catch { continue; }
        const prev = relPairs.get(key);
        if (prev === undefined) relPairs.set(key, { label: `${r.a}↔${r.b}·${String(r.relation ?? '')}`, last: r.chapter });
        else relPairs.get(key).last = Math.max(prev.last, r.chapter);
    }
    for (const p of relPairs.values()) {
        if (max - p.last >= 20) {
            issues.push({
                severity: 'warning', code: 'relation-stalled', where: p.label,
                message: `关系线「${p.label}」停在第${p.last}章（距当前 ${max - p.last} 章未推进）——长线关系停走读者会忘：安排一次推进，或 novel_relation update 登记一次「当前仍X」留痕`,
            });
        }
    }
    // ② 弧线停滞（lib/arcs.js 唯一一份判据——写章链与深扫同源，不抄）
    for (const a of diagnoseArcStall(arcs ?? [], max)) {
        issues.push({
            severity: 'warning',
            code: a.kind === 'stalled' ? 'arc-stalled' : 'arc-no-move',
            where: `${a.character}·${a.dimension}`,
            message: a.message,
        });
    }
    // ③ hard 级质量债未结清 = 深扫的 error 档（硬门禁被 force 放行必须回头核对）
    const hardChapters = [];
    for (const [ch, items] of Object.entries(debts ?? {})) {
        const n = Number(ch);
        if (!Number.isInteger(n) || n < 1) continue;
        for (const it of Array.isArray(items) ? items : []) {
            if (it !== null && typeof it === 'object' && it.level === 'hard') {
                hardChapters.push(n);
                break;
            }
        }
    }
    if (hardChapters.length > 0) {
        const shown = [...new Set(hardChapters)].sort((x, y) => x - y).join('、');
        issues.push({
            severity: 'error', code: 'hard-debt-uncleared', where: `第${shown}章`,
            message: `有 ${hardChapters.length} 章存在 hard 级质量债未结清（硬门禁被 force 放行）——这不是瑕疵，是人为越过硬约束；novel_quality view 看账，把清单转给作者在面板核对结清（模型面 settle 不结 hard 债），先回头核对这几章`,
        });
    }
    // ④ 未回收伏笔且无 plan（超期判定看不见它们；深扫补这条——checkForeshadows 只报有 plan 的超期）
    const noPlan = (foreshadows ?? []).filter((f) => f !== null && typeof f === 'object'
        && f.payoffChapter === null && !Number.isInteger(f.plan));
    if (noPlan.length > 0 && max >= 10) {
        const shown = noPlan.slice(0, 5).map((f) => f.id).join('、');
        issues.push({
            severity: 'warning', code: 'foreshadow-no-plan', where: shown,
            message: `${noPlan.length} 条未回收伏笔没有预计回收章（plan）——超期判定看不见它们；novel_ledger foreshadow_setup 补 plan（同 id 改期）后简报才会告警`,
        });
    }
    // 实体名归一缺口：cast 里的人以「全名 + 派生称呼」两条线进了账本。
    // 挂在 fullscan 档——结构体检，零 token、不读正文（逐章写时不跑，
    // 写章链已有 castAliasSources 放宽，这里是书级对账）。
    for (const frag of detectEntityFragments({ cast, facts })) {
        issues.push(frag);
    }
    return issues;
}

/**
 * 实体名归一缺口检测（纯函数）：同一个人被拆成「全名」与「派生称呼」两条账本线。
 * 同人拆线会让 deathTimeline（死人复活）与 detectUnknownFills（未知补齐）按实体名
 * 匹配正文时漏检——死亡记在一条线、正文写在另一条称呼上。
 *
 * 判据（宁漏勿误报，与 content-gate 同档）：
 *   · 只锚定 cast（工程人物名单）——账本里凭空冒出的人名不在这里判（可能是新角色）；
 *   · 派生称呼只认 audit.knownAddressCandidates 单一实现（老/小/大/阿+姓 与 去姓短称）；
 *   · 命中条件＝全名与至少一个派生称呼都各自成了账本实体——单一形态不算分裂
 *     （「老陈」可能是另一个叫老陈的人），双形态并存才报。
 * 返回 issue 形状（与 fullscan 同形，severity=warning，code=entity-fragmented）。
 * 零 token、不读正文，只扫结构，故可挂进 fullscan。
 */
export function detectEntityFragments({ cast = [], facts = [] } = {}) {
    const issues = [];
    const entities = new Set((facts ?? [])
        .map((f) => String(f?.entity ?? '').trim()).filter((e) => e !== ''));
    for (const castName of cast ?? []) {
        if (typeof castName !== 'string' || castName.trim() === '') continue;
        const full = castName.trim();
        // 全名自己没进账本 → 谈不上「拆成两条线」
        if (!entities.has(full)) continue;
        const surnamed = [...full].length >= 2;
        const surname = full[0];
        // 去姓短称（≥2 字）：陈定山 → 定山。knownAddressCandidates 只管前缀形态，短称另算。
        const shortForm = surnamed ? full.slice(1) : '';
        const prefixes = knownAddressCandidates(full); // 老陈/小周/大周/阿周
        const forms = [...new Set([shortForm, ...prefixes])]
            .filter((f) => typeof f === 'string' && f !== '' && f !== full && f.length >= 2);
        const split = forms.filter((f) => entities.has(f));
        if (split.length > 0) {
            issues.push({
                severity: 'warning', code: 'entity-fragmented', where: full,
                message: `人物「${full}」在账本里同时以全名与派生称呼 ${split.map((s) => `「${s}」`).join('、')} `
                    + '各占一条实体线——同人拆线会让死人复活/未知补齐按名匹配时漏检（死亡记在一条线、'
                    + '正文写在另一条称呼上）。建议合并到一条实体线（全名为准，派生称呼写进 note），'
                    + '或确认它们本就是不同的人',
            });
        }
    }
    return issues;
}

export function validateContinuity({
    novel,
    facts = [],
    foreshadows = [],
    texts = {},
    outlines = {},
    existingFiles = null,
    castCards = null,
    relations = [],
    arcs = [],
    debts = {},
    fullscan = false,
    pledges = [],
} = {}) {
    const chapters = novel?.chapters ?? {};
    const nums = Object.keys(chapters).map(Number).filter((n) => Number.isInteger(n) && n >= 1);
    const maxWritten = nums.length > 0 ? Math.max(...nums) : 0;
    const chapterNums = new Set(nums);

    const deaths = deathTimeline(facts);
    const fullscanIssues = fullscan ? fullscanThreads({ relations, arcs, foreshadows, debts, maxWritten, facts, cast: novel?.cast ?? [] }) : [];
    const issues = sortIssues([
        ...scanDeadReappear(deaths, texts, outlines),
        ...posthumousChanges(facts),
        ...checkForeshadows(foreshadows, maxWritten),
        ...checkChapters(novel, existingFiles),
        ...checkFacts(facts, maxWritten, chapterNums),
        ...checkNumericDrift(facts),
        ...checkCharacters(novel, castCards),
        ...checkRelations(relations, maxWritten),
        ...checkPledges(pledges, maxWritten),
        ...fullscanIssues,
    ]);

    const errors = issues.filter((i) => i.severity === 'error').length;
    const warnings = issues.filter((i) => i.severity === 'warning').length;
    return {
        ok: errors === 0,
        issues,
        stats: {
            chapters: nums.length, facts: (facts ?? []).length,
            foreshadows: (foreshadows ?? []).length, deaths: deaths.size,
            relations: (relations ?? []).length, arcs: (arcs ?? []).length,
            pledges: (pledges ?? []).length,
            errors, warnings,
        },
    };
}

/** 一句话摘要（供 audit 渲染）。 */
export function continuityDigest(result) {
    const { stats, issues } = result;
    const head = `一致性校验：${stats.chapters} 章·${stats.facts} 条账本·${stats.foreshadows} 条伏笔·死亡实体 ${stats.deaths}·叙事契约 ${stats.pledges ?? 0}`;
    if (issues.length === 0) return `${head} —— 未发现硬伤 ✓`;
    const lines = issues.slice(0, 20).map((i) => `${i.severity === 'error' ? '✗' : '⚠'} [${i.code}] ${i.message}`);
    const more = issues.length > 20 ? `\n…另有 ${issues.length - 20} 条` : '';
    return `${head}\n${lines.join('\n')}${more}`;
}
