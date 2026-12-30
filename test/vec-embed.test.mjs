// test/vec-embed.test.mjs — 检索向量层（embedding + vec 表 + fp 缓存回填）的回归面：
//   ① engine-http 的 /embeddings 纯函数（请求体/响应解析/env 解析/配置提取）；
//   ② vec 表读写（fp 键、dim 维度闸、blob 转换、有界淘汰）；
//   ③ backfillVecCache 降级矩阵（命中复用零调用 / 单批失败跳过 / 维度陈旧重嵌）；
//   ④ indexChapters 集成（embed 注入 / 只读守卫 / 未配置不阻断 / 索引本体与嵌入解耦）。
// 真 sqlite（临时文件）+ 可注入 fetchImpl（替身只镜像 fetch 的形状，不镜像我们的实现）。

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const http = await import('../lib/engine-http.js');
const retrieval = await import('../lib/retrieval.js');
const indexStore = await import('../lib/index-store.js');
const store = await import('../lib/store.js');

let root;

before(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'novel-forge-vec-'));
});

after(() => {
    fs.rmSync(root, { recursive: true, force: true });
});

// ── 嵌入替身：OpenAI /embeddings 形状，向量按文本确定性生成（同文本 ⇒ 同向量）──
function makeEmbedFetch({ dims = 4, failFrom = Infinity } = {}) {
    const calls = [];
    const impl = async (endpoint, init) => {
        const body = JSON.parse(init.body);
        calls.push({ endpoint, model: body.model, input: body.input });
        if (calls.length > failFrom) {
            return { ok: false, status: 400, text: async () => 'bad request' };
        }
        const vec = (t, i) => Array.from({ length: dims }, (_, k) => ((t.charCodeAt(k % Math.max(t.length, 1)) + k + i) % 97) / 97);
        return {
            ok: true,
            text: async () => JSON.stringify({
                data: body.input.map((t, i) => ({ index: i, embedding: vec(t, i) })),
            }),
        };
    };
    impl.calls = calls;
    return impl;
}

// ── 纯函数区：请求体 / 响应解析 ─────────────────────────────────────────────

test('纯函数：buildEmbeddingsBody——空输入/空串条目拒绝，形状是 OpenAI 兼容的 {model, input}', () => {
    assert.deepEqual(http.buildEmbeddingsBody({ model: 'e', input: ['甲', '乙'] }), { model: 'e', input: ['甲', '乙'] });
    assert.throws(() => http.buildEmbeddingsBody({ model: 'e', input: [] }));
    assert.throws(() => http.buildEmbeddingsBody({ model: 'e', input: ['甲', ''] }));
    assert.throws(() => http.buildEmbeddingsBody({ model: 'e', input: '甲' }));
});

test('纯函数：parseEmbeddingsResponse——按 index 排序对齐请求顺序；条数/非有限值/维度漂移各自报错', () => {
    // index 乱序返回 → 按 index 排齐
    const good = { data: [{ index: 1, embedding: [0.2, 0.2] }, { index: 0, embedding: [0.1, 0.1] }] };
    const ok = http.parseEmbeddingsResponse(good, { expectedCount: 2 });
    assert.ok(ok.ok);
    assert.deepEqual(ok.vectors, [[0.1, 0.1], [0.2, 0.2]]);
    assert.equal(ok.dims, 2);
    // 条数不符
    assert.equal(http.parseEmbeddingsResponse({ data: [good.data[0]] }, { expectedCount: 2 }).ok, false);
    // 非 OpenAI 形状
    assert.equal(http.parseEmbeddingsResponse({ choices: [] }, { expectedCount: 1 }).ok, false);
    // 非有限数值
    const nan = http.parseEmbeddingsResponse({ data: [{ index: 0, embedding: [0.1, NaN] }] }, { expectedCount: 1 });
    assert.equal(nan.ok, false);
    assert.equal(nan.code, 'INVALID_RESPONSE');
    // 批内维度漂移
    const drift = http.parseEmbeddingsResponse({ data: [{ index: 0, embedding: [1, 2] }, { index: 1, embedding: [1, 2, 3] }] }, { expectedCount: 2 });
    assert.equal(drift.ok, false);
    assert.equal(drift.code, 'DIM_MISMATCH');
    assert.equal(drift.retryable, false, '维度不匹配重试无意义');
    // 跨批期望维度（首批已定 dims=2，第二批来 3 维 → 拒）
    const cross = http.parseEmbeddingsResponse({ data: [{ index: 0, embedding: [1, 2, 3] }] }, { expectedCount: 1, expectedDims: 2 });
    assert.equal(cross.ok, false);
    assert.equal(cross.code, 'DIM_MISMATCH');
});

test('纯函数：embedHttpFromEnv——全缺不启用、三缺二 fail-fast、协议在启动期校验', () => {
    assert.deepEqual(http.embedHttpFromEnv({}), { config: null, error: null });
    const half = http.embedHttpFromEnv({ NOVEL_FORGE_EMBED_KEY: 'sk' });
    assert.equal(half.config, null);
    assert.match(half.error, /NOVEL_FORGE_EMBED_BASE 与 NOVEL_FORGE_EMBED_MODEL/);
    const ok = http.embedHttpFromEnv({ NOVEL_FORGE_EMBED_BASE: 'https://api.x.com/v1', NOVEL_FORGE_EMBED_MODEL: 'e1' });
    assert.deepEqual(ok.config, { baseUrl: 'https://api.x.com/v1', apiKey: '', model: 'e1', dims: 0 });
    const badProto = http.embedHttpFromEnv({ NOVEL_FORGE_EMBED_BASE: 'file:///tmp', NOVEL_FORGE_EMBED_MODEL: 'e1' });
    assert.equal(badProto.config, null);
    assert.match(badProto.error, /http/);
});

test('纯函数：embedConfigFromSearch——enabled 关/半配 → null（现状不阻断），dims≤0 归零', () => {
    assert.equal(http.embedConfigFromSearch({}), null);
    assert.equal(http.embedConfigFromSearch({ search: { embedding: { enabled: true } } }), null, '半配不点亮');
    assert.equal(http.embedConfigFromSearch({ search: { embedding: { enabled: false, baseUrl: 'https://x/v1', model: 'e' } } }), null);
    const on = http.embedConfigFromSearch({ search: { embedding: { enabled: true, baseUrl: 'https://x/v1', apiKey: 'k', model: 'e', dims: -3 } } });
    assert.deepEqual(on, { baseUrl: 'https://x/v1', apiKey: 'k', model: 'e', dims: 0 }, '负数 dims 归零（以响应为准）');
});

// ── vec 表（真 sqlite）──────────────────────────────────────────────────────

