// lib/index-store.js — 派生检索索引（书/.novel/index.db）的 io 收口。
//
// node:fs 例外（AGENTS.md 不变量 1）：sqlite 二进制无法走文本 fs 通道。落盘路径必须
// 经 io.abs() → 宿主 ctx.fs.resolve 取得（容器防护不绕过）；仅当宿主 fs 不暴露真实路径
// （远端/虚拟后端）时才退回 io.cwd 拼路径，并用 statSync 验证那是真实本地目录。
//
// 为什么要单独一个模块：novel_search 工具、novel_project repair、REST /continuity 三处
// 都要读这个索引，三处各写一遍「解析路径 / 建目录 / 校验本地后端 / 关句柄」迟早漂移——
// 哪一处漏了本地后端校验，就是把索引写进说不清的地方（静默故障）。这里收一份。

import { mkdirSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative } from 'node:path';
import {
    openIndex, loadSqlite, indexedChapters, pruneChapters, chunkChapter, upsertChunks, indexStats,
    readTagCacheForTexts, readVecByFps, writeVecRows, vecKeyOf, CORPUS_PROJECT,
} from './retrieval.js';
import { applyCachedTags } from './tag-cache.js';
import { runEmbeddings, embedConfigFromSearch } from './engine-http.js';
import { ghostIndexChapters } from './health.js';
import { chapterRelPath } from './store.js';
import { liveChapterKeys } from './rollback-tx.js';

/**
 * 解析索引库的**真实磁盘路径**；解析不出返回 null（调用方按「索引不可用」降级，不抛）。
 *
 * 宿主的 fs 是沙箱抽象，resolve() 可能返回不透明 target（{targetKey, displayPath}）——
 * 而 node:sqlite 要的就是真实路径。所以先从 io.abs 取，取不到再看 io.cwd 是否真实本地目录。
 */
function resolveWithin(root, candidate) {
    try {
        if (!statSync(root).isDirectory()) return null;
        const realRoot = realpathSync(root);
        let cur = candidate;
        const miss = [];
        for (;;) {
            let real = null;
            try { real = realpathSync(cur); } catch { /* 不存在 → 上一级 */ }
            if (real !== null) {
                const relp = relative(realRoot, real);
                if (relp === '' && miss.length === 0) return null;   // 候选恰为工作区根本身
                if (relp.startsWith('..') || isAbsolute(relp)) return null;
                return miss.length === 0 ? real : join(real, ...miss);
            }
            const parent = dirname(cur);
            if (parent === cur) return null;
            miss.unshift(basename(cur));
            cur = parent;
        }
    } catch {
        return null;
    }
}

export async function resolveIndexPath(io, p) {
    let absTarget = null;
    try {
        const abs = await io.abs(p.indexDb);
        if (typeof abs === 'string' && abs !== '') absTarget = abs;
    } catch (error) {
        // 沙箱拒绝必须显形（2026-12 收口）：吞掉它 = 索引目录被软链到工作区外时，
        // 静默落进下面的 cwd 直拼分支，绕过 containment 在工作区外建库。此时按
        // 「索引不可用」降级（返回 null），绝不走无校验的回退路径。
        if (/FS_SANDBOX_DENIED|FS_INVALID/.test(String(error?.message ?? error))) return null;
        // 其余（宿主 fs 不提供 abs 等）→ 走 cwd 拼
    }
    if (typeof io?.cwd === 'string' && io.cwd !== '') {
        // ⚠️ 安全前提：p.indexDb 是固定模板（pathsFor 拼 book + 固定索引子路径），
        // 且 book 已过 assertBookName / validBookId 白名单（禁分隔符、前导点、限长）——
        // 这条只防「路径模板被注入」，**不防符号链接**：候选路径或其祖先（书目录 / 索引目录）
        // 被软链出工作区时，mkdirSync / sqlite 会跟着链接走出去。所以 abs 返回值与 cwd
        // 直拼候选**一视同仁**追 realpath 做 containment（与 mcp-standalone.realWithin 同语义
        // 的收窄版）：越界一律按「索引不可用」降级，宁可检索退化成子串匹配，不越工作区半步。
        const candidate = absTarget ?? join(io.cwd, p.indexDb);
        return resolveWithin(io.cwd, candidate);
    }
    // 没有 cwd 可校验时，只有宿主 resolve 给出的字符串路径（容器防护由宿主负责）。
    return absTarget;
}

