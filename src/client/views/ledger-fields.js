// src/client/views/ledger-fields.js — 「账本变更」输入块的**唯一实现**（写作台 / 提案面板共用）。
//
// 组件只做展示与字段命名，不碰 state 形状：调用方给 data-field 名、当前值与上次回执，
// 事件由 events.js 的全局代理统一消化。两处用法：
//   · 写作台：字段 ledger-*，值取 state.ledgerFacts / ledgerEvidence / ledgerCognition；
//   · 提案面板：字段 proposal-ledger-*，值按提案 id 分桶（给第 3 章提案敲的行不能粘到第 5 章）。
// 三段格式与写章链 / REST 入参完全同形；留空 = 一个字段都不提交（服务端沿用后台抽取）。
import { h } from '../react.js';
import { color, font, hintStyle, inputStyle, space } from '../styles.js';

const HINT = '格式与写章链同形——事实「实体|键|值[|备注][|状态]」；证据「实体|键|正文原句」（必须逐字摘自本章，找不到整章拒收）；认知「谁|知道|信息」。留空 = 沿用后台自动抽取。';

export function LedgerFields({ open, fields, values, result = null, pid, resetKey = 0, ariaPrefix = '账本', hint = HINT }) {
    const pidAttrs = pid === undefined ? {} : { 'data-pid': pid };
    const valueOf = (key) => (values?.[key] ?? '');
    // 「上次」只报本次真的落了几行：provided 覆盖「带了事实段但冲突 0 行」，
    // landed > 0 覆盖「只填了认知」（服务端的 provided 只看 facts_updates）。
    const landed = Number(result?.facts ?? 0) + Number(result?.cognition ?? 0);
    const resultLine = result && (result.provided === true || landed > 0)
        ? h('span', { style: { color: color.text2 } }, `上次：事实 +${result.facts ?? 0} / 认知 +${result.cognition ?? 0}`)
        : null;
    return h('div', { style: { marginTop: space.sm, padding: `${space.xs}px ${space.sm}px`, borderRadius: '8px', background: color.surface2 } },
        h('label', { style: { display: 'flex', alignItems: 'center', gap: space.xs, fontSize: font.caption, color: color.text2, cursor: 'pointer', flexWrap: 'wrap' } },
            h('input', { type: 'checkbox', 'data-field': fields.toggle, checked: open === true, ...pidAttrs }),
            '账本变更（可选，随提交一起走）',
            resultLine,
        ),
        open ? h('div', { style: { marginTop: space.xs } },
            h('div', { style: { ...hintStyle, fontSize: font.caption, lineHeight: 1.6, marginBottom: space.xs } }, hint),
            h('textarea', {
                key: `${pid ?? 'desk'}-${resetKey}-facts`,
                'data-field': fields.facts, ...pidAttrs, defaultValue: valueOf('facts'), rows: 3,
                placeholder: '张三|境界|筑基三层', 'aria-label': `${ariaPrefix}事实变更`,
                style: { ...inputStyle, marginBottom: space.xs },
            }),
            h('textarea', {
                key: `${pid ?? 'desk'}-${resetKey}-evidence`,
                'data-field': fields.evidence, ...pidAttrs, defaultValue: valueOf('evidence'), rows: 2,
                placeholder: '张三|境界|他报出境界：筑基三层', 'aria-label': `${ariaPrefix}证据（逐字正文原句）`,
                style: { ...inputStyle, marginBottom: space.xs },
            }),
            h('textarea', {
                key: `${pid ?? 'desk'}-${resetKey}-cognition`,
                'data-field': fields.cognition, ...pidAttrs, defaultValue: valueOf('cognition'), rows: 2,
                placeholder: '读者|知道|主角已筑基', 'aria-label': `${ariaPrefix}认知变更`,
                style: inputStyle,
            }),
        ) : null,
    );
}
