import { badge, bytes, copy, el, empty, facts, panel, stamp, table } from './dom.mjs';

const STATUS_META = {
  equivalent: { tone: 'ready', text: '图例生效一致：层齐全，重切层次或无效果换序后最终键值相同，可放行' },
  changed: { tone: 'review', text: '图例生效内容改变：同键覆盖顺序导致合并结果不同，须经既有复核批准' },
  incomplete: { tone: 'broken', text: '图例层不完整：清单所列层未全部收到或核对不符，批次必须阻断' }
};

function valueTable(values) {
  const entries = Object.entries(values ?? {});
  if (!entries.length) {
    return empty('（无键值）');
  }
  return table(['键', '文字'], entries.map(([key, value]) => [
    el('code', {}, key),
    String(value)
  ]));
}

function layerView(layer) {
  const declared = layer.declared ?? {};
  const observed = layer.observed ?? {};
  return el('div', { className: 'legend-layer' },
    el('div', { className: 'legend-layer-head' },
      el('span', { className: 'legend-index' }, '第 ' + (layer.index + 1) + ' 层'),
      el('code', {}, layer.slot),
      layer.readable ? badge('ready') : el('span', { className: 'badge badge-broken' }, '不可读'),
      stamp(observed.sha256 ?? declared.sha256),
      el('small', {}, bytes(observed.size ?? declared.size)),
      layer.issues.length
        ? el('span', { className: 'badge badge-broken' },
          layer.issues.map(code => copy[code] ?? code).join('、'))
        : null
    ),
    el('div', { className: 'legend-layer-path' }, el('code', {}, layer.path ?? '—')),
    valueTable(layer.values)
  );
}

function stackView(title, view) {
  if (!view) {
    return el('section', { className: 'inventory legend-stack' },
      el('h3', {}, title), empty('该侧没有可还原的图例栈。'));
  }
  return el('section', { className: 'inventory legend-stack' },
    el('h3', {}, title),
    el('p', { className: 'legend-order-line' },
      el('span', { className: 'muted' }, '顺序来源：' + (view.orderSource ?? '—') + '　覆盖顺序：'),
      view.order.length ? view.order.map((slot, index) => [
        index > 0 ? el('span', { className: 'legend-arrow' }, ' → ') : null,
        el('code', {}, slot)
      ]).flat() : el('span', {}, '—')
    ),
    el('div', { className: 'legend-layers' }, view.layers.map(layerView)),
    el('details', {},
      el('summary', {}, '合并后的生效键值（' + Object.keys(view.effective ?? {}).length + ' 键，后层覆盖前层）'),
      valueTable(view.effective)
    )
  );
}

// 案卷对照页的图例覆盖核对面板（数据来自 pair 级 legend 结论）。
export function legendPanel(audit) {
  const legend = audit?.legend;
  if (!legend || legend.status === 'none') {
    return null;
  }
  const meta = STATUS_META[legend.status] ?? { tone: 'review', text: legend.status };
  const changeTable = legend.keyChanges.length
    ? table(['键', '参照生效值', '候选生效值'], legend.keyChanges.map(change => [
        el('code', {}, change.key),
        change.before === null ? el('span', { className: 'muted' }, '（无此键）')
          : el('span', { className: 'legend-value-before' }, change.before),
        change.after === null ? el('span', { className: 'muted' }, '（无此键）')
          : el('span', { className: 'legend-value-after' }, change.after)
      ]))
    : empty('两侧合并后的最终键值完全相同；物理层的重切或换序不构成内容变更。');

  return panel('图例覆盖核对（底稿＋展区覆盖层）',
    el('div', { className: 'legend-summary' },
      el('span', { className: 'badge badge-' + meta.tone },
        legend.status === 'equivalent' ? '生效一致'
          : legend.status === 'changed' ? '内容变更' : '层不全'),
      el('strong', {}, meta.text)
    ),
    facts([
      ['生效键值变化', legend.keyChanges.length + ' 键'],
      ['引用顺序变化', legend.orderChanged ? '是' : '否'],
      ['层次结构变化', legend.structureChanged ? '是' : '否'],
      ['同键覆盖敏感键', legend.orderDependentKeys.join('、') || '—'],
      ['两侧图层齐全', legend.complete ? '是' : '否']
    ]),
    el('details', { open: legend.keyChanges.length > 0 },
      el('summary', {}, '生效键值差异（' + legend.keyChanges.length + '）'),
      changeTable
    ),
    el('div', { className: 'split' },
      stackView('参照侧图例栈', legend.reference),
      stackView('候选侧图例栈', legend.candidate)
    )
  );
}

function sealedLayerTable(data) {
  return table(['顺序', '层槽位', '封存路径', '摘要', '体积', '键值'],
    data.layers.map((layer, index) => [
      String(index + 1),
      el('code', {}, layer.slot),
      el('code', {}, layer.path),
      stamp(layer.digest),
      bytes(layer.size),
      el('details', {},
        el('summary', {}, Object.keys(layer.values).length + ' 键'),
        valueTable(layer.values))
    ])
  );
}

function sealedEffectiveTable(data) {
  return valueTable(data.effective);
}

function renderSealedLegend(data) {
  return el('div', { className: 'flow' },
    facts([
      ['形态', data.layered ? '有序图层组合（按封存描述顺序合并）' : '单份图例字典'],
      ['覆盖顺序', data.order.join(' → ') || '—'],
      ['核对入口', data.entry ? data.entry.title + '（' + data.entry.id + '）' : '—'],
      ['与获准生效内容', data.consistent ? '一致' : '不一致']
    ]),
    data.approved ? el('p', { className: 'muted' },
      '发行回执记录的获准结论：' + data.approved.status +
      (data.approved.order ? '；获准顺序 ' + data.approved.order.join(' → ') : '')) : null,
    el('details', { open: true },
      el('summary', {}, '封存图层（' + data.layers.length + ' 层，字节均通过摘要复验）'),
      sealedLayerTable(data)
    ),
    el('details', { open: true },
      el('summary', {}, '从封存字节重新合并的发行页图例（' + Object.keys(data.effective).length + ' 键）'),
      sealedEffectiveTable(data)
    )
  );
}

// 发行档案页：直接从封存字节重并图例，证明实际发布页所用内容与获准一致。
export function sealedLegendPanel(context, issue) {
  const box = el('div', { className: 'flow' });
  const entrySelect = el('select', { 'aria-label': '选择入口' },
    issue.entries.map(entry => el('option', { value: entry.id }, entry.title))
  );
  async function load() {
    const suffix = entrySelect.value ? '?entry=' + encodeURIComponent(entrySelect.value) : '';
    const data = await context.read('issues/' + issue.number + '/legend' + suffix);
    box.replaceChildren(renderSealedLegend(data));
  }
  entrySelect.addEventListener('change', () => context.perform(load));
  context.perform(load);
  return panel('发行页图例复验',
    el('div', { className: 'toolbar' },
      el('label', { className: 'choice' }, el('span', {}, '入口'), entrySelect),
      el('span', { className: 'muted' }, '按发布页同款合并规则，从封存字节重算')
    ),
    box
  );
}
