// 审计日志追加的并发回归（真机证据 2026-12-18）：
// 引擎可用的宿主里，面板存章会同时触发「后台账本抽取」与「REST 存章」两条 audit 追加，
// 单次 stat→守卫写的窗口足够撞出 FS_STALE_VERSION——整章保存 500 IO_FAILURE。
// 日志行彼此独立、追加幂等：冲突必须重读重放，而不是把并发窗口丢给用户重试。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFsio } from '../lib/fsio.js';

function conflict(code, message) {
    return Object.assign(new Error(message), { code });
}

/** 宿主真相替身：版本号按写次数单调递增；守卫写窗口里人为让出事件循环。 */
function fakeHost() {
    const files = new Map();
    const versions = new Map();
    let seq = 0;
    const bump = (target) => { seq += 1; versions.set(target, `v${seq}`); };
    const sleep = () => new Promise((r) => setTimeout(r, 1));
    const ctx = {
        fs: {
            async resolve(p) { return p; },
            async stat(target) {
                if (!files.has(target)) return undefined;
                return { type: 'file', version: versions.get(target) };
            },
            async readText(target) { return files.get(target) ?? ''; },
            async writeText(target, text, intent) {
                await sleep(); // 放宽并发窗口（真机 ms 级，替身必须能命中）
                const exists = files.has(target);
                if (intent?.kind === 'createIfAbsent' && exists) throw conflict('FS_NOT_OBSERVED', `${target} 已存在`);
                if (intent?.kind === 'replaceIfVersion' && (!exists || versions.get(target) !== intent.version)) {
                    throw conflict('FS_STALE_VERSION', `cannot write "${target}": file changed since it was read`);
                }
                files.set(target, text);
                bump(target);
                await sleep();
                return { version: versions.get(target) };
            },
        },
        emit() {},
        get() {},
    };
    return { ctx, files };
}

test('appendLine 并发追加撞版本守卫：重试后两行都落盘、不抛 500', async () => {
    const { ctx, files } = fakeHost();
    const io = createFsio(ctx, {}, '/w');
    const audit = '某书/.novel/audit.jsonl';

    await io.appendLine(audit, '首行');
    // 两个写者同时读同一版本再写——其中一支必然先撞 FS_STALE_VERSION。
    await Promise.all([
        io.appendLine(audit, '并行A'),
        io.appendLine(audit, '并行B'),
    ]);

    const lines = files.get(audit).split('\n').filter((l) => l !== '');
    assert.equal(lines.length, 3, `期望 3 行，实际 ${JSON.stringify(lines)}`);
    assert.deepEqual(new Set(lines), new Set(['首行', '并行A', '并行B']));
});

test('appendLine 首次创建同样走重试包装（不改变创建语义）', async () => {
    const { ctx, files } = fakeHost();
    const io = createFsio(ctx, {}, '/w');
    await io.appendLine('某书/.novel/audit.jsonl', '唯一行');
    assert.equal(files.get('某书/.novel/audit.jsonl'), '唯一行\n');
});