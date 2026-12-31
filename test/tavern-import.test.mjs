// test/tavern-import.test.mjs — 酒馆（SillyTavern）世界书 / 预设 / 角色卡只读导入。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    parseTavernCharacterCard, parseTavernImport, parseTavernPreset, parseTavernWorldInfo,
    renderCharacterCardMarkdown, renderTavernPresetMarkdown,
} from '../lib/tavern-import.js';

const { bootPlugin } = await import('./helpers/plugin.mjs');

test('酒馆世界书解析：entries 映射、双键/常驻/优先级、跳过停用与空条目', () => {
    const raw = JSON.stringify({
        name: '测试世界书',
        entries: {
            0: { uid: 0, key: ['钟楼', '刻漏'], content: '钟楼每夜多走一刻。', constant: false, selective: false, order: 30 },
            1: { uid: 1, key: ['周砚'], keysecondary: ['老秦'], content: '周砚与老秦是同门。', selective: true, constant: false, order: 80 },
            2: { uid: 2, key: [], content: '底层规则：夜漏一响，全城禁灯。', constant: true },
            3: { uid: 3, key: ['停用'], content: '不该进来', disable: true },
            4: { uid: 4, key: ['空'], content: '   ' },
        },
    });
    const parsed = parseTavernWorldInfo(raw);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.name, '测试世界书');
    assert.equal(parsed.entries.length, 3, '停用/空内容被跳过');
    const w0 = parsed.entries.find((e) => e.id === 'W0');
    assert.deepEqual(w0.keywords, ['钟楼', '刻漏']);
    assert.equal(w0.always, false);
    assert.equal(w0.priority, 30);
    const w1 = parsed.entries.find((e) => e.id === 'W1');
    assert.equal(w1.selective, true);
    assert.deepEqual(w1.secondaryKeywords, ['老秦']);
    const w2 = parsed.entries.find((e) => e.id === 'W2');
    assert.equal(w2.always, true);
    assert.ok(parsed.warnings.some((w) => w.includes('停用')), '跳过停用条目要告警');
    assert.ok(parsed.warnings.some((w) => w.includes('空内容')));
    assert.equal(parseTavernWorldInfo('{bad json').ok, false);
});

test('酒馆预设解析：prompt_order 排序与启停、宏告警、只读渲染（不执行脚本）', () => {
    const raw = JSON.stringify({
        name: '夜漏预设',
        system_prompt: '你是《{{char}}》的续写助手 <% dangerouslySetInnerHTML %>',
        prompts: [
            { identifier: 'main', name: '主提示', role: 'system', content: '按 {{getvar::place}} 续写。', enabled: true },
            { identifier: 'style', name: '文风', role: 'system', content: '短句，冷色调。', enabled: true },
            { identifier: 'extra', name: '未排序节点', role: 'system', content: '不在排序里', enabled: true },
            { identifier: 'off', name: '停用节', role: 'system', content: '关闭的节', enabled: false },
        ],
        prompt_order: [{ character_id: 100000, order: [
            { identifier: 'style', enabled: true },
            { identifier: 'main', enabled: true },
            { identifier: 'off', enabled: false },
        ] }],
    });
    const parsed = parseTavernPreset(raw);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.name, '夜漏预设');
    assert.deepEqual(parsed.sections.map((s) => s.identifier), ['style', 'main', 'off', 'extra'], '按 prompt_order 排（关掉的 off 仍在排序里）；未排序的收在后面');
    assert.equal(parsed.sections[0].content, '短句，冷色调。');
    assert.equal(parsed.sections.find((s) => s.identifier === 'extra').enabled, false, '未进排序方案的在 PromptManager 语义里视为关闭');
    assert.equal(parsed.sections.find((s) => s.identifier === 'off').enabled, false);
    assert.ok(parsed.warnings.some((w) => w.includes('{{宏}}')), '宏告警');
    assert.ok(parsed.warnings.some((w) => w.includes('脚本')), '脚本告警');
    const md = renderTavernPresetMarkdown(parsed);
    assert.match(md, /^# 酒馆预设：夜漏预设/m);
    assert.match(md, /不执行/);
    assert.ok(md.includes('{{getvar::place}}'), '宏按字面保留，不替换');
    assert.ok(md.includes('<% dangerouslySetInnerHTML %>'), '脚本按字面保留，不执行');
    assert.match(md, /1\. 文风/);
    assert.match(md, /2\. 主提示/);
    assert.match(md, /未排序节点（预设在酒馆里关闭）/);
});