test('vec 表：写读往返、dims 闸（维度不符=陈旧→未命中）、非法条目跳过', async () => {
    const opened = await retrieval.openIndex(path.join(root, 'vec-a.db'));
    assert.ok(opened.ok);
    const { db } = opened;
    try {
        const at = '2026-01-01T00:00:00.000Z';
        assert.equal(retrieval.writeVecRows(db, [
            { fp: 'fp1', vec: [0.25, -0.5, 1, 2] },
            { fp: 'fp2', vec: Float32Array.from([1, 2, 3, 4]) },
            { fp: '', vec: [1, 2] },          // 空 fp 跳过
            { fp: 'fp3', vec: [] },            // 空向量跳过
            { fp: 'fp4', vec: [1, NaN] },      // 非有限跳过
            { fp: 'fp5' },                     // 缺 vec 跳过
        ], at), 2);
        const got = retrieval.readVecByFps(db, ['fp1', 'fp2', 'missing']);
        assert.equal(got.size, 2);
        assert.deepEqual([...got.get('fp1')], [0.25, -0.5, 1, 2], 'Float32 往返保精度（4 字节内）');
        assert.deepEqual([...got.get('fp2')], [1, 2, 3, 4]);
        // dims 闸：要 4 维、库里是 4 维 → 命中；要 8 维 → 未命中（陈旧）
        assert.equal(retrieval.readVecByFps(db, ['fp1'], { dims: 4 }).size, 1);
        assert.equal(retrieval.readVecByFps(db, ['fp1'], { dims: 8 }).size, 0, '维度不符必须视为未命中（重嵌入覆盖）');
        // 覆盖写：同 fp 换维度直接替换
        retrieval.writeVecRows(db, [{ fp: 'fp1', vec: [9, 9, 9, 9, 9, 9, 9, 9] }], at);
        assert.equal(retrieval.readVecByFps(db, ['fp1'], { dims: 8 }).size, 1);
        assert.equal(retrieval.vecStats(db).rows, 2);
    } finally {
        db.close();
    }
});

test('vec 表：blobToFloats 对非 4 字节对齐/空输入返回 null（读侧按未命中处理）', () => {
    assert.equal(retrieval.blobToFloats(new Uint8Array([1, 2, 3])), null);
    assert.equal(retrieval.blobToFloats(new Uint8Array(0)), null);
    assert.equal(retrieval.blobToFloats('not-a-blob'), null);
    assert.deepEqual([...retrieval.blobToFloats(retrieval.floatsToBlob([1.5, -2.5]))], [1.5, -2.5]);
});

test('vec 表：有界淘汰（VEC_CACHE_MAX 超限淘汰最老 20%，缓存不许无限膨胀）', async () => {
    const opened = await retrieval.openIndex(path.join(root, 'vec-b.db'));
    const { db } = opened;
    try {
        const base = retrieval.VEC_CACHE_MAX - 10;
        const batch = Array.from({ length: base }, (_, i) => ({ fp: `old${i}`, vec: [1, 2] }));
        retrieval.writeVecRows(db, batch, '2026-01-01T00:00:00.000Z');
        // 新来的 110 条把总量顶过上限 → 淘汰最老的一批
        const fresh = Array.from({ length: 110 }, (_, i) => ({ fp: `new${i}`, vec: [3, 4] }));
        retrieval.writeVecRows(db, fresh, '2026-01-02T00:00:00.000Z');
        const stats = retrieval.vecStats(db).rows;
        assert.ok(stats <= retrieval.VEC_CACHE_MAX, `总量必须压回上限内，实得 ${stats}`);
        assert.equal(retrieval.readVecByFps(db, ['new0']).size, 1, '新条目存活');
        assert.equal(retrieval.readVecByFps(db, ['old0']).size, 0, '最老的先走');
    } finally {
        db.close();
    }
});

test('vec 表：超限淘汰**先孤儿后最老**——被当前块引用的旧向量不被陈旧孤儿挤掉', async () => {
    const opened = await retrieval.openIndex(path.join(root, 'vec-orphans.db'));
    const { db } = opened;
    try {
        const L = retrieval.VEC_CACHE_MAX - 5000; // 有 chunk 引用的「老」行（at 更早）
        const O = 5000;                          // 孤儿行（无对应 chunk，at 反而更新）
        // 键格式必须照真机：vec.fp = 「模型哈希:内容指纹」（vecKeyFromFp），chunks.fp = 裸指纹。
        // 直接 JOIN 两列会永远匹配不上 → 所有行被误判孤儿 → 退化回纯时间淘汰（本用例的靶子）。
        const tag = retrieval.vecKeyFromFp('', 'm').split(':')[0];
        const insChunk = db.prepare('INSERT INTO chunks (ch, seq, hash, fp, text, tags, corpus) VALUES (?, ?, ?, ?, ?, ?, ?)');
        const linked = Array.from({ length: L }, (_, i) => {
            const fp = `fp${i}`;
            insChunk.run(1, i, `h${i}`, fp, `t${i}`, '', 'project');
            return { fp: retrieval.vecKeyFromFp(fp, 'm'), vec: [1, 2] };
        });
        retrieval.writeVecRows(db, linked, '2026-01-01T00:00:00.000Z');
        const orphans = Array.from({ length: O }, (_, i) => ({ fp: `orphan${i}`, vec: [3, 4] }));
        retrieval.writeVecRows(db, orphans, '2026-06-01T00:00:00.000Z');
        // 再顶 100 条过上限：总量 20100 > 20000 → cut = 4020；孤儿 5000 ≥ cut → 全额从孤儿出
        const fresh = Array.from({ length: 100 }, (_, i) => ({ fp: `new${i}`, vec: [5, 6] }));
        retrieval.writeVecRows(db, fresh, '2026-07-01T00:00:00.000Z');
        const cnt = (pat) => Number(db.prepare('SELECT COUNT(*) AS n FROM vec WHERE fp LIKE ?').get(pat).n);
        assert.ok(retrieval.vecStats(db).rows <= retrieval.VEC_CACHE_MAX, '总量要压回上限内');
        assert.equal(cnt(`${tag}:%`), L, '被块引用的旧向量一条都不许淘汰（旧口径按 at 升序会先删它们）');
        assert.equal(cnt('orphan%'), O - 4020, '孤儿按计划出 4020 条');
        assert.equal(cnt('new%'), 100, '新条目存活');
    } finally {
        db.close();
    }
});

// ── backfillVecCache：fp 回填与降级矩阵 ─────────────────────────────────────

const CHUNKS = [
    { chapter: 1, seq: 0, text: '周砚把斗笠的系带解开，随手搁在码头的石阶上。' },
    { chapter: 1, seq: 1, text: '风灯在桅杆之间摇晃，把江面照成一条条抖动的碎金。' },
    { chapter: 1, seq: 2, text: '周砚把斗笠的系带解开，随手搁在码头的石阶上。' }, // 与 seq0 同文本 → 同指纹，只嵌一次
];

test('backfillVecCache：miss 批量嵌入落表、同文本去重（3 块只发 2 条 input）、二次回填全命中零调用', async () => {
    const opened = await retrieval.openIndex(path.join(root, 'vec-c.db'));
    const { db } = opened;
    try {
        const fetch1 = makeEmbedFetch({ dims: 4 });
        const r1 = await indexStore.backfillVecCache(db, CHUNKS, { config: { baseUrl: 'https://x/v1', apiKey: '', model: 'e1', dims: 4 }, fetchImpl: fetch1 });
        assert.equal(fetch1.calls.length, 1, '一次批量调用');
        assert.equal(fetch1.calls[0].input.length, 2, '同文本去重：3 块只发 2 条');
        assert.equal(fetch1.calls[0].endpoint, 'https://x/v1/embeddings');
        assert.equal(r1.reused, 0);
        assert.equal(r1.embedded, 2, '计数口径=唯一文本（3 块里 2 段文字，实嵌 2 次）');
        assert.equal(r1.blocks, 3, '块数另带（供回执参考）');
        assert.equal(r1.failed, 0);
        assert.equal(r1.note, null);
        assert.equal(retrieval.vecStats(db).rows, 2, '表里按指纹存 2 行');
        // 二次回填：指纹全命中 → 零调用零成本
        const fetch2 = makeEmbedFetch({ dims: 4 });
        const r2 = await indexStore.backfillVecCache(db, CHUNKS, { config: { baseUrl: 'https://x/v1', apiKey: '', model: 'e1', dims: 4 }, fetchImpl: fetch2 });
        assert.equal(fetch2.calls.length, 0, '命中即跳过重嵌入（缓存的意义）');
        assert.equal(r2.reused, 2, '复用口径也是唯一文本');
        assert.equal(r2.embedded, 0);
    } finally {
        db.close();
    }
});

