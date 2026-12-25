// lib/dashboard.js — 创作驾驶舱的纯聚合层。
//
// 所有 io 都在 REST 路由完成；这里只把 novel、体检、诊断、里程碑、提案、字数口径
// 折叠成同一个“下一步该做什么”的视图。刻意不落盘、不算分词、不调用模型。

import { milestoneLedger } from './milestone.js';
import { ladderStatusAt, validLadderRow } from './ladders.js';
import { xrayDrift, signatureActionCurve } from './xray.js';
import { parsePromiseTerms, parseSignatureActions } from './promise-terms.js';
import { bookQualityView } from './quality-debt.js';
import { liveChapterKeys } from './rollback-tx.js';

const intOrNull = (v) => Number.isInteger(v) ? v : null;
const finiteOrZero = (v) => Number.isFinite(v) ? v : 0;

function chapterRows(novel) {
    // 只看现行线的章：回退归档（archivedChapters）的旧线章不算这本书的正文——
    // 否则回退后驾驶舱的「下一章」指到旧线之后、章数/字数把废稿算进去。
    const live = new Set(liveChapterKeys(novel));
    return Object.entries(novel?.chapters ?? {})
        .filter(([k]) => Number.isInteger(Number(k)) && Number(k) >= 1 && live.has(Number(k)))
        .map(([k, rec]) => ({
            no: Number(k),
            chars: intOrNull(rec?.chars),
            latest: intOrNull(rec?.latest),
            summary: typeof rec?.summary === 'string' ? rec.summary : '',
        }))
        .sort((a, b) => a.no - b.no);
}

function progressOf(novel) {
    const rows = chapterRows(novel);
    const maxChapter = rows.reduce((m, r) => Math.max(m, r.no), 0);
    const present = new Set(rows.map((r) => r.no));
    const missing = [];
    for (let n = 1; n < maxChapter; n += 1) {
        if (!present.has(n)) missing.push(n);
    }
    const chars = rows.reduce((sum, r) => sum + (r.chars ?? 0), 0);
    return {
        chapterCount: rows.length,
        maxChapter,
        nextChapter: maxChapter + 1,
        missingChapters: missing,
        totalChars: chars,
        avgChars: rows.length > 0 ? Math.round(chars / rows.length) : 0,
    };
}

function outlineOf({ bookOutline, chapterTexts, chapter }) {
    if (typeof bookOutline !== 'string' || bookOutline.trim() === '') {
        return { present: false, total: 0, active: 0, overdue: 0, upcoming: 0, missedTerms: [] };
    }
    const ledger = milestoneLedger({ bookOutline, chapter, chapters: chapterTexts });
    const missedTerms = [...new Set(ledger.overdue.flatMap((r) => r.missed ?? []))].slice(0, 10);
    return {
        present: true,
        total: ledger.total,
        active: ledger.active.length,
        overdue: ledger.overdue.length,
        upcoming: ledger.upcoming.length,
        missedTerms,
    };
}

function proposalsOf(proposals) {
    const rows = Array.isArray(proposals) ? proposals : [];
    const count = (status) => rows.filter((p) => p?.status === status).length;
    return {
        total: rows.length,
        pending: count('pending'),
        superseded: count('superseded'),
        missing: rows.filter((p) => p?.missing === true).length,
        top: rows.filter((p) => p?.status === 'pending' || p?.missing === true).slice(0, 5)
            .map((p) => ({ id: p.id, chapter: intOrNull(p.chapter), missing: p.missing === true, reason: p.reason ?? '' })),
    };
}