test('酒馆角色卡解析：V2 data 包装、V1 扁平、Markdown 渲染齐全', () => {
    const v2 = JSON.stringify({
        spec: 'chara_card_v2', spec_version: '2.0',
        data: {
            name: '周砚', description: '守夜人，查师父死因。', personality: '寡言、较真',
            scenario: '钟楼夜漏的第 3 夜', first_mes: '梆子响过三更。', mes_example: '<START>{{char}}：“还有一刻。”',
            system_prompt: '保持悬疑。', creator_notes: '测试卡', tags: ['悬疑'],
        },
    });
    const p = parseTavernCharacterCard(v2);
    assert.equal(p.ok, true);
    assert.equal(p.name, '周砚');
    assert.match(p.card, /^# 周砚/);
    assert.match(p.card, /\*\*外在底色\*\*：寡言、较真/);
    assert.match(p.card, /## 背景与设定/);
    assert.match(p.card, /## 示例对话/);
    assert.match(p.card, /\{\{char\}\}/, '宏原样保留');
    assert.match(p.card, /## 作者备注/);
    assert.match(p.card, /测试卡/, 'creator_notes 不得在渲染时丢失');
    assert.ok(p.warnings.some((w) => w.includes('宏') || w.includes('脚本')));

    const v1 = parseTavernCharacterCard(JSON.stringify({ name: '老秦', description: '老狱卒。', first_mes: '进来吧。' }));
    assert.equal(v1.ok, true);
    assert.match(v1.card, /# 老秦/);
    assert.equal(parseTavernCharacterCard('{"description":"只有描述"}').ok, false, '缺 name 失败');
    assert.match(parseTavernImport('not json').errors[0], /不是合法 JSON/);
});

test('★ 自动识别 + 工具面：预览不落盘，apply 落盘（世界书/预设/角色卡）', async () => {
    const p = await bootPlugin({});
    const { tool, exec, read, readJson, exists, cleanup } = p;
    try {
        const B = '酒馆导入书';
        await tool('novel_project').execute({ action: 'init', book: B, title: B, genre: '悬疑' }, exec);
        const wbTool = tool('novel_worldbook');

        // 世界书：预览不写盘
        const wbJson = JSON.stringify({
            name: '夜漏世界书',
            entries: [{ uid: 10, key: ['钟楼'], content: '钟楼漏刻每夜快一刻。', constant: false }],
        });
        const preview = await wbTool.execute({ action: 'import_tavern', book: B, payload: wbJson }, exec);
        assert.equal(preview.action, 'import_tavern');
        assert.equal(preview.tavern.kind, 'worldbook');
        assert.equal(preview.tavern.applied, false);
        assert.equal(preview.tavern.count, 1);
        assert.equal(exists(`${B}/设定/世界书.json`), false, '预览不得落盘');
        const applied = await wbTool.execute({ action: 'import_tavern', book: B, payload: wbJson, apply: true }, exec);
        assert.equal(applied.tavern.applied, true);
        const worldbook = readJson(`${B}/设定/世界书.json`);
        assert.equal(worldbook.length, 1);
        assert.equal(worldbook[0].id, 'W10');
        assert.deepEqual(worldbook[0].keywords, ['钟楼']);

        // 预设：应用写成 设定/酒馆预设-<名>.md；重复应用不静默覆盖
        const presetJson = JSON.stringify({
            name: '夜漏写作预设',
            system_prompt: '你是续写助手 {{char}}',
            prompts: [{ identifier: 'main', name: '主提示', role: 'system', content: '保持冷硬。', enabled: true }],
        });
        const pApplied = await wbTool.execute({ action: 'import_tavern', book: B, payload: presetJson, apply: true }, exec);
        assert.equal(pApplied.tavern.kind, 'preset');
        assert.equal(pApplied.tavern.path, '设定/酒馆预设-夜漏写作预设.md');
        assert.match(read(`${B}/${pApplied.tavern.path}`), /保持冷硬/);
        assert.match(read(`${B}/${pApplied.tavern.path}`), /\{\{char\}\}/, '宏原样保留（不执行）');
        await assert.rejects(
            () => wbTool.execute({ action: 'import_tavern', book: B, payload: presetJson, apply: true }, exec),
            /已存在/,
        );

        // 角色卡：应用写人物卡并登记 cast
        const cardJson = JSON.stringify({
            spec: 'chara_card_v2',
            data: { name: '周砚', description: '守夜人。', personality: '寡言', first_mes: '三更了。' },
        });
        const cApplied = await wbTool.execute({ action: 'import_tavern', book: B, payload: cardJson, apply: true }, exec);
        assert.equal(cApplied.tavern.kind, 'character');
        assert.equal(cApplied.tavern.path, '人物/周砚.md');
        assert.match(read(`${B}/人物/周砚.md`), /守夜人/);
        assert.ok(readJson(`${B}/novel.json`).cast.includes('周砚'), '角色卡导入登记 cast');

        // 预览不写人物卡
        const cardPreview = await wbTool.execute({
            action: 'import_tavern', book: B,
            payload: JSON.stringify({ name: '老秦', description: '老狱卒。' }),
        }, exec);
        assert.equal(cardPreview.tavern.applied, false);
        assert.equal(exists(`${B}/人物/老秦.md`), false);

        // 不认识的内容 fail-loud
        await assert.rejects(
            () => wbTool.execute({ action: 'import_tavern', book: B, payload: '{"hello":1}' }, exec),
            /酒馆导入解析失败/,
        );
    } finally {
        cleanup();
    }
});
