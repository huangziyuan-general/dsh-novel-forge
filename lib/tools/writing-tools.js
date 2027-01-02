// lib/tools/writing-tools.js — novel_briefing / novel_write_chapter。
// briefing 组装上下文包（一致性供给侧）；write_chapter 只是**入口**——真正的硬约束链
// （阶段门禁 → 细纲存在性 → 机审 → 账本冲突 → 内容门禁 → 契约指标 → 版本落盘 → 审计）
// 在 lib/chapter-commit.js，与 D2 并发批量起草**共用同一条**，两者不可能漂移。

import { defineTool } from './define-tool.js';
import { pathsFor, effectiveCharConfig, platformLimitsText, chapterRelPath } from '../store.js';
import { assertBookName, createFsio, sessionCwd } from '../fsio.js';
import { requireBook, parseList, parseFactLines, parseFactEvidence, textBlock, recordBasis, starHintOnce } from './common.js';
import { parseCognitionLines } from '../cognition.js';
import { commitChapter, pendingAutoAnnotate } from '../chapter-commit.js';
import { buildBriefing, briefingSnapshot } from '../briefing.js';
import { chapterCharTarget, CHAR_MARGIN } from '../audit.js';

export function defineBriefingTool(ctx, config) {
    return defineTool({
        name: 'novel_briefing',
        description: '写前简报：为第N章组装上下文包（细纲→出场人物卡→账本摘要→未回收伏笔→命中的世界书条目→上一章结尾→原著锚段→前文摘要→全书大纲，按预算裁剪）。锚段是从最近章节挑的味道样本——模仿其语感节奏，勿抄词句；有基线时附文风指纹。写章前必调；模型「看不见前文」的问题由它兜底。回执里的 basis 是本次简报的**依据指纹**（细纲/契约/世界书的内容哈希）：落盘时服务端会重算比对，简报生成后这三样被改过就会告警。',
        parameters: {
            book: { type: 'string', required: true, description: '书目名。' },
            chapter: { type: 'integer', required: true, description: '章号。' },
            cast: { type: 'string', description: '本章出场人物（逗号分隔）；省略则用工程 cast 全员。' },
        },
        output: {
            schema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                    book: { type: 'string', required: true },
                    chapter: { type: 'integer', required: true },
                    totalChars: { type: 'integer', required: true },
                    dropped: { type: 'array', items: { type: 'string' }, required: true },
                    // 截断登记：装进包但被截短的块（硬约束块的截断已同步升进 warnings，
                    // 这里保留结构化明细供面板/模型对账）。空数组 = 无截断。
                    truncated: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
                        name: { type: 'string', required: true },
                        original: { type: 'integer', required: true },
                        kept: { type: 'integer', required: true },
                    } } },
                    // 冲突组裁决记录（同一实体被多块各讲一遍时谁留谁丢）。
                    // 与 dropped 分开：dropped 是「预算装不下」，这里是「讲法冲突」。
                    conflicts: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
                        group: { type: 'string', required: true }, winner: { type: 'string', required: true },
                        loser: { type: 'string', required: true }, reason: { type: 'string', required: true },
                    } } },
                    rendered: { type: 'string', required: true },
                    sections: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
                        name: { type: 'string', required: true }, content: { type: 'string', required: true },
                    } } },
                    warnings: { type: 'array', items: { type: 'string' }, required: true },
                    voiceCount: { type: 'integer' },
                    contractDigest: { type: 'string' },
                    hiddenCount: { type: 'integer' },
                    droppedCast: { type: 'array', items: { type: 'string' } },
                    // 依据指纹（陈旧检测的锚点）：digest 是本次简报依据的合成哈希，
                    // sources 是各来源的分项哈希。写章落盘时服务端重算比对。
                    basis: { type: 'object', required: true, additionalProperties: false, properties: {
                        digest: { type: 'string', required: true },
                        version: { type: 'integer', required: true },
                        sources: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
                            type: { type: 'string', required: true }, hash: { type: 'string', required: true },
                        } } },
                    } },
                    // 书稿路径（0.21.x）：模型此前靠 find/glob 猜路径（真机实测：
                    // glob 两次才定位到细纲、bash find 列出整棵目录树才读齐设定）。
                    // 回执直接给出工作区相对路径——省掉的是「找文件」那一整轮。
                    paths: { type: 'object', required: true, additionalProperties: false, properties: {
                        root: { type: 'string', required: true },
                        outline: { type: 'string', required: true },
                        bookOutline: { type: 'string' },
                        prevBody: { type: 'string' },
                        body: { type: 'string' },
                    } },
                    // 作者可读的「本次写章依据快照」：basis 指纹 + 预算丢弃/截断/冲突裁决。
                    // 只陈述事实不判对错——它不是门禁，是消除「设定被裁却没人知道」的黑箱。
                    authorSnapshot: { type: 'object', required: true, additionalProperties: false, properties: {
                        digest: { type: 'string', required: true },
                        lines: { type: 'array', items: { type: 'string' }, required: true },
                    } },
                },
            },
        },
        isConcurrencySafe: () => true,
        async execute(args, exec) {
            const book = assertBookName(args.book);
            const io = createFsio(ctx, exec, sessionCwd(exec));
            const { novel } = await requireBook(io, book);
            const n = args.chapter;
            if (!Number.isInteger(n) || n < 1) throw new Error('chapter 必须是正整数');

            // 组装只有一个实现（lib/briefing.js）——批量起草走同一份，保护不会漏在批量路径上
            // 简报的「本章字数目标」段必须与 novel_write_chapter 的门禁**同一口径**：
            // 描述里写着「以简报为准」，简报报 2000–4000 而门禁按本书档位判 1500–3000，
            // 模型就会照简报写完再被退稿（本轮要消灭的「两处相反结论」的最坏形态）。
            const { config: briefCfg } = effectiveCharConfig(config, novel);
            const brief = await buildBriefing({
                config: briefCfg, io, book, novel, n,
                castNames: args.cast !== undefined ? parseList(args.cast) : null,
            });
            // 落一份依据指纹（服务端自己的记录）：写章提交时据此核对「简报是否已过期」。
            // 模型参不参与都能查——靠自觉带回指纹的那条路已经不信了。
            await recordBasis(io, pathsFor(book), n, brief.basis);
            const snapshot = briefingSnapshot(brief);
            // 书稿路径（工作区相对）：细纲/上一章正文/本章正文——模型要读文件时直接用，
            // 不要再 glob/find 猜（真机实测：那两轮纯属浪费）。
            const p = pathsFor(book);
            const relOf = (rec) => (rec?.path !== undefined ? chapterRelPath(rec, book) : null);
            const prevRel = relOf(novel.chapters?.[String(n - 1)]);
            const curRel = relOf(novel.chapters?.[String(n)]);
            return {
                book, chapter: brief.chapter,
                paths: {
                    root: `${book}/`,
                    outline: p.chapterOutline(n),
                    bookOutline: p.bookOutline,
                    ...(prevRel !== null ? { prevBody: prevRel } : {}),
                    ...(curRel !== null ? { body: curRel } : {}),
                },
                authorSnapshot: { digest: snapshot.digest, lines: snapshot.lines },
                sections: brief.sections, totalChars: brief.totalChars, dropped: brief.dropped,
                truncated: brief.truncated,
                conflicts: brief.conflicts,
                rendered: brief.rendered, warnings: brief.warnings,
                ...(brief.contractDigest === null ? {} : { contractDigest: brief.contractDigest, hiddenCount: brief.hiddenCount }),
                ...(brief.droppedCast.length === 0 ? {} : { droppedCast: brief.droppedCast }),
                voiceCount: brief.voiceCount,
                basis: {
                    digest: brief.basis.digest,
                    version: brief.basis.version,
                    sources: brief.basis.sources,
                },
            };
        },
        render: (_args, v) => textBlock(
            `第${v.chapter}章写前简报（${v.totalChars} 字${v.dropped.length > 0 ? `，因预算丢弃：${v.dropped.join('、')}` : ''}${v.conflicts.length > 0 ? `，设定冲突 ${v.conflicts.length} 处已裁决` : ''}）`
            + (v.contractDigest !== undefined ? `\n场景契约：${v.contractDigest}${v.hiddenCount > 0 ? `（隐藏 ${v.hiddenCount} 人·档案未注入、正文也不许出现其名）` : ''}` : '')
            + (v.paths !== undefined
                ? `\n书稿路径（工作区相对，别再 find/glob 猜）：根目录 ${v.paths.root}｜本章细纲 ${v.paths.outline}${v.paths.prevBody ? `｜上一章正文 ${v.paths.prevBody}` : ''}${v.paths.body ? `｜本章正文 ${v.paths.body}` : ''}`
                : '')
            + `\n\n${v.rendered}`
            + (v.authorSnapshot !== undefined && v.authorSnapshot.lines.length > 0
                ? `\n\n【本次写章依据快照】\n${v.authorSnapshot.lines.join('\n')}` : '')
            + (v.warnings.length > 0 ? `\n\n⚠ ${v.warnings.join('\n⚠ ')}` : '')
        ),
    });
}

