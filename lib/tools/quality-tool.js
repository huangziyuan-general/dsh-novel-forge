// lib/tools/quality-tool.js — novel_quality（书级质量债视图与结清）。
//
// 补的是门禁体系的**书级视角**：门禁只有 blocking/warnings 两档 + 章级熔断。
// 熔断是章级的（同章驳回 3 次锁死）——没问题；但缺书级视角：第 30 章有个
// 非致命瑕疵，不该让作者觉得整本书写不下去了。`noai` 扣分、平台审稿的警告项、
// 被 force 放行的硬门禁，本质上就该是**记着的债**，而不是「必须当场清零的失败」。
//
// 三级口径（defer_and_continue / stop_for_replan / hard_gate，不改既有落盘口径——那是门禁的事）：
//   minor 质量债     defer_and_continue —— 局部瑕疵，正文保留，继续写下一章
//   major 需重规划   stop_for_replan    —— 影响后续章节结构，建议停下调整
//   hard  硬门禁放行 hard_gate          —— 本该拒稿、被 force 放行，必须回头核对
//
// 债的来源是写章链（lib/chapter-commit.js）：每个警告项落成一条结构化条目，
// 落在 novel.json.quality.debts[章号]。本工具只**读**与**结清**，不判定——
// 判定永远在写章链里（模型看不到本工具就自己判，等于把门禁交给自觉）。

import { defineTool } from './define-tool.js';
import { pathsFor, effectiveCharConfig, chapterRelPath } from '../store.js';
import { assertBookName, createFsio, sessionCwd, updateJson } from '../fsio.js';
import { requireBook, textBlock, audit } from './common.js';
import { bookQualityView, DEBT_LEVELS } from '../quality-debt.js';
import { qualityTrend } from '../quality-trend.js';
import { consistencyCed } from '../consistency-metrics.js';
import { bookCheckReport } from '../book-check.js';
import { progressOf } from '../rollback-tx.js';
import { chapterCharTarget } from '../audit.js';

/** worst 只给「哪章 + 哪档」——明细在 chapters 里，不在 worst 里重复一份
 *  （output.schema 是 additionalProperties:false，多带字段会被宿主校验器判违规）。 */
function worstOf(view) {
    const w = view?.worst;
    if (w === null || w === undefined) return undefined;
    return { chapter: w.chapter, level: w.level };
}

