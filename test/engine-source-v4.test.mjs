// test/engine-source-v4.test.mjs — 引擎消息的 source 形状必须过宿主「会话格式 v4」准入。
//
// 这不是我们自己发明的规则：v4 起 `source.kind` 必须是产出方自有 kind，已退役的
// `{ kind: 'plugin', plugin }` 会被宿主持久化层直接拒绝（format v4 message requires
// a producer-owned source kind）。拿宿主真实迁移包的 assertV4RowAdmission 当尺子，
// 避免「测试自说自话、真机落盘才炸」。
//
// 宿主包是 dev 依赖（setup-dev-links 软链进来）：CI 的钉版宿主若没带这个包，
// 用例自动 skip——宁可少一条守卫，也不许让测试替身冒充真机。

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildUserMessage } from '../lib/engine-core.js';

const ADMISSION_PKG = '@deepseek-ai/dsh-session-format-v3-to-v4';

async function loadAdmission() {
    try {
        const mod = await import(ADMISSION_PKG);
        return typeof mod.assertV4RowAdmission === 'function' ? mod.assertV4RowAdmission : null;
    } catch {
        return null;
    }
}

const row = (message) => ({ seq: 1, type: 'user/message', data: message });

test('engine: buildUserMessage 产出过宿主 v4 准入（不再用退役 plugin wrapper）', async (t) => {
    const assertV4RowAdmission = await loadAdmission();
    if (assertV4RowAdmission === null) {
        t.skip(`宿主未提供 ${ADMISSION_PKG} 的 assertV4RowAdmission`);
        return;
    }

    const message = buildUserMessage('正文');
    assert.doesNotThrow(() => assertV4RowAdmission(row(message)), 'v4 应接受本插件的消息 source');

    // 反向对照：旧 wrapper 必须被拒——否则尺子本身失效，这条守卫就成了摆设。
    const retired = { ...message, source: { kind: 'plugin', plugin: 'dsh-novel-forge' } };
    assert.throws(
        () => assertV4RowAdmission(row(retired)),
        /producer-owned source kind/,
        '退役形状必须被 v4 拒绝，证明尺子有效',
    );
});