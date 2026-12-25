// lib/tools/review-tools.js — novel_diagnose / novel_polish。
// 评审侧工具：黄金三章确定性诊断；段落级润色病灶定位 +「润色也走提案制」提交。

import { defineTool } from './define-tool.js';
import { pathsFor, chapterRelPath, effectiveCharConfig } from '../store.js';
import { assertBookName, createFsio, sessionCwd, updateJson } from '../fsio.js';
import { audit, requireBook, textBlock } from './common.js';
import { diagnoseIntro } from '../diagnose.js';
import { analyzeParagraphs, validatePolishEdits, validateReviewQuotes } from '../polish.js';
import { computeAudit, auditVerdict } from '../audit.js';
import { normalizeQuotes } from '../punctuation.js';
import { recordRejection } from '../circuit-breaker.js';
import { renderSamplesSection } from '../samples.js';
// 提案落盘四步（写文件 + 登记索引 + 版本守卫 + 审计）只有一个实现：
// submitRevisionProposal（proposals.js）。此前 submit 自己拼 id + writeJson 'create'
// + saveBook 整体回写，是提案全链路版本守卫的后门（并发注册/应用时整体快照抹别人
// 的索引，同毫秒撞 id 时新内容丢、旧提案留册）。
import { submitRevisionProposal } from '../proposals.js';

export function defineDiagnoseTool(ctx, config) {
    return defineTool({
        name: 'novel_diagnose',
        description: '黄金三章确定性诊断：逐章输出 钩子/开场/冲突/信息灌输 四维数字（0-100）与可操作建议，总评给一句结论。审阅者拿数字做判断，不是模型口味。',
        parameters: {
            book: { type: 'string', required: true, description: '书目名。' },
            chapters: { type: 'integer', description: '要诊断的章节数（默认取前 3 章的上限）。' },
        },
        output: {
            schema: {
                type: 'object', additionalProperties: false,
                properties: {
                    book: { type: 'string', required: true }, action: { type: 'string', required: true },
                    overall: { type: 'string', required: true },
                    perChapter: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
                        chapter: { type: 'integer', required: true }, title: { type: 'string', required: true },
                        hook: { type: 'integer', required: true }, opening: { type: 'integer', required: true },
                        conflict: { type: 'integer', required: true }, infodump: { type: 'integer', required: true },
                    } } },
                    issues: { type: 'array', items: { type: 'string' }, required: true },
                },
            },
        },
        isConcurrencySafe: () => true,
        async execute(args, exec) {
            const book = assertBookName(args.book);
            const io = createFsio(ctx, exec, sessionCwd(exec));
            const p = pathsFor(book);
            const { novel } = await requireBook(io, book);
            const limit = Number.isInteger(args.chapters) && args.chapters >= 1 ? args.chapters : 3;
            const keys = Object.keys(novel.chapters ?? {}).map(Number).filter((k) => k >= 1).sort((a, b) => a - b).slice(0, limit);
            const chapters = [];
            for (const k of keys) {
                // 路径收口（跟进项①）：越书路径按缺章跳过。
                const rec = novel.chapters[String(k)];
                const rel = chapterRelPath(rec, book);
                if (rel === null) continue;
                const content = await io.readText(rel);
                if (content !== null) chapters.push({ chapter: k, title: rec.title, content });
            }
            const outline = (await io.readText(p.bookOutline)) ?? '';
            const d = diagnoseIntro({ chapters, outline, logline: novel.logline ?? '' });
            return { book, action: 'diagnose', overall: d.overall, perChapter: d.perChapter, issues: d.issues };
        },
        render: (_args, v) => textBlock(
            `黄金三章诊断 —— ${v.overall}\n${v.perChapter.map((c) =>
                `第${c.chapter}章《${c.title}》：钩子 ${c.hook} 开场 ${c.opening} 冲突 ${c.conflict} 灌输 ${c.infodump}`).join('\n')}\n`
            + (v.issues.length ? `\n建议：\n${v.issues.map((s) => `- ${s}`).join('\n')}` : '')
        ),
    });
}