test('backfillVecCache：单批失败跳过不阻断（fail-fast 码 400）、note 显形；dims 配置不符=陈旧→重嵌覆盖', async () => {
    const opened = await retrieval.openIndex(path.join(root, 'vec-d.db'));
    const { db } = opened;
    try {
        // 批量上限 1 → 两条唯一 input 各一批；第 2 批开始 400
        const fetch = makeEmbedFetch({ dims: 4, failFrom: 1 });
        const r = await indexStore.backfillVecCache(db, CHUNKS, { config: { baseUrl: 'https://x/v1', apiKey: '', model: 'e1', dims: 4 }, fetchImpl: fetch, batchSize: 1 });
        assert.equal(r.embedded, 1, '批 1 成功拿到 1 段唯一文本的向量；批 2 失败');
        assert.equal(r.blocks, 3, '块数另带');
        assert.equal(r.failed, 1);
        assert.match(r.note, /1 段文本向量嵌入失败/);
        assert.match(r.note, /下次 build 会按「内容指纹\+嵌入模型」重试/);
        assert.equal(retrieval.vecStats(db).rows, 1, '成功的落表、失败的不留半截');
    } finally {
        db.close();
    }
});

test('backfillVecCache：预存维度不符的行按陈旧处理——重嵌入并覆盖旧行', async () => {
    const opened = await retrieval.openIndex(path.join(root, 'vec-e.db'));
    const { db } = opened;
    try {
        // 缓存键带模型标识：键 = 「模型哈希:内容指纹」（与工具路同一份 vecKey）
        const staleFp = retrieval.vecKey(CHUNKS[0].text, 'e1');
        retrieval.writeVecRows(db, [{ fp: staleFp, vec: [1, 2] }], '2026-01-01T00:00:00.000Z');
        const fetch = makeEmbedFetch({ dims: 4 });
        const r = await indexStore.backfillVecCache(db, CHUNKS, { config: { baseUrl: 'https://x/v1', apiKey: '', model: 'e1', dims: 4 }, fetchImpl: fetch });
        assert.ok(fetch.calls.length >= 1, '维度不符必须重嵌入');
        assert.equal(r.reused, 0, '陈旧行不算命中');
        const got = retrieval.readVecByFps(db, [staleFp], { dims: 4 });
        assert.equal(got.size, 1, '旧行被 4 维新行覆盖');
    } finally {
        db.close();
    }
});

test('M2 护栏：换嵌入模型 → 旧向量不命中、不混算（缓存整体失效，重新嵌入）', async () => {
    const { tagFingerprint } = await import('../lib/tag-cache.js');
    const opened = await retrieval.openIndex(path.join(root, 'vec-model.db'));
    const { db } = opened;
    try {
        // 块要先在索引里（kNN 扫的是 chunks 表）
        const texts = [...new Set(CHUNKS.map((c) => c.text))];
        texts.forEach((t, i) => {
            db.prepare('INSERT INTO chunks (ch, seq, hash, fp, text, tags, corpus) VALUES (?, ?, ?, ?, ?, ?, ?)')
                .run(1, i, `h${i}`, tagFingerprint(t), t, '', 'project');
        });
        const cfg = (model) => ({ baseUrl: 'https://x/v1', apiKey: '', model, dims: 4 });
        const fetch1 = makeEmbedFetch({ dims: 4 });
        await indexStore.backfillVecCache(db, CHUNKS, { config: cfg('e1'), fetchImpl: fetch1 });
        assert.equal(fetch1.calls.length, 1);
        // 同模型再回填 → 零调用（命中）
        const fetchSame = makeEmbedFetch({ dims: 4 });
        const same = await indexStore.backfillVecCache(db, CHUNKS, { config: cfg('e1'), fetchImpl: fetchSame });
        assert.equal(fetchSame.calls.length, 0, '同模型命中缓存');
        assert.equal(same.reused, 2);
        // 换模型 → 键变了 → 全部未命中 → 重新嵌入（绝不拿旧模型的向量当命中）
        const fetch2 = makeEmbedFetch({ dims: 4 });
        const other = await indexStore.backfillVecCache(db, CHUNKS, { config: cfg('e2'), fetchImpl: fetch2 });
        assert.equal(fetch2.calls.length, 1, '换模型必须重新嵌入');
        assert.equal(other.reused, 0, '旧模型的行不算命中');
        // 两个模型的行同时在表里，但 kNN 只取当前模型的行（坐标系不可比）
        assert.equal(retrieval.vecStats(db).rows, 4, '两个模型各 2 行');
        const q = [1, 0, 0, 0];
        const onlyE1 = retrieval.knnChunks(db, q, { limit: 8, model: 'e1', minSim: 0 });
        const onlyE2 = retrieval.knnChunks(db, q, { limit: 8, model: 'e2', minSim: 0 });
        assert.equal(onlyE1.length, 2, 'e1 只看到 e1 的向量');
        assert.equal(onlyE2.length, 2, 'e2 只看到 e2 的向量');
    } finally {
        db.close();
    }
});

test('M1 护栏：mergeAdoption 用集合差——满额时向量路仍能被采纳；全重合则不采纳', () => {
    const { mergeAdoption } = retrieval;
    const base = Array.from({ length: 8 }, (_, i) => ({ chapter: 1, seq: i, score: -i, hitRatio: 0.5 }));
    // 向量路带来一块词法没有的（同义段），合并后仍然 8 条（满额被挤掉一块）
    const vecHits = [{ chapter: 2, seq: 0, score: 0, hitRatio: 0 }];
    const merged = base.slice(0, 7).concat(vecHits);
    const d = mergeAdoption({ base, merged, routes: [{ name: 'vector', hits: vecHits }] });
    assert.equal(d.adopt, true, '集合差判据：向量带来新块就该采纳（长度相同不算理由）');
    assert.equal(d.byRoute.vector, true);
    // 旧判据在这一例上是 false（merged.length === base.length）——正是被修掉的 bug
    assert.equal(merged.length > base.length, false, '长度判据在这里失效（复现原 bug）');
    // 候选与词法全重合 → 不采纳（不谎报 vector）
    const same = [{ chapter: 1, seq: 0, score: -0, hitRatio: 0.5 }];
    const mergedSame = base;
    const d2 = mergeAdoption({ base, merged: mergedSame, routes: [{ name: 'vector', hits: same }] });
    assert.equal(d2.adopt, false, '没带来新东西就不采纳');
    assert.equal(d2.byRoute.vector, false);
    // 被 limit 挤掉的块不算带来（幻觉式邀功）
    const squeezed = mergeAdoption({
        base, merged: base,
        routes: [{ name: 'vector', hits: [{ chapter: 9, seq: 9, score: 0, hitRatio: 0 }] }],
    });
    assert.equal(squeezed.byRoute.vector, false, '没进合并结果的块不算带来');
});

// ── indexChapters 集成：embed 注入 / 只读守卫 / 未配置不阻断 ────────────────