/**
 * 漂移体检读数：横向体检（xray 题材词段漂）+
 * 招牌动作密度曲线（承诺书「## 招牌动作」段，量「越写越窄」）。纯函数，io 在路由完成。
 *   · xray：词表缺省取承诺书「可核验条款」关键词并集（本书自己的题材词，不套通用表）；
 *     `keywords` 显式覆盖（与 check --fullscan 的 xrayKeywords 同一通道：同一套词表逻辑
 *     两个入口不分裂）；无词表（没条款又没显式给词）→ xray.available=false（整块省略，旧书零回归）。
 *   · signatureAction：读承诺书「## 招牌动作」段第一条；没声明 → available=false（零回归）。
 * @returns {{ xray: object, signatureAction: object, keywords:string[] }}（两块都有 available 字段，面板据此整块省略；
 *   keywords 是实际喂给 xray 的词表——面板可据此显示「词表来自条款/显式」）
 */
export function driftReadout({ chapterTexts = [], promiseText = '', keywords = null } = {}) {
    const rows = (Array.isArray(chapterTexts) ? chapterTexts : [])
        .filter((c) => c && Number.isInteger(c.n) && typeof c.text === 'string');
    const segRows = rows.map((r) => ({ no: r.n, text: r.text }));
    const pTerms = parsePromiseTerms(promiseText ?? '').terms;
    const xrayKw = Array.isArray(keywords)
        ? keywords.map((k) => String(k)).filter((k) => k !== '')
        : [...new Set(pTerms.flatMap((t) => t.keywords))];
    const xray = xrayDrift(segRows, xrayKw);
    const sig = parseSignatureActions(promiseText ?? '').actions[0] ?? null;
    const signatureAction = signatureActionCurve(segRows, sig ?? {});
    return {
        keywords: xrayKw,
        xray: {
            available: xray.available === true,
            baseline: xray.baseline,
            segments: xray.segments.map((s) => ({ from: s.from, to: s.to, density: s.density })),
            drifted: xray.drifted,
        },
        signatureAction: {
            available: signatureAction.available === true,
            baseline: signatureAction.baseline,
            minDensity: signatureAction.minDensity,
            segments: signatureAction.segments.map((s) => ({ from: s.from, to: s.to, density: s.density })),
            belowFloor: signatureAction.belowFloor,
            collapsed: signatureAction.collapsed,
        },
    };
}

/**
 * 进度阶梯读数（`lib/ladders.js` 台账 → 驾驶舱「下一步」判断）。
 * 时点用**已写最大章**（progress.maxChapter）：报告「该走没走」的当前状态，
 * 不替作者判该不该补登记（report-only，同 milestone 欠账的口径）。
 * 畸形行滤出（validLadderRow）——台账被手编坏不拖累驾驶舱。
 */
function laddersOf(ladderLines, chapter) {
    const valid = (Array.isArray(ladderLines) ? ladderLines : []).filter(validLadderRow);
    const status = ladderStatusAt(valid, chapter);
    const flagged = status.filter((s) => s.issues.length > 0);
    return {
        present: valid.length > 0,
        lines: valid.length,
        overdue: status.filter((s) => s.overdue !== null).length,
        stalled: status.filter((s) => s.stalled).length,
        flagged: flagged.slice(0, 6).map((s) => ({ name: s.name, issues: s.issues.slice(0, 2) })),
    };
}

