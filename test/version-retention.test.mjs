// test/version-retention.test.mjs — P2「版本保留策略与孤儿误判」。
//
// 旧行为：索引每章只留 20 条 files，而 README/AGENTS 承诺「旧版永不覆盖」——第 21 次
// 修订后 v1 仍在磁盘上却掉出索引，于是 `novel_project repair` 把作者自己的版本历史
// 报成「未被索引引用的正文文件」。本文件钉住三件事：
//   ① 上限抬到 100，且被裁剪的条目进 rec.pruned（不丢事实、可追溯）；
//   ② 判据收口成纯函数 scanChapterFiles：files[] / path / pruned[] 都算「在用」；
//   ③ 真孤儿仍然必须报出来（修误报不等于关掉检查）。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chapterRecord, DEFAULT_VERSION_KEEP } from '../lib/store.js';
import { scanChapterFiles } from '../lib/repair-scan.js';

const BOOK = '保留策略书';
const fileOf = (v) => `${BOOK}/正文/第1章-雪夜-v${v}.md`;

/** 连续写 v1..vN，返回最终记录。 */
function recordAfterVersions(count, keepVersions) {
    let rec;
    for (let v = 1; v <= count; v += 1) {
        rec = chapterRecord(rec, {
            title: '雪夜', version: v, file: fileOf(v), chars: 3000, summary: 's',
            ...(keepVersions === undefined ? {} : { keepVersions }),
        });
    }
    return rec;
}

test('★ 保留数上限从 20 抬到 100（默认），且历史条目不会被无声抹掉', () => {
    assert.equal(DEFAULT_VERSION_KEEP, 100);
    const rec = recordAfterVersions(25);
    assert.equal(rec.files.length, 25, '25 版全在索引里（旧实现只留 20，第 21 版就掉出去）');
    assert.equal(rec.pruned, undefined, '没到上限不该产生 pruned');
    assert.equal(rec.latest, 25);
    assert.equal(rec.path, fileOf(25), 'path 指向最新版');
});

test('★ 超过上限：更早的条目进 pruned（带版本号与路径），files 只留最近 K 条', () => {
    const rec = recordAfterVersions(5, 3);
    assert.deepEqual(rec.files.map((f) => f.version), [3, 4, 5]);
    assert.ok(Array.isArray(rec.pruned), 'pruned 必须落下来');
    assert.deepEqual(rec.pruned.map((f) => f.version), [1, 2], '被裁的两版按序保留');
    assert.deepEqual(rec.pruned.map((f) => f.file), [fileOf(1), fileOf(2)]);
    assert.equal(rec.versions.length, 5, 'versions（版本号清单）不该被裁——它是历史事实');
});

test('★ 孤儿判据：pruned 的历史版本不算孤儿，真孤儿照样报', () => {
    const rec = recordAfterVersions(5, 3);
    const prunedName = fileOf(1).split('/').pop();
    const { orphanFiles, prunedOnDisk } = scanChapterFiles({
        chapters: { '1': rec },
        // onDisk 的口径 = io.listNames(正文目录)：**裸文件名**，不带目录
        onDisk: [fileOf(1).split('/').pop(), fileOf(5).split('/').pop(), '第1章-雪夜-v9.md', '乱七八糟.md'],
        book: BOOK,
    });
    assert.ok(!orphanFiles.includes(prunedName), '★ 被保留策略裁掉的历史版本不是孤儿（旧实现就报在这）');
    assert.ok(orphanFiles.includes('第1章-雪夜-v9.md'), '磁盘上有、索引里没有的才是真孤儿');
    assert.ok(orphanFiles.includes('乱七八糟.md'), '非版本命名的 md 同样按孤儿报（只报告不删）');
    assert.equal(prunedOnDisk, 1, '已归档历史版本的个数单独报出来');
});

test('★ 手工改过 path 的章：path 指向的文件算在用（与 chapterRelPath 的读取语义一致）', () => {
    const rec = {
        title: '雪夜', versions: [1, 2], latest: 2, chars: 3000, summary: '',
        files: [{ version: 1, file: fileOf(1) }],
        path: `${BOOK}/正文/第1章-另存-v7.md`,
    };
    const { orphanFiles } = scanChapterFiles({
        chapters: { '1': rec },
        onDisk: [fileOf(1).split('/').pop(), '第1章-另存-v7.md'],
        book: BOOK,
    });
    assert.deepEqual(orphanFiles, [], 'path 与 files 都在用，不该有孤儿');
});

test('★ 越书路径不算在用（repair 的路径收口不被绕过）', () => {
    const rec = {
        title: '雪夜', versions: [1], latest: 1, chars: 3000, summary: '',
        files: [], path: `${BOOK}/正文/第1章-v1.md`,
    };
    const { orphanFiles } = scanChapterFiles({
        chapters: { '1': rec },
        onDisk: ['第1章-v1.md', '别的书/正文/第1章-v1.md'],
        book: '另一个名字',
    });
    assert.ok(orphanFiles.includes('第1章-v1.md'), '书不对 → 该文件不被认领，仍报孤儿');
});

test('★ pruned 台账溢出：逐出不静默（prunedEvicted 累计 + repair 点名 evictedHistory）', () => {
    // 单章修订超 files(keep)+pruned(200) 版才会触发——手工构造已满的 prev 直接顶到悬崖
    let rec = {
        title: '雪夜', versions: [1], latest: 1, chars: 3000, summary: '',
        files: Array.from({ length: 100 }, (_, i) => ({ version: i + 1, file: fileOf(i + 1) })),
        pruned: Array.from({ length: 200 }, (_, i) => ({ version: -i - 1, file: `旧-${i + 1}.md` })),
    };
    rec = chapterRecord(rec, { title: '雪夜', version: 101, file: fileOf(101), chars: 3000, summary: 's' });
    assert.equal(rec.pruned.length, 200, 'pruned 仍封顶 200');
    assert.equal(rec.prunedEvicted, 1, '溢出的最老条目数进 prunedEvicted（数据面可见）');
    rec = chapterRecord(rec, { title: '雪夜', version: 102, file: fileOf(102), chars: 3000, summary: 's' });
    assert.equal(rec.prunedEvicted, 2, '累计不重置');
    const { evictedHistory, prunedOnDisk } = scanChapterFiles({
        chapters: { '1': rec },
        onDisk: [fileOf(102).split('/').pop()],
        book: BOOK,
    });
    assert.equal(evictedHistory, 2, 'repair 面单独点名逐出数（不与 prunedOnDisk 混算）');
    assert.equal(prunedOnDisk, 0, '被逐出的文件名已不可对账，不计入 prunedOnDisk');
});

test('★ 未溢出时无 prunedEvicted 键（可选键零回归）', () => {
    const rec = recordAfterVersions(5, 3);
    assert.equal(rec.prunedEvicted, undefined);
});