/**
 * 打开索引（默认含目录创建）。sqlite 不可用 / 无法落盘时返回 `{ok:false, db:null, reason}`，
 * **不抛**——索引是派生物，索引不可用绝不该阻断写作或对账。
 *
 * `create:false` 为**只读语义**：库文件不存在就按「索引尚未建立」降级返回，
 * 绝不 mkdir / new DatabaseSync——否则只读的 REST GET /continuity 会凭空写出
 * `.novel/index.db`。
 */
export async function openIndexForBook(io, p, { create = true } = {}) {
    const runtime = await loadSqlite();
    if (runtime === null) {
        return { ok: false, db: null, reason: '本运行时不提供 node:sqlite（需要 Node 22+）' };
    }
    // 只读通道（MCP NOVEL_FORGE_READONLY=1）：sqlite 直写不经 fs 后端的写守卫——
    // 只读授权下不建新索引（库不存在就按「尚未建立」降级）；存量库以 SQLite 只读
    // 模式打开（不跑建表/迁移 DDL），查询不受影响。否则 novel_search build 会先落盘
    // / 改写 index.db、再在写审计行时才报 FS_READONLY（写已发生、报错在后）。
    if (create && io.readonly === true) {
        const existing = await openIndexForBook(io, p, { create: false });
        return existing.ok ? existing : { ok: false, db: null, reason: '只读通道不建索引（写库动作被只读授权拒绝；本库尚未建立）' };
    }
    const abs = await resolveIndexPath(io, p);
    if (abs === null) {
        return { ok: false, db: null, reason: '当前文件系统后端不暴露真实路径，索引无法落盘' };
    }
    if (create) {
        try {
            mkdirSync(dirname(abs), { recursive: true });
        } catch (error) {
            return { ok: false, db: null, reason: `索引目录创建失败：${error.message}` };
        }
    } else {
        let exists = false;
        try { exists = statSync(abs).isFile(); } catch { exists = false; }
        if (!exists) return { ok: false, db: null, reason: '索引尚未建立（.novel/index.db 不存在）' };
    }
    return openIndex(abs, { readOnly: io.readonly === true });
}

/**
 * 只读：索引里已收录的章号。不可用 / 尚未建库 → `{ok:false, reason, chapters:[]}`（不抛）。
 * 供 /continuity 的存储体检用（只诊断、不修改、**不产生写副作用**）。
 */
export async function readIndexedChapters(io, p) {
    const opened = await openIndexForBook(io, p, { create: false });
    if (!opened.ok) return { ok: false, reason: opened.reason, chapters: [] };
    try {
        return { ok: true, reason: null, chapters: indexedChapters(opened.db) };
    } finally {
        try { opened.db.close(); } catch { /* 已关闭则忽略 */ }
    }
}

/**
 * 向量缓存回填（fp 缓存，与 tag_cache 同构）。
 *
 * 降级矩阵（设计稿定死的四条，缺一不可）：
 *   · embed 为 null（未配置 / enabled 关）→ 不碰 vec，现状不阻断；
 *   · 只读通道 → 不写 vec（sqlite 直写不经 fs 守卫，与 annotate 的 FS_READONLY 同纪律）；
 *   · 单块嵌入失败 → 跳过、不写行，回执 note 显形，下次 build 按指纹重试；
 *   · 全部失败 / 端点整体不可用 → 索引本体照常落盘（词法档），note 显形。
 *
 * @param embed {config: {baseUrl, apiKey, model, dims}, batchSize?, fetchImpl?} | null
 * @returns null（无事可做）或 {reused, embedded, failed, note}
 */