/** 最小书夹具：novel.json 形状只喂 indexChapters 需要的字段（chapters[].path）。 */
function makeBookIo(book, { readonly = false } = {}) {
    const bookDir = path.join(root, book);
    fs.mkdirSync(path.join(bookDir, '正文'), { recursive: true });
    const content = [
        '周砚把斗笠的系带解开，随手搁在码头的石阶上。风灯在桅杆之间摇晃，把江面照成一条条抖动的碎金。他数着远处的更鼓，一声，两声，直到夜风把他的衣角掀起来，又落下。',
        '他等的人没有来。倒是江心有艘乌篷船悄悄靠了岸，船头立着个戴斗笠的身影，一动不动地望了他许久，像是在确认什么。岸上的纤夫收工了，绳索在石桩上勒出细响。',
    ].join('\n\n');
    fs.writeFileSync(path.join(bookDir, '正文', '001-码头.md'), content);
    const novel = { chapters: { '1': { path: `${book}/正文/001-码头.md` } } };
    const io = {
        cwd: root,
        readonly,
        readText: async (rel) => {
            try { return fs.readFileSync(path.join(root, rel), 'utf8'); } catch { return null; }
        },
    };
    return { io, novel, p: store.pathsFor(book) };
}

test('★ indexChapters：embed 注入 → 全量回填落 vec 表；未配置 → embed:null 现状不阻断', async () => {
    const { io, novel, p } = makeBookIo('嵌入书');
    // 未配置：行为与从前逐字一致（embed 缺省 null）
    const plain = await indexStore.indexChapters({ io, p, book: '嵌入书', novel });
    assert.equal(plain.ok, true);
    assert.equal(plain.embed, null);
    // 配置嵌入：build 即回填
    const fetch = makeEmbedFetch({ dims: 4 });
    const withEmbed = await indexStore.indexChapters({
        io, p, book: '嵌入书', novel,
        embed: { config: { baseUrl: 'https://x/v1', apiKey: '', model: 'e1', dims: 4 }, fetchImpl: fetch },
    });
    assert.equal(withEmbed.ok, true);
    assert.equal(withEmbed.embed.embedded, withEmbed.chunks, `每个索引块都拿到向量（${withEmbed.embed.embedded}/${withEmbed.chunks}）`);
    assert.equal(withEmbed.embed.note, null);
    assert.equal(fetch.calls.length, 1);
    // 表里真有：重新打开只读校验行数与维度
    const opened = await indexStore.openIndexForBook(io, p, { create: false });
    assert.ok(opened.ok);
    try {
        const rows = opened.db.prepare('SELECT COUNT(*) AS n FROM vec').get().n;
        assert.equal(rows, withEmbed.chunks);
        const dims = opened.db.prepare('SELECT DISTINCT dim FROM vec').all().map((r) => r.dim);
        assert.deepEqual(dims, [4]);
    } finally {
        opened.db.close();
    }
});

test('indexChapters：只读通道不写 vec（fetch 一次都不调）、note 显形；嵌入整体不可用不阻断索引本体', async () => {
    // 只读：存量库已在上一用例建好，直接复用其书目录
    const { io, novel, p } = makeBookIo('嵌入书', { readonly: true });
    // 正文改了但只读通道不许重建索引：旧索引不该被改写（读侧照旧）
    fs.appendFileSync(path.join(root, '嵌入书', '正文', '001-码头.md'), '\n\n新的段落不在旧索引里。');
    const fetch = makeEmbedFetch({ dims: 4 });
    const r = await indexStore.indexChapters({
        io, p, book: '嵌入书', novel,
        embed: { config: { baseUrl: 'https://x/v1', apiKey: '', model: 'e1', dims: 4 }, fetchImpl: fetch },
    });
    assert.equal(r.ok, true, '只读只挡 vec 写入，不挡索引本体');
    assert.equal(fetch.calls.length, 0, '只读通道一次嵌入调用都不该发生');
    assert.match(r.embed.note, /只读通道不写向量缓存/);
    const openedRo = await indexStore.openIndexForBook(io, p, { create: false });
    try {
        const leaked = openedRo.db.prepare("SELECT COUNT(*) AS n FROM chunks WHERE text LIKE '%新的段落不在旧索引里%'").get().n;
        assert.equal(leaked, 0, '只读通道不得改写索引本体（sqlite 只读打开）');
    } finally {
        openedRo.db.close();
    }
    // 端点整体不可用（400 不重试）→ 索引照常落盘，failed 全量、note 显形
    const { io: io2, novel: novel2, p: p2 } = makeBookIo('坏端点书');
    const badFetch = makeEmbedFetch({ dims: 4, failFrom: 0 });
    const r2 = await indexStore.indexChapters({
        io: io2, p: p2, book: '坏端点书', novel: novel2,
        embed: { config: { baseUrl: 'https://x/v1', apiKey: '', model: 'e1', dims: 4 }, fetchImpl: badFetch },
    });
    assert.equal(r2.ok, true, '嵌入失败绝不把成稿/建索引报成失败');
    assert.equal(r2.embed.failed, r2.chunks);
    assert.match(r2.embed.note, /向量嵌入失败/);
    assert.ok(r2.chunks > 0, '词法索引本体照常');
});

// ── 查询侧：cosine / knnChunks / mergeExpandedHits（RRF 加权）───────────────

test('纯函数：cosineSimilarity——同向 1、正交 0、反向 -1、零向量/维度不符/非有限 → 0', () => {
    const { cosineSimilarity } = retrieval;
    assert.equal(cosineSimilarity([1, 0], [1, 0]), 1);
    assert.equal(cosineSimilarity([1, 0], [0, 1]), 0);
    assert.equal(cosineSimilarity([1, 0], [-1, 0]), -1);
    assert.equal(cosineSimilarity([0, 0], [1, 2]), 0, '零向量无方向');
    assert.equal(cosineSimilarity([1, 2, 3], [1, 2]), 0, '维度不符直接 0');
    assert.equal(cosineSimilarity([1, NaN], [1, 2]), 0, '非有限不进排序');
    // 缩放不变
    assert.ok(Math.abs(cosineSimilarity([1, 2], [10, 20]) - 1) < 1e-12);
});

test('knnChunks：余弦阈值、维度闸、语料闸门、输出形状（score/hitRatio=0，sim 不外泄）', async () => {
    const { tagFingerprint } = await import('../lib/tag-cache.js');
    const MODEL = 'e1';
    const opened = await retrieval.openIndex(path.join(root, 'vec-knn.db'));
    const { db } = opened;
    try {
        const mk = (ch, seq, text, corpus) => {
            // fp 列存内容指纹（向量缓存键的另一半）；vec 行的键带模型标识
            db.prepare('INSERT INTO chunks (ch, seq, hash, fp, text, tags, corpus) VALUES (?, ?, ?, ?, ?, ?, ?)')
                .run(ch, seq, `h${ch}_${seq}`, tagFingerprint(text), text, '', corpus ?? 'project');
            return { fp: retrieval.vecKey(text, MODEL), vec: [1, 0, 0] };
        };
        const rows = [mk(1, 0, '乌篷船靠岸'), mk(1, 1, '风灯摇晃'), mk(2, 0, '纤夫收工', 'reference')];
        retrieval.writeVecRows(db, rows);
        // reference 语料的块也写了向量——corpora 白名单要把它挡住
        const q = [1, 0, 0];
        const hits = retrieval.knnChunks(db, q, { limit: 8, corpora: ['project'], model: MODEL });
        assert.equal(hits.length, 2, 'reference 被语料闸门挡住');
        assert.ok(hits.every((h) => h.score === 0 && h.hitRatio === 0), 'score/hitRatio 是词法语义，向量路如实填 0');
        assert.ok(hits.every((h) => !('sim' in h)), '内部相似度不外泄（schema additionalProperties:false）');
        assert.deepEqual(hits.map((h) => `${h.chapter}:${h.seq}`).sort(), ['1:0', '1:1']);
        // 模型不对 → 一个都不该召回（坐标系不可比）
        assert.equal(retrieval.knnChunks(db, q, { limit: 8, model: 'e2' }).length, 0, '只取当前模型的向量行');
        // 维度不符的行不参与
        assert.equal(retrieval.knnChunks(db, [1, 0, 0, 0], { limit: 8, model: MODEL }).length, 0, '4 维查询匹配不到 3 维行');
        // 阈值：正交向量 0 < 0.3 → 不召回
        assert.equal(retrieval.knnChunks(db, [0, 1, 0], { limit: 8, model: MODEL }).length, 0);
        // minSim 调到 0：正交也召回（阈值可调，评测脚本用）；没传 corpora → 闸门不收窄，
        // reference 块一并回来（3 块全召回——闸门是调用方的责任，与 searchChunks 同口径）
        assert.equal(retrieval.knnChunks(db, [0, 1, 0], { limit: 8, minSim: 0, model: MODEL }).length, 3);
        // 空/非法查询向量
        assert.deepEqual(retrieval.knnChunks(db, [], { limit: 8, model: MODEL }), []);
        assert.deepEqual(retrieval.knnChunks(db, [1, NaN], { limit: 8, model: MODEL }), []);
    } finally {
        db.close();
    }
});

test('mergeExpandedHits（RRF）：向量路 {hits, weight} 与裸数组混用；多路命中排前；credit 剥掉；score 保留最好 bm25', () => {
    const lexical = [
        { chapter: 1, seq: 0, score: -3, hitRatio: 0.5, snippet: '词法摘录' },
        { chapter: 2, seq: 0, score: -1, hitRatio: 0.3, snippet: '词法乙' },
    ];
    const vector = { hits: [
        { chapter: 3, seq: 0, score: 0, hitRatio: 0, snippet: '向量独有' },   // 词法捞不到的同义段
        { chapter: 1, seq: 0, score: 0, hitRatio: 0, snippet: '向量重复' },   // 与词法重叠 → 排前
    ], weight: 1 };
    const merged = retrieval.mergeExpandedHits([lexical, vector], { limit: 8 });
    assert.equal(merged.length, 3);
    // ch1 被两路命中（credit 叠加）排第一——与旧 evidence 语义同向
    assert.equal(`${merged[0].chapter}:${merged[0].seq}`, '1:0');
    assert.equal(merged[0].score, -3, '重叠块保留词法 bm25（向量 score=0 不盖词法分）');
    assert.equal(merged[0].snippet, '词法摘录');
    assert.equal(merged[0].hitRatio, 0.5);
    assert.ok(merged.some((h) => `${h.chapter}:${h.seq}` === '3:0'), '向量独有的同义段进名单');
    assert.ok(merged.every((h) => !('credit' in h) && !('evidence' in h)), '内部字段必须剥掉');
    // 权重生效：向量 weight 加倍 → 向量独有块排到纯词法第二命中之前
    //（数学注：weight=10 时 10/9 恰好等于 1/9+10/10，双路命中与向量首名并列——
    // 用 12 拉开差距，断言才不落在平局破译规则上）
    const boosted = retrieval.mergeExpandedHits([lexical, { ...vector, weight: 12 }], { limit: 8 });
    assert.equal(`${boosted[0].chapter}:${boosted[0].seq}`, '3:0', '高权重向量首名超过词法单路');
    // 旧形状（裸数组）行为不变：两路命中者前、bm25 最好分保留
    const legacy = retrieval.mergeExpandedHits([
        [{ chapter: 1, seq: 0, score: -3, hitRatio: 0.25, snippet: '甲' }],
        [{ chapter: 1, seq: 0, score: -1, hitRatio: 0.5, snippet: '乙' }, { chapter: 2, seq: 0, score: -2, hitRatio: 1, snippet: '丙' }],
    ], { limit: 8 });
    assert.equal(legacy[0].chapter, 1);
    assert.equal(legacy[0].score, -3);
    assert.equal(legacy[0].snippet, '甲');
});

// ── 端到端：查询路（真 harness + 真 sqlite + 全局 fetch 替身）────────────────

const hasSdk = fs.existsSync(path.join(import.meta.dirname, '..', 'node_modules', '@deepseek-ai', 'dsh-tools'));

/** 与 semantic-search.test.mjs 同款的 fs 后端替身（形状对齐宿主真机，不镜像我们自己的实现）。 */
function makeBackend(root2) {
    return {
        async resolve(p, opts) {
            const abs = path.isAbsolute(p) ? p : path.join(opts?.cwd ?? root2, p);
            return { targetKey: `key:${abs}`, displayPath: path.relative(root2, abs) };
        },
        async stat(target) {
            const abs = target.targetKey.slice(4);
            try {
                const s = fs.statSync(abs);
                return { version: `v:${abs}`, type: s.isDirectory() ? 'directory' : (s.isFile() ? 'file' : 'other'), size: s.size };
            } catch { return undefined; }
        },
        async readText(target) { return fs.readFileSync(target.targetKey.slice(4), 'utf8'); },
        async listDir(target) {
            const abs = target.targetKey.slice(4);
            return fs.readdirSync(abs, { withFileTypes: true }).map((d) => ({
                name: d.name,
                type: d.isDirectory() ? 'directory' : (d.isFile() ? 'file' : 'other'),
                target: { targetKey: `key:${path.join(abs, d.name)}` },
            }));
        },
        async writeText(target, content, intent) {
            const abs = target.targetKey.slice(4);
            const exists = fs.existsSync(abs);
            if (intent?.kind === 'createIfAbsent' && exists) {
                const error = new Error(`FS_NOT_OBSERVED: ${abs} 已存在`);
                error.code = 'FS_NOT_OBSERVED';
                throw error;
            }
            fs.mkdirSync(path.dirname(abs), { recursive: true });
            fs.writeFileSync(abs, content);
            return { operation: exists ? 'update' : 'create', version: `v:${abs}:2` };
        },
    };
}

