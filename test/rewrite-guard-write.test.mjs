// test/rewrite-guard-write.test.mjs — P2 无效重写观察接到**写章面**（novel_write_chapter 提交链）。
//
// 提案面（applyProposal）早有这颗牙，写章面没有——同章重存/重提几乎逐字一致时，
// 门禁全过、静默落一个新版本号，作者以为"重写过了"（31 章事故形态：30 章逐字未动）。
// 现接进 commitChapter（全部门禁过、落盘前）：本版 vs 同章当前最新版走**同一份** rewriteGuard
// 判据（句归一化 + 零增零删 + Jaccard ≥0.98），ineffective 时 softWarning + rewrite-ineffective
// minor 债 + 审计行（write_chapter/ineffective_rewrite，actor 留痕）。不拦（重写是主权动作）。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { rewriteGuard } from '../lib/rewrite-guard.js';
import { DEBT_CODES } from '../lib/quality-debt.js';

test('债码登记在 DEBT_CODES（minor 档，同 ⑫/⑬ 窗口纪律可欠着）', () => {
    assert.equal(DEBT_CODES['rewrite-ineffective'], 'minor', '无效重写是局部瑕疵，不阻塞全书');
});

test('判据复用同一份（写章面不得抄第二份阈值）', () => {
    const same = '他把刀收进鞘里，转身走进黑暗。靶墙尽头还留着八声脆响的回音。';
    // 逐字一致 → ineffective
    assert.equal(rewriteGuard({ prev: same, next: same }).ineffective, true);
    // 纯空白/换行差 → 仍 ineffective（归一化剥掉后句集零差）
    assert.equal(rewriteGuard({ prev: same, next: same + '\n  ' }).ineffective, true);
    // ⚠ 句界标点变化（「。」→「，」两句并一句）会改句集 → **不判** ineffective（有实质结构变化）
    assert.equal(rewriteGuard({ prev: same, next: same.replace('。', '，') }).ineffective, false);
    // 换一句实质句 → 不判（不误伤正常改稿）
    assert.equal(rewriteGuard({ prev: same, next: same + '他忽然听见身后有脚步声。' }).ineffective, false);
    // 首写（无旧版）→ 不判
    assert.equal(rewriteGuard({ prev: '', next: same }).ineffective, false);
});

test('commitChapter 接线形状：观察块在 return 前（全部门禁过之后才出信号，被驳的稿不报）', async () => {
    // 直测接线：commitChapter 源码面必须含 ① 读同章最新版（files 降序）② rewriteGuard 调用
    // ③ ineffective 时 warn+audit。行为级由既有 commitChapter 假 io 冒烟覆盖（首写静默）。
    const src = await import('node:fs').then((fs) =>
        fs.readFileSync(new URL('../lib/chapter-commit.js', import.meta.url), 'utf8'));
    assert.ok(src.includes("prevRecord.files.length > 0"), '读旧版以同章 files 非空为条件（首写静默）');
    assert.ok(src.includes('rewriteGuard({ prev: prevText, next: content })'), '走同一份判据，不抄第二份');
    assert.ok(src.includes("warn('rewrite-ineffective'"), '出观察走 warn（softWarning + 债同落点）');
    assert.ok(src.includes("audit(io, p, 'write_chapter/ineffective_rewrite'"), '审计行留痕（actor=committedBy）');
});