export async function backfillVecCache(db, chunks, embed, { signal } = {}) {
    if (embed === null || embed === undefined || !Array.isArray(chunks) || chunks.length === 0) return null;
    const dims = Number.isInteger(embed.config?.dims) && embed.config.dims > 0 ? embed.config.dims : 0;
    // 缓存键带模型标识（vecKey）：换嵌入模型 = 缓存整体失效 = 重新嵌入，
    // 不会把旧模型的向量当成命中复用、也不会与新模型的向量混在一张表里算余弦。
    const model = String(embed.config?.model ?? '');
    const fps = chunks.map((c) => vecKeyOf(c, model));
    const cached = readVecByFps(db, fps, { dims });
    // 未命中的键取代表文本（同文本块同键，只嵌一次）
    const missFp = new Map();
    for (let i = 0; i < chunks.length; i += 1) {
        if (cached.has(fps[i])) continue;
        if (!missFp.has(fps[i])) missFp.set(fps[i], chunks[i].text);
    }
    // 计数口径：**唯一文本**（实际调端点的条数），不是块数——同一段文字在书里
    // 出现三次只嵌一次，报「嵌了 3 块」是虚报。块数另带（blocks）给回执参考。
    const uniqueKeys = new Set(fps);
    const reused = [...uniqueKeys].filter((k) => cached.has(k)).length;
    if (missFp.size === 0) {
        return { reused, embedded: 0, failed: 0, blocks: chunks.length, note: null };
    }
    const missList = [...missFp.entries()]; // [fp, text]，顺序与 runEmbeddings 的输入一致
    const r = await runEmbeddings({
        config: embed.config,
        inputs: missList.map(([, text]) => text),
        batchSize: embed.batchSize,
        signal,
        ...(embed.fetchImpl !== undefined ? { fetchImpl: embed.fetchImpl } : {}),
    });
    const entries = [];
    const failedFps = new Set();
    for (let i = 0; i < r.vectors.length; i += 1) {
        const [fp] = missList[i];
        const vec = r.vectors[i];
        if (vec === null) { failedFps.add(fp); continue; }
        entries.push({ fp, vec });
    }
    if (entries.length > 0) writeVecRows(db, entries);
    const failed = failedFps.size;
    const firstError = r.errors[0]?.error;
    const note = failed === 0 ? null
        : `有 ${failed} 段文本向量嵌入失败（${firstError?.code ?? '嵌入失败'}：${firstError?.message ?? '端点错误'}）——已跳过，不影响索引本体；下次 build 会按「内容指纹+嵌入模型」重试`;
    return { reused, embedded: entries.length, failed, blocks: chunks.length, note };
}

/**
 * 建/增量建检索索引（**单一实现**）。
 *
 * 两个消费者：① `novel_search action=build`（模型/面板主动建）；
 * ② 章节落盘后的**自动续索引**（lib/chapter-commit.js）。
 * 以前建索引的逻辑长在工具 execute 里，想在提交链上复用就得抄一遍——抄出来的第二份
 * 一定漂移（标签保留、越书路径收口、全量时清删章幽灵块这几条保护会缺在其中一边）。
 *
 * `only=null` → 全量（并清理书里已删章的旧块）；`only=[n]` → 只收这几章（不动其它章）。
 *
 * `embed`（可选）：检索向量层客户端（embedConfigFromSearch 产出）——给了就对本轮块做
 * 向量回填（命中零成本，miss 才调 /embeddings；失败跳过不阻断，见 backfillVecCache）。
 * 三种口径（M3 收口，各写路径不再各写一份派生逻辑）：
 *   embed 省略（undefined）→ 由 `config` 自行派生（embedConfigFromSearch）；
 *   embed: null            → **显式不带向量**（只建词法索引，写章同步路径用）；
 *   embed: {config, ...}   → 用这份（手动 build 用，receipt 要回显回填口径）。
 * 任何一步不可用都按降级返回、**绝不抛**：索引是派生物，建索引失败不该把成稿报成失败。
 */