if (hasSdk) {
    const CH = [
        '周砚把斗笠的系带解开，随手搁在码头的石阶上。风灯在桅杆之间摇晃，把江面照成一条条抖动的碎金。他数着远处的更鼓，一声，两声，直到夜风把他的衣角掀起来，又落下。',
        '他等的人没有来。倒是江心有艘乌篷船悄悄靠了岸，船头立着个戴斗笠的身影，一动不动地望了他许久，像是在确认什么。岸上的纤夫收工了，绳索在石桩上勒出细响。',
        '「你是周砚？」那人终于开口。周砚没有应声，只是把袖中的短刃往里收了半寸。脚下的石阶被夜露浸得发滑，他退半步，靴底碾过一粒碎石。',
        '远处有狗吠，吠了两声，很快又停了。他忽然想起师父临走前那句没头没尾的话：这一带的水底下埋着不该埋的东西。那时他只当是醉话。',
        '如今站在码头上，他才觉出江风里那股散不去的腥气是从哪里来的——上游船坞新补的船板在滴桐油，而桐油底下压着的是别的什么。',
    ].join('\n\n');

    // 假嵌入器：关键词 → one-hot 维度槽；同义词映射（「孤舟」≈「乌篷船」——嵌入模型语义的事，
    // 替身用确定性映射镜像「同义文本向量相近」这个前提本身）。无关文本落正交的背景槽 → 余弦 0。
    const KEY_SLOTS = { 乌篷船: 0, 斗笠: 1, 风灯: 2, 纤夫: 3 };
    const SYNONYMS = { 孤舟: '乌篷船', 帽子: '斗笠' };
    const DIMS = 8;
    function fakeEmbeddingOf(text) {
        let t = String(text ?? '');
        for (const [syn, kw] of Object.entries(SYNONYMS)) t = t.split(syn).join(kw);
        const v = new Array(DIMS).fill(0);
        const slots = Object.entries(KEY_SLOTS).filter(([kw]) => t.includes(kw));
        if (slots.length === 0) { v[7] = 1; return v; } // 背景槽（与所有关键词槽正交）
        for (const [, slot] of slots) v[slot] += 1;
        return v;
    }
    function installEmbedFetch({ fail = false } = {}) {
        const calls = [];
        const stub = async (url, init) => {
            if (!String(url).endsWith('/embeddings')) throw new Error(`测试不该发其它请求：${url}`);
            calls.push(JSON.parse(init.body));
            if (fail) return { ok: false, status: 400, text: async () => 'bad request' };
            const input = JSON.parse(init.body).input;
            return {
                ok: true,
                text: async () => JSON.stringify({ data: input.map((t, i) => ({ index: i, embedding: fakeEmbeddingOf(t) })) }),
            };
        };
        return { stub, calls };
    }

    test('★ 查询向量路：同义词词法 0 命中 → kNN 召回并合并重排；mode/notes/schema 全显形', async (t) => {
        const { validateJsonSchemaValue } = await import('@deepseek-ai/dsh-tools');
        const { apply } = await import('../lib/index.js');
        const root2 = fs.mkdtempSync(path.join(os.tmpdir(), 'novel-forge-vec-e2e-'));
        const realFetch = globalThis.fetch;
        const { stub, calls } = installEmbedFetch();
        globalThis.fetch = stub;
        let registered = [];
        try {
            const ctx2 = {
                fs: makeBackend(root2),
                emit() {},
                logger: { info() {}, warn() {} },
                tools: { register: (tool) => registered.push(tool) },
                systemPrompt: { section: () => {} },
                inject: (_d, fn) => fn(ctx2),
                effect: (fn) => fn(),
                webServer: { register: () => () => {} },
            };
            apply(ctx2, {
                minChapterChars: 300, maxChapterChars: 5000, contextBudgetChars: 4000,
                scanTopK: 8, repetitionWindow: 10, skipPresetDeploy: true,
                search: { autoAnnotate: true, embedding: { enabled: true, baseUrl: 'http://embed.test/v1', apiKey: 'k', model: 'fake-embed', dims: DIMS } },
            });
            const tool = (name) => registered.find((x) => x.name === name);
            const exec2 = { signal: new AbortController().signal, agent: { session: { header: { cwd: root2, id: 'sess-V' } } } };
            const BOOK = '向量书';
            await tool('novel_project').execute({ action: 'init', book: BOOK, title: BOOK }, exec2);
            await tool('novel_outline').execute({ action: 'save_chapter', book: BOOK, chapter: 1, outline: '## 本章必写场景\n1. 码头斗笠\n' }, exec2);
            await tool('novel_outline').execute({ action: 'approve', book: BOOK, chapter: 1 }, exec2);
            const before = calls.length;
            await tool('novel_write_chapter').execute({ book: BOOK, chapter: 1, title: '码头', content: CH, summary: '周砚夜会斗笠人', cast: '周砚' }, exec2);
            // 向量回填是**后台旁路**（M4：同步嵌入最坏阻塞 180s，成稿不能等）——
            // 所以断言前要等那条后台链跑完（面板/模型看到的回执不含这段等待）。
            const chain = indexStore.pendingVecBackfill(BOOK);
            assert.ok(chain, '写章链要排上向量回填的后台任务');
            await chain;
            assert.ok(calls.length > before, '后台回填要把新块嵌进 vec 表');
            const search = tool('novel_search');
            // 「孤舟」与「乌篷船」同义——词法 0 命中（正文没有这两个字连用），向量路召回
            const v = await search.execute({ action: 'query', book: BOOK, q: '孤舟' }, exec2);
            assert.ok(v.hits.length > 0, `向量路必须召回，实得 ${JSON.stringify({ hits: v.hits, notes: v.notes })}`);
            assert.ok(v.hits.some((h) => h.snippet.includes('乌篷船')), '召回的应是乌篷船块');
            assert.ok(v.mode.includes('vector'), `mode 要标向量路，实得 ${v.mode}`);
            assert.ok(v.notes.some((n) => n.includes('向量召回')), `notes 要显形，实得 ${v.notes.join('；')}`);
            const errs = validateJsonSchemaValue(search.output.schema, v);
            assert.deepEqual(errs, [], `向量路输出要过宿主校验器：${errs.join('；')}`);
            // 建索引再跑一遍：指纹全命中 → 不再烧嵌入调用（缓存回填的意义）
            const mid = calls.length;
            const built = await search.execute({ action: 'build', book: BOOK }, exec2);
            assert.equal(built.degraded, false);
            assert.equal(calls.length, mid, '全量 build 命中 fp 缓存，零嵌入调用');
            assert.ok(built.notes.some((n) => n.includes('指纹复用')), `build 回执要显形复用：${built.notes.join('；')}`);
        } finally {
            globalThis.fetch = realFetch;
            fs.rmSync(root2, { recursive: true, force: true });
        }
    });

    test('M1 护栏（端到端）：词法路已满额时，向量召回的同义段仍要进结果（旧判据会整段丢弃）', async () => {
        const { apply } = await import('../lib/index.js');
        const root2 = fs.mkdtempSync(path.join(os.tmpdir(), 'novel-forge-vec-m1-'));
        const realFetch = globalThis.fetch;
        const { stub } = installEmbedFetch();
        globalThis.fetch = stub;
        // 三段各 ≥300 字（各成一块）：
        //   甲/乙 段含「斗笠」   → 词法路命中（查询「斗笠 乌篷船」的 1/3 二元组）
        //   丙段含「孤舟」「帽子」→ 词法 0 命中，但向量上与查询同槽（余弦 1.0）→ 只有向量路捞得到
        const mkFill = (tag, n) => Array.from({ length: n }, (_, i) => `${tag}${i}号的那盏灯在风里晃了晃，光落在水面上碎成一片。`).join('');
        const TXT = [
            '周砚把斗笠的系带解开，随手搁在码头的石阶上。他坐在码头斗笠的阴影里，看江面上的碎金一点点暗下去。' + mkFill('甲', 12),
            '老艄公把缆绳在石桩上绕了两圈，绳索勒进木头的缝隙里，发出细碎的响声。周砚抬手扶正斗笠，江风从桅杆之间灌进来。' + mkFill('乙', 12),
            '江心那条孤舟迟迟没有靠岸，撑船的汉子只把帽子压得很低，隔着雾看了他很久，随即又把橹摇了起来。' + mkFill('丙', 12),
        ].join('\n\n');
        let registered = [];
        try {
            const ctx2 = {
                fs: makeBackend(root2),
                emit() {},
                logger: { info() {}, warn() {} },
                tools: { register: (tool) => registered.push(tool) },
                systemPrompt: { section: () => {} },
                inject: (_d, fn) => fn(ctx2),
                effect: (fn) => fn(),
                webServer: { register: () => () => {} },
            };
            apply(ctx2, {
                minChapterChars: 300, maxChapterChars: 5000, contextBudgetChars: 4000,
                scanTopK: 8, repetitionWindow: 10, skipPresetDeploy: true,
                search: { autoAnnotate: true, embedding: { enabled: true, baseUrl: 'http://embed.test/v1', apiKey: 'k', model: 'fake-embed', dims: DIMS } },
            });
            const tool = (name) => registered.find((x) => x.name === name);
            const exec2 = { signal: new AbortController().signal, agent: { session: { header: { cwd: root2, id: 'sess-VM1' } } } };
            const BOOK = '满额书';
            await tool('novel_project').execute({ action: 'init', book: BOOK, title: BOOK }, exec2);
            await tool('novel_outline').execute({ action: 'save_chapter', book: BOOK, chapter: 1, outline: '## 本章必写场景\n1. 码头斗笠\n' }, exec2);
            await tool('novel_outline').execute({ action: 'approve', book: BOOK, chapter: 1 }, exec2);
            await tool('novel_write_chapter').execute({ book: BOOK, chapter: 1, title: '码头', content: TXT, summary: '周砚夜会斗笠人', cast: '周砚' }, exec2);
            const chain = indexStore.pendingVecBackfill(BOOK);
            if (chain !== null) await chain;
            const search = tool('novel_search');
            // limit=2：词法路正好填满 → 旧判据「合并比词法长」恒假 → 向量召回被整段丢弃
            const v = await search.execute({ action: 'query', book: BOOK, q: '斗笠 乌篷船', limit: 2 }, exec2);
            assert.ok(v.hits.length > 0, `前置：应有命中，实得 ${JSON.stringify(v.hits)}`);
            assert.ok(v.hits.some((h) => h.snippet.includes('帽子')),
                `向量召回的同义段必须进结果（词法路满额时最容易被整段丢弃）：${JSON.stringify(v.hits.map((h) => h.snippet))}`);
            assert.ok(v.mode.includes('vector'), `mode 要标向量路，实得 ${v.mode}`);
        } finally {
            globalThis.fetch = realFetch;
            fs.rmSync(root2, { recursive: true, force: true });
        }
    });

    test('M4 护栏：写章不因嵌入端点慢而阻塞——回填在后台，成稿先落地', async () => {
        const { apply } = await import('../lib/index.js');
        const root2 = fs.mkdtempSync(path.join(os.tmpdir(), 'novel-forge-vec-bg-'));
        const realFetch = globalThis.fetch;
        // 嵌入端点「慢」：延迟 120ms 才回。写章若同步等嵌入，返回必然晚于它。
        let writeDone = false;
        let embedFinishedAfterWrite = null;
        const slowStub = async (url) => {
            if (!String(url).endsWith('/embeddings')) throw new Error(`测试不该发其它请求：${url}`);
            await new Promise((r) => setTimeout(r, 120));
            embedFinishedAfterWrite = writeDone;
            return {
                ok: true,
                text: async () => JSON.stringify({ data: [{ index: 0, embedding: fakeEmbeddingOf('码头') }] }),
            };
        };
        globalThis.fetch = slowStub;
        let registered = [];
        try {
            const ctx2 = {
                fs: makeBackend(root2),
                emit() {},
                logger: { info() {}, warn() {} },
                tools: { register: (tool) => registered.push(tool) },
                systemPrompt: { section: () => {} },
                inject: (_d, fn) => fn(ctx2),
                effect: (fn) => fn(),
                webServer: { register: () => () => {} },
            };
            apply(ctx2, {
                minChapterChars: 300, maxChapterChars: 5000, contextBudgetChars: 4000,
                scanTopK: 8, repetitionWindow: 10, skipPresetDeploy: true,
                search: { autoAnnotate: true, embedding: { enabled: true, baseUrl: 'http://embed.test/v1', apiKey: 'k', model: 'fake-embed', dims: DIMS } },
            });
            const tool = (name) => registered.find((x) => x.name === name);
            const exec2 = { signal: new AbortController().signal, agent: { session: { header: { cwd: root2, id: 'sess-VBG' } } } };
            const BOOK = '后台回填书';
            await tool('novel_project').execute({ action: 'init', book: BOOK, title: BOOK }, exec2);
            await tool('novel_outline').execute({ action: 'save_chapter', book: BOOK, chapter: 1, outline: '## 本章必写场景\n1. 码头斗笠\n' }, exec2);
            await tool('novel_outline').execute({ action: 'approve', book: BOOK, chapter: 1 }, exec2);
            await tool('novel_write_chapter').execute({ book: BOOK, chapter: 1, title: '码头', content: CH, summary: '周砚夜会斗笠人', cast: '周砚' }, exec2);
            writeDone = true;
            // 因果序断言（不是耗时阈值）：写章返回的那一刻，嵌入**还没**结束
            const chain = indexStore.pendingVecBackfill(BOOK);
            assert.ok(chain, '写章链要排上向量回填的后台任务');
            await chain;
            assert.equal(embedFinishedAfterWrite, true,
                '写章必须先于嵌入完成返回——同步嵌入会让成稿为一个派生物等上三轮超时');
        } finally {
            globalThis.fetch = realFetch;
            fs.rmSync(root2, { recursive: true, force: true });
        }
    });

    test('查询向量路降级：缓存为空（回填在坏端点下没写进任何行）→ 查询侧短路不发请求、note 指路 build', async () => {
        const { apply } = await import('../lib/index.js');
        const root2 = fs.mkdtempSync(path.join(os.tmpdir(), 'novel-forge-vec-e2e2-'));
        const realFetch = globalThis.fetch;
        const { stub, calls } = installEmbedFetch({ fail: true });
        globalThis.fetch = stub;
        let registered = [];
        try {
            const ctx2 = {
                fs: makeBackend(root2),
                emit() {},
                logger: { info() {}, warn() {} },
                tools: { register: (tool) => registered.push(tool) },
                systemPrompt: { section: () => {} },
                inject: (_d, fn) => fn(ctx2),
                effect: (fn) => fn(),
                webServer: { register: () => () => {} },
            };
            apply(ctx2, {
                minChapterChars: 300, maxChapterChars: 5000, contextBudgetChars: 4000,
                scanTopK: 8, repetitionWindow: 10, skipPresetDeploy: true,
                search: { autoAnnotate: true, embedding: { enabled: true, baseUrl: 'http://embed.test/v1', apiKey: 'k', model: 'fake-embed', dims: DIMS } },
            });
            const tool = (name) => registered.find((x) => x.name === name);
            const exec2 = { signal: new AbortController().signal, agent: { session: { header: { cwd: root2, id: 'sess-V2' } } } };
            const BOOK = '降级书';
            await tool('novel_project').execute({ action: 'init', book: BOOK, title: BOOK }, exec2);
            await tool('novel_outline').execute({ action: 'save_chapter', book: BOOK, chapter: 1, outline: '## 本章必写场景\n1. 码头斗笠\n' }, exec2);
            await tool('novel_outline').execute({ action: 'approve', book: BOOK, chapter: 1 }, exec2);
            await tool('novel_write_chapter').execute({ book: BOOK, chapter: 1, title: '码头', content: CH, summary: '周砚夜会斗笠人', cast: '周砚' }, exec2);
            // 后台回填在坏端点下也必须自己吞掉失败（不影响成稿，也不裸 rejection）
            const chain = indexStore.pendingVecBackfill(BOOK);
            if (chain !== null) await chain;
            const search = tool('novel_search');
            const before = calls.length;
            const v = await search.execute({ action: 'query', book: BOOK, q: '孤舟' }, exec2);
            assert.equal(v.hits.length, 0, '词法本来就搜不到');
            // 缓存为空（回填全失败 → 一行没写）→ 查询侧**短路**：白发一次嵌入请求换不来
            // 任何信息（kNN 必然 0 命中），note 指路 build，别让「开了向量层但缓存是空的」
            // 变成谁都没看见的死角。
            assert.equal(calls.length, before, '缓存空时查询侧不得再发嵌入请求');
            assert.ok(v.notes.some((n) => n.includes('向量缓存为空')), `失败必须显形：${v.notes.join('；')}`);
            assert.equal(v.mode.includes('vector'), false, '不谎报 vector');
            // 建索引在坏端点下也不阻断（端点失败本身在这里显形）
            const built = await search.execute({ action: 'build', book: BOOK }, exec2);
            assert.equal(built.degraded, false, '嵌入失败不把建索引报成失败');
            assert.ok(built.notes.some((n) => n.includes('向量嵌入失败')), `build 回执要显形失败：${built.notes.join('；')}`);
        } finally {
            globalThis.fetch = realFetch;
            fs.rmSync(root2, { recursive: true, force: true });
        }
    });

    test('查询向量路降级：缓存已有行但查询嵌入失败 → 「查询嵌入未生效」显形，mode 不谎报 vector', async () => {
        const { apply } = await import('../lib/index.js');
        const root2 = fs.mkdtempSync(path.join(os.tmpdir(), 'novel-forge-vec-e2e3-'));
        const realFetch = globalThis.fetch;
        const { stub: okStub } = installEmbedFetch();
        let fail = false;
        const stub = async (url, init) => (fail
            ? { ok: false, status: 400, text: async () => 'bad request' }
            : okStub(url, init));
        globalThis.fetch = stub;
        let registered = [];
        try {
            const ctx2 = {
                fs: makeBackend(root2),
                emit() {},
                logger: { info() {}, warn() {} },
                tools: { register: (tool) => registered.push(tool) },
                systemPrompt: { section: () => {} },
                inject: (_d, fn) => fn(ctx2),
                effect: (fn) => fn(),
                webServer: { register: () => () => {} },
            };
            apply(ctx2, {
                minChapterChars: 300, maxChapterChars: 5000, contextBudgetChars: 4000,
                scanTopK: 8, repetitionWindow: 10, skipPresetDeploy: true,
                search: { autoAnnotate: true, embedding: { enabled: true, baseUrl: 'http://embed.test/v1', apiKey: 'k', model: 'fake-embed', dims: DIMS } },
            });
            const tool = (name) => registered.find((x) => x.name === name);
            const exec2 = { signal: new AbortController().signal, agent: { session: { header: { cwd: root2, id: 'sess-V3' } } } };
            const BOOK = '查询降级书';
            await tool('novel_project').execute({ action: 'init', book: BOOK, title: BOOK }, exec2);
            await tool('novel_outline').execute({ action: 'save_chapter', book: BOOK, chapter: 1, outline: '## 本章必写场景\n1. 码头斗笠\n' }, exec2);
            await tool('novel_outline').execute({ action: 'approve', book: BOOK, chapter: 1 }, exec2);
            await tool('novel_write_chapter').execute({ book: BOOK, chapter: 1, title: '码头', content: CH, summary: '周砚夜会斗笠人', cast: '周砚' }, exec2);
            const chain = indexStore.pendingVecBackfill(BOOK);
            if (chain !== null) await chain;
            // 缓存已就绪，端点此刻坏掉 → 查询侧该走的是「嵌入失败显形」，不是「缓存为空」短路
            fail = true;
            const search = tool('novel_search');
            const v = await search.execute({ action: 'query', book: BOOK, q: '孤舟' }, exec2);
            assert.ok(v.notes.some((n) => n.includes('查询嵌入未生效')), `失败必须显形：${v.notes.join('；')}`);
            assert.ok(!v.notes.some((n) => n.includes('向量缓存为空')), '缓存有行时不许误报「缓存为空」');
            assert.equal(v.mode.includes('vector'), false, '不谎报 vector');
            assert.equal(v.hits.length, 0, '词法搜不到、嵌入失败 → 按词法空结果返回');
        } finally {
            globalThis.fetch = realFetch;
            fs.rmSync(root2, { recursive: true, force: true });
        }
    });

    test('★ 回执不矛盾：向量候选与词法全重合（未采纳）→ 只说「仍按词法」，不得再说「已合并重排」', async () => {
        const { apply } = await import('../lib/index.js');
        const root2 = fs.mkdtempSync(path.join(os.tmpdir(), 'novel-forge-vec-p2-'));
        const realFetch = globalThis.fetch;
        const { stub } = installEmbedFetch();
        globalThis.fetch = stub;
        let registered = [];
        try {
            const ctx2 = {
                fs: makeBackend(root2),
                emit() {},
                logger: { info() {}, warn() {} },
                tools: { register: (tool) => registered.push(tool) },
                systemPrompt: { section: () => {} },
                inject: (_d, fn) => fn(ctx2),
                effect: (fn) => fn(),
                webServer: { register: () => () => {} },
            };
            apply(ctx2, {
                minChapterChars: 300, maxChapterChars: 5000, contextBudgetChars: 4000,
                scanTopK: 8, repetitionWindow: 10, skipPresetDeploy: true,
                search: { autoAnnotate: true, embedding: { enabled: true, baseUrl: 'http://embed.test/v1', apiKey: 'k', model: 'fake-embed', dims: DIMS } },
            });
            const tool = (name) => registered.find((x) => x.name === name);
            const exec2 = { signal: new AbortController().signal, agent: { session: { header: { cwd: root2, id: 'sess-P2' } } } };
            const BOOK = '回执书';
            await tool('novel_project').execute({ action: 'init', book: BOOK, title: BOOK }, exec2);
            await tool('novel_outline').execute({ action: 'save_chapter', book: BOOK, chapter: 1, outline: '## 本章必写场景\n1. 码头斗笠\n' }, exec2);
            await tool('novel_outline').execute({ action: 'approve', book: BOOK, chapter: 1 }, exec2);
            await tool('novel_write_chapter').execute({ book: BOOK, chapter: 1, title: '码头', content: CH, summary: '周砚夜会斗笠人', cast: '周砚' }, exec2);
            const chain = indexStore.pendingVecBackfill(BOOK);
            if (chain !== null) await chain;
            const search = tool('novel_search');
            // ① 未采纳分支（P2 靶子）：查询「乌篷船」——词法直接命中，向量路召回的也是
            //    同一个块（嵌入替身里只有含「乌篷船」的块落同槽）→ 集合差为空 → 不采纳。
            //    旧版在采纳判定**之前**就 push「已与词法路合并重排」，随后又 push
            //    「仍按词法结果返回」——同一份回执两句话相反。
            const v = await search.execute({ action: 'query', book: BOOK, q: '乌篷船' }, exec2);
            assert.ok(v.hits.length > 0, `前置：词法要命中，实得 ${JSON.stringify(v.notes)}`);
            assert.ok(v.notes.some((n) => n.includes('向量/扩写路的候选')),
                `前置：向量候选存在且被判定不采纳（P2 触发条件），实得 ${v.notes.join('；')}`);
            assert.equal(v.notes.some((n) => n.includes('合并重排')), false,
                `未采纳就不许说「已合并重排」：${v.notes.join('；')}`);
            assert.ok(v.notes.some((n) => n.includes('仍按词法结果返回')), `要如实说按词法返回：${v.notes.join('；')}`);
            assert.equal(v.mode.includes('vector'), false, '未采纳不得标 vector');
            // ② 采纳分支对照（同义词词法 0 命中、向量捞到）：照常说「合并重排」，
            //    且不得反过来混进「仍按词法结果返回」
            const v2 = await search.execute({ action: 'query', book: BOOK, q: '孤舟' }, exec2);
            assert.ok(v2.mode.includes('vector'), `同义词查询要走向量路：${v2.notes.join('；')}`);
            assert.ok(v2.notes.some((n) => n.includes('合并重排')), `采纳了要如实说合并：${v2.notes.join('；')}`);
            assert.equal(v2.notes.some((n) => n.includes('仍按词法结果返回')), false,
                `采纳了就不许再说按词法返回：${v2.notes.join('；')}`);
        } finally {
            globalThis.fetch = realFetch;
            fs.rmSync(root2, { recursive: true, force: true });
        }
    });
}