function actionsOf(d) {
    const out = [];
    if (d.quality.errors > 0) {
        out.push({ level: 'danger', action: 'repair', text: `全书体检有 ${d.quality.errors} 处硬伤——先跑 novel_project check/repair，再继续写。` });
    }
    if (d.proposals.missing > 0) {
        out.push({ level: 'danger', action: 'proposals', text: `${d.proposals.missing} 条提案索引缺文件——面板打开会失败，先对账。` });
    }
    if (d.progress.missingChapters.length > 0) {
        const head = d.progress.missingChapters.slice(0, 5).join('、');
        out.push({ level: 'warn', action: 'repair', text: `章号断档：第 ${head} 章缺失——先确认是有意删章还是文件漏落盘。` });
    }
    if (!d.outline.present) {
        out.push({ level: 'warn', action: 'outline', text: `全书大纲缺失——先 save_book，再对第 ${d.progress.nextChapter} 章 align。` });
    } else if (d.outline.total === 0) {
        out.push({ level: 'warn', action: 'outline', text: '全书大纲没有可解析的卷规划节点——检查卷头/条目章号格式。' });
    } else if (d.outline.overdue > 0) {
        out.push({ level: 'warn', action: 'align', text: `里程碑有 ${d.outline.overdue} 个欠账候选（${d.outline.missedTerms.slice(0, 4).join('、') || '详见台账'}）——写下一章前核对是否收账或改大纲。` });
    }
    if (d.ladders.present && (d.ladders.overdue > 0 || d.ladders.stalled > 0)) {
        const name = d.ladders.flagged[0]?.name ?? '进度线';
        out.push({ level: 'warn', action: 'ladder', text: `进度阶梯有 ${d.ladders.overdue + d.ladders.stalled} 处「该走没走」（${name} 等 ${d.ladders.flagged.length} 线点名）——先 ladder_check 核对，再 ladder_reach 补登记实绩或改计划。` });
    }
    if (d.quality.warnings > 0) {
        out.push({ level: 'warn', action: 'check', text: `全书体检有 ${d.quality.warnings} 条警告——写前扫一遍，避免旧账滚成硬伤。` });
    }
    if (d.proposals.pending > 0) {
        out.push({ level: 'info', action: 'proposals', text: `${d.proposals.pending} 条待批准提案——应用是用户主权动作，先看全文再决定。` });
    }
    if (d.diagnosis.issueCount > 0 && d.progress.chapterCount <= 3) {
        out.push({ level: 'info', action: 'diagnose', text: `黄金三章有 ${d.diagnosis.issueCount} 条结构建议——开篇期优先处理钩子/冲突。` });
    }
    if (out.length === 0) {
        out.push({ level: 'ok', action: 'write', text: `基础信号健康——写第 ${d.progress.nextChapter} 章前仍要 novel_outline align。` });
    }
    return out.slice(0, 6);
}

function platformReviewSummary(rows = []) {
    const reviews = rows.filter((r) => r && typeof r === 'object');
    if (reviews.length === 0) {
        return {
            available: false, platform: '', name: '', scanned: 0,
            errors: 0, warnings: 0, passed: 0, avgScore: 0, topIssues: [],
        };
    }
    const errors = reviews.reduce((n, r) => n + (r.errorCount ?? 0), 0);
    const warnings = reviews.reduce((n, r) => n + (r.warningCount ?? 0), 0);
    const passed = reviews.filter((r) => r.passed === true).length;
    const scored = reviews.filter((r) => Number.isFinite(r.score));
    const avgScore = scored.length > 0
        ? Math.round(scored.reduce((n, x) => n + x.score, 0) / scored.length)
        : 0;
    const topIssues = [];
    for (const level of ['error', 'warn']) {
        for (const r of reviews) {
            for (const c of r.checks ?? []) {
                if (c.ok !== false || c.level !== level) continue;
                topIssues.push({
                    chapter: r.chapter, key: c.key, label: c.label, level,
                    value: c.value, target: c.target, advice: c.advice,
                });
                if (topIssues.length >= 8) {
                    return {
                        available: true, platform: r.platform, name: r.name,
                        scanned: reviews.length, errors, warnings, passed, avgScore, topIssues,
                    };
                }
            }
        }
    }
    return {
        available: true, platform: reviews[0]?.platform ?? '', name: reviews[0]?.name ?? '',
        scanned: reviews.length, errors, warnings, passed, avgScore, topIssues,
    };
}

/**
 * @param {object} o
 * @param {object} o.novel novel.json
 * @param {string} [o.bookOutline] 全书大纲正文
 * @param {Array<{n:number,text:string}>} [o.chapterTexts] 已写正文
 * @param {object} [o.continuity] validateContinuity 结果
 * @param {Array} [o.healthIssues] 存储健康 issue
 * @param {object} [o.diagnosis] 黄金三章诊断
 * @param {Array} [o.proposals] listProposals().proposals
 * @param {{platform:string,charMin:number,charMax:number,charSource:string}} [o.charConfig]
 */