export async function indexChapters({ io, p, book, novel, only = null, embed = undefined, config = null }) {
    // embed 省略 → 由 config 派生；显式 null → 不带向量。三种口径只有这一处实现。
    let embedOpt = embed;
    if (embedOpt === undefined) {
        const derived = embedConfigFromSearch(config);
        embedOpt = derived !== null ? { config: derived } : null;
    }
    // 只索引现行线的章：回退归档（archivedChapters）的旧线章不进索引、其存量块在
    // 全量重跑时按「已删章」清理——检索召回才不会把废稿当现行剧情带进上下文。
    const live = new Set(liveChapterKeys(novel));
    const keys = Object.keys(novel?.chapters ?? {})
        .map(Number).filter((k) => Number.isInteger(k) && k >= 1 && live.has(k)).sort((a, b) => a - b);
    const wanted = (only === null ? keys : only.map(Number).filter((k) => keys.includes(k)));
    if (wanted.length === 0) {
        return { ok: false, reason: '本书没有可索引的章节', scanned: 0, added: 0, updated: 0, removed: 0, skipped: 0, chunks: 0, indexedChapters: 0, tagged: 0, embed: null };
    }
    const opened = await openIndexForBook(io, p);
    if (!opened.ok) {
        return { ok: false, reason: opened.reason, scanned: 0, added: 0, updated: 0, removed: 0, skipped: 0, chunks: 0, indexedChapters: 0, tagged: 0, embed: null };
    }
    try {
        const chunks = [];
        let scanned = 0;
        for (const k of wanted) {
            // 路径收口（跟进项①）：越书路径按缺章跳过，不把污染路径交给 readText。
            const rel = chapterRelPath(novel.chapters[String(k)], book);
            if (rel === null) continue;
            const content = await io.readText(rel);
            if (content === null) continue;
            scanned += 1;
            // ⚠️ 语料写死 project（**隔离闸门的源头**）：本函数只喂「本书章节路径」，
            // 读到的每一段都是作者自己的正文。以后若要接书库/外部参考素材，
            // 必须**新开一条索引路径**并显式写 corpus='reference'——绝不能把语料
            // 参数开放给调用方，否则外部小说原文会顺着这条路进索引、被检索召回、
            // 进续写上下文（外部语料的人名与设定不得污染本书）。
            chunks.push(...chunkChapter(content, { chapter: k, corpus: CORPUS_PROJECT }));
        }
        // 标签按**内容指纹**回填，不是按章继承（v1.3.0 修）。
        //
        // 旧做法是章级继承：`SELECT DISTINCT ch, tags` → Map<ch, tags> → 整章共用一份。
        // 那是**污染的来源**：给第 2 段打的「雪夜 决斗」会盖到第 1、3、4 段身上，
        // 检索因此召回根本不写决斗的段落（已复现）。
        //
        // 改成按块文本的指纹从缓存取：标签跟着**内容**走，块的序号因正文改写而移位
        // 也不会错位；重建索引后标签自动回来，不必把几百块重新打标一遍。
        // 只读通道：索引本体与向量缓存一概不写（库以 SQLite 只读模式打开，写会直接抛
        // SQLITE_READONLY——在调用前就跳过，返回存量统计 + 注记）。工具层 build 在
        // 只读通道另有总闸，不会把「没写成」伪装成「已建好」。
        const readonlyChannel = io.readonly === true;
        const tagged = readonlyChannel
            ? chunks
            : applyCachedTags(chunks, readTagCacheForTexts(opened.db, chunks.map((c) => c.text)));
        const result = readonlyChannel
            ? { added: 0, updated: 0, removed: 0, skipped: tagged.length }
            : upsertChunks(opened.db, tagged, only === null ? new Set(keys) : undefined);
        // 向量缓存回填：对本轮**喂进来的块**做（含未变的——命中是纯内存查表，零成本；
        // 只有 miss 才真正调嵌入端点）。只读通道不写 vec（backfillVecCache 内守卫）。
        const embedInfo = embedOpt !== null && io.readonly === true
            ? { reused: 0, embedded: 0, failed: 0, note: '只读通道不写向量缓存——跳过嵌入（与打标的只读纪律同口径）' }
            : await backfillVecCache(opened.db, tagged, embedOpt, { signal: embedOpt?.signal });
        const stats = indexStats(opened.db);
        return {
            ok: true, reason: null, scanned,
            added: result.added, updated: result.updated, removed: result.removed, skipped: result.skipped,
            chunks: stats.chunks, indexedChapters: stats.chapters, tagged: stats.tagged,
            embed: embedInfo,
        };
    } finally {
        try { opened.db.close(); } catch { /* 已关闭则忽略 */ }
    }
}

/**
 * 对账修复：清掉索引里指向「书里已无此章」的幽灵块。
 * 索引是派生物，删错重跑 build 即得，所以这里**真删**（与正文「只报告不删」相反）。
 * 只读打开（create:false）：repair 本是写动作，但在从没建过索引的书上跑 repair
 * 不该凭空 mkdir + 造一个空 index.db——没有索引就没有幽灵可清，按「尚未建立」降级。
 * 不可用 → `{ok:false, reason, ghostChapters:[], removed:0}`（repair 照常继续，不阻断，
 * reason 经 indexNote 透出）。
 */