export function defineWriteChapterTool(ctx, config, deps = {}) {
    /** D1 引擎（落盘后自动打标要用）。缺省 null → 跳过自动打标，其余行为不变。 */
    const engine = deps.engine ?? null;
    return defineTool({
        name: 'novel_write_chapter',
        description: `写整章并落盘（硬约束链）：先 novel_briefing 拿上下文包，再按细纲成稿后调用本工具。**字数标准（网文连载常规）：默认单章 ${config.minChapterChars}–${config.maxChapterChars} 字、目标 ${chapterCharTarget(config)} 字左右**——但**本书的实际区间以 novel_briefing 的「本章字数目标」段为准**（它按「本书自定义区间 > 投放平台口径 > 插件默认」现算，与门禁同源），不足下限直接退稿，字数不够就把细纲场景写细写透、不要注水。**提交前用 novel_chars 自查字数**（口径与门禁同源：先剥 markdown 强调标记、再去空白）：把正文交给 novel_chars（book + text），它直接给出「N 字 + 本书区间 + 达标与否」——**别自己数字数，更别把整章塞进 bash/python 去数**（那是本书最贵的一条路：真机实测整章塞进 shell 数字数，一章重生成四遍）。确认 ≥简报给的「下限 +${CHAR_MARGIN}」再提交（未自定义时即 ${config.minChapterChars + CHAR_MARGIN}）——模型常把中文字数估短（卡在 1980 这类贴线值），且机审要求留 ${CHAR_MARGIN} 字余量，卡线值会被口径抖动打回。门禁：细纲未批准→拒绝；机审不过（字数上下限/与前文高度重复/要素缺失）→拒绝；账本同章改值冲突→拒绝。**引号规范（GB/T 15834—2011）：横排文稿国标引号为弯引号“”‘’——正文一律用弯引号，禁用直角引号「」『』（落盘时自动转换并在 warnings 计数，下笔就写对才不打断语感）。**通过后版本化保存（永不覆盖旧版）+ 落账 + 审计。**节奏铁律：一次只写一章**——本章落盘后立即停下向用户汇报（本章要点 + 下一章建议），由用户决定是否继续，绝不擅自连写下一章。**字数区间怎么定**：用户给了每章字数就用它（锻炉面板「本章字数」或 novel_project action=chars），否则用投放平台口径（${platformLimitsText()}），两者都没给才用上面的默认值；落在区间中段、别贴顶线（超顶线在番茄是完读率杀手，会被直接打回）。`,
        parameters: {
            book: { type: 'string', required: true, description: '书目名。' },
            chapter: { type: 'integer', required: true, description: '章号。' },
            title: { type: 'string', required: true, description: '本章标题（进文件名，非法字符自动清洗）。' },
            content: { type: 'string', required: true, description: '本章正文全文（按「落笔即防」规范写干净再交；引号一律用弯引号“”‘’，不用直角引号「」『』）。' },
            summary: { type: 'string', required: true, description: '本章一句话梗概（进章节索引，供后续写前简报）。' },
            cast: { type: 'string', description: '本章出场人物（逗号分隔），用于覆盖率检查与账本摘要。' },
            facts_updates: { type: 'string', description: '本章状态变化，多行「实体|键|值[|备注][|状态]」（如：测试角色|境界|筑基三层）。状态三态 confirmed/unknown/pending：设定还没定的写 unknown 并写明原因（正文不得替它补值），待复核写 pending。账本冲突会拒绝保存。' },
            facts_evidence: { type: 'string', description: '可选：facts_updates 里每条变化在**本章正文**里的原文证据，多行「实体|键|正文原句」。给了就硬校验——证据必须逐字（忽略空白差异）出现在本次提交的正文里，找不到整章拒绝保存（防「账本记了正文没写的事」）；不给不做校验。一行对应一条 facts_updates。' },
            cognition_updates: { type: 'string', description: '可选：本章认知变化，多行「谁|知道|信息」或「谁|不知道|信息」（如：张三|不知道|师尊是凶手）。「读者|知道|信息」记读者已知（信息差）；「读者|不知道」不记账（悬念是默认态），给了会**自动剔除**并在回执 warnings 提示，不会拒章。人物**初次得知**某事的那一章必须声明——认知账本会在后续章节的写前简报里守住「谁知道什么」的边界，防「不该知道的人知道了」。' },
            basis: { type: 'string', description: '本次依据的简报指纹（novel_briefing 回执里的 basis.digest，原样带回来）。带上它，落盘时会核对你用的简报与当前设定是否还一致——不一致会明确告警。不带也能查（服务端有自己留的记录），带上多一道交叉核对。' },
            beat: { type: 'string', enum: ['推进', '高潮', '过渡'], description: '本章节奏类型申报（战略层节奏对账的数据源）：推进=主线/支线实质前进；高潮=小高潮/爽点兑现/卷末高潮；过渡=铺垫/日常/转场。如实申报——连续平淡超蓝图上限记 climax-gap 债，虚报高潮会在复盘时与正文对不上。' },
            keyLines: { type: 'array', items: { type: 'string' }, description: '可选（最多 3 条）：本章 1–3 条**最关键原句**（逐字抄录，不改写）。落盘时逐字校验——不是本章正文的子串（空白归一）就告警，定位不到说明你抄记错了或正文改过；校验通过的原文行会随章节索引留存，供后续写前简报**逐字**回忆前文（比自由 summary 可靠）。没有拿得准的关键原句就不给，别为凑数硬摘。' },
        },
        output: {
            schema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                    book: { type: 'string', required: true },
                    chapter: { type: 'integer', required: true },
                    path: { type: 'string', required: true },
                    version: { type: 'integer', required: true },
                    chars: { type: 'integer', required: true },
                    forced: { type: 'boolean', required: true },
                    // （引号规范·GB/T 15834—2011）：本次落盘前自动转换的直角引号数
                    // （「」『』→“”‘’，栈式配对嵌套交替）。模型可转述给用户；0 = 无需转换。
                    quoteConverted: { type: 'integer', required: true },
                    // 进度卡：模型章末汇报的事实由**工具现算**（方向1 汇报走代码强制），
                    // 模型只转述，不得自数/自抄历史消息里的旧数字。
                    progress: { type: 'object', required: true, additionalProperties: false, properties: {
                        chapters: { type: 'integer', required: true },
                        facts: { type: 'integer', required: true },
                        openForeshadows: { type: 'integer', required: true },
                        pendingProposals: { type: 'integer', required: true },
                        nextChapter: { type: 'integer', required: true },
                        nextOutlineReady: { type: 'boolean', required: true },
                        session: { type: 'object', additionalProperties: false, properties: {
                            chapters: { type: 'integer', required: true },
                            firstAvg: { type: 'integer', required: true },
                            // 首稿序列（按章号升序）：面板/模型看的是**趋势**，不是单个均值
                            firstSeries: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
                                chapter: { type: 'integer', required: true }, chars: { type: 'integer', required: true },
                            } } },
                            // 参照＝全书**其它会话**的首稿均值（同口径；旧版这里是成稿
                            // 基线，与首稿不同口径 → 门禁越起作用比值越低，第 1 章就误报）
                            bookFirstAvg: { type: 'integer', required: true },
                            // 首稿被门禁驳回过的章数（0.21.x）：>0 才配说「首稿≠成稿」
                            rejectedFirstDrafts: { type: 'integer' },
                            referenceChapters: { type: 'integer', required: true },
                            warn: { type: 'string' },
                            // 疲劳分级：'hard' = 上下文体量判死（继续写大概率 400），'soft' = 质量建议
                            level: { type: 'string' },
                            // 上下文体量估算（保守下限：草稿两份 + 每回合简报包；其余回执未计）
                            contextEst: { type: 'object', additionalProperties: false, properties: {
                                turns: { type: 'integer', required: true },
                                draftChars: { type: 'integer', required: true },
                                estTokens: { type: 'integer', required: true },
                                budgetTokens: { type: 'integer', required: true },
                                pct: { type: 'integer', required: true },
                            } },
                        } },
                    } },
                    addedFacts: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
                        entity: { type: 'string', required: true }, key: { type: 'string', required: true },
                        value: { type: 'string', required: true }, chapter: { type: 'integer', required: true },
                        status: { type: 'string', required: true },
                        note: { type: 'string' },
                        // 正文证据（facts_evidence 校验通过时随行落账；缺省无此键）
                        evidence: { type: 'string' },
                    } } },
                    addedCognition: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
                        subject: { type: 'string', required: true },
                        // knows/doesNotKnow（机器值；「读者|知道」也走 knows，subject 区分）
                        verb: { type: 'string', required: true },
                        info: { type: 'string', required: true }, chapter: { type: 'integer', required: true },
                    } } },
                    // 认知倒退显形（对已知的 info 重申「不知道」——失忆/装傻合法，但必须看见）
                    cognitionRegressions: { type: 'array', required: true, items: { type: 'string' } },
                    audit: { type: 'object', required: true, additionalProperties: false, properties: {
                        chars: { type: 'integer', required: true },
                        paragraphCount: { type: 'integer', required: true },
                        avgParagraphChars: { type: 'integer', required: true },
                        sentenceCount: { type: 'integer', required: true },
                        dialogueRatio: { type: 'number', required: true },
                        endingHook: { type: 'object', required: true, additionalProperties: false, properties: {
                            detected: { type: 'boolean', required: true }, kind: { type: 'string' },
                        } },
                        repetition: { type: 'object', required: true, additionalProperties: false, properties: {
                            chapter: { type: 'integer' }, jaccard: { type: 'number', required: true },
                        } },
                        coverage: { type: 'object', required: true, additionalProperties: false, properties: {
                            terms: { type: 'integer', required: true },
                            missing: { type: 'array', items: { type: 'string' }, required: true },
                        } },
                        latinRuns: { type: 'array', items: { type: 'string' }, required: true },
                        // （引号规范）：直角引号命中次数（机审判定 quoteStyle 用）
                        cornerQuotes: { type: 'integer', required: true },
                    } },
                    noai: { type: 'object', required: true, additionalProperties: false, properties: {
                        score: { type: 'integer', required: true }, level: { type: 'string', required: true },
                        topIssues: { type: 'array', items: { type: 'string' }, required: true },
                    } },
                    contentGate: { type: 'object', required: true, additionalProperties: false, properties: {
                        ok: { type: 'boolean', required: true },
                        blocking: { type: 'array', items: { type: 'string' }, required: true },
                        warnings: { type: 'array', items: { type: 'string' }, required: true },
                        // 豁免留痕（条件键：有豁免命中才出现，chapter-commit 同源追加）——
                        // 声明必须与回执逐字段一致（不变量③），漏声明 = 命中豁免即 INVALID_TOOL_OUTPUT
                        waived: { type: 'integer' },
                        waivedItems: { type: 'array', items: { type: 'string' } },
                        // content-gate.js 返回的完整检查集（⑬对白机械/⑭写法规则/其余维度），工具原样透传
                        checks: { type: 'object', additionalProperties: false, properties: {
                            deadHits: { type: 'array', items: { type: 'string' }, required: true },
                            staleHits: { type: 'array', items: { type: 'string' }, required: true },
                            debtCheck: { type: 'object', additionalProperties: false, properties: {
                                chapter: { type: 'integer' }, code: { type: 'string' }, level: { type: 'string' },
                            } },
                            placeholder: { type: 'string' },
                            personCheck: { type: 'object', additionalProperties: false, properties: {
                                single: { type: 'boolean', required: true },
                                mixed: { type: 'array', items: { type: 'string' }, required: true },
                            } },
                            hiddenLeaks: { type: 'array', items: { type: 'string' }, required: true },
                            unknownFills: { type: 'array', items: { type: 'string' }, required: true },
                            staleRelations: { type: 'array', items: { type: 'string' }, required: true },
                            arcStalls: { type: 'array', items: { type: 'string' }, required: true },
                            pledgeIssues: { type: 'array', items: { type: 'string' }, required: true },
                            truncation: { type: 'object', additionalProperties: false, properties: {
                                had: { type: 'boolean', required: true }, at: { type: 'integer' },
                            } },
                            aiSelf: { type: 'object', additionalProperties: false, properties: {
                                detected: { type: 'boolean', required: true }, confidence: { type: 'number' },
                            } },
                            engineeringLeak: { type: 'array', items: { type: 'string' }, required: true },
                            verbatimRepeat: { type: 'array', items: { type: 'string' }, required: true },
                            promiseChecks: { type: 'array', items: { type: 'string' }, required: true },
                            forbiddenHits: { type: 'object', additionalProperties: false, properties: {
                                counts: { type: 'object', additionalProperties: false, properties: {
                                    total: { type: 'integer', required: true }, cjk: { type: 'integer', required: true },
                                    latin: { type: 'integer', required: true }, mixed: { type: 'integer', required: true },
                                }, required: true },
                                samples: { type: 'array', items: { type: 'string' }, required: true },
                            }, required: true },
                            ledgerFlavor: { type: 'object', additionalProperties: false, properties: {
                                dialogueRatio: { type: 'number', required: true },
                                settlementPerK: { type: 'number', required: true },
                                humanTouchPerK: { type: 'number', required: true },
                            } },
                            // ⑬ 对白机械度（同 ⑫ 同档 report-only）：三联合判定
                            dialogueTexture: { type: 'object', additionalProperties: false, properties: {
                                stiff: { type: 'boolean', required: true },
                                dialogueRatio: { type: 'number', required: true },
                                markerPerK: { type: 'number', required: true },
                                apodicticPerK: { type: 'number', required: true },
                                prescriptions: { type: 'array', items: { type: 'string' }, required: true },
                            } },
                            // ⑭ 书级写法规则（forbidden/risk/encourage 三层）：forbidden≥1 blocking
                            writingRules: { type: 'object', additionalProperties: false, properties: {
                                blocking: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
                                    code: { type: 'string', required: true }, message: { type: 'string', required: true },
                                } } },
                                warnings: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
                                    code: { type: 'string', required: true }, message: { type: 'string', required: true },
                                } } },
                            } },
                        } },
                    } },
                    // 质量债（⑦）：本章欠的账。level = 本章最重的一档
                    // （none/minor/major/hard）——minor 是可以欠着的局部瑕疵，
                    // major 影响后续结构该停下重规划，hard 是被 force 放行的硬门禁。
                    qualityDebt: { type: 'object', required: true, additionalProperties: false, properties: {
                        level: { type: 'string', required: true },
                        items: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
                            code: { type: 'string', required: true }, level: { type: 'string', required: true },
                            message: { type: 'string', required: true },
                        } } },
                    } },
                    gate: { type: 'object', additionalProperties: false, properties: {
                        coverage: { type: 'number', required: true },
                        drift: { type: 'number' },
                        missedScenes: { type: 'array', items: { type: 'string' }, required: true },
                        bannedHits: { type: 'array', items: { type: 'string' }, required: true },
                        passed: { type: 'boolean', required: true },
                    } },
                    warnings: { type: 'array', items: { type: 'string' }, required: true },
                    reminders: { type: 'array', items: { type: 'string' }, required: true },
                    // 索引续建实况（落盘后由工具现算，模型只转述）：ok 与降级都必须可见，
                    // 静默失败会让「回溯用摘录」这条路悄悄断掉，模型退回整章读。
                    indexNote: { type: 'string', required: true },
                    // 逐字关键行实况（可选输入才出）：kept = 校验通过随索引留存的原文行，
                    // broken = 在正文里定位不到（告警不拦——抄记错或正文改过，修是模型的账）。
                    // 键本身可选（没给 keyLines 就没有本键，宿主 lossless 不炸），值恒数组。
                    keyLines: { type: 'object', additionalProperties: false, properties: {
                        kept: { type: 'array', required: true, items: { type: 'string' } },
                        broken: { type: 'array', required: true, items: { type: 'string' } },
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
            const n = args.chapter;
            if (!Number.isInteger(n) || n < 1) throw new Error('chapter 必须是正整数');
            if (typeof args.title !== 'string' || args.title.trim() === '') throw new Error('title 不能为空');
            if (typeof args.content !== 'string' || args.content.trim() === '') throw new Error('content 不能为空');
            if (typeof args.summary !== 'string' || args.summary.trim() === '') throw new Error('summary 不能为空（供后续写前简报）');

            // 全部硬约束在 lib/chapter-commit.js —— 与 D2 并发批量起草共用同一条提交链。
            // 这里只做入参校验，然后交给它（阶段门禁/熔断/机审/账本/内容门禁/契约指标/落盘/审计）。
            // 字数门禁按本书档位取：自定义区间 > 平台口径 > 插件配置（novel.json 是唯一真相）。
            // 三档都没设过时 effectiveCharConfig 原样返回同一个 config 引用——默认行为结构性不变。
            const { config: cfg } = effectiveCharConfig(config, novel);
            // B4：被剔除的「读者|不知道」行告警（parseCognitionLines 回调收集，落盘后进回执）
            const cognitionDropped = [];
            const updates = parseFactLines(args.facts_updates);
            const evidences = parseFactEvidence(args.facts_evidence, { updates });
            const committed = await commitChapter({
                config: cfg, io, p, book, novel, n,
                title: args.title, content: args.content, summary: args.summary,
                castNames: args.cast !== undefined ? parseList(args.cast) : [],
                updates,
                evidences,
                cognitions: parseCognitionLines(args.cognition_updates,
                    // B4（2026-12-21）：「读者|不知道」行剔除而非整章拒收，告警进回执 warnings——
                    // 错误是「多余」不是「有害」，整批作废只让模型白跑一轮。
                    (msg) => cognitionDropped.push(msg)),
                // 闸门收紧 A：模型工具面不再暴露 force——放行硬门禁是用户主权动作（面板/REST「仍要保存」，
                // committedBy:'user'）。模型路径恒 force:false；commitChapter 的 force 形参保留给 REST/批量通道。
                // forceAvailable:false = 本通道**没有**放行权限 → 驳回文案不指向「用 force:true」
                // （模型面没这个入参，指了就是死指令），改指作者面板的「仍要保存」。
                force: false,
                forceAvailable: false,
                basisDigest: typeof args.basis === 'string' && args.basis.trim() !== '' ? args.basis.trim() : null,
                // 逐字关键行（可选，最多 3 条）：逐条归一为去空白字符串，非字符串条目丢弃——
                // 校验/告警在 commitChapter（与 facts_evidence 同链，批量通道天然继承）。
                keyLines: Array.isArray(args.keyLines)
                    ? args.keyLines.filter((x) => typeof x === 'string' && x.trim() !== '').slice(0, 3)
                    : [],
                beat: ['推进', '高潮', '过渡'].includes(args.beat) ? args.beat : null,
                engine,
            });
            // 写章工具在返回前等在飞自动打标：后台任务在进程退出时会被丢（headless MCP
            // 一次调用完就退），"排队了" 不能变成 "永远没标上"。提交链本身仍不阻塞
            // （批量/提交链测试依赖非阻塞语义），等待只属于交互式工具返回这一层。
            const pendingAnnotate = pendingAutoAnnotate(book);
            if (pendingAnnotate !== null) await pendingAnnotate;
            // Star 轻提示（0.21.x）：从 boot 挪到「第一次真正落盘一章」——
            // 每次启动都刷一行 stderr 是纯噪声（插件这轮没用上也在刷）。
            starHintOnce();
            // B4：剔除告警并入回执 warnings（committed 由本次调用新建，push 安全）
            if (cognitionDropped.length > 0 && Array.isArray(committed.warnings)) {
                committed.warnings.push(...cognitionDropped);
            }
            return { book, chapter: n, ...committed };
        },
        render: (_args, v) => textBlock(
            `已保存 第${v.chapter}章 v${v.version}（${v.chars} 字）→ ${v.path}${v.forced ? '（⚠ force 放行）' : ''}\n`
            + `机审：段 ${v.audit.paragraphCount}·对话占比 ${v.audit.dialogueRatio}·章末钩子 ${v.audit.endingHook.detected ? v.audit.endingHook.kind : '无'}·与前文最大重合 ${v.audit.repetition.jaccard}`
            + `${v.quoteConverted > 0 ? `·直角引号已转换 ${v.quoteConverted} 处` : '·直角引号 0'}\n`
            + `去AI味：${v.noai.level}（${v.noai.score}/100）${v.noai.topIssues.length > 0 ? `\n  - ${v.noai.topIssues.join('\n  - ')}` : ''}\n`
            + `内容门禁：${v.contentGate.ok ? '通过 ✓' : '⚠ 有阻断项（force 放行）'}\n`
            + (v.warnings.length > 0 ? `警告：${v.warnings.join('；')}\n` : '')
            + `${v.indexNote}\n`
            + `账本落账 ${v.addedFacts.length} 条${v.addedCognition.length > 0 ? `\n认知落账 ${v.addedCognition.length} 条：${v.addedCognition.map((c) => `${c.subject}${c.verb === 'knows' ? '知道' : '不知道'}「${c.info}」`).join('；')}` : ''}\n`
            + `进度卡（本章落盘后现状，据实转述、勿自数）：已写 ${v.progress.chapters} 章 · 账本 ${v.progress.facts} 条 · 伏笔在册 ${v.progress.openForeshadows} 条 · 待批提案 ${v.progress.pendingProposals} 条；下一章 第${v.progress.nextChapter}章${v.progress.nextOutlineReady ? '细纲已就绪' : '细纲待 novel_outline save_chapter'}`
            + (v.progress.session
                ? `\n会话状态：本会话已写 ${v.progress.session.chapters} 章 · 首稿均长 ${v.progress.session.firstAvg} 字`
                  + `（${(v.progress.session.rejectedFirstDrafts ?? 0) > 0
                      ? `首稿＝门禁驳回前的初稿字数，不是成稿字数（本会话有 ${v.progress.session.rejectedFirstDrafts} 章的首稿被驳回过）`
                      : `首稿＝该章第一次提交的稿；本会话各章均一次过，首稿即成稿`}；其它会话首稿均值 ${v.progress.session.bookFirstAvg} 字，参照 ${v.progress.session.referenceChapters} 章）`
                  + (v.progress.session.warn
                    ? `\n⚠ ${v.progress.session.warn}\n⚠⚠ 会话疲劳已触发——本轮回复必须向用户【显式】建议换新会话：面板疲劳横幅「创建新会话并交接」一键完成（新会话粘贴交接摘要即续写）。不要沉默地继续写下一章。`
                    : '')
            + (v.keyLines
                ? (v.keyLines.broken.length > 0
                    ? `\n逐字关键行：${v.keyLines.kept.length} 条留存${v.keyLines.broken.length} 条定位不到（${v.keyLines.broken.join('；')}）——是抄记错了还是正文改过，核一下`
                    : `\n逐字关键行 ${v.keyLines.kept.length} 条已随索引留存（后续简报将按原句回忆本章）`)
                : '')
                : '')
            + `\n交付：正文已随本次落盘送达（面板章节列表立即可见），不要再调宿主 present 重复交付。`
        ),
    });
}
