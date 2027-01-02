// lib/tools/outline-tool.js — novel_outline（全书大纲 / 分章细纲 / 细纲批准门禁）。
// 从 project-tools.js 按工具拆出；schema 与描述原样保留。

import { createHash } from 'node:crypto';
import { defineTool } from './define-tool.js';
import { pathsFor, platformLimitsText, effectiveCharConfig, charConfigSourceLabel, chapterRelPath } from '../store.js';
import { assertBookName, createFsio, isVersionConflict, sessionCwd, updateJson } from '../fsio.js';
import { audit, requireBook, textBlock } from './common.js';
import { outlineCapacityEstimate, sceneCharBudget, outlineContractCheck, outlineSelfConflicts, SCENE_BASE_CHARS, SCENE_BEAT_CHARS } from '../gate-metrics.js';
import { volumeSection, outlineDivergence } from '../gate.js';
import { chapterCharTarget } from '../audit.js';
import { contractFor } from '../scene-contract.js';
import { milestoneLedger, formatLedger } from '../milestone.js';
import { alignCheck } from '../outline-align.js';
import { appendRevision, getRevision, revisionViews } from '../promise-revisions.js';
import { anchorDiff, renderAnchorDiffSummary } from '../anchor-diff.js';
import { readChapterTexts, readChapterOutlines } from '../chapter-io.js';
import { parseChapterFileName } from '../versioning.js';
import { approveOutline } from '../outline-approve.js';
import { appendOutlineLog, outlineLogRows } from '../outline-log.js';
import { loadStrategy, saveStrategyDraft, approveStrategy, runStrategyReview, backfillStrategy } from '../strategy-io.js';
import { resolveStrategyTemplate, suggestVolumeSplit } from '../strategy-templates.js';

