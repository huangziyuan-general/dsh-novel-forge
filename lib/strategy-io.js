// lib/strategy-io.js — 战略蓝图的 io 编排层（判定在 lib/strategy.js 纯函数）。
//
// 工具面（novel_outline strategy_*）与 REST 人通道（面板批准蓝图）共用这一份，
// 同 outline-approve / project-gates 的纪律：抄第二份必在批准口径上漂移。
// 单一真相 = 大纲/战略蓝图.json；大纲/战略蓝图.md 是渲染副本（人读），
// 每次保存/批准/复盘后重渲染，手改 MD 不回流（改蓝图走 strategy_save）。

import { normalizeBlueprint, validateBlueprint, renderBlueprintMarkdown, reviewReport, blueprintSkeleton } from './strategy.js';
import { resolveStrategyTemplate } from './strategy-templates.js';
import { audit } from './tools/common.js';

/** 读蓝图 + 完整性判定（ladders 传入做覆盖核对；读不到按不存在处理）。 */
export async function loadStrategy(io, p, { ladders = null, template = null } = {}) {
    const raw = await io.readJson(p.strategy).catch(() => null);
    const bp = normalizeBlueprint(raw);
    const check = validateBlueprint(bp, { ladders, template });
    return { bp, check };
}

/** 落盘蓝图 JSON + 重渲染 MD 副本。 */
export async function saveStrategy(io, p, bp, { ladders = null, template = null } = {}) {
    const check = validateBlueprint(bp, { ladders, template });
    await io.writeJson(p.strategy, bp);
    await io.writeText(p.strategyDoc, renderBlueprintMarkdown(bp, check));
    return check;
}

/**
 * 保存蓝图草稿。已批准蓝图被模型面覆盖 = 松动已生效的战略决策：
 * requireHumanProject 开着时拒绝（与承诺书覆盖同档），人通道（actor='user'）恒可用。
 * 内容变化即回到 draft（批准挂内容，不挂文件存在性——同细纲指纹纪律）。
 */
export async function saveStrategyDraft({ io, p, book, raw, actor, requireHumanProject = false, ladders = null, template = null }) {
    const { bp: existing } = await loadStrategy(io, p, { ladders });
    if (existing?.status === 'approved' && actor !== 'user' && requireHumanProject === true) {
        throw new Error('本书 requireHumanProject 已开：战略蓝图已批准，覆盖是人工动作——模型工具面不再放行。请在锻炉面板改蓝图，或先由作者在设置里关闭「阶段改动必须人工」。');
    }
    const bp = normalizeBlueprint(raw);
    if (bp === null) throw new Error('strategy 不是合法的蓝图对象（JSON 对象：totalChapters/ending/volumes/arcTargets/rhythm）');
    const now = new Date().toISOString();
    bp.status = 'draft';
    bp.approvedBy = null;
    bp.approvedAt = null;
    bp.updatedAt = now;
    // 复盘记录是机器状态不是战略决策：保存草稿不清掉（清掉 = 复盘检查点可被保存动作绕过）。
    bp.lastReviewChapter = existing?.lastReviewChapter ?? bp.lastReviewChapter ?? 0;
    bp.lastReview = existing?.lastReview ?? bp.lastReview ?? null;
    const check = await saveStrategy(io, p, bp, { ladders, template });
    await audit(io, p, 'strategy/save', {
        complete: check.complete, problems: check.problems.length, volumes: bp.volumes.length,
    }, actor);
    return { bp, check };
}

/** 批准蓝图。不完整的蓝图不许批准（批准一个排不满的盘子 = 给裸奔盖章）。 */
export async function approveStrategy({ io, p, book, actor, ladders = null, template = null }) {
    const { bp, check } = await loadStrategy(io, p, { ladders, template });
    if (bp === null) throw new Error('战略蓝图不存在——先 novel_outline strategy_save 存一份草稿再批准');
    if (!check.complete) {
        throw new Error(`战略蓝图不完整，不能批准：${check.problems.join('；')}`);
    }
    bp.status = 'approved';
    bp.approvedBy = actor;
    bp.approvedAt = new Date().toISOString();
    bp.updatedAt = bp.approvedAt;
    await saveStrategy(io, p, bp, { ladders, template });
    await audit(io, p, 'strategy/approve', { volumes: bp.volumes.length, totalChapters: bp.totalChapters }, actor);
    return { bp, check };
}

/** 复盘：生成计划 vs 实际对账并落 lastReview（检查点清零靠它，不靠口头说复盘过）。 */
export async function runStrategyReview({ io, p, book, novel, actor, ladders = [], foreshadows = [], template = null }) {
    const { bp } = await loadStrategy(io, p, { ladders, template });
    const report = reviewReport(bp, { novel, ladders, foreshadows });
    if (bp !== null) {
        bp.lastReviewChapter = report.maxWritten;
        bp.lastReview = { at: new Date().toISOString(), chapter: report.maxWritten, lines: report.lines };
        bp.updatedAt = bp.lastReview.at;
        await saveStrategy(io, p, bp, { ladders, template });
    }
    await audit(io, p, 'strategy/review', { chapter: report.maxWritten }, actor);
    return { bp, report };
}

/**
 * 旧书蓝图骨架生成：从全书大纲卷头 + 弧线账本确定性抽骨架存为草稿。
 * 已有蓝图时拒绝（骨架会盖掉已填的战略决策——要重排先删蓝图文件或 strategy_save 修订）。
 */
export async function backfillStrategy({ io, p, book, novel, actor }) {
    const existing = await io.readJson(p.strategy).catch(() => null);
    if (existing !== null) {
        throw new Error('战略蓝图已存在，骨架生成不覆盖已填内容——修订走 strategy_save；确要从骨架重来，先手动删除 大纲/战略蓝图.json');
    }
    const [bookOutline, ladders, arcs] = await Promise.all([
        io.readText(p.bookOutline).catch(() => null),
        io.readJson(p.ladders).catch(() => []),
        io.readJson(p.arcs).catch(() => []),
    ]);
    const template = resolveStrategyTemplate({ genre: novel?.genre ?? '', platform: novel?.platform ?? '' });
    const { blueprint, sources, notes } = blueprintSkeleton({
        bookOutline: bookOutline ?? '', novel: novel ?? {}, arcs: Array.isArray(arcs) ? arcs : [], template,
    });
    const { bp, check } = await saveStrategyDraft({
        io, p, book, raw: blueprint, actor, ladders: Array.isArray(ladders) ? ladders : [], template,
    });
    await audit(io, p, 'strategy/backfill', { volumes: bp.volumes.length, sources }, actor);
    return { bp, check, sources, notes };
}
