// lib/tools/search-tools.js — novel_search（G1 检索：长篇「找回来」能力）。
//
// 写到 100 章以后，「第 12 章那个戴斗笠的人是谁」靠模型记忆一律失败，靠 briefing 也只有
// 近几章的窗口。这个工具给作者一个**按自己的记忆碎片**把段落找回来的入口。
//
// 三个动作：
//   build    建/增量建索引（只处理新增或改动的块，指纹判断）
//   query    检索（词法路线；带标签的块自动获得语义增强）
//   annotate 给未打标的块补标签（走 D1 旁路引擎，零新增配置）
//
// 索引落在 `书/.novel/index.db`，是**派生物**：删了重跑即得，绝不参与一致性判定；
// `node:sqlite` 不可用时整体退化为关键词匹配，不抛错。

import { defineTool } from './define-tool.js';
import { pathsFor, chapterRelPath } from '../store.js';
import { assertBookName, createFsio, sessionCwd } from '../fsio.js';
import { audit, requireBook, textBlock } from './common.js';
import { liveChapterKeys } from '../rollback-tx.js';
import {
    searchChunks, searchChunksSubstring, indexStats, bigrams,
    untaggedChunks, hitRatio, makeSnippet, INDEX_RELATIVE, parseChapterSpec,
    isWeakResult, mergeExpandedHits,
    CORPUS_PROJECT, CORPUS_REFERENCE,
} from '../retrieval.js';
// 索引落盘的 node:fs / 真实路径解析收口在 index-store.js（repair 与 REST 共用同一份）；
// 建索引同样收口在那里（写章落盘后的自动续索引共用 indexChapters）。
import { openIndexForBook, indexChapters } from '../index-store.js';
import { annotateChunks, runExpandTask } from '../engine-tasks.js';