export function defineOutlineTool(ctx, config) {
    // 字数目标由 config 现算（单一真相：细纲 / 写前简报 / 批量起草共用 chapterCharTarget）。
    const charsTarget = chapterCharTarget(config);
    return defineTool({
        name: 'novel_outline',
        description: `大纲与细纲：save_book 存全书大纲；**align 生成细纲前必调——读取全书大纲对应卷段，输出「第N章对齐哪个大纲节点」+ 里程碑台账（本卷节点是否兑现、有无逾期未付的欠账）；align 的结论要落到细纲里，否则细纲会脱离大纲自行漂移**；save_chapter 保存第N章细纲；approve 批准该章细纲——未批准的章节 novel_write_chapter 会直接拒绝（阶段门禁）。`
            + `本章字数默认 ${config.minChapterChars}–${config.maxChapterChars} 字、目标 ${charsTarget} 字左右——细纲里请照写这个数字，不要自己另定（自定的目标与机审下限打架时以机审为准）；**本书若设了自定义区间或投放平台，以 save_chapter 回执「本章字数」行给的数字为准**（它按「本书自定义 > 平台口径 > 插件默认」现算，与写章门禁同源）。`
            + `字数区间的来源：用户在锻炉面板或 novel_project action=chars 设的每章字数（最优先）；没设则用 novel_project action=platform 选的平台（${platformLimitsText()}）；都没设才是上面的默认值。建议落在区间中段、别贴顶线（超顶线是完读率杀手，会被打回）。`
            + `细纲要写得够：只给少量场景会锁死全章字数上限（单场景约 480 字），场景数连下限都撑不到时 save_chapter 会直接驳回并要求拆场景。`
            + `新建的书默认 outlineContract=strict：细纲必须含「## 本章必写场景」段（行式「- 标题：描述」，每场景 3–5 个拍；**描述必须是正文里逐字出现的短语**——拍写在场景行内的「（拍：…）」括号里，或场景行下方的「拍：…」独立行，两种都认；拍只是节拍提示不参与正文匹配，「：」前的摘要短语才要逐字出现在正文），缺段/有段无条目直接驳回；存量旧书 warn 档不拒稿但会留痕提示补段。`
            + `细纲还须含一行「对齐：卷X · <卷段节点>」（「## 本章定位 / ## 全书大纲对齐」段标题式同认）且命中本章所在卷——这是细纲引用全书大纲卷段的机器锚点，缺行/写错卷在 strict 档 save_chapter 与 approve 直接驳回（存量书 warn 档留痕不拒）；先跑 align 拿报告再落这行。` + `长线战略层：strategy_save 存战略蓝图草稿（卷表/弧线终点/节奏参数，JSON 见 strategy 参数说明）；strategy_check 查完整性与覆盖缺口；strategy_approve 批准蓝图（requireHumanProject 开着时模型面拒绝，走面板人工批准；不完整的蓝图不许批准）；strategy_review 做计划 vs 实际复盘并落检查点（每卷末或每 30 章跑一次，超期未复盘写章记 major 债）；strategy_backfill 给旧书从全书大纲卷头+弧线账本确定性抽蓝图骨架存草稿（已有蓝图时拒绝覆盖，战略字段留空待填，节奏/平台节点按本书题材与平台模板套用）；strategy_template 查本书题材/平台的战略模板（节奏参数/常见卷长/爽点类型/平台节点，给 total_chapters 还排建议卷表——立蓝图前先看它，数值是经验起点可改）。新书 strategyGate=block 时无完整已批准蓝图拒写正文。`,
        parameters: {
            action: { type: 'string', required: true, enum: ['save_book', 'save_chapter', 'approve', 'align', 'outline_revisions', 'outline_restore', 'outline_log', 'strategy_save', 'strategy_check', 'strategy_approve', 'strategy_review', 'strategy_backfill', 'strategy_template'], description: 'save_book 存全书大纲（覆盖已有大纲时旧版自动进修订历史）；align 读取全书大纲对应卷段、输出第N章对齐的节点与里程碑台账（细纲生成前调用）；save_chapter 存第N章细纲（文本有变化时自动落一行细纲留痕）；approve 批准第N章细纲；outline_revisions 看大纲修订历史（有哪些旧版）；outline_restore 把某版旧全文写回（改错了回到上一版）；outline_log 查细纲留痕（谁在什么时候存/批准过、两版之间改了哪几行——「save 之后手改过细纲」的机器证据，drift=true 的行带增删行清单）。' },
            v: { type: 'integer', description: 'outline_restore：要回退到的旧版本号（见 outline_revisions 列出的 v）。' },
            book: { type: 'string', required: true, description: '书目名。' },
            chapter: { type: 'integer', description: 'save_chapter / approve / align 必填：章号。outline_log 可选：只看某章的留痕（缺省=全书最近 N 条）。' },
            outline: { type: 'string', description: 'save_book / save_chapter 必填：Markdown 正文。' },
            full: { type: 'boolean', description: 'outline_log：true 时每行带上**该行自己的**全文基线（save 行存旧全文；看「改前样子」就取该章倒数第二行）。缺省 false（紧凑，不灌上下文）。' },
            limit: { type: 'integer', description: 'outline_log：最多回几条（缺省 20，上限 100），取最晚的 N 条。' },
            strategy: { type: 'string', description: 'strategy_save 必填：战略蓝图 JSON 字符串。形状：{totalChapters:预计总章数, ending:"终局/主线问题", volumes:[{name,from,to,goal,opponent,map,payoffType,climax,protagonistFrom,protagonistTo}], arcTargets:[{character,dimension,from,to,volume}], rhythm:{climaxEvery:每几章一小高潮,maxFlatRun:连续平淡上限}, milestones:[{chapter:章号,label:节点说明}]（可选：平台节点，strategy_template 返回的 milestones 可原样填入；保存时缺省会清空已有节点）}。卷章位须从第1章连续排到预计总章数。' },
            total_chapters: { type: 'integer', description: 'strategy_template 可选：预计总章数，给了就按模板卷长排建议卷表章位。' },
            genre: { type: 'string', description: 'strategy_template 可选：题材覆盖（缺省用本书题材），如 玄幻/悬疑/言情。' },
            platform: { type: 'string', description: 'strategy_template 可选：平台覆盖（缺省用本书平台），qidian/fanqie/jjwxc/qimao/feilu。' },
        },
        output: {
            schema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                    book: { type: 'string', required: true },
                    action: { type: 'string', required: true },
                    chapter: { type: 'integer' },
                    path: { type: 'string' },
                    approved: { type: 'boolean' },
                    // 批准通道归属（闸门收紧 B）：'tool'（模型工具链自批）/ 'panel'（REST 人通道）。
                    // 与 novel.json.approvals.outlineVia 同源，看板「自批占比」按它统计。
                    via: { type: 'string' },
                    note: { type: 'string' },
                    // outline_restore 回执带 v（回退目标版号）；outline_revisions / outline_restore
                    // 带 next（下一步指引）——漏声明即真机 INVALID_TOOL_OUTPUT（additionalProperties:false）。
                    v: { type: 'integer' },
                    next: { type: 'string' },
                    // 锚点改写留痕（major 才带，键本身可选）：覆盖已有大纲且结构 diff 命中
                    // 强信号时出——「尺子被搬走」在回执与 audit（outline/save_book 的
                    // anchorMajor/anchorNote）里可见，首写与正常小改全静默。
                    outlineRevision: { type: 'object', additionalProperties: false, properties: {
                        v: { type: 'integer' },
                        revisions: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
                            v: { type: 'integer', required: true },
                            at: { type: 'string' },
                            chars: { type: 'integer' },
                            source: { type: 'string' },
                            note: { type: 'string' },
                        } } },
                    } },
                    restored: { type: 'object', additionalProperties: false, properties: {
                        v: { type: 'integer', required: true },
                        chars: { type: 'integer', required: true },
                    } },
                    anchorDiff: { type: 'object', additionalProperties: false, properties: {
                        major: { type: 'boolean', required: true },
                        charDelta: { type: 'number', required: true },
                        jaccard: { type: 'number', required: true },
                        volumes: { type: 'object', additionalProperties: false, properties: {
                            kept: { type: 'integer', required: true },
                            removed: { type: 'integer', required: true },
                            added: { type: 'integer', required: true },
                        } },
                        genreTerms: { type: 'object', additionalProperties: false, properties: {
                            lost: { type: 'array', items: { type: 'string' }, required: true },
                            gained: { type: 'array', items: { type: 'string' }, required: true },
                        } },
                        selfDeclared: { type: 'boolean', required: true },
                    } },
                    // 战略蓝图视图（strategy_* 四个动作）：完整性判定与批准状态。
                    strategy: { type: 'object', additionalProperties: false, properties: {
                        status: { type: 'string', required: true },
                        complete: { type: 'boolean', required: true },
                        problems: { type: 'array', required: true, items: { type: 'string' } },
                        warnings: { type: 'array', required: true, items: { type: 'string' } },
                        totalChapters: { type: 'integer' },
                        volumes: { type: 'integer', required: true },
                        lastReviewChapter: { type: 'integer', required: true },
                    } },
                    // 题材/平台战略模板（strategy_template）：经验起点，非官方规则。
                    template: { type: 'object', additionalProperties: false, properties: {
                        genre: { type: 'string', required: true },
                        genreLabel: { type: 'string', required: true },
                        platform: { type: 'string', required: true },
                        platformLabel: { type: 'string', required: true },
                        rhythm: { type: 'object', additionalProperties: false, properties: {
                            climaxEvery: { type: 'integer', required: true },
                            maxFlatRun: { type: 'integer', required: true },
                        } },
                        volumeChapters: { type: 'array', items: { type: 'integer' } },
                        payoffTypes: { type: 'array', items: { type: 'string' } },
                        arcDimensions: { type: 'array', items: { type: 'string' } },
                        milestones: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
                            chapter: { type: 'integer', required: true },
                            label: { type: 'string', required: true },
                        } } },
                        suggestedVolumes: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
                            name: { type: 'string', required: true },
                            from: { type: 'integer', required: true },
                            to: { type: 'integer', required: true },
                        } } },
                    } },
                    // 战略复盘报告（strategy_review）：计划 vs 实际对账行。
                    review: { type: 'object', additionalProperties: false, properties: {
                        chapter: { type: 'integer', required: true },
                        lines: { type: 'array', required: true, items: { type: 'string' } },
                    } },
                    // 细纲留痕（lib/outline-log.js，账本/outline-log.json 行视图）。
                    // outline_log 回执：total/corrupted/rows（最近 N 条，旧→新序）；
                    // 行内 drift/noBaseline/addedLines 等键全部可选（缺省=该形态不适用），
                    // full=true 时行多带一个 text（该行动作留存的全文基线；approve 行没有）。
                    outlineLog: { type: 'object', additionalProperties: false, properties: {
                        total: { type: 'integer', required: true },
                        corrupted: { type: 'integer', required: true },
                        rows: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
                            chapter: { type: 'integer', required: true },
                            at: { type: 'string', required: true },
                            via: { type: 'string', required: true },
                            kind: { type: 'string', required: true },
                            chars: { type: 'integer', required: true },
                            drift: { type: 'boolean' },
                            noBaseline: { type: 'boolean' },
                            truncated: { type: 'boolean' },
                            addedTotal: { type: 'integer' },
                            removedTotal: { type: 'integer' },
                            addedLines: { type: 'array', items: { type: 'string' } },
                            removedLines: { type: 'array', items: { type: 'string' } },
                            text: { type: 'string' },
                        } } },
                    } },
                },
            },
        },
        isConcurrencySafe: () => false,
        async execute(args, exec) {
            const book = assertBookName(args.book);
            const io = createFsio(ctx, exec, sessionCwd(exec));
            const p = pathsFor(book);
            // L11 修复：save_book / save_chapter 此前不查书是否存在——对不存在的书
            // 调用会静默写出幽灵目录。requireBook 先行（approve 本来就有）。
            const { novel } = await requireBook(io, book);
            // 本章字数区间按本书档位现算（自定义 > 平台 > 插件默认）：容量门禁与逐场景预算
            // 必须和写章链用同一个数字，否则细纲会照默认 2000 下限被要求拆场景，
            // 而实际门禁下限是 1500（或用户自定的值）——两处相反结论的另一张脸。
            const { config: effCfg, source: effSource } = effectiveCharConfig(config, novel);
            const effTarget = chapterCharTarget(effCfg);

            if (args.action === 'save_book') {
                if (!args.outline || args.outline.trim() === '') throw new Error('save_book 需要 outline 正文');
                const rel = p.bookOutline;
                // 锚点改写留痕（只留痕不拦截）：覆盖已有大纲时，先对旧/新两版做结构
                // diff（卷段 kept/removed/added、题材词群 lost/gained、字数变化率、方向性
                // 自申报词）——「尺子被搬走」从此在 audit 与回执里可见，不再是事后考古。
                // 首写（无旧文）与正常小改全静默，零回归。
                // 读时捕获版本（并发守卫）：大纲是门禁参照物，读-改-写必须带基线版本——
                // 'auto' 模式只是「stat 完立刻写」，窗口毫秒级，期间的并发改动会被静默覆盖。
                const { text: oldOutline, version: outlineVersion } = await io.readTextWithVersion(rel);
                const diff = anchorDiff({ oldText: oldOutline, newText: args.outline });
                // 大纲修订历史（与承诺书同一机制 lib/promise-revisions.js）：覆盖已有大纲时
                // 旧全文快照进台账（restore 走追加语义，历史只增长）。首写（无旧文）不落行。
                // ⚠ 快照必须**先落盘、失败即中止覆盖**（读时版本 + writeJsonAtVersion）：
                // 旧实现 .catch 吞掉写失败还照跑覆盖 → 旧大纲永久丢失，回执却宣称
                // 「已存修订历史、可 restore v=N」——要防的「改错不可逆」被自己放了进来。
                let outlineRevisionV = null;
                let outlineRevisionsList = null;
                if (oldOutline !== null && oldOutline.trim() !== '') {
                    const { value: cur, version } = await io.readJsonWithVersion(p.outlineRevisions);
                    const next = appendRevision(Array.isArray(cur) ? cur : [], oldOutline, { source: 'outline', at: new Date().toISOString() });
                    await io.writeJsonAtVersion(p.outlineRevisions, next, version); // 冲突/损坏 → 抛，live 大纲一字未动
                    outlineRevisionV = next[next.length - 1].v;
                    outlineRevisionsList = next;
                }
                // live 大纲：读时版本守卫写（期间被别人改过 → 响亮失败，不静默覆盖）
                try {
                    await io.writeTextAtVersion(rel, `${args.outline.trim()}\n`, outlineVersion);
                } catch (error) {
                    if (!isVersionConflict(error)) throw error;
                    throw new Error('全书大纲写入失败：期间被其他写入改动（版本冲突）——请重新读一遍大纲再写');
                }
                await audit(io, p, 'outline/save_book', {
                    chars: args.outline.length,
                    ...(diff.applicable ? { anchorOverwritten: true, anchorMajor: diff.major, ...(diff.major ? { anchorNote: renderAnchorDiffSummary(diff) } : {}) } : {}),
                });
                return {
                    book, action: 'save_book', path: rel,
                    ...(outlineRevisionV !== null ? { outlineRevision: { v: outlineRevisionV, revisions: revisionViews(outlineRevisionsList) } } : {}),
                    ...(diff.major ? { anchorDiff: { major: diff.major, charDelta: diff.charDelta, jaccard: diff.jaccard, volumes: diff.volumes, genreTerms: diff.genreTerms, selfDeclared: diff.selfDeclared }, note: `⚠️ ${renderAnchorDiffSummary(diff)}——方向性变更是作者权力，此提示只为让改动可见；旧版全文已存修订历史，改错了可回退：novel_outline outline_revisions 看历史 / outline_restore v=${outlineRevisionV} 回到上一版` } : {}),
                };
            }
            // outline_revisions —— 大纲修订历史（list 面）：看有哪些旧版、各自字数/来源/备注。
            // 紧凑视图不带全文（别把几百份大纲灌进上下文）；要看某版全文走 outline_restore。
            if (args.action === 'outline_revisions') {
                const revisions = (await io.readJson(p.outlineRevisions).catch(() => [])) ?? [];
                const views = revisionViews(revisions);
                return {
                    book, action: 'outline_revisions',
                    outlineRevision: { revisions: views },
                    next: views.length === 0
                        ? '大纲还没有修订历史（每次覆盖已有大纲前会把旧版快照进台账，目前无可回退版本）。'
                        : `大纲共 ${views.length} 个旧版（v${views[views.length - 1].v}…v${views[0].v}）。要回到某版：novel_outline outline_restore v=<版本号>（回退本身也是一次覆盖，会再落一行，永远可再回退）。`,
                };
            }
            // outline_restore —— 把某版旧全文写回 live 大纲（改错了回到上一版）。
            // 追加语义：写回前同样把**当前** live 全文快照进台账（回退可再撤销）；v 不存在 → 响亮失败。
            if (args.action === 'outline_restore') {
                if (!Number.isInteger(args.v) || args.v < 1) throw new Error('outline_restore 需要正整数 v（要回退到的旧版本号，见 outline_revisions）');
                const rel = p.bookOutline;
                const { value: curLedger, version: ledgerVersion } = await io.readJsonWithVersion(p.outlineRevisions);
                const revisions = Array.isArray(curLedger) ? curLedger : [];
                const target = getRevision(revisions, args.v);
                if (target === null) {
                    throw new Error(`大纲没有 v${args.v} 这一版——先 outline_revisions 看有哪些版本（v${revisionViews(revisions).map((x) => x.v).join('、') || '（空）'}）`);
                }
                // 读时捕获版本（并发守卫）：回退也要带基线版本，否则回退会盖掉期间的并发改动
                const { text: curLiveRaw, version: liveVersion } = await io.readTextWithVersion(rel);
                const curLive = curLiveRaw ?? '';
                let nextRevisions = revisions;
                let snapshotV = null;
                if (curLive.trim() !== '') {
                    nextRevisions = appendRevision(revisions, curLive, { source: 'outline-restore', note: `回退自 v${args.v}`, at: new Date().toISOString() });
                    snapshotV = nextRevisions[nextRevisions.length - 1].v;
                    // 快照先落盘（版本守卫），失败即中止回退——此刻 live 还是原内容，什么都没丢。
                    // 旧实现先覆盖 live 再补快照且吞错 → 快照失败时回退前的版本永久丢失。
                    await io.writeJsonAtVersion(p.outlineRevisions, nextRevisions, ledgerVersion);
                }
                const restored = target.content.endsWith('\n') ? target.content : `${target.content}\n`;
                try {
                    await io.writeTextAtVersion(rel, restored, liveVersion);
                } catch (error) {
                    if (!isVersionConflict(error)) throw error;
                    throw new Error('大纲回退失败：期间被其他写入改动（版本冲突）——请重新看一遍 outline_revisions 再回退');
                }
                await audit(io, p, 'outline/restore', { toV: args.v, ...(snapshotV !== null ? { snapshotV } : {}) });
                return {
                    book, action: 'outline_restore', v: args.v,
                    path: rel,
                    outlineRevision: { v: args.v, revisions: revisionViews(nextRevisions) },
                    ...(snapshotV !== null ? { restored: { v: snapshotV, chars: curLive.trim().length } } : {}),
                    next: `大纲已回退到 v${args.v}（${target.chars} 字）。${snapshotV !== null ? `当前内容先快照为 v${snapshotV}，回退本身可再撤销。` : ''}细纲的「对齐」行如引用了旧卷段，请按新大纲核对后重跑 save_chapter。`,
                };
            }
            // align：细纲生成前的对齐检查。读取全书大纲对应卷段，输出本章对齐的节点 +
            // 里程碑台账（本卷节点是否兑现、有无逾期未付的欠账）。结论要落到细纲里，
      // 否则细纲会脱离大纲自行漂移。
            if (args.action === 'align') {
                if (!Number.isInteger(args.chapter) || args.chapter < 1) throw new Error('align 需要正整数 chapter');
                const bookOutline = await io.readText(p.bookOutline);
                if (bookOutline === null || bookOutline.trim() === '') {
                    await audit(io, p, 'outline/align', { chapter: args.chapter, hasOutline: false });
                return { book, action: 'align', chapter: args.chapter, note: '全书大纲不存在（novel_outline save_book 先存大纲）。没有基准无法判断本章对齐哪个节点——细纲只能凭空发挥，正是漂移的开端。' };
                }
                const chapters = await readChapterTexts(io, book, novel, args.chapter);
                // 细纲也进语料：细纲是照着大纲写的，它命中概念词 = 那章排了这件事（0.21.x）。
                const outlines = await readChapterOutlines(io, book, args.chapter);
                const ledger = milestoneLedger({ bookOutline, chapter: args.chapter, chapters, chapterOutlines: outlines });
                const vol = volumeSection(bookOutline, args.chapter);
                const lines = [`第${args.chapter}章 · 大纲对齐报告（` + (vol !== null ? '已定位本卷规划段' : '⚠️ 本书卷界未覆盖本章，确认大纲卷段要不要补') + `）`];
                if (vol !== null) {
                    lines.push('—— 全书大纲：第' + args.chapter + '章所在卷段 ——');
                    lines.push(vol.trim().replace(/\n{2,}/g, '\n').slice(0, 700));
                }
                const fmt = formatLedger(ledger);
                if (fmt) lines.push('—— 里程碑台账 ——\n' + fmt);
                else lines.push('（全书大纲里没有可解析的卷规划节点——请检查大纲是否用了「### 卷X」或「- 第 A-B 章：…」格式。）');
                await audit(io, p, 'outline/align', { chapter: args.chapter, nodes: ledger.total });
                return { book, action: 'align', chapter: args.chapter, note: lines.join('\n') };
            }
            // outline_log —— 细纲留痕视图（append-only 台账的只读面；写面在 save_chapter/approve 两处）。
            // 口径与 outline_revisions 同档：紧凑（不带全文基线，别把几百份细纲灌进上下文）；
            // 要看某版全文 full:true 取该行（**该行自己的**全文——save 行存旧全文，
            // 「改前样子」= 该章倒数第二行；approve 行没有全文，只有 diff 结论）。
            // chapter 可选 → 必须先于下面的「save_chapter / approve 需要正整数 chapter」校验。
            if (args.action === 'outline_log') {
                const ch = Number.isInteger(args.chapter) ? args.chapter : null;
                if (ch !== null && ch < 1) throw new Error('outline_log 的 chapter 须为正整数（或省略=全书）');
                const limit = Number.isInteger(args.limit) ? Math.min(Math.max(args.limit, 1), 100) : 20;
                const { rows, corrupted } = outlineLogRows((await io.readJson(p.outlineLog).catch(() => null)) ?? null);
                const scoped = ch === null ? rows : rows.filter((r) => r.chapter === ch);
                // 台账 append-only 即旧→新序；slice(-N) 保住原序取最晚 N 条（at(-1)=最新，读史看顺序）
                const picked = scoped.slice(-limit);
                const view = picked.map((r) => ({
                    chapter: r.chapter,
                    at: String(r.at ?? ''),
                    via: String(r.via ?? 'tool'),
                    kind: String(r.kind ?? 'save'),
                    chars: Number(r.chars ?? 0),
                    ...(r.drift === true || r.drift === false ? { drift: r.drift } : {}),
                    ...(r.noBaseline === true ? { noBaseline: true } : {}),
                    ...(r.truncated === true ? { truncated: true } : {}),
                    ...(Array.isArray(r.addedLines) ? { addedLines: r.addedLines } : {}),
                    ...(Array.isArray(r.removedLines) ? { removedLines: r.removedLines } : {}),
                    ...(Number.isInteger(r.addedTotal) ? { addedTotal: r.addedTotal } : {}),
                    ...(Number.isInteger(r.removedTotal) ? { removedTotal: r.removedTotal } : {}),
                    ...(args.full === true && typeof r.text === 'string' ? { text: r.text } : {}),
                }));
                const drifted = picked.filter((r) => r.drift === true).length;
                const next = picked.length === 0
                    ? '细纲还没有留痕（每次 save_chapter 文本变化 / approve 都会自动落一行；存量书从下一次起开始记）。'
                    : (drifted > 0
                        ? `最近 ${picked.length} 条留痕里有 ${drifted} 条 drift=true——「上次留痕」与「批准文本」之间有手改，清单行内即证据；要看改前全文加 full:true。`
                        : `最近 ${picked.length} 条留痕全部与基线一致（无手改）。要查更早的：limit 调大或按 chapter 过滤。`);
                return {
                    book, action: 'outline_log', ...(ch !== null ? { chapter: ch } : {}),
                    outlineLog: { total: rows.length, corrupted, rows: view },
                    next,
                };
            }
            // ── 战略蓝图（长线战略层）：save 草稿 / check 完整性 / approve 批准 / review 复盘。
            // 判定单一实现在 lib/strategy.js，io 编排在 lib/strategy-io.js（REST 人通道共用）。
            if (args.action.startsWith('strategy_')) {
                const ladders = (await io.readJson(p.ladders).catch(() => [])) ?? [];
                const template = resolveStrategyTemplate({
                    genre: args.genre ?? novel.genre ?? '',
                    platform: args.platform ?? novel.platform ?? '',
                });
                const strategyView = (bp, check) => ({
                    status: bp?.status ?? 'missing',
                    complete: check.complete,
                    problems: check.problems,
                    warnings: check.warnings,
                    ...(Number.isInteger(bp?.totalChapters) ? { totalChapters: bp.totalChapters } : {}),
                    volumes: bp?.volumes.length ?? 0,
                    lastReviewChapter: bp?.lastReviewChapter ?? 0,
                });
                if (args.action === 'strategy_save') {
                    if (typeof args.strategy !== 'string' || args.strategy.trim() === '') {
                        throw new Error('strategy_save 需要 strategy 参数（蓝图 JSON 字符串，形状见参数说明）');
                    }
                    let raw;
                    try { raw = JSON.parse(args.strategy); } catch { throw new Error('strategy 不是合法 JSON——按参数说明的形状给对象字符串'); }
                    const { bp, check } = await saveStrategyDraft({
                        io, p, book, raw, actor: 'agent',
                        requireHumanProject: config.requireHumanProject === true, ladders, template,
                    });
                    return {
                        book, action: 'strategy_save', path: p.strategy, strategy: strategyView(bp, check),
                        note: check.complete
                            ? '蓝图草稿完整。下一步 strategy_approve 批准（requireHumanProject 开着时由作者在面板批准），批准后新书才放行写正文。'
                            : `蓝图已存为草稿，但不完整（${check.problems.length} 处缺口）：${check.problems.join('；')}。补齐后重新 strategy_save。`,
                    };
                }
                if (args.action === 'strategy_template') {
                    const suggested = suggestVolumeSplit(args.total_chapters, template);
                    return {
                        book, action: 'strategy_template',
                        template: {
                            genre: template.genre, genreLabel: template.genreLabel,
                            platform: template.platform, platformLabel: template.platformLabel,
                            rhythm: template.rhythm, volumeChapters: template.volumeChapters,
                            payoffTypes: template.payoffTypes, arcDimensions: template.arcDimensions,
                            milestones: template.milestones,
                            ...(suggested.length > 0
                                ? { suggestedVolumes: suggested.map((v) => ({ name: v.name, from: v.from, to: v.to })) }
                                : {}),
                        },
                        note: `${template.genreLabel}${template.platformLabel ? `/${template.platformLabel}` : ''}模板：每 ${template.rhythm.climaxEvery} 章一小高潮、连续平淡上限 ${template.rhythm.maxFlatRun} 章（${template.rhythmSource === 'platform' ? '平台' : '题材'}档），常见卷长 ${template.volumeChapters[0]}–${template.volumeChapters[1]} 章。`
                            + (suggested.length > 0 ? `按预计 ${args.total_chapters} 章建议 ${suggested.length} 卷：${suggested.map((v) => `${v.from}–${v.to}`).join('、')}。` : '给 total_chapters 可排建议卷表。')
                            + template.notes.join('；'),
                    };
                }
                if (args.action === 'strategy_backfill') {
                    const { bp, check, sources, notes } = await backfillStrategy({ io, p, book, novel, actor: 'agent' });
                    return {
                        book, action: 'strategy_backfill', path: p.strategy, strategy: strategyView(bp, check),
                        note: `蓝图骨架已存为草稿（来源：${sources.join('、') || '无可抽取结构'}）。${notes.join('；')}。`
                            + `待填缺口 ${check.problems.length} 处：${check.problems.slice(0, 5).join('；')}。填齐后 strategy_save 修订、strategy_check 复核，再批准。`,
                    };
                }
                if (args.action === 'strategy_check') {
                    const { bp, check } = await loadStrategy(io, p, { ladders, template });
                    return {
                        book, action: 'strategy_check', strategy: strategyView(bp, check),
                        note: bp === null
                            ? '战略蓝图不存在——strategy_save 先立蓝图（卷表排满全书、弧线终点、节奏参数）。'
                            : (check.complete
                                ? (bp.status === 'approved' ? '蓝图完整且已批准，战略层生效中。' : '蓝图完整但未批准——strategy_approve 或面板批准后才进门禁。')
                                : `蓝图不完整：${check.problems.join('；')}`),
                    };
                }
                if (args.action === 'strategy_approve') {
                    if (config.requireHumanProject === true) {
                        throw new Error('本书 requireHumanProject 已开：战略蓝图批准是人工动作——模型工具面不再放行。请作者在锻炉面板书详情「批准战略蓝图」，或在设置里关闭「阶段改动必须人工」。');
                    }
                    const { bp, check } = await approveStrategy({ io, p, book, actor: 'agent', ladders, template });
                    return { book, action: 'strategy_approve', strategy: strategyView(bp, check), note: '战略蓝图已批准，战略门禁与简报战略位置段生效。' };
                }
                if (args.action === 'strategy_review') {
                    const foreshadows = (await io.readJson(p.foreshadows).catch(() => [])) ?? [];
                    const { bp, report } = await runStrategyReview({ io, p, book, novel, actor: 'agent', ladders, foreshadows, template });
                    const { check } = await loadStrategy(io, p, { ladders, template });
                    return {
                        book, action: 'strategy_review', strategy: strategyView(bp, check),
                        review: { chapter: report.maxWritten, lines: report.lines },
                        note: '复盘已落检查点。偏差大的项（逾期阶梯/超卷/弧线终点未兑现）改蓝图或改细纲，别让偏差滚到下一卷。',
                    };
                }
            }
            if (!Number.isInteger(args.chapter) || args.chapter < 1) throw new Error('save_chapter / approve 需要正整数 chapter');
            if (args.action === 'save_chapter') {
                if (!args.outline || args.outline.trim() === '') throw new Error('save_chapter 需要 outline 正文（含本章出场人物与必须覆盖的情节点）');
                // 字数门禁前移（重标口径）：按**声明量**（场景数 + 拍数）估算本章
                // 首稿能写多少字，撑不到下限就驳回，并点名「哪个场景只有一拍」。
        // 按声明量折算：场景数对首稿字数的解释力弱（4 场景细纲实测 median 2087 字），
                // 单场景定值 480 字会系统性高估；「场景数×300 + 拍×160」按拍数扣减。
                const est = outlineCapacityEstimate({ outline: args.outline, minChars: effCfg.minChapterChars });
                if (est !== null && est.estimated < effCfg.minChapterChars) {
                    await audit(io, p, 'outline/rejected_capacity', { chapter: args.chapter, estimated: est.estimated, beats: est.beats });
                    throw new Error(
                        `第${args.chapter}章细纲的声明量撑不到机审下限：${est.sceneCount} 个必写场景、共 ${est.beats} 拍，`
                        + `按每场景约 ${SCENE_BASE_CHARS} 字 + 每拍约 ${SCENE_BEAT_CHARS} 字估算只有约 ${est.estimated} 字`
                        + `（下限 ${effCfg.minChapterChars}、本章目标 ${effTarget}，区间出处：${charConfigSourceLabel(effSource, novel)}）。还差约 ${est.neededBeats} 拍——`
                        + '**加拍比加场景有用**：'
                        + (est.thinScenes.length > 0
                            ? `这些场景只有一拍，先把它们写透：${est.thinScenes.map((s) => `第${s.no}个「${s.title}」`).join('、')}。`
                            : '现有场景都偏薄，逐个补到 3–5 拍（动作、环境、对话各写一条）。')
                        + '补完再 save_chapter。',
                    );
                }
                // 「## 本章必写场景」契约段的书级策略：容量门禁与契约指标（场景覆盖率/
        // 禁项拒绝）全部「有段才算」——无段细纲不再静默旁路（声明量与实际容量脱节时契约指标形同虚设）。
                // 按书级 outlineContract 分档：strict（init/import/clone 新建的书默认）
                // 无段或有段无条目直接驳回并教格式；warn（存量书缺省）不拒稿但 note
                // 指路 + 审计留痕——旁路从静默变显式，留痕出现率决定存量书要不要升 strict。
                const contract = outlineContractCheck(args.outline);
                const contractMode = novel.outlineContract === 'strict' ? 'strict' : 'warn';
                let contractNote;
                if (!contract.present) {
                    if (contractMode === 'strict') {
                        await audit(io, p, 'outline/rejected_contract', { chapter: args.chapter, reason: 'no_section' });
                        throw new Error(
                            `本书 outlineContract=strict：细纲必须带「## 本章必写场景」段——每行一条「- 标题：描述」，每场景给足 3–5 个拍（动作/环境/对话要点）。`
                            + `没有这段，容量门禁与场景覆盖率/禁项指标对本章全部失效（本章字数会在结构上失控）。补上后重新 save_chapter。`,
                        );
                    }
                    await audit(io, p, 'outline/no_contract_section', { chapter: args.chapter });
                    contractNote = `细纲没有「## 本章必写场景」段（本书 outlineContract=warn，不拒稿但留痕）：容量门禁与场景覆盖率/禁项指标对本章不生效。建议补一段（每行「- 标题：描述」，每场景 3–5 拍）。`;
                } else if (contract.sceneCount === 0) {
                    if (contractMode === 'strict') {
                        await audit(io, p, 'outline/rejected_contract', { chapter: args.chapter, reason: 'unparsed' });
                        throw new Error(
                            `本书 outlineContract=strict：「本章必写场景」段存在但解析不出条目——每行要写成「- 标题：描述」的列表项，整段散文不算。修好格式后重新 save_chapter。`,
                        );
                    }
                    await audit(io, p, 'outline/contract_unparsed', { chapter: args.chapter });
                    contractNote = `「本章必写场景」段存在但解析不出条目（本书 outlineContract=warn，不拒稿但留痕）：每行要「- 标题：描述」列表项，契约指标才生效。`;
                }
        // E14：细纲自引禁词——必写场景条目里出现本章禁项。
                // 场景摘要短语要逐字进正文，含禁词的条目等于逼正文同时「含」与「不含」
                // 同一个词：写章端要么撞禁项被驳（白烧一整轮生成），要么为绕禁词漏掉
                // 场景（覆盖率误伤）。矛盾在细纲阶段拦下最便宜——改一行条目 vs 烧一轮写章。
                const selfConflicts = outlineSelfConflicts(args.outline);
                if (selfConflicts.length > 0) {
                    await audit(io, p, 'outline/rejected_selfconflict', {
                        chapter: args.chapter, terms: [...new Set(selfConflicts.map((c) => c.term))],
                    });
                    throw new Error(
                        `第${args.chapter}章细纲自相矛盾，未保存：必写场景条目里出现了本章禁项——\n`
                        + selfConflicts.map((c) => `- 禁项「${c.term}」出现在第${c.sceneNo}个场景「${c.sceneTitle}」的${c.where}：「${c.excerpt}」`
                            + (c.declared !== null ? `（禁项声明：「${c.declared.slice(0, 60)}${c.declared.length > 60 ? '…' : ''}」）` : '')).join('\n')
                        + '\n场景摘要短语要逐字进正文，含禁词的条目会逼正文撞禁项（写章时必被驳回）。两条修法任选：'
                        + '① 改写这些场景条目绕开禁词；② 禁项本身写错或过宽，改「本章禁止偏离项」段。改完重新 save_chapter。',
                    );
                }
                // 对齐行强制（把「对齐行必写」从提示词自觉升级为机判关口）：细纲必须带「对齐：卷X · …」行且命中本章卷。
                // 此前「对齐行必写」只活在工具描述里（提示词自觉），长篇连载中段对齐行整体消失、
                // 对齐行整体消失、全书大纲对新细纲失去约束力。与「必写场景」契约段同一先例：
                // 新建书（strict）缺失/不命中直接驳回；存量书（warn）不拒稿但留痕。
                // 全书大纲无可解析卷结构时 applicable=false → 跳过（无基准可比，同 divergence 口径）。
                let alignNote;
                {
                    const bookOutline = await io.readText(p.bookOutline);
                    const align = alignCheck({ bookOutline, chapter: args.chapter, outline: args.outline });
                    if (align.applicable && !align.ok) {
                        if (contractMode === 'strict') {
                            await audit(io, p, 'outline/rejected_align', { chapter: args.chapter, volume: align.volumeNo });
                            throw new Error(
                                `本书 outlineContract=strict：细纲缺可用的「对齐」行——${align.message}\n`
                                + '对齐行是细纲引用全书大纲卷段的机器锚点（先跑 novel_outline align 拿报告，把「对齐：…」行落进细纲；段标题式「## 本章定位」同认）。',
                            );
                        }
                        await audit(io, p, 'outline/align_missing', { chapter: args.chapter, volume: align.volumeNo });
                        alignNote = `⚠️ 对齐行缺失或没对齐到本章所在卷（本书 outlineContract=warn，不拒稿但留痕）：${align.message}`;
                    }
                }
                const rel = p.chapterOutline(args.chapter);
                // 细纲留痕（lib/outline-log.js）：覆盖写前读旧文当 diff 对向，文本有变化才落
                // save 行（行内带全文基线——逐章细纲从此有可查的旧全文，顺带补了全书大纲
                // 有修订历史、细纲没有的那条缺口）。落盘失败降级可见：细纲本身照常保存，
                // 日志缺口进 note（UI 失败必须可见，不变量 17；留痕不是细纲存盘的前置条件）。
                // 读时捕获版本（并发守卫）：细纲是门禁参照物，读-改-写必须带基线版本——
                // 'auto' 模式只是「stat 完立刻写」，窗口毫秒级，期间的并发改动会被静默覆盖。
                const { text: prevTextRaw, version: chapterOutlineVersion } = await io.readTextWithVersion(rel);
                const prevText = prevTextRaw;
                const logEntry = {
                    chapter: args.chapter, at: new Date().toISOString(), via: 'tool',
                    kind: 'save', text: `${args.outline.trim()}\n`,
                    prevText: prevText ?? '',
                };
                // 预读一遍判「是否落行」（recorded）——回执与 note 用；写盘时 mutator 内重算
                // （canon 先例纪律：不拿预读的整份回写，并发重放不丢别人的行）。
                const logPre = appendOutlineLog((await io.readJson(p.outlineLog).catch(() => null)) ?? null, logEntry);
                // live 细纲：读时版本守卫写（期间被别人改过 → 响亮失败，不静默覆盖）
                try {
                    await io.writeTextAtVersion(rel, `${args.outline.trim()}\n`, chapterOutlineVersion);
                } catch (error) {
                    if (!isVersionConflict(error)) throw error;
                    throw new Error(`第${args.chapter}章细纲写入失败：期间被其他写入改动（版本冲突）——请重新读一遍细纲再写`);
                }
                let outlineLogNote;
                if (logPre.recorded) {
                    try {
                        await updateJson(io, p.outlineLog, (cur) => {
                            const next = appendOutlineLog(cur ?? null, logEntry);
                            return next.recorded ? { value: next.log, result: next.log } : undefined;
                        });
                    } catch {
                        outlineLogNote = `⚠️ 细纲留痕写入失败（账本/outline-log.json）：本次改动只有审计行、没有行级 diff 与旧全文——细纲正文已保存，台账缺口不影响写作。`;
                    }
                }
                // 换纲即废批准（H2 收口的写面）：批准挂的是**内容指纹**（approvals.outlinePrints[n]）。
                // save_chapter 落入的文本与已批准指纹不符时，清掉该章批准位——写章门禁会要求重批。
                // 人批 A 纲后模型 save_chapter 换 B 纲再写章的旁路，就是从「批准只挂章号」漏进来的。
                // 原样重存（指纹相同）不动批准；没有指纹记录的旧批准不在此清（门禁侧也不追溯）。
                // ⚠️ outlinePrints **保留不清**：它是熔断解除的「上次批准基线」（approveOutline 靠
                // prevPrint 判「真的改了」）——删了基线，改纲重批会被误判成「首次批准」不清熔断。
                // 批准位为 false 时门禁先拦（细纲未批准），旧指纹对门禁无害。
                let approvalInvalidated = false;
                try {
                    await updateJson(io, p.meta, (latest) => {
                        if (latest === undefined || latest === null || typeof latest !== 'object') return undefined;
                        if (latest.approvals?.outline?.[String(args.chapter)] !== true) return undefined;
                        const print = latest.approvals.outlinePrints?.[String(args.chapter)];
                        // 有批准位但无指纹的旧批准：内容无从比对，按「未批准」处理（视为失效）——
                        // 否则存量书仍能「改细纲 → 不重批直接写章」。原样重存也清批准位，逼走一次
                        // approve（approve 会写入内容指纹，此后按指纹判定）。
                        let stale = typeof print !== 'string';
                        if (!stale) {
                            const currentPrint = createHash('sha1').update(`${args.outline.trim()}\n`, 'utf8').digest('hex');
                            stale = currentPrint !== print;
                        }
                        if (!stale) return undefined;
                        delete latest.approvals.outline[String(args.chapter)];
                        if (latest.approvals.outlineVia) delete latest.approvals.outlineVia[String(args.chapter)];
                        latest.updatedAt = new Date().toISOString();
                        approvalInvalidated = true;
                        return { value: latest, result: true };
                    });
                } catch (error) {
                    if (!isVersionConflict(error)) throw error;
                    // 并发撞车不清了事：批准位状态不明比「静默留着」更危险——响亮失败让模型重读重存。
                    throw new Error(`第${args.chapter}章细纲已保存，但批准位清理撞上并发改动（版本冲突）——请重读 novel_project status 核对批准状态`);
                }
                await audit(io, p, 'outline/save_chapter', { chapter: args.chapter, chars: args.outline.length, approvalInvalidated });
                // 场景契约按章独立——上一章的禁项/隐藏人物到本章需要「延续则重申、
                // 解除则放行」的显式决定。save_chapter 时把上一章契约带出来；
                // 没有上一章契约（第 1 章 / 未声明）则不打扰。
                const notes = [];
                if (args.chapter > 1) {
                    const raw = (await io.readJson(p.sceneContracts)) ?? {};
                    const prev = contractFor(raw, args.chapter - 1);
                    if (prev !== null && (prev.forbidden.length > 0 || prev.hidden.length > 0)) {
                        notes.push(`上一章（第${args.chapter - 1}章）场景契约——禁项：${prev.forbidden.join('、') || '（无）'}；隐藏人物：${prev.hidden.join('、') || '（无）'}。`
                            + '契约按章独立，不会自动延续：仍有效就在本次细纲/场景契约里重申，已解除则无需处理。');
                    }
                }
                if (contractNote !== undefined) notes.push(contractNote);
                if (alignNote !== undefined) notes.push(alignNote);
                if (outlineLogNote !== undefined) notes.push(outlineLogNote);
                if (approvalInvalidated) {
                    notes.push(`第${args.chapter}章细纲内容与已批准版本不同——原批准已撤销，写章前须重新批准（novel_outline approve；requireHumanApprove 开着时走面板/REST 人工通道）。`);
                }
                // 本章实际生效的字数区间回显一句：描述里的数字只是插件默认（工具注册期
                // 不知道是哪本书），这一行才是「照写进细纲」的那个数——用户改了区间，
                // 模型下一次 save_chapter 就能看到新数字，不必回头翻设置。
                notes.push(`本章字数区间：${effCfg.minChapterChars}–${effCfg.maxChapterChars} 字（目标约 ${effTarget} 字），出处：${charConfigSourceLabel(effSource, novel)}。`
                    + (effSource === 'config' ? '用户可在锻炉面板「本章字数」或 novel_project action=chars 指定本书区间。' : ''));
                // 估算够下限但离目标还远：给**逐场景字数预算**（把「本章 3000 字」翻译成
        // 「这一场写 500 字、约 4 段」）。预算表在细纲阶段就给，比机审驳回后再补字数省轮次。
                if (est !== null && est.estimated < effTarget) {
                    const budget = sceneCharBudget({ outline: args.outline, target: effTarget, minChars: effCfg.minChapterChars });
                    if (budget !== null) {
                        notes.push(`按声明量估算本章约 ${est.estimated} 字（下限 ${effCfg.minChapterChars} 已过，本章目标 ${effTarget}）——每场景建议字数：`
                            + `${budget.map((b) => `${b.no}「${b.title}」${b.suggested} 字`).join('、')}。写前简报里会再带一次这张表。`);
                    }
                }
                // 0.19.0 大纲一致性：细纲与全书大纲本章所在卷的规划段 2-gram 重合度过低
        // → 可见性警告（不阻断——拐线可能是合理的创作演化）。大纲漂移可能长期
                // 无人察觉（全书大纲开书后未再更新）——警告同时提醒把大纲一起更新
                // （过时的大纲会把写前简报和后续章节继续带偏）。
                try {
                    const bookOutline = await io.readText(p.bookOutline);
                    if (bookOutline !== null) {
                        const vol = volumeSection(bookOutline, args.chapter);
                        if (vol !== null) {
                            const { jaccard, termHitRate } = outlineDivergence(vol, args.outline);
                            // 双判据：2-gram 重合度对「概括 vs 细化」粒度差天然低分
              // ——词级命中率（termHitRate）低才说明
                            // 细纲真的没在用本卷的概念词；双低才警告，只报确定异常。
                            if (jaccard < 0.15 && termHitRate < 0.02) {
                                await audit(io, p, 'outline/divergence_warned', { chapter: args.chapter, jaccard, termHitRate });
                                notes.push(`⚠️ 第${args.chapter}章细纲与全书大纲本卷规划的重合度只有 ${jaccard}（词命中率 ${termHitRate}）——确认这是不是主动拐线：`
                                    + `若是有意换线，请用 novel_outline save_book 更新全书大纲（大纲是写前简报的基准，过时的大纲会把后续章节继续带偏）；`
                                    + `若无意拐线，回头对照大纲的卷规划重写细纲。`);
                            }
                        }
                    }
                } catch { /* 大纲一致性是尽力而为的提醒：读不到大纲不打扰主流程 */ }
                // 里程碑对齐回显（与 align 同一口径）：即便没先调 align，保存细纲时也把
                // 「本章对齐哪个节点 + 本卷尚未兑现的短概念词」回显一次，让细纲作者在
                // 落盘瞬间看到自己有没有回应大纲——比写完后才发现拐线省一轮。
                try {
                    const bookOutline = await io.readText(p.bookOutline);
                    if (bookOutline !== null) {
                        const ledger = milestoneLedger({
                            bookOutline, chapter: args.chapter,
                            chapters: await readChapterTexts(io, book, novel, args.chapter),
                            chapterOutlines: await readChapterOutlines(io, book, args.chapter),
                            outlineText: args.outline,
                        });
                        const fmt = formatLedger(ledger, { maxRows: 3, maxTerms: 5 });
                        if (fmt) notes.push('【大纲对齐】\n' + fmt);
                    }
                } catch { /* 里程碑回显是尽力而为的提醒 */ }
                return notes.length > 0
                    ? { book, action: 'save_chapter', chapter: args.chapter, path: rel, note: notes.join('\n') }
                    : { book, action: 'save_chapter', chapter: args.chapter, path: rel };
            }
            // approve（闸门收紧 B）：单一实现 approveOutline（模型面/REST 共用）。
            // config.requireHumanApprove 打开时模型面拒绝——批准只能走面板/REST（via:'panel'）。
            if (config.requireHumanApprove === true) {
                throw new Error(
                    `本书 requireHumanApprove 已开：细纲批准是人工动作——模型工具面不再放行。`
                    + `由用户在锻炉面板点「批准细纲」（或 REST POST /projects/<书>/chapters/<章>/approve）完成；`
                    + `模型只能 save_chapter 存细纲，不能批准它。`,
                );
            }
            return await approveOutline({ io, p, book, novel, chapter: args.chapter, via: 'tool' });
        },
        render: (_args, v) => textBlock(
            (v.action === 'approve'
                ? `第${v.chapter}章细纲已批准，可以 novel_write_chapter。`
                : v.action === 'outline_log'
                    ? `细纲留痕：共 ${v.outlineLog?.total ?? 0} 条（最近 ${v.outlineLog?.rows?.length ?? 0} 条如下）`
                        + (v.outlineLog?.corrupted > 0 ? `｜${v.outlineLog.corrupted} 行损坏已跳过` : '')
                        + (v.outlineLog?.rows?.length > 0
                            ? `\n${v.outlineLog.rows.map((r) => [
                                `第${r.chapter}章 ${r.kind}（${r.via}）@${r.at.slice(0, 10)}`,
                                r.drift === true ? `⚠️ 手改 ${r.removedTotal ?? r.removedLines?.length ?? 0} 删 / ${r.addedTotal ?? r.addedLines?.length ?? 0} 增${r.truncated ? '（截断）' : ''}` : '',
                                r.noBaseline ? '（无基线，本行为首记）' : '',
                            ].filter((s) => s !== '').join('｜'))
                                .join('\n')}`
                            : '')
                    : v.action === 'save_book'
                        ? `全书大纲已保存：${v.path ?? ''}`
                        : v.action === 'save_chapter'
                            ? `第${v.chapter}章细纲已保存：${v.path ?? ''}`
                            : v.action === 'align'
                                ? `第${v.chapter}章大纲对齐报告（见下）`
                                : v.action === 'outline_revisions'
                                    ? `大纲修订历史：共 ${v.outlineRevision?.revisions?.length ?? 0} 个旧版（见下）`
                                    : v.action === 'outline_restore'
                                        ? `已回退到 v${v.v}${v.path ? `：${v.path}` : ''}`
                                        : v.action?.startsWith('strategy_')
                                            ? `战略蓝图（${v.strategy?.status ?? '?'}，${v.strategy?.complete ? '完整' : `不完整 ${v.strategy?.problems?.length ?? 0} 处`}）`
                                                + (v.review ? `\n复盘（至第 ${v.review.chapter} 章）：\n${v.review.lines.join('\n')}` : '')
                                            : '')
            + (typeof v.note === 'string' ? `\n${v.note}` : '')
            + (v.action === 'outline_log' && typeof v.next === 'string' ? `\n${v.next}` : '')
        ),
    });
}
