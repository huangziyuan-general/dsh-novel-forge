// lib/project-gates.js — 项目面「松动闸门」单一实现（闸门收紧 C）。
//
// 归属同 lib/outline-approve.js：io 编排层，放中立模块是因为**模型工具面与 REST 人通道共用
// 这一份**——抄第二份必在「审计 actor 口径 / 版本守卫 / 章号闸」上漂移（AGENTS 不变量 1 纪律）。
//
// C 档管的是「同一个模型可自设的松动闸门一族」，与 B（细纲 approve）同一病根：
// 被约束者自己松闸门。设计取舍（用户钦定「一步到位」+ 不砍主流程）：
//   · 总开关 config.requireHumanProject（默认开，面板设置页可关）：开着时模型工具面的**松动半**拒绝——
//     ① set_stage（整体，阶段纠错/重置口）、② phase 的 force 半（绕过入场条件）、
//     ③ promise_template 的覆盖半（force 覆盖已有承诺书）、④ foreshadow_payoff 的 force 半
//     （豁免回收证据校验）；基础半（phase 无 force 推进 / 新承诺书生成 / 证据校验回收）照旧。
//   · 人通道恒可用：下面四个共享函数（actor:'user'）供 REST 端点调用；开关只锁模型面。
//   · MCP 独立通道不读宿主默认，靠环境变量 opt-in——无人面板时不锁死，同 B 的边界。

import { resetStage } from './gate.js';
import { enterPhase, phaseBoard } from './phases.js';
import { updateJson } from './fsio.js';
import { audit } from './tools/common.js';
import { genrePromiseTemplate } from './reader-promises.js';
import { foreshadowPayoff } from './ledger.js';
import { progressOf } from './rollback-tx.js';

/**
 * ① 阶段重置（set_stage 单一实现）：显式重置/纠正口（advanceStage 只前进、无撤回口）。
 * updateJson 版本守卫 + resetStage（未知阶段抛非版本类错误照冒）。
 * @returns {string} 归一后的阶段 id（novel.stage 实际落库值）
 */
export async function setStageGate({ io, p, book, stage, actor }) {
    let result = null;
    await updateJson(io, p.meta, (latest) => {
        if (!latest || typeof latest !== 'object') return undefined;
        resetStage(latest, stage);
        latest.updatedAt = new Date().toISOString();
        result = latest.stage;
        return { value: latest };
    });
    if (result === null) throw new Error(`阶段设置未落盘：书目不存在或无变化（${book}）`);
    await audit(io, p, 'project/set_stage', { stage: result }, actor);
    return result;
}

/**
 * ② 阶段推进（phase 单一实现，含 force 半）：enterPhase + 越过前置记 skipped + 看板。
 * force=false 时入场条件不满足返回 res.ok=false（模型面据此抛「确要强行推进用 force」）；
 * force=true 直接越过（audit 记 phase/forced，actor='user' 留痕）。
 * @returns {{ stage: string, res: object, board: Array }} board 已映射为回执行
 */
export async function enterPhaseGate({ io, p, book, stage, force, facts, actor, boardMap }) {
    let res = null;
    let board = null;
    await updateJson(io, p.meta, (latest) => {
        if (!latest || typeof latest !== 'object') return undefined;
        const r = enterPhase(latest, stage, { force: force === true, facts, actor });
        if (!r.ok) throw new Error(r.reason + '\n（确要强行推进用 force，将记入审计）');
        res = r;
        latest.updatedAt = new Date().toISOString();
        board = phaseBoard(latest, facts).map(boardMap);
        return { value: latest };
    });
    if (res === null) throw new Error(`阶段推进未落盘：书目不存在或无变化（${book}）`);
    await audit(io, p, res.forced ? 'phase/forced' : 'phase/enter', { phase: res.phase, missing: res.missing }, actor);
    return { stage: res.phase, res, board };
}

/**
 * ③ 承诺书模板生成/覆盖（promise_template 单一实现）：模板承诺书 + 结构化清单落盘。
 * existing 非空且 !allowOverwrite → 抛错（模型面不带 force 不许覆盖已有承诺书）；
 * 人通道 allowOverwrite 恒 true。
 * 注：template 本身不另落旧版快照（与模型面原实现同口径——覆写前旧全文若重要，
 * 走 novel_project promise 自由写路径才有 promise_revisions / promise_restore 修订史）。
 * @returns {object} 与 novel_project promise_template 回执同形状
 */
export async function applyPromiseTemplate({ io, p, book, novel, genre, allowOverwrite, actor }) {
    const existing = await io.readTextWithVersion(p.promise);
    const hasExisting = (existing.text ?? '').trim() !== '';
    if (hasExisting && !allowOverwrite) {
        throw new Error('故事承诺书已存在；确认覆盖时请走人工通道（或开关未开时传 force:true）');
    }
    const template = genrePromiseTemplate(genre ?? novel.genre);
    await io.writeTextAtVersion(p.promise, `${template.markdown}\n`, existing.version);
    const promiseTemplate = { genre: template.genre, label: template.label, items: template.items };
    await io.writeJson(p.readerPromises, { schemaVersion: 1, ...promiseTemplate });
    await audit(io, p, 'promise/template', { genre: template.genre, itemCount: template.items.length, overwritten: hasExisting }, actor);
    return {
        book, action: 'promise_template', promise: template.markdown, hasPromise: true, promiseTemplate,
        next: `已生成「${template.label}」承诺清单${hasExisting ? '（覆盖旧版，修订历史可 restore）' : ''}；可用 promise_review 复核最近三章，复核只给建议、不阻断写作。`,
    };
}

/**
 * ④ 伏笔回收·强制（foreshadow_payoff force 半单一实现）：豁免回收证据校验的登记通道。
 * 章号闸**不豁免**（回收章必须在已写章节——绕过它=整道证据闸失效），正文读取路径收口同模型面。
 * @returns {Array} 回收后的伏笔台账
 */
export async function payoffForeshadowForced({ io, p, book, novel, id, chapter, actor }) {
    const maxWrittenNow = progressOf(novel);
    if (chapter > maxWrittenNow) {
        throw new Error(`伏笔回收章第${chapter}章尚未写（全书已写到第${maxWrittenNow}章）——回收必须落在已经有正文的章节`);
    }
    let foreshadows = [];
    await updateJson(io, p.foreshadows, (cur) => {
        const next = foreshadowPayoff(Array.isArray(cur) ? cur : [], id, chapter);
        foreshadows = next;
        return { value: next };
    });
    await audit(io, p, 'foreshadow/payoff_forced', { chapter, id }, actor);
    return foreshadows;
}

/**
 * ⑤ 破坏性/还原类动作守卫：backup_restore / trash_purge / rollback 执行 /
 * rollback_cancel / promise_restore——这类动作把书状态整体拨回旧点或永久删除，
 * 与松动闸门同族（被约束者不能自批）。requireHumanProject 开着时模型面拒绝，
 * 作者在面板操作或关开关；只读半（backups/trash 列表、rollback dryRun 计划）照旧。
 */
export function assertDestructiveAllowed(config, actionLabel) {
    if (config?.requireHumanProject === true) {
        throw new Error(
            `本书 requireHumanProject 已开：${actionLabel}是人工动作——模型工具面不再放行。`
            + '请作者在锻炉面板操作，或在设置里关闭「阶段改动必须人工」后重试。',
        );
    }
}