export function defineSearchTool(ctx, config, deps = {}) {
    /** D1 引擎（annotate 动作要用）。缺省 null → annotate 返回可读错误。 */
    const engine = deps.engine ?? null;

    return defineTool({
        name: 'novel_search',
        description: '长篇检索：把「那段大概写了什么」找回来。build 建/增量建索引（书/.novel/index.db，可删可重建）；query 按记忆碎片检索，返回章号+摘录+命中比例（词法二元切分，中文实测 11ms/次；弱结果时自动查询扩写——把碎片改写成多路候选词重查合并，需模型引擎，不可用时静默跳过）；annotate 给未打标的块补语义标签（走旁路引擎，让「决斗」能召回只写了「刀收回袖中」的那段）。索引是派生物，删了重跑即得；不支持 node:sqlite 的运行时自动退化为关键词匹配。',
        parameters: {
            action: { type: 'string', required: true, enum: ['build', 'query', 'annotate', 'status'], description: 'build 建/增量建索引；query 检索；annotate 补语义标签；status 看索引状态。' },
            book: { type: 'string', required: true, description: '书目名。' },
            q: { type: 'string', description: 'query 必填：检索词（可以是记忆碎片，如「戴斗笠的人」「码头 风灯」）。' },
            limit: { type: 'integer', description: 'query：最多返回几条（默认 8）。' },
            min_hit: { type: 'number', description: 'query：命中比例闸门（0-1，默认 0.25）。记不清时调低到 0.15 提高召回，噪声多时调高。' },
            corpus: { type: 'string', description: 'query：检索哪类语料。project=本书正文（默认，唯一可进续写上下文的语料）；reference=外部参考素材（只供查资料，命中内容的人名与设定不得照搬）；both=两类都查（谨慎，会把外部素材一起带进上下文）。' },
            chapters: { type: 'string', description: 'build/annotate：限定章节（如「1-20」「3,5,7」「15-」），缺省全书。' },
            top: { type: 'integer', description: 'annotate：本次最多打标几块（默认 20，控制成本）。' },
        },
        output: {
            schema: {
                type: 'object', additionalProperties: false,
                properties: {
                    book: { type: 'string', required: true },
                    action: { type: 'string', required: true },
                    hits: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
                        chapter: { type: 'integer', required: true }, seq: { type: 'integer', required: true },
                        snippet: { type: 'string', required: true }, hitRatio: { type: 'number', required: true },
                        score: { type: 'number', required: true }, tags: { type: 'string' },
                        // 语料标记（字段级隔离）：命中的这块属于哪类语料。
                        // reference 的块**默认根本不会被召回**（见 corpus 参数），
                        // 这个字段让「这次命中来自哪类语料」在结果里看得见。
                        corpus: { type: 'string' },
                    } } },
                    chunks: { type: 'integer' }, chapters: { type: 'integer' }, tagged: { type: 'integer' },
                    added: { type: 'integer' }, updated: { type: 'integer' }, removed: { type: 'integer' },
                    scanned: { type: 'integer' },
                    annotated: { type: 'integer' }, remaining: { type: 'integer' },
                    // 打标的成本口径（v1.3.0）：复用了多少、真正调了几次模型。
                    // reused  = 内容指纹缓存命中 + 同文本合并的块数（**没花模型调用**）
                    // calls   = 真正调了模型的次数
                    // deduped = 其中「同文本合并」省下的块数
                    reused: { type: 'integer' }, calls: { type: 'integer' }, deduped: { type: 'integer' },
                    mode: { type: 'string' }, degraded: { type: 'boolean', required: true },
                    reason: { type: 'string' },
                    expandedQueries: { type: 'array', items: { type: 'string' } },
                    notes: { type: 'array', items: { type: 'string' }, required: true },
                },
            },
        },
        isConcurrencySafe: () => false,
        async execute(args, exec) {
            const book = assertBookName(args.book);
            const io = createFsio(ctx, exec, sessionCwd(exec));
            const p = pathsFor(book);
            const { novel } = await requireBook(io, book);
            const notes = [];

            // 检索面只认现行线的章：回退归档的旧线章不建索引、召回出口按它过滤——
            // 废稿正文不该被当成现行剧情交回给模型当上下文。
            const chapterKeys = liveChapterKeys(novel);

            /** 打开索引（含目录创建）；真实路径解析与本地后端校验收口在 index-store.js。
             *  sqlite 不可用 / 后端不暴露真实路径时返回 ok:false 但不抛（检索降级）。 */
            const openForBook = () => openIndexForBook(io, p);

            // ── status ───────────────────────────────────────────────────
            if (args.action === 'status') {
                const opened = await openForBook();
                if (!opened.ok) {
                    return {
                        book, action: 'status', degraded: true, reason: opened.reason,
                        notes: ['索引不可用，query 会自动退化为关键词匹配（功能受限但不报错）'],
                    };
                }
                const stats = indexStats(opened.db);
                opened.db.close();
                const byCorpus = Object.entries(stats.byCorpus ?? {});
                return {
                    book, action: 'status', degraded: false,
                    chunks: stats.chunks, chapters: stats.chapters, tagged: stats.tagged,
                    notes: [
                        `索引位置：${p.indexDb}（派生物，删掉重跑 build 即得）`,
                        stats.chunks === 0 ? '索引为空——先 action=build' : `已索引 ${stats.chapters} 章 / ${stats.chunks} 块，其中 ${stats.tagged} 块有语义标签`,
                        `全书现有 ${chapterKeys.length} 章`,
                        // 语料构成看得见：库里有没有混进外部素材，status 一眼能看出来
                        `语料构成：${byCorpus.length === 0 ? '（空）' : byCorpus.map(([k, v]) => `${k} ${v} 块`).join(' · ')}`
                        + '（query 默认只召回 project——外部参考素材不会流进续写上下文）',
                    ],
                };
            }

            // ── build ────────────────────────────────────────────────────
            if (args.action === 'build') {
                if (chapterKeys.length === 0) throw new Error('本书还没有已保存的章节，无可索引内容');
                // 建索引只有一个实现（lib/index-store.js 的 indexChapters）：写章落盘后的**自动续索引**
                // 走的就是这一份，标签保留 / 越书路径收口 / 全量时清删章幽灵块三条保护不会在两处漂移。
                const wanted = parseChapterSpec(args.chapters, chapterKeys) ?? chapterKeys;
                const r = await indexChapters({
                    io, p, book, novel,
                    only: args.chapters === undefined ? null : wanted, // 全量（含清删章）vs 指定章节
                });
                if (!r.ok) {
                    return {
                        book, action: 'build', degraded: true, reason: r.reason, scanned: 0,
                        notes: [/sqlite/i.test(String(r.reason ?? ''))
                            ? '本运行时不支持 sqlite，未建索引；query 仍可用（关键词匹配）'
                            : `索引不可用（${r.reason}）；query 仍可用（关键词匹配）`],
                    };
                }
                await audit(io, p, 'search/build', {
                    chapters: wanted.length, added: r.added, updated: r.updated, removed: r.removed, skipped: r.skipped,
                });
                return {
                    book, action: 'build', degraded: false, scanned: r.scanned,
                    added: r.added, updated: r.updated, removed: r.removed,
                    chunks: r.chunks, chapters: r.indexedChapters, tagged: r.tagged,
                    mode: 'lexical',
                    notes: [
                        `扫描 ${r.scanned} 章 → 新增 ${r.added} 块 / 更新 ${r.updated} 块 / 清理 ${r.removed} 块（未变的 ${r.skipped} 块跳过）`,
                        r.chunks === 0 ? '索引仍为空——检查章节文件是否可读' : `索引现有 ${r.chunks} 块`,
                    ],
                };
            }

            // ── annotate（路线 C：把语义外包给旁路引擎）─────────────────────
            if (args.action === 'annotate') {
                if (engine === null) throw new Error('打标需要模型引擎，但本进程没有可用的模型服务');
                const opened = await openForBook();
                if (!opened.ok) throw new Error(`打标需要索引：${opened.reason}`);
                const wanted = parseChapterSpec(args.chapters, chapterKeys);
                const top = Number.isInteger(args.top) && args.top >= 1 ? args.top : 20;
                const pending = wanted === null
                    ? untaggedChunks(opened.db, { limit: top })
                    : wanted.flatMap((k) => untaggedChunks(opened.db, { chapter: k, limit: top })).slice(0, top);
                if (pending.length === 0) {
                    const stats = indexStats(opened.db);
                    opened.db.close();
                    return {
                        book, action: 'annotate', degraded: false, annotated: 0, remaining: 0,
                        reused: 0, calls: 0, deduped: 0,
                        chunks: stats.chunks, tagged: stats.tagged,
                        notes: ['没有待打标的块（build 会保留已有标签；全部块都已标注）'],
                    };
                }
                let annotated = 0;
                let reused = 0;
                let calls = 0;
                let deduped = 0;
                const failures = [];
                let stats;
                let remaining;
                try {
                    // 内容指纹缓存版（v1.3.0）：缓存命中与同文本合并**不调模型**。
                    const r = await annotateChunks({
                        db: opened.db, engine, rows: pending,
                        signal: exec?.signal, maxTotalFailures: 3,
                    });
                    annotated = r.annotated;
                    reused = r.reused;
                    calls = r.calls;
                    deduped = r.deduped;
                    failures.push(...r.failures);
                    stats = indexStats(opened.db);
                    remaining = untaggedChunks(opened.db, { limit: 9999 }).length;
                } finally {
                    // L13 修复：打标中途抛错（模型异常/取消信号）也必须关掉 sqlite 句柄
                    try { opened.db.close(); } catch { /* 已关闭则忽略 */ }
                }
                await audit(io, p, 'search/annotate', { annotated, remaining, reused, calls, deduped, failures: failures.length });
                if (failures.length > 0) notes.push(`有 ${failures.length} 块打标失败：${failures.slice(0, 3).join('；')}`);
                return {
                    book, action: 'annotate', degraded: false, annotated, remaining,
                    reused, calls, deduped,
                    chunks: stats.chunks, tagged: stats.tagged, mode: 'hybrid',
                    // 外层 notes（打标失败明细）必须**并入**返回值——此前这里用新内联数组
                    // 整体替换，失败原因被静默吞掉，回执永远说「再跑一次可继续」，模型据
                    // 此反复重试烧调用（静默失效不许可）。
                    notes: [
                        ...notes,
                        `本次打标 ${annotated} 块（复用 ${reused} 块没花模型调用 / 实调 ${calls} 次），剩余未标 ${remaining} 块${failures.length > 0 ? `；另有 ${failures.length} 块失败，先解决失败原因再重跑` : '（再跑一次可继续）'}`,
                        remaining > 0 ? '标签是一次性生成、可增量的——成本可控，可以分批慢慢补' : '全部块已带上语义标签',
                    ],
                };
            }

            // ── query ────────────────────────────────────────────────────
            const q = String(args.q ?? '').trim();
            if (q === '') throw new Error('query 需要 q（检索词，可以是记忆碎片）');
            const limit = Number.isInteger(args.limit) && args.limit >= 1 ? args.limit : 8;
            const minHit = typeof args.min_hit === 'number' && args.min_hit > 0 && args.min_hit <= 1 ? args.min_hit : 0.25;
            // 语料闸门（字段级隔离）：默认**只召回本书正文**。外部参考素材（reference）
            // 属于「查资料」通道——它的内容绝不能顺着检索结果进续写上下文（外部语料的人名与
            // 设定会污染本书）。要查外部素材必须显式要，且回执会挂一条提醒。
            const corpusArg = String(args.corpus ?? '').trim().toLowerCase();
            const corpora = corpusArg === 'both' ? null
                : corpusArg === CORPUS_REFERENCE ? [CORPUS_REFERENCE]
                    : [CORPUS_PROJECT];
            const includesReference = corpora === null || corpora.includes(CORPUS_REFERENCE);
            if (includesReference) {
                notes.push('本次检索包含外部参考语料（reference）——命中内容只可借鉴技法，其人名、设定、桥段一律不得进本章');
            }

            const projectAllowed = corpora === null || corpora.includes(CORPUS_PROJECT);
            const opened = await openForBook();
            if (!opened.ok) {
                // 优雅降级：不引 sqlite 的运行时也能「找一段」（子串匹配，零依赖）。
                // 只有全书正文存在文件里可扫；reference 语料只存在索引库中，降级面读不到。
                const hits = projectAllowed ? await degradeQuery(io, novel, book, chapterKeys, q, limit) : [];
                return {
                    book, action: 'query', degraded: true, reason: opened.reason,
                    mode: 'substring', hits,
                    notes: [
                        opened.reason,
                        `已退回关键词匹配，命中 ${hits.length} 条（只做字面子串，不做排序与标签增强）`,
                        ...(includesReference && !projectAllowed ? ['reference 语料只在索引库里，无 sqlite 的降级通道无法读取它——本次没有可返回的外部语料命中'] : []),
                        ...(includesReference && projectAllowed ? ['reference 语料只在索引库里，无 sqlite 的降级通道无法读取它——本次只覆盖了本书正文'] : []),
                    ],
                };
            }

            // 单字/无二元组查询（FTS5 bigram 索引的结构性盲区）：索引 token 全是 2 字 gram，
            // 单字查询在 FTS 侧恒 0 命中。直接退回确定性子串匹配（零模型调用），而不是
            // 0 命中 → 弱结果 → 烧一次扩写调用还大概率救不回来。
            // 语料隔离必须同样生效：正文从盘上文件扫（project），外部参考语料只存在索引的
            // chunks 表里（reference）——按 corpora 白名单走各自的源，命中都带 corpus 字段。
            if (bigrams(q).length === 0) {
                try {
                    const seen = new Set();
                    let hits = [];
                    if (projectAllowed) {
                        hits = await degradeQuery(io, novel, book, chapterKeys, q, limit);
                    }
                    if (includesReference) {
                        const refHits = searchChunksSubstring(opened.db, q, { limit, minHitRatio: minHit, corpora });
                        for (const h of refHits) {
                            const key = `${h.chapter}:${h.seq}`;
                            if (seen.has(key)) continue;
                            seen.add(key);
                            hits.push(h);
                            if (hits.length >= limit) break;
                        }
                    }
                    const alive = new Set(chapterKeys);
                    hits = hits.filter((h) => h.corpus === CORPUS_REFERENCE || alive.has(h.chapter));
                    let expandedQueries;
                    // 空索引（还没 build）上扩写注定空手而回——弱结果不烧这次调用
                    if (engine !== null && indexStats(opened.db).chunks > 0 && isWeakResult(hits, { limit })) {
                        const ex = await runExpandTask(engine, q, { signal: exec?.signal });
                        if (ex.ok) {
                            const alts = [...new Set(ex.queries)].filter((t) => t !== q);
                            if (alts.length > 0) {
                                const lists = [hits, ...alts.map((t) => searchChunks(opened.db, t, { limit, minHitRatio: minHit, corpora }).filter((h) => h.corpus === CORPUS_REFERENCE || alive.has(h.chapter)))];
                                const merged = mergeExpandedHits(lists, { limit });
                                if (merged.length > hits.length) {
                                    hits = merged;
                                    expandedQueries = alts;
                                    notes.push(`查询扩写（${alts.length} 路）：${alts.join('、')}`);
                                }
                            }
                        } else {
                            notes.push(`查询扩写未生效（${ex.error?.message ?? '引擎失败'}）——按原词结果返回`);
                        }
                    }
                    const taggedHit = hits.filter((h) => typeof h.tags === 'string' && h.tags !== '').length;
                    const baseMode = taggedHit > 0 ? 'hybrid' : 'lexical';
                    // 与正常 query 出口同一条纪律：tags 是可选 string，未打标块的 null 不能
                    // 原样带出（宿主 lossless 校验会整次拒收 INVALID_TOOL_OUTPUT）。
                    const cleanHits = hits.map(({ tags, ...rest }) => (
                        typeof tags === 'string' && tags !== '' ? { ...rest, tags } : rest
                    ));
                    const result = {
                        book, action: 'query', degraded: true,
                        reason: '单字/无二元组查询在 bigram 索引上无 token 可匹配——已退回子串匹配（确定性，零模型调用）',
                        mode: expandedQueries !== undefined ? `expanded-${baseMode}` : 'substring', hits: cleanHits,
                        notes: [
                            'bigram 索引的最小匹配单位是 2 字：单字查询走子串匹配；要语义召回请输入 ≥2 字词',
                            `子串匹配命中 ${hits.length} 条`,
                            ...notes,
                        ],
                    };
                    if (expandedQueries !== undefined) result.expandedQueries = expandedQueries;
                    return result;
                } finally {
                    try { opened.db.close(); } catch { /* 已关闭则忽略 */ }
                }
            }

            // M8 修复的另一半：索引清理只发生在全量 build。删章之后、下次 build 之前，
            // 块还在索引里 —— 出口必须按现有章号过滤，否则会把「查无此文」的幽灵段落
            // 交给作者当素材用。扩写的多路结果在合并前同样按存活章号过滤——
            // 「扩写生效」的判定必须建立在清完幽灵的真命中上，不许虚报。
            const alive = new Set(chapterKeys);
            let hits, stats;
            let expandedQueries; // 扩写生效时 = 候选检索词数组（可选输出字段）
            try {
                hits = searchChunks(opened.db, q, { limit, minHitRatio: minHit, corpora }).filter((h) => h.corpus === CORPUS_REFERENCE || alive.has(h.chapter));
                stats = indexStats(opened.db);
                // 查询扩写（G1 查询侧语义桥）：弱结果且有引擎时，把记忆碎片改写成
                // 3-5 个候选检索词多路重查、合并重排。扩写失败绝不报错——按原词结果返回。
                // 闭库前做（db 句柄只在 try 里活着）；扩写没带来新命中就不算生效，
                // 不谎报 expanded，保持输出诚实。空索引（chunks=0）上扩写注定空手而回，
                // 不烧这次调用。
                if (engine !== null && stats.chunks > 0 && isWeakResult(hits, { limit })) {
                    const ex = await runExpandTask(engine, q, { signal: exec?.signal });
                    if (ex.ok) {
                        const alts = [...new Set(ex.queries)].filter((t) => t !== q);
                        if (alts.length > 0) {
                            const lists = [hits, ...alts.map((t) => searchChunks(opened.db, t, { limit, minHitRatio: minHit, corpora }).filter((h) => h.corpus === CORPUS_REFERENCE || alive.has(h.chapter)))];
                            const merged = mergeExpandedHits(lists, { limit });
                            if (merged.length > hits.length) {
                                hits = merged;
                                expandedQueries = alts;
                                notes.push(`查询扩写（${alts.length} 路）：${alts.join('、')}`);
                            }
                        }
                    } else {
                        notes.push(`查询扩写未生效（${ex.error?.message ?? '引擎失败'}）——按原词结果返回`);
                    }
                }
            } finally {
                try { opened.db.close(); } catch { /* 已关闭则忽略 */ }
            }
            const ghosts = hits.filter((h) => h.corpus !== CORPUS_REFERENCE && !alive.has(h.chapter));
            if (ghosts.length > 0) hits = hits.filter((h) => h.corpus === CORPUS_REFERENCE || alive.has(h.chapter));
            if (stats.chunks === 0) {
                notes.push('索引为空——先 action=build 才能检索');
            } else if (hits.length === 0) {
                notes.push(expandedQueries !== undefined
                    ? `未命中（含扩写 ${expandedQueries.length} 路，索引 ${stats.chunks} 块）——这段大概率还没写，或记忆碎片与文本差异过大；可先 annotate 补语义标签再试`
                    : `未命中（索引 ${stats.chunks} 块）。可试：换更短的词 / min_hit 调低到 0.15 / 先 annotate 补语义标签`);
            }
            if (ghosts.length > 0) {
                notes.push(`已过滤 ${ghosts.length} 条指向不存在章节的残留块（删章后索引未重建），跑一次 action=build 可清干净`);
            }
            // 未打标的块在库里是 ''（searchChunks 归一成 null）。schema 里 tags 是**可选 string**，
            // 而旧的 `{ ...h, ...(h.tags === null ? {} : { tags: h.tags }) }` 里那个 spread 会把
            // `tags: null` 原样带出去 → 宿主 lossless 校验**整次调用**拒收
      //（`novel_search query` 报 "value.hits[0].tags" must be a string——
            //  摘录这条路一调就断，模型只能退回整章读，正是要消灭的那个行为）。
            // 规矩：不是非空 string 就**不带这个键**；顺带修 mode 的谎报（null 曾算「有标签」→hybrid）。
            const tagOf = (h) => (typeof h.tags === 'string' && h.tags !== '' ? h.tags : undefined);
            const taggedHit = hits.filter((h) => tagOf(h) !== undefined).length;
            // mode：扩写生效时带 expanded 前缀（模型/面板据此知道这次结果经过了查询扩写）
            const baseMode = taggedHit > 0 ? 'hybrid' : 'lexical';
            const result = {
                book, action: 'query', degraded: false,
                mode: expandedQueries !== undefined ? `expanded-${baseMode}` : baseMode,
                hits: hits.map(({ tags, ...rest }) => (tagOf({ tags }) === undefined ? rest : { ...rest, tags })),
                chunks: stats.chunks, chapters: stats.chapters, tagged: stats.tagged,
                notes,
            };
            // 可选字段只在有值时出现（schema 未声明 required；键不存在 ≠ null，
            // 这条纪律与 tags 的 lossless 校验教训同源）
            if (expandedQueries !== undefined) result.expandedQueries = expandedQueries;
            return result;
        },
        render: (_args, v) => {
            if (v.action === 'query') {
                if (v.hits.length === 0) return textBlock(`检索「${_args.q}」：0 命中${v.notes.length > 0 ? `\n${v.notes.map((n) => `- ${n}`).join('\n')}` : ''}`);
                return textBlock(
                    `检索「${_args.q}」→ ${v.hits.length} 条（${v.mode}${v.degraded ? '·降级' : ''}）\n`
                    + v.hits.map((h) => `- 第${h.chapter}章#${h.seq}（命中 ${h.hitRatio}${h.tags === undefined ? '' : `·标签 ${h.tags}`}）：${h.snippet.replace(/\n/g, ' ')}`).join('\n')
                    + (v.expandedQueries !== undefined ? `\n扩写查询：${v.expandedQueries.join('、')}` : '')
                    + (v.notes.length > 0 ? `\n\n${v.notes.map((n) => `- ${n}`).join('\n')}` : ''),
                );
            }
            if (v.action === 'status') {
                return textBlock(v.degraded
                    ? `检索索引不可用：${v.reason}`
                    : `检索索引：${v.chapters} 章 / ${v.chunks} 块（${v.tagged} 块有标签）${v.notes.length > 0 ? `\n${v.notes.map((n) => `- ${n}`).join('\n')}` : ''}`);
            }
            if (v.action === 'annotate') {
                return textBlock(`打标：本次 ${v.annotated} 块（复用 ${v.reused ?? 0} 块没花模型调用 / 实调 ${v.calls ?? 0} 次），剩余 ${v.remaining} 块${v.notes.length > 0 ? `\n${v.notes.map((n) => `- ${n}`).join('\n')}` : ''}`);
            }
            return textBlock(v.degraded
                ? `建索引失败（降级）：${v.reason}`
                : `建索引：扫描 ${v.scanned} 章，新增 ${v.added} / 更新 ${v.updated} / 清理 ${v.removed} 块，索引共 ${v.chunks} 块${v.notes.length > 0 ? `\n${v.notes.map((n) => `- ${n}`).join('\n')}` : ''}`);
        },
    });
}

/**
 * 降级检索：不依赖 sqlite 的字面子串扫描。
 * 只在运行时没有 `node:sqlite` 时走这条路——功能弱（无排序、无标签），但「找一段」仍可用。
 */
async function degradeQuery(io, novel, book, chapterKeys, query, limit) {
    const hits = [];
    for (const k of chapterKeys) {
        // 路径收口（跟进项①）：同 build。
        const rel = chapterRelPath(novel.chapters[String(k)], book);
        if (rel === null) continue;
        const content = await io.readText(rel);
        if (content === null || !content.includes(query)) continue;
        hits.push({
            chapter: k, seq: 0, snippet: makeSnippet(content, query),
            hitRatio: Number(hitRatio(content, query).toFixed(2)), score: 0,
            corpus: CORPUS_PROJECT,
        });
        if (hits.length >= limit) break;
    }
    return hits;
}

/** 索引文件相对路径（对外文档/面板用）。 */
export const INDEX_PATH_HINT = INDEX_RELATIVE;
