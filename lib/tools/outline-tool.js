// lib/tools/outline-tool.js — novel_outline（全书大纲 / 分章细纲 / 细纲批准门禁）。
// 从 project-tools.js 按工具拆出；schema 与描述原样保留。

import { defineTool } from './define-tool.js';
import { pathsFor, platformLimitsText, effectiveCharConfig, charConfigSourceLabel, chapterRelPath } from '../store.js';
import { assertBookName, createFsio, sessionCwd, updateJson } from '../fsio.js';
import { audit, requireBook, textBlock } from './common.js';
import { clearBreaker, breakerState } from '../circuit-breaker.js';
import { createHash } from 'node:crypto';
import { outlineCapacityEstimate, sceneCharBudget, outlineContractCheck, outlineSelfConflicts, SCENE_BASE_CHARS, SCENE_BEAT_CHARS } from '../gate-metrics.js';
import { volumeSection, outlineDivergence } from '../gate.js';
import { chapterCharTarget } from '../audit.js';
import { contractFor } from '../scene-contract.js';
import { milestoneLedger, formatLedger } from '../milestone.js';
import { alignCheck } from '../outline-align.js';
import { appendRevision, getRevision, revisionViews } from '../promise-revisions.js';
import { anchorDiff, renderAnchorDiffSummary } from '../anchor-diff.js';
import { readChapterTexts } from '../chapter-io.js';
import { parseChapterFileName } from '../versioning.js';
import { checkOutlineContinuity } from '../outline-continuity.js';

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
            + `细纲还须含一行「对齐：卷X · <卷段节点>」（「## 本章定位 / ## 全书大纲对齐」段标题式同认）且命中本章所在卷——这是细纲引用全书大纲卷段的机器锚点，缺行/写错卷在 strict 档 save_chapter 与 approve 直接驳回（存量书 warn 档留痕不拒）；先跑 align 拿报告再落这行。`,
        parameters: {
            action: { type: 'string', required: true, enum: ['save_book', 'save_chapter', 'approve', 'align', 'outline_revisions', 'outline_restore'], description: 'save_book 存全书大纲（覆盖已有大纲时旧版自动进修订历史）；align 读取全书大纲对应卷段、输出第N章对齐的节点与里程碑台账（细纲生成前调用）；save_chapter 存第N章细纲；approve 批准第N章细纲；outline_revisions 看大纲修订历史（有哪些旧版）；outline_restore 把某版旧全文写回（改错了回到上一版）。' },
            v: { type: 'integer', description: 'outline_restore：要回退到的旧版本号（见 outline_revisions 列出的 v）。' },
            book: { type: 'string', required: true, description: '书目名。' },
            chapter: { type: 'integer', description: 'save_chapter / approve / align 必填：章号。' },
            outline: { type: 'string', description: 'save_book / save_chapter 必填：Markdown 正文。' },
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
                const oldOutline = await io.readText(rel);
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
                await io.writeText(rel, `${args.outline.trim()}\n`, 'auto');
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
                const curLive = (await io.readText(rel)) ?? '';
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
                await io.writeText(rel, restored, 'auto');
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
                const ledger = milestoneLedger({ bookOutline, chapter: args.chapter, chapters });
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
                await io.writeText(rel, `${args.outline.trim()}\n`, 'auto');
                await audit(io, p, 'outline/save_chapter', { chapter: args.chapter, chars: args.outline.length });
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
            // approve
            const rel = p.chapterOutline(args.chapter);
            const outlineText = await io.readText(rel);
            if (outlineText === null) throw new Error(`第${args.chapter}章细纲文件不存在：先 save_chapter 再 approve`);
            // 防御：旧版 clone 产物或手工编辑过的 novel.json 可能缺 approvals.outline
            novel.approvals = novel.approvals ?? { outline: {} };
            novel.approvals.outline = novel.approvals.outline ?? {};
            novel.approvals.outline[String(args.chapter)] = true;
            // 熔断解除通道之一：细纲重批＝重新校准设定。⚠️ 校准必须是**真的改了细纲**：
      // 「真的改了」＝与上次 approve 的内容指纹不同（微调几个字
            // 的 outline + approve + scene/save 三连，每 3 次驳回刷一次续命，第 91 章
            // 12 驳 6 轮）。没有上次批准记录（首次批准）**同样不算重新校准**——否则
            // 「存一版细纲 → 熔断后补一次 approve」就是一次免费解锁。
            const print = createHash('sha1').update(outlineText, 'utf8').digest('hex');
            novel.approvals.outlinePrints = novel.approvals.outlinePrints ?? {};
            // 0.19.0：批准通道归属——工具链批准恒为 'tool'（面板人工通道写 'panel'）。
            // 看板按它统计「自批占比」：批准通道没有人的闸，是大纲漂移无人拦截的
            // 第一道缺口（168/168 自批），先可见，面板通道后续补。
            novel.approvals.outlineVia = novel.approvals.outlineVia ?? {};
            novel.approvals.outlineVia[String(args.chapter)] = 'tool';
            const prevPrint = novel.approvals.outlinePrints[String(args.chapter)] ?? null;
            const changed = prevPrint !== null && prevPrint !== print;
            const wasTripped = breakerState(novel, args.chapter).tripped;
            let note;
            // 0.19.0 大纲一致性：approve 是细纲拿到合法身份的最后关口——同样的重合度警告
            // 在这里再给一次（save_chapter 时模型可能没理会，approve 后就进写章门禁了）。
            let divergenceNote;
            try {
                const bookOutline = await io.readText(p.bookOutline);
                if (bookOutline !== null) {
                    const vol = volumeSection(bookOutline, args.chapter);
                    if (vol !== null) {
                        const { jaccard, termHitRate } = outlineDivergence(vol, outlineText);
                        if (jaccard < 0.15 && termHitRate < 0.02) {
                            await audit(io, p, 'outline/divergence_warned', { chapter: args.chapter, jaccard, termHitRate, at: 'approve' });
                            divergenceNote = `⚠️ 第${args.chapter}章细纲与全书大纲本卷规划的重合度只有 ${jaccard}（词命中率 ${termHitRate}）——若是有意拐线，请同步 novel_outline save_book 更新大纲；若无意拐线，重写细纲后再批准。`;
                        }
                    }
                }
            } catch { /* 尽力而为的提醒 */ }
            // 细纲一致性预检（零 token，approve 关口前移）：死亡名册 + 关系线时点推演反查细纲。
            // 命中只报 warning 不拦——细纲是规划不是成稿，拦截语义留给写章内容门禁
            // （同 divergence 警告的口径：关口提醒，改不改是作者的事）。
            let continuityNote;
            try {
                const facts = (await io.readJson(p.facts)) ?? [];
                const relations = (await io.readJson(p.relations)) ?? [];
                const { issues } = checkOutlineContinuity({
                    chapter: args.chapter, outline: outlineText, facts, relations,
                });
                if (issues.length > 0) {
                    await audit(io, p, 'outline/continuity_warned', { chapter: args.chapter, codes: issues.map((i) => i.code) });
                    continuityNote = issues.map((i) => i.message).join('\n');
                }
            } catch { /* 台账读不到不阻断批准（预检是提醒不是门禁） */ }
            // 对齐行强制（approve 关口）：save_chapter 已拦过一道，这里再验一次——
            // 细纲可能在 save 之后被手工改过，approve 是细纲拿合法身份的最后关口。
            let alignNote;
            {
                const alignMode = novel.outlineContract === 'strict' ? 'strict' : 'warn';
                const bookOutline = await io.readText(p.bookOutline);
                const align = alignCheck({ bookOutline, chapter: args.chapter, outline: outlineText });
                if (align.applicable && !align.ok) {
                    if (alignMode === 'strict') {
                        await audit(io, p, 'outline/rejected_align', { chapter: args.chapter, volume: align.volumeNo, at: 'approve' });
                        throw new Error(
                            `本书 outlineContract=strict：细纲缺可用的「对齐」行，未批准——${align.message}`,
                        );
                    }
                    await audit(io, p, 'outline/align_missing', { chapter: args.chapter, volume: align.volumeNo, at: 'approve' });
                    alignNote = `⚠️ 对齐行缺失或没对齐到本章所在卷（本书 outlineContract=warn，不拒稿但留痕）：${align.message}`;
                }
            }
            // 指纹无论如何都更新为本次批准的基线：tripped 下首次 approve 不解锁，
            // 但从这次起「与上次批准是否相同」就有据可查了。
            novel.approvals.outlinePrints[String(args.chapter)] = print;
            if (changed) {
                if (wasTripped) await audit(io, p, 'breaker/released_via_outline_approve', { chapter: args.chapter });
                clearBreaker(novel, args.chapter);
            } else if (wasTripped) {
                note = prevPrint === null
                    ? `首次批准不构成重新校准——熔断未解除（第${args.chapter}章仍被拒写）。解除要真的改细纲：save_chapter 提交修改稿后再 approve。`
                    : `细纲与上次 approve 时完全相同——熔断未解除（第${args.chapter}章仍被拒写）。解除要真的改细纲：save_chapter 提交修改稿后再 approve。`;
                await audit(io, p, 'breaker/unchanged_approve', { chapter: args.chapter });
            }
            // novel.json 批准/熔断读→改→写收口 updateJson（不拿 requireBook 快照整份回写）
            await updateJson(io, p.meta, (latest) => {
                if (latest === undefined || latest === null || typeof latest !== 'object') throw new Error(`书目不存在（批准中途被删？）：${p.meta}`);
                latest.approvals = latest.approvals ?? { outline: {} };
                latest.approvals.outline = latest.approvals.outline ?? {};
                latest.approvals.outline[String(args.chapter)] = true;
                latest.approvals.outlinePrints = latest.approvals.outlinePrints ?? {};
                latest.approvals.outlinePrints[String(args.chapter)] = print;
                latest.approvals.outlineVia = latest.approvals.outlineVia ?? {};
                latest.approvals.outlineVia[String(args.chapter)] = 'tool';
                if (changed) clearBreaker(latest, args.chapter);
                latest.updatedAt = new Date().toISOString();
                return { value: latest };
            });
            await audit(io, p, 'outline/approve', { chapter: args.chapter, changed });
            const merged = [note, divergenceNote, continuityNote].filter((s) => typeof s === 'string').join('\n') || undefined;
            return { book, action: 'approve', chapter: args.chapter, approved: true, ...(merged !== undefined ? { note: merged } : {}) };
        },
        render: (_args, v) => textBlock(
            (v.action === 'approve'
                ? `第${v.chapter}章细纲已批准，可以 novel_write_chapter。`
                : `已保存：${v.path}`) + (typeof v.note === 'string' ? `\n${v.note}` : '')
        ),
    });
}