export async function pruneGhostIndex(io, p, novelChapterKeys) {
    const opened = await openIndexForBook(io, p, { create: false });
    if (!opened.ok) return { ok: false, reason: opened.reason, ghostChapters: [], removed: 0 };
    try {
        const ghostChapters = ghostIndexChapters(indexedChapters(opened.db), novelChapterKeys);
        const removed = pruneChapters(opened.db, ghostChapters);
        return { ok: true, reason: null, ghostChapters, removed };
    } finally {
        try { opened.db.close(); } catch { /* 已关闭则忽略 */ }
    }
}

/**
 * 向量回填（**后台旁路**，M4）。
 *
 * 为什么必须后台：嵌入是**网络调用**——一批 16 段、每次 60s 超时、最多重试 2 次，
 * 最坏一轮 180s。写在写章的同步路径上，成稿要为一个「派生缓存」等三分钟；
 * 更糟的是超时会拖住整条提交链（批量起草时是 N 倍）。
 *
 * 所以：写章/面板保存/提案应用的**同步**部分只建词法索引（本地、毫秒级），
 * 向量回填扔到后台串行队列里（与 fireLedgerExtract 同款纪律）。
 *
 * 纪律（同 fireLedgerExtract）：
 *   · 同一本书的多次回填排成一条 promise 链依次跑——不并发打限流、不写坏同一个库；
 *   · 链上每一环吞掉一切异常（console.warn 留痕，裸 rejection 在宿主进程是 fatal）；
 *   · **不带 exec.signal**：写章一落盘就 abort 的信号会把后台回填一起掐掉，
 *     等于回填永远做不成（那还不如同步做）。取消语义由嵌入端点自己的超时兜底。
 *
 * @returns {Promise} 本轮结果（可 await 断言；调用方一般不 await）
 */
const vecBackfillChains = new Map();

export function fireVecBackfill({ io, p, book, chapters = null, config = null }) {
    const embedCfg = embedConfigFromSearch(config);
    if (embedCfg === null) {
        return Promise.resolve({ ok: false, skipped: 'not-configured', reason: '检索向量层未启用（search.embedding.enabled 非 true 或配置不全）' });
    }
    if (io?.readonly === true) {
        return Promise.resolve({ ok: false, skipped: 'readonly', reason: '只读通道不写向量缓存' });
    }
    const wanted = (Array.isArray(chapters) && chapters.length > 0)
        ? chapters.map(Number).filter((n) => Number.isInteger(n) && n >= 1)
        : null;
    const step = async () => {
        let opened = null;
        try {
            opened = await openIndexForBook(io, p);
            if (!opened.ok) return { ok: false, reason: opened.reason };
            // 只取**已进索引的块**（写章链的同步部分已把本章收进 chunks）：
            // 后台不重读正文、不重做词法 upsert——那会与前台写同一个库（SQLITE_BUSY）。
            const rows = wanted === null
                ? opened.db.prepare('SELECT ch, seq, text, fp FROM chunks').all()
                : wanted.flatMap((n) => opened.db.prepare('SELECT ch, seq, text, fp FROM chunks WHERE ch = ?').all(n));
            const chunks = rows.map((r) => ({ chapter: r.ch, seq: r.seq, text: r.text, fp: r.fp }));
            if (chunks.length === 0) {
                return { ok: true, embed: null, reason: '索引里还没有这些块（先建词法索引，再回填向量）' };
            }
            const info = await backfillVecCache(opened.db, chunks, { config: embedCfg });
            return { ok: true, embed: info, blocks: chunks.length };
        } catch (error) {
            console.warn('[novel-forge] 向量回填失败（不影响成稿，下次 build 会重试）：' + String(error?.message ?? error));
            return { ok: false, reason: String(error?.message ?? error) };
        } finally {
            if (opened?.ok === true) {
                try { opened.db.close(); } catch { /* 已关闭则忽略 */ }
            }
        }
    };
    const prev = vecBackfillChains.get(book);
    const chain = (prev ?? Promise.resolve()).then(() => step());
    // 链尾兜底 catch：调用方不 await chain 时宿主也不收到裸 rejection。
    chain.catch(() => {});
    vecBackfillChains.set(book, chain);
    return chain;
}

/** 测试/诊断：本书向量回填链尾的 promise（队列排空时 resolve；没有则为 null）。 */
export function pendingVecBackfill(book) {
    return vecBackfillChains.get(book) ?? null;
}