export function defineQualityTool(ctx, config) {
    return defineTool({
        name: 'novel_quality',
        description: '书级质量债：view 看这本书欠了多少账、最重的是哪章、现在该不该停下重规划，并给**质量趋势**（逐章 noai 分/债档/细纲覆盖率序列 + 方向判读——这本书在变好还是变差，零 token 现算，审计与章节索引数据，不新写盘）；check **零模型全书静态体检**（写完一章先看有没有漏：伏笔超期/活跃上限、契约到期未登记、弧线停走、台账脏行、一致性 CED、noai 近章水位——只读不落债，报信号不修稿，判据全部复用现有账本纯函数）；settle 结清某章的债（改了正文/改了设定就结掉，别让账越积越多）。'
            + '三级口径——minor 质量债（局部瑕疵，可以欠着，继续写下一章）/ major 需重规划（影响后续章节结构，建议停下调整）/ hard 硬门禁放行（本该拒稿、被 force 放行，必须回头核对）。'
            + '**局部瑕疵不等于这本书写不下去了**：view 的 actionable 会直接告诉你能不能继续写。',
        parameters: {
            action: { type: 'string', required: true, enum: ['view', 'check', 'settle'], description: 'view 看账；check 零模型全书静态体检（只读）；settle 结清某章的债。' },
            book: { type: 'string', required: true, description: '书目名。' },
            chapter: { type: 'integer', description: 'settle 必填：要结清的章号。' },
        },
        output: {
            schema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                    book: { type: 'string', required: true },
                    action: { type: 'string', required: true },
                    total: { type: 'integer', required: true },
                    byLevel: { type: 'object', required: true, additionalProperties: false, properties: {
                        minor: { type: 'integer', required: true },
                        major: { type: 'integer', required: true },
                        hard: { type: 'integer', required: true },
                    } },
                    chapters: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
                        chapter: { type: 'integer', required: true },
                        level: { type: 'string', required: true },
                        items: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
                            code: { type: 'string', required: true },
                            level: { type: 'string', required: true },
                            message: { type: 'string', required: true },
                            chapter: { type: 'integer', required: true },
                            ts: { type: 'string', required: true },
                        } } },
                    } } },
                    // worst 只给「哪章 + 哪档」——明细在 chapters 里，不重复带一遍
                    worst: { type: 'object', additionalProperties: false, properties: {
                        chapter: { type: 'integer', required: true },
                        level: { type: 'string', required: true },
                    } },
                    actionable: { type: 'string', required: true },
                    settled: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
                        chapter: { type: 'integer', required: true },
                        count: { type: 'integer', required: true },
                        at: { type: 'string', required: true },
                    } } },
                    // 质量趋势（lib/quality-trend.js，零 token）：逐章 noai 分/债档/覆盖率序列 + 方向判读。
                    // 判不出的方向键（noaiTrend/gateCoverageTrend）必须**省略**（宿主拒 null，同 charLimits 纪律）。
                    trend: { type: 'object', additionalProperties: false, properties: {
                        series: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
                            chapter: { type: 'integer', required: true },
                            noaiScore: { type: 'integer', required: true },
                            gateCoverage: { type: 'number' },
                            // 字数/达成率/对话占比三键都是**可选**（历史 saved 行没有、
                            // target 没传时不算）——省略不给，纪律同 gateCoverage 拒 null。
                            chars: { type: 'integer' },
                            targetRatio: { type: 'integer' },
                            dialogueRatio: { type: 'number' },
                            debtHard: { type: 'integer', required: true },
                            debtMajor: { type: 'integer', required: true },
                            debtMinor: { type: 'integer', required: true },
                        } } },
                        noaiTrend: { type: 'string' },
                        gateCoverageTrend: { type: 'string' },
                        riskFlags: { type: 'array', required: true, items: { type: 'string' } },
                        note: { type: 'string', required: true },
                    } },
                    // 一致性 CED（人设一致性复核的错误密度，reviewed 口径）。
                    // 只统计「真审过」的章（engine 关/失败/解析不出的章没有行）——
                    // coveredChapters 让「审过几章」可见，coveredChapters=0 表示还没复核过。
                    // byType 只放**非零**分类（宿主拒 null / 全零键是噪声）；topType 缺省省略。
                    consistency: { type: 'object', additionalProperties: false, properties: {
                        coveredChapters: { type: 'integer', required: true },
                        chars: { type: 'integer', required: true },
                        errors: { type: 'integer', required: true },
                        raw: { type: 'number', required: true },
                        weighted: { type: 'number', required: true },
                        byType: { type: 'object', additionalProperties: true },
                        topType: { type: 'string' },
                    } },
                    // 零模型全书静态体检（lib/book-check.js，只读不落债）：各段缺数据时带
                    // available:false 省略（一致性段没复核过就不带该键），纪律同上方 consistency。
                    check: { type: 'object', additionalProperties: false, properties: {
                        ok: { type: 'boolean', required: true },
                        foreshadows: { type: 'object', additionalProperties: false, properties: {
                            open: { type: 'integer', required: true },
                            overdue: { type: 'integer', required: true },
                            aging: { type: 'integer', required: true },
                            overLimit: { type: 'boolean', required: true },
                            overdueIds: { type: 'array', items: { type: 'string' } },
                            agingIds: { type: 'array', items: { type: 'string' } },
                            note: { type: 'string' },
                        } },
                        pledges: { type: 'object', additionalProperties: false, properties: {
                            expired: { type: 'integer', required: true },
                            expiredIds: { type: 'array', items: { type: 'string' } },
                        } },
                        arcs: { type: 'object', additionalProperties: false, properties: {
                            stalled: { type: 'integer', required: true },
                            stalledLines: { type: 'array', items: { type: 'string' }, required: true },
                        } },
                        ledgerIssues: { type: 'object', additionalProperties: false, properties: {
                            count: { type: 'integer', required: true },
                            sample: { type: 'array', items: { type: 'string' }, required: true },
                        } },
                        // 证据引文复核（②）：带 evidence 的账本行，其引文必须仍在该章最新正文里。
                        // 没传章节正文 / 无 evidence 行 → 整段省略（键本身可选，零回归）。
                        evidence: { type: 'object', additionalProperties: false, properties: {
                            available: { type: 'boolean', required: true },
                            checked: { type: 'integer', required: true },
                            broken: { type: 'integer', required: true },
                            brokenItems: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
                                entity: { type: 'string' },
                                key: { type: 'string' },
                                chapter: { type: 'integer' },
                                quote: { type: 'string' },
                            } } },
                        } },
                        // 别名漂移（③）：实体多写法各占一条账本线（核心名相等、写法 ≥2）。
                        // 有漂移才出该键（report-only，零数据模型改动）。
                        aliases: { type: 'object', additionalProperties: false, properties: {
                            drifted: { type: 'integer', required: true },
                            groups: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
                                name: { type: 'string', required: true },
                                aliases: { type: 'array', required: true, items: { type: 'string' } },
                            } } },
                        } },
                        // 张力塌陷（②）：pacing 有连续低张力段才出该键（report-only）。
                        tension: { type: 'object', additionalProperties: false, properties: {
                            available: { type: 'boolean', required: true },
                            flatRuns: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
                                from: { type: 'integer', required: true },
                                to: { type: 'integer', required: true },
                            } } },
                        } },
                        consistency: { type: 'object', additionalProperties: false, properties: {
                            available: { type: 'boolean', required: true },
                            coveredChapters: { type: 'integer', required: true },
                            weighted: { type: 'number', required: true },
                            topType: { type: 'string' },
                        } },
                        noai: { type: 'object', additionalProperties: false, properties: {
                            available: { type: 'boolean', required: true },
                            chapters: { type: 'integer' },
                            avg: { type: 'integer' },
                        } },
                        summary: { type: 'array', required: true, items: { type: 'string' } },
                    } },
                },
            },
        },
        isConcurrencySafe: () => false,
        async execute(args, exec) {
            const book = assertBookName(args.book);
            const io = createFsio(ctx, exec, sessionCwd(exec));
            const p = pathsFor(book);
            const { novel } = await requireBook(io, book);

            const settledOf = (n) => {
                const raw = novel?.quality?.settled?.[String(n)];
                const arr = Array.isArray(raw) ? raw : [];
                const last = arr[arr.length - 1];
                return { chapter: n, count: Number(last?.count ?? 0) || 0, at: String(last?.at ?? '') };
            };

            // 质量趋势：audit.jsonl 的 noaiScore + 章节索引 gate.coverage + quality.debts，零 token 现算。
            // 方向判不出的键（noaiTrend/gateCoverageTrend 为 null）必须**省略**——宿主 lossless
            // 校验拒 null（与 charLimits「只有自定义才带键」同一条纪律），不能原样回传。
            const buildTrend = async () => {
                const auditText = (await io.readText(p.audit)) ?? '';
                // target 与写章链同口径（effectiveCharConfig → chapterCharTarget）：字数达成率
                // 现算，不读 gate.targetRatio 的历史留痕（旧版漏传 target 曾按默认 3000 算错）。
                const target = chapterCharTarget(effectiveCharConfig(config, novel).config);
                const t = qualityTrend(auditText, novel, { target });
                return {
                    series: t.series,
                    ...(t.noaiTrend !== null && t.noaiTrend !== undefined ? { noaiTrend: t.noaiTrend } : {}),
                    ...(t.gateCoverageTrend !== null && t.gateCoverageTrend !== undefined ? { gateCoverageTrend: t.gateCoverageTrend } : {}),
                    riskFlags: t.riskFlags,
                    note: t.note,
                };
            };

            if (args.action === 'settle') {
                const n = args.chapter;
                if (!Number.isInteger(n) || n < 1) throw new Error('settle 需要 chapter（正整数）');
                const items = Array.isArray(novel?.quality?.debts?.[String(n)]) ? novel.quality.debts[String(n)] : [];
                if (items.length === 0) {
                    const view0 = bookQualityView(novel);
                    return {
                        book, action: 'settle', total: view0.total, byLevel: view0.byLevel,
                        // worst 必须走 worstOf 裁剪：view0.worst 是 {chapter,level,items} 整行，
                        // schema 只允许 {chapter,level}——原样回传必撞 additionalProperties:false
                        //（其他两条路径都是裁剪后再给，这里对齐）。
                        chapters: view0.chapters, ...(view0.worst ? { worst: worstOf(view0) } : {}),
                        actionable: `第${n}章没有未结的债，无需结清。`,
                        settled: Object.keys(novel?.quality?.settled ?? {}).map((k) => settledOf(Number(k))).filter((x) => x.chapter > 0),
                    };
                }
                const at = new Date().toISOString();
                const count = items.length;
                // 结清 = 把这章的债移出账本、记一笔结清记录（正文不动，账清）。
                // 增量合入走 updateJson：并发写同书时不拿启动时快照整体回写。
                await updateJson(io, p.meta, (latest) => {
                    if (latest === undefined) throw new Error(`书目不存在（结清中途被删？）：${p.meta}`);
                    const debts = { ...(latest.quality?.debts ?? {}) };
                    const prev = Array.isArray(debts[String(n)]) ? debts[String(n)] : [];
                    debts[String(n)] = [];
                    const settled = { ...(latest.quality?.settled ?? {}) };
                    const log = Array.isArray(settled[String(n)]) ? settled[String(n)] : [];
                    settled[String(n)] = [...log, { at, count: prev.length }];
                    latest.quality = { ...(latest.quality ?? {}), debts, settled };
                    latest.updatedAt = at;
                    return { value: latest, result: latest };
                });
                try {
                    await audit(io, p, 'quality/settled', { chapter: n, count });
                } catch { /* 审计是旁证，写不进不阻断结清 */ }
                const fresh = await io.readJson(p.meta);
                const view = bookQualityView(fresh ?? novel);
                return {
                    book, action: 'settle', total: view.total, byLevel: view.byLevel,
                    chapters: view.chapters, ...(view.worst ? { worst: worstOf(view) } : {}),
                    actionable: `第${n}章的 ${count} 笔债已结清。${view.actionable}`,
                    settled: Object.keys(fresh?.quality?.settled ?? {}).map((k) => settledOf(Number(k))).filter((x) => x.chapter > 0),
                };
            }

            if (args.action === 'check') {
                // 零模型全书静态体检（lib/book-check.js 纯函数，只读不落债）：
                // 判据全部复用现有账本——伏笔超期/活跃上限、契约到期未登记、弧线停走、
                // 台账脏行、一致性 CED、noai 近章水位。写完一章先看有没有漏，不修稿。
                const facts = (await io.readJson(p.facts).catch(() => [])) ?? [];
                const relations = (await io.readJson(p.relations).catch(() => [])) ?? [];
                const arcs = (await io.readJson(p.arcs).catch(() => [])) ?? [];
                const pledges = (await io.readJson(p.pledges).catch(() => [])) ?? [];
                const cognition = (await io.readJson(p.cognition).catch(() => [])) ?? [];
                const foreshadows = (await io.readJson(p.foreshadows).catch(() => [])) ?? [];
                const cedRows = (await io.readJson(p.consistencyMetrics).catch(() => [])) ?? [];
                const auditText = (await io.readText(p.audit).catch(() => '')) ?? '';
                // 回退点收口：回退过的书按 rollbackPoint 判「当前写到第几章」——归档旧线的
                // 章不算进度（超期伏笔/弧线停走/契约到期都相对它，lib/rollback-tx.progressOf）。
                const maxWritten = progressOf(novel);
                // 证据链复核（②）：只为「带 evidence 字段的 facts 行」读该章最新正文
                // （上限 10 章——证据行通常集中在近章，全书逐章读是 IO 放大器）。
                const evChapters = [...new Set((Array.isArray(facts) ? facts : [])
                    .filter((f) => f && typeof f === 'object' && typeof f.evidence === 'string'
                        && f.evidence.trim() !== '' && Number.isInteger(f.chapter))
                    .map((f) => f.chapter))].sort((a, b) => b - a).slice(0, 10);
                const chapterTexts = {};
                for (const cn of evChapters) {
                    const rec = novel.chapters?.[String(cn)];
                    if (rec === undefined) continue;
                    const rel = chapterRelPath(rec, book);
                    if (rel === null) continue;
                    const t = await io.readText(rel).catch(() => null);
                    if (typeof t === 'string') chapterTexts[cn] = t;
                }
                const rep = bookCheckReport({
                    facts, relations, arcs, pledges, cognition,
                    foreshadows: Array.isArray(foreshadows) ? foreshadows : [],
                    consistencyMetrics: Array.isArray(cedRows) ? cedRows : null,
                    auditText, maxWritten, chapterTexts,
                    cast: Array.isArray(novel?.cast) ? novel.cast : null,
                    pacing: novel?.pacing ?? null,
                });
                const issues = rep.summary.filter((s) => !s.startsWith('静态体检通过'));
                await audit(io, p, 'quality/check', {
                    overdue: rep.foreshadows.overdue, aging: rep.foreshadows.aging,
                    expired: rep.pledges.expired, stalled: rep.arcs.stalled,
                    ledgerIssues: rep.ledgerIssues.count,
                    evBroken: rep.evidence?.broken ?? 0,
                    aliasDrift: rep.aliases?.drifted ?? 0,
                    tensionFlat: rep.tension?.flatRuns.length ?? 0,
                });
                // 顶层债字段（total/byLevel/…）在 schema 里恒 required（宿主 lossless 校验）——
                // check 与 view 同形带齐：体检顺带看一眼欠账，不算越权（只读）。
                const view = bookQualityView(novel);
                return {
                    book, action: 'check',
                    total: view.total, byLevel: view.byLevel,
                    chapters: view.chapters, ...(view.worst ? { worst: worstOf(view) } : {}),
                    actionable: view.actionable,
                    settled: Object.keys(novel?.quality?.settled ?? {}).map((k) => settledOf(Number(k))).filter((x) => x.chapter > 0),
                    check: {
                        ok: issues.length === 0,
                        foreshadows: rep.foreshadows,
                        pledges: rep.pledges,
                        arcs: rep.arcs,
                        ledgerIssues: rep.ledgerIssues,
                        ...(rep.evidence !== undefined ? { evidence: rep.evidence } : {}),
                        ...(rep.aliases !== undefined ? { aliases: rep.aliases } : {}),
                        ...(rep.tension !== undefined ? { tension: rep.tension } : {}),
                        ...(rep.consistency !== undefined ? { consistency: rep.consistency } : {}),
                        ...(rep.noai?.available ? { noai: rep.noai } : {}),
                        summary: rep.summary,
                    },
                };
            }

            const view = bookQualityView(novel);
            // 一致性 CED：读机器记录面（append-only 行日志），按 reviewed 口径算密度。
            // 文件不存在/读坏 = 还没复核过（coveredChapters:0），不算故障。
            const cedRows = (await io.readJson(p.consistencyMetrics).catch(() => [])) ?? [];
            const ced = consistencyCed(Array.isArray(cedRows) ? cedRows : []);
            const consistency = {
                coveredChapters: ced.coveredChapters,
                chars: ced.chars,
                errors: ced.errors,
                raw: ced.raw,
                weighted: ced.weighted,
                byType: Object.fromEntries(Object.entries(ced.byType).filter(([, n]) => n > 0)),
                ...(ced.topType !== '' ? { topType: ced.topType } : {}),
            };
            return {
                book, action: 'view', total: view.total, byLevel: view.byLevel,
                chapters: view.chapters, ...(view.worst ? { worst: worstOf(view) } : {}),
                actionable: view.actionable,
                settled: Object.keys(novel?.quality?.settled ?? {}).map((k) => settledOf(Number(k))).filter((x) => x.chapter > 0),
                // 趋势只在 view 出（settle 是写操作，保持轻量）：回答「这本书在变好还是变差」
                trend: await buildTrend(),
                consistency,
            };
        },
        render: (_args, v) => textBlock(
            v.action === 'check'
                ? `零模型全书体检：${v.check.ok ? '✓ 通过' : '⚠️ ' + v.check.summary.length + ' 项待处理'}\n${v.check.summary.join('\n')}`
                : `质量债：共 ${v.total} 笔（minor ${v.byLevel.minor} / major ${v.byLevel.major} / hard ${v.byLevel.hard}）`
            + (v.action !== 'check' ? `\n${v.actionable}` : '')
            + (v.chapters?.length > 0
                ? `\n\n明细：\n${v.chapters.map((c) => `第${c.chapter}章［${DEBT_LEVELS[c.level]?.name ?? c.level}］${c.items.map((i) => i.message).join('；')}`).join('\n')}`
                : '')
            + (v.settled?.length > 0 ? `\n\n已结清：${v.settled.map((s) => `第${s.chapter}章 ${s.count} 笔`).join('、')}` : '')
            + (v.trend === undefined ? '' : `\n\n趋势（近 ${v.trend.series.length} 章）：${v.trend.note}`
                + (v.trend.riskFlags.length > 0 ? `｜风险旗标：${v.trend.riskFlags.join('、')}` : '')),
        ),
    });
}