export function definePolishTool(ctx, config) {
    return defineTool({
        name: 'novel_polish',
        description: '润色定位 + 提交：analyze 返回本章段落级病灶（AI 味/长段/灌输腔/章末钩子）；submit 把模型改好的整章文本作为「润色提案」提交（走提案制、用户确认才 apply 新版本，永不覆盖旧版）。**保守编辑守卫**：提交前逐条对照原稿——改标题、引入高危易混字直接拒绝；整章大幅膨胀/大面积重写只警告不拦（是重写还是润色由用户看警告决定）。',
        parameters: {
            action: { type: 'string', required: true, enum: ['analyze', 'submit'], description: 'analyze 定位病灶；submit 提交润色提案。' },
            book: { type: 'string', required: true, description: '书目名。' },
            chapter: { type: 'integer', required: true, description: '章号。' },
            content: { type: 'string', description: 'submit 必填：润色后的整章文本。' },
            reason: { type: 'string', description: 'submit：润色说明（进审计/提案）。' },
            review_quotes: { type: 'string', description: 'submit 可选：审稿引文，多行「位置|原文原句」（如「段3|他把刀递出去，手在抖」）——给了就硬校验：引文必须逐字（忽略空白）出现在原文里，太短（忽略空白后 <4 字）或找不到即整章拒收（计熔断口径）。不提供不校验（向后兼容：没有引文诉求的普通润色不受影响）。审稿结论引用了某句原文当证据时填它——凭印象补全/改写转述的引文会在这里被拒，与 facts_evidence 同一道闸。' },
        },
        output: {
            schema: {
                type: 'object', additionalProperties: false,
                properties: {
                    book: { type: 'string', required: true }, action: { type: 'string', required: true }, chapter: { type: 'integer', required: true },
                    chapterHook: { type: 'string' },
                    id: { type: 'string' }, status: { type: 'string' }, previous_version: { type: 'integer' },
                    quoteViolations: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
                        label: { type: 'string', required: true },
                        reason: { type: 'string', required: true },
                    } } },
                    risks: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
                        severity: { type: 'string', required: true }, code: { type: 'string', required: true }, message: { type: 'string', required: true },
                    } } },
                    paragraphs: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
                        paragraph: { type: 'integer', required: true }, chars: { type: 'integer', required: true },
                        aiScore: { type: 'integer', required: true }, issues: { type: 'array', items: { type: 'string' }, required: true },
                    } } },
                    next: { type: 'string' },
                    // analyze：候选池样稿（revise 边界），改写时的表达标尺；无样稿时省略
                    samplePrompt: { type: 'string' },
                },
            },
        },
        isConcurrencySafe: () => false,
        async execute(args, exec) {
            const book = assertBookName(args.book);
            const io = createFsio(ctx, exec, sessionCwd(exec));
            const p = pathsFor(book);
            const { novel } = await requireBook(io, book);
            if (!Number.isInteger(args.chapter) || args.chapter < 1) throw new Error('chapter 必须是正整数');
            const rec = novel.chapters?.[String(args.chapter)];
            if (rec?.path === undefined) throw new Error(`第${args.chapter}章尚未保存`);
            // 润色稿的字数上下限同样按本书档位取（自定义 > 平台 > 插件默认）：
            // 润色产物最终要过 applyProposal 的机审，两处口径不一致就是白跑一趟。
            const { config: bookConfig } = effectiveCharConfig(config, novel);

            if (args.action === 'analyze') {
                // 路径收口（跟进项①）：越书路径不读。
                const rel = chapterRelPath(rec, book);
                if (rel === null) throw new Error(`章节路径越出书目录（索引可能被污染，先 novel_project repair 对账）：${String(rec.path).slice(0, 80)}`);
                const content = await io.readText(rel);
                if (content === null) throw new Error(`章节文件缺失：${rel}`);
                const a = analyzeParagraphs(content, { top: Math.max(1, config.scanTopK) });
                // 样稿注入（v1.7.1 接线）：润色 = 修订现有文本，注入 revise 边界样稿，
                // 让「改多好」有个本书自己的标尺（而非模型默认腔调）。体量封顶 2 段×220 字。
                const samples = (await io.readJson(p.samples)) ?? [];
                // offset=章号：样稿随章滚动（与写章简报同一纪律——同章重跑同组，换章换段）。
                const samplePrompt = renderSamplesSection(samples, { purpose: 'revise', scope: 'novel', offset: args.chapter });
                return {
                    book, action: 'analyze', chapter: args.chapter,
                    // 无钩子时省略 chapterHook 键——null 会被宿主判 INVALID_TOOL_OUTPUT
                    ...(a.chapterHook !== null ? { chapterHook: a.chapterHook } : {}),
                    paragraphs: a.paragraphs,
                    // 无样稿时省略该键（空串会占位；宿主 schema 允许省略）
                    ...(samplePrompt !== '' ? { samplePrompt } : {}),
                    next: `${a.paragraphs.length} 处病灶——让模型针对这些改写全章，再 novel_polish submit 提交润色提案`,
                };
            }

            // submit —— 润色也走提案制（复用 propose 的 id/status 约定）
            if (!args.content || String(args.content).trim() === '') throw new Error('submit 需要 content（润色后的整章文本）');

            // 审稿引文 grounding（v1.4.0 主线3）：给了 review_quotes 就硬校验——引文必须
            // 逐字（忽略空白）在**原文**里找到（不是润色稿！审稿证据引的是「改之前那句」）。
            // 与 facts_evidence 同一道闸：不提供不校验（向后兼容），提供了就必须是真的。
            // 这里只解析行；校验必须在 original 读取之后（validateReviewQuotes 要拿原文比对，
            // 提前引用会 TDZ——曾把校验放这里直接 ReferenceError，主线3 上线即死）。
            let pendingQuotes = [];
            if (typeof args.review_quotes === 'string' && args.review_quotes.trim() !== '') {
                const lines = args.review_quotes.split('\n').map((l) => l.trim()).filter((l) => l !== '');
                pendingQuotes = lines.map((l) => {
                    const bar = l.indexOf('|');
                    if (bar <= 0) throw new Error(`review_quotes 行格式错误（需要 位置|原文原句）：${l}`);
                    return { label: l.slice(0, bar).trim() || '（未标注位置）', quote: l.slice(bar + 1).trim() };
                });
            }
            // 引号规范（GB/T 15834—2011）先行：机审与守卫都跑在规范化后的文本上，
            // 否则带直角引号的润色稿在这里被 quoteStyle:block 拒掉——转换是三个入库口
            // 的统一前置（写章/提案/润色），杜绝而不熔断。
            const quoteNorm = normalizeQuotes(String(args.content).trim());
            const content = quoteNorm.text;
            const chars = content.replace(/\s/g, '').length;
            if (chars < bookConfig.minChapterChars) throw new Error(`润色稿 ${chars} 字低于下限 ${bookConfig.minChapterChars}，未提交`);

            // 保守编辑守卫（autoproof 保守三原则）：防「校对改出新错」——改标题/引入易混字直接拒绝。
            // 路径收口（跟进项①）：原文读不到（含越书路径）就拒绝提交——空原文会让守卫形同虚设。
            const originalRel = chapterRelPath(rec, book);
            if (originalRel === null) throw new Error(`第${args.chapter}章正文路径越出书目录（索引可能被污染，先 novel_project repair 对账），润色守卫无法比对原文，未提交`);
            const original = await io.readText(originalRel);
            if (original === null) {
                // 索引记了这一版但文件不在（repair 之前的孤儿态）：空原文会让逐条守卫
                // 把整章当全新稿——「大面积重写只警告」在空原文上彻底失明，拒提交。
                throw new Error(`第${args.chapter}章正文文件缺失（索引记录了版本但文件不在，先 novel_project repair 对账）——润色守卫无法比对原文，未提交`);
            }
            // 引文校验（原文已在手上）：违规整章拒收——与 facts_evidence 同口径（计熔断，不走 force 放行通道）
            const quoteViolations = validateReviewQuotes(pendingQuotes, original);
            if (quoteViolations.length > 0) {
                // 计熔断（此前注释承诺了却没实现）：同一章反复提交引文过不了 grounding 的
                // 润色稿，3 次触发熔断锁写链。updateJson 收口（并发安全），拒绝照旧抛。
                await updateJson(io, p.meta, (latest) => {
                    recordRejection(latest, args.chapter, {
                        code: 'polish-quotes', detail: quoteViolations.map((v) => v.label).join('、'),
                    });
                    return { value: latest };
                });
                await audit(io, p, 'polish/rejected_quotes', { chapter: args.chapter, labels: quoteViolations.map((v) => v.label) });
                throw new Error(`审稿引文未通过 grounding，润色提案未提交（已计入本章熔断计数）：\n${quoteViolations.map((v) => `「${v.label}」${v.reason}`).join('\n')}`);
            }
            const guard = validatePolishEdits(original, content, {
                names: Array.isArray(novel.cast) ? novel.cast : [],
            });
            if (!guard.ok) {
                await audit(io, p, 'polish/rejected', { chapter: args.chapter, blocking: guard.blocking.map((r) => r.code) });
                throw new Error(`润色稿被保守编辑守卫拦下，未提交：${guard.blocking.map((r) => r.message).join('；')}`);
            }

            // 机审：字数上限 + 重复率（与 write_chapter 同一标准）
            if (chars > bookConfig.maxChapterChars) throw new Error(`润色稿 ${chars} 字超过上限 ${bookConfig.maxChapterChars}，未提交`);
            const window = Number.isInteger(config.repetitionWindow) && config.repetitionWindow >= 1 ? config.repetitionWindow : 10;
            const chapterKeys = Object.keys(novel.chapters ?? {}).map(Number).filter((k) => k < args.chapter).sort((a, b) => b - a).slice(0, window);
            const previous = [];
            for (const k of chapterKeys) {
                // 路径收口（跟进项①）：越书路径按缺章跳过。
                const rec = novel.chapters[String(k)];
                const rel = chapterRelPath(rec, book);
                if (rel === null) continue;
                const text = await io.readText(rel);
                if (text !== null) previous.push({ chapter: k, content: text });
            }
            const auditResult = computeAudit({ content, previous, terms: [] });
            const verdict = auditVerdict(auditResult, bookConfig);
            if (!verdict.ok) {
                throw new Error(`润色稿机审未通过：${verdict.problems.join('；')}`);
            }
            // 与 novel_propose / 旁路引擎同一条落盘链（读时版本 + 冲突重放）：
            // submitRevisionProposal 自己写提案文件 + updateJson 登记索引 + 审计（actor=agent）。
            // expectedBaseVersion = 提交时看到的当前版——CAS 复核：登记瞬间正文已被应用了
            // 别的提案时响亮失败（此前漏传，陈旧基线静默走三路自动合并）。
            const created = await submitRevisionProposal(io, book, {
                chapter: args.chapter, content, reason: args.reason ?? 'polish', actor: 'agent',
                expectedBaseVersion: rec.latest,
            });
            await audit(io, p, 'polish/submit', { id: created.id, chapter: args.chapter, chars, warnings: guard.warnings.map((w) => w.code) });
            return {
                book, action: 'submit', chapter: args.chapter, id: created.id, status: created.status, previous_version: rec.latest,
                ...(guard.warnings.length > 0 ? { risks: guard.warnings.map((w) => ({ severity: w.severity, code: w.code, message: w.message })) } : {}),
                next: `润色提案 ${created.id} 已登记——用户确认后应用提案生成 v${rec.latest + 1}${guard.warnings.length > 0 ? '（先看上面的保守性警告）' : ''}`,
            };
        },
        render: (_args, v) => textBlock(
            v.action === 'analyze'
                ? `第${v.chapter}章 段落级病灶 ${v.paragraphs.length} 处（章末钩子：${v.chapterHook ?? '无'}）\n${v.paragraphs.map((q) => `- ¶${q.paragraph}（${q.chars}字，AI味${q.aiScore}）：${q.issues.join('；')}`).join('\n')}`
                : `已提交润色提案 ${v.id}（v${v.previous_version} → 待应用成 v${v.previous_version + 1}），走提案制不改原稿`
                    + (v.risks !== undefined && v.risks.length > 0 ? `\n\n保守性警告（不拦，但你该看一眼）：\n${v.risks.map((r) => `⚠ ${r.message}`).join('\n')}` : '')
        ),
    });
}