export function buildDashboard(o = {}) {
    const novel = o.novel ?? {};
    const drift = o.drift ?? null;
    const progress = progressOf(novel);
    const continuity = o.continuity ?? { ok: true, stats: { errors: 0, warnings: 0 } };
    const healthRows = Array.isArray(o.healthIssues) ? o.healthIssues : [];
    const diagnosis = o.diagnosis ?? { issues: [], overall: '—' };
    const dash = {
        progress,
        ...(drift ? { drift } : {}),
        quality: {
            errors: intOrNull(continuity?.stats?.errors) ?? 0,
            warnings: intOrNull(continuity?.stats?.warnings) ?? 0,
            storageIssues: healthRows.length,
            topIssues: (continuity?.issues ?? []).slice(0, 5).map((x) => ({
                severity: x.severity, code: x.code, where: x.where, message: x.message,
            })),
        },
        // 质量债（novel.json.quality.debts 的面板视图）：面板此前只显示体检计数，
        // 看不见「哪章欠了什么账」——硬债复核清单（作者核对后「已核对，结清」）没有落点。
        // 封顶 12 章 × 4 条（全量在 novel_quality view），渲染层按级别着色 + 每章一个结清按钮。
        debts: (() => {
            const view = bookQualityView(novel);
            return {
                total: view.total,
                byLevel: view.byLevel,
                actionable: view.actionable,
                chapters: view.chapters.slice(0, 12).map((c) => ({
                    chapter: c.chapter,
                    level: c.level,
                    items: c.items.slice(0, 4).map((it) => ({ code: it.code, level: it.level, message: it.message })),
                })),
            };
        })(),
        outline: outlineOf({
            bookOutline: o.bookOutline,
            chapterTexts: o.chapterTexts ?? [],
            chapter: progress.nextChapter,
        }),
        diagnosis: {
            overall: diagnosis?.overall ?? '—',
            issueCount: Array.isArray(diagnosis?.issues) ? diagnosis.issues.length : 0,
            issues: (diagnosis?.issues ?? []).slice(0, 5),
        },
        platform: {
            id: typeof o.charConfig?.platform === 'string' ? o.charConfig.platform : '',
            charMin: intOrNull(o.charConfig?.charMin),
            charMax: intOrNull(o.charConfig?.charMax),
            source: o.charConfig?.charSource ?? 'config',
        },
        proposals: proposalsOf(o.proposals),
        // 进度阶梯读数（台账 `o.ladders`，时点 = 已写最大章）：「该走没走」的当前状态。
        ladders: laddersOf(o.ladders, progress.maxChapter),
    };
    dash.platformReview = platformReviewSummary(o.platformReviews);
    dash.actions = actionsOf(dash);
    if (dash.platformReview.available && (dash.platformReview.errors > 0 || dash.platformReview.warnings > 0)) {
        const label = [
            dash.platformReview.errors > 0 ? `${dash.platformReview.errors} 条硬伤` : '',
            dash.platformReview.warnings > 0 ? `${dash.platformReview.warnings} 条警告` : '',
        ].filter(Boolean).join('、');
        dash.actions.unshift({
            level: dash.platformReview.errors > 0 ? 'warn' : 'info',
            action: 'review',
            text: `${dash.platformReview.name}审稿命中 ${label}——先看抽样结果，再决定改稿还是继续写。`,
        });
    }
    dash.readiness = dash.quality.errors > 0 || dash.proposals.missing > 0
        ? 'blocked'
        : dash.quality.warnings > 0 || dash.outline.overdue > 0 || !dash.outline.present
            || (dash.platformReview.available && dash.platformReview.errors > 0)
            ? 'attention'
            : 'ready';
    return dash;
}
