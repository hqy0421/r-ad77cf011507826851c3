import { ordered, fingerprint } from '../evidence/contract.mjs';
import { inventorySummary } from '../evidence/collect.mjs';
import { indexEntries, graphInventory, describeRoute } from '../evidence/graph.mjs';
import { finding, compareTraces, snapshotStamp, buildFaults } from './difference.mjs';
import { compareLegendStacks } from './legend.mjs';

function legendSlotSet(legend) {
  const slots = new Set();
  for (const side of ['reference', 'candidate']) {
    const view = legend?.[side];
    if (!view) {
      continue;
    }
    if (view.anchorSlot) {
      slots.add(view.anchorSlot);
    }
    for (const layer of view.layers ?? []) {
      slots.add(layer.slot);
    }
  }
  return slots;
}

function makeLegendDelta(entry, legend) {
  const identity = {
    kind: 'legend-effective',
    entry,
    keyChanges: legend.keyChanges,
    order: { before: legend.reference.order, after: legend.candidate.order }
  };
  const anchor = legend.candidate.anchorSlot ?? legend.reference.anchorSlot ?? 'legend';
  return {
    id: fingerprint(identity),
    slot: anchor,
    subject: 'legend',
    reasons: ['content'],
    titles: ['图例生效内容改变 · 图层覆盖顺序'],
    legend: {
      keyChanges: legend.keyChanges,
      orderBefore: legend.reference.order,
      orderAfter: legend.candidate.order,
      orderChanged: legend.orderChanged,
      structureChanged: legend.structureChanged,
      orderDependentKeys: legend.orderDependentKeys
    },
    from: {
      path: legend.reference.anchorPath ?? 'data/legend.json',
      effective: legend.reference.effective,
      order: legend.reference.order
    },
    to: {
      path: legend.candidate.anchorPath ?? 'data/legend.json',
      effective: legend.candidate.effective,
      order: legend.candidate.order
    }
  };
}

// 把逐槽位的物理差异归入图例语义结论：
// - 最终键值相同（重切层次/无效果换序）：图例相关物理差异标记为等价，不再阻断准入；
// - 合并结果不同（换序改变覆盖）：物理差异并入一个图例内容变更复核项；
// - 层实物不全：不做归并，保留 file-missing 等 fault 阻断。
function reconcileLegendDeltas(id, deltas, legend, traces) {
  if (!legend || legend.status === 'none') {
    return { deltas, legend: null };
  }
  const slots = legendSlotSet(legend);
  const reachable = [...slots].some(slot =>
    traces.left?.routes.has(slot) || traces.right?.routes.has(slot));
  if (!reachable) {
    return { deltas, legend: null };
  }
  const cardLegend = {
    status: legend.status,
    keyChanges: legend.keyChanges,
    orderChanged: legend.orderChanged,
    structureChanged: legend.structureChanged,
    orderDependentKeys: legend.orderDependentKeys,
    reference: {
      anchorSlot: legend.reference.anchorSlot,
      order: legend.reference.order,
      effective: legend.reference.effective
    },
    candidate: {
      anchorSlot: legend.candidate.anchorSlot,
      order: legend.candidate.order,
      effective: legend.candidate.effective
    },
    reconciledSlots: []
  };
  const legendDeltas = deltas.filter(delta => delta.subject === 'asset' && slots.has(delta.slot));
  const otherDeltas = deltas.filter(delta => !(delta.subject === 'asset' && slots.has(delta.slot)));
  cardLegend.reconciledSlots = legendDeltas.map(delta => delta.slot);

  if (legend.status === 'equivalent') {
    for (const delta of legendDeltas) {
      delta.legendReconciled = true;
    }
    return { deltas: [...otherDeltas, ...legendDeltas], legend: cardLegend };
  }
  if (legend.status === 'changed') {
    const aggregate = makeLegendDelta(id, legend);
    for (const delta of legendDeltas) {
      delta.legendSubsumed = aggregate.id;
    }
    cardLegend.deltaId = aggregate.id;
    return { deltas: [...otherDeltas, aggregate, ...legendDeltas], legend: cardLegend };
  }
  return { deltas, legend: cardLegend };
}

function buildCard(id, left, right, leftIndex, rightIndex, legend) {
  const a = leftIndex.entries.get(id);
  const b = rightIndex.entries.get(id);
  const before = snapshotStamp(left, a);
  const after = snapshotStamp(right, b);
  const faults = [
    ...buildFaults(left, a, 'reference', id),
    ...buildFaults(right, b, 'candidate', id)
  ];
  if (left.manifest.collection !== right.manifest.collection) {
    faults.unshift(finding('collection-mismatch', 'pair', id));
  }
  const rawDeltas = compareTraces(id, left, right, a, b);
  const { deltas, legend: cardLegend } = reconcileLegendDeltas(id, rawDeltas, legend, { left: a, right: b });
  const slots = ordered(new Set([
    ...(a?.routes.keys() ?? []),
    ...(b?.routes.keys() ?? [])
  ]));
  return {
    id,
    title: b?.entry.title ?? a.entry.title,
    root: b?.entry.root ?? null,
    before,
    after,
    stamp: fingerprint({ before, after, faults }),
    faults,
    deltas,
    slots,
    legend: cardLegend
  };
}

function buildSide(build, index) {
  return {
    inventory: inventorySummary(build),
    graph: graphInventory(build, index)
  };
}

export function comparePair(reference, candidate) {
  const leftIndex = indexEntries(reference);
  const rightIndex = indexEntries(candidate);
  const legend = compareLegendStacks(reference, candidate);
  const names = ordered(new Set([
    ...reference.manifest.entries.keys(),
    ...candidate.manifest.entries.keys()
  ]));
  const cards = new Map();
  for (const name of names) {
    cards.set(name, buildCard(name, reference, candidate, leftIndex, rightIndex, legend));
  }
  const pairId = fingerprint([...cards.values()].map(card => [card.id, card.stamp]));
  return {
    reference,
    candidate,
    leftIndex,
    rightIndex,
    legend,
    cards,
    pairId
  };
}

export function pairSummary(pair) {
  return {
    pairId: pair.pairId,
    collection: pair.candidate.manifest.collection,
    legend: pair.legend,
    reference: buildSide(pair.reference, pair.leftIndex),
    candidate: buildSide(pair.candidate, pair.rightIndex),
    cards: [...pair.cards.values()]
  };
}

function slotSide(build, index, entry, slot) {
  const fact = build.facts.get(slot);
  const route = describeRoute(index.entries.get(entry), slot);
  if (!fact && !route) {
    return null;
  }
  const parents = [];
  for (const asset of build.facts.values()) {
    if (asset.refs.includes(slot)) {
      parents.push(asset.id);
    }
  }
  return {
    fact: fact ?? null,
    route,
    owners: index.owners.get(slot) ?? [],
    parents: ordered(parents)
  };
}

export function slotDossier(pair, entry, slot) {
  const card = pair.cards.get(entry);
  if (!card?.slots.includes(slot)) {
    return null;
  }
  return {
    entry,
    slot,
    reference: slotSide(pair.reference, pair.leftIndex, entry, slot),
    candidate: slotSide(pair.candidate, pair.rightIndex, entry, slot),
    faults: card.faults.filter(fault => fault.slot === slot),
    deltas: card.deltas.filter(delta => delta.subject === 'asset' && delta.slot === slot)
  };
}

export function readExcerpt(pair, side, slot, offset, length) {
  const build = side === 'reference' ? pair.reference : pair.candidate;
  const fact = build.facts.get(slot);
  const file = fact && build.files.get(fact.path);
  if (!file) {
    return null;
  }
  const start = Math.min(offset, file.size);
  const stop = Math.min(file.size, start + length);
  const bytes = file.bytes.subarray(start, stop);
  const lines = [];
  for (let pos = 0; pos < bytes.length; pos += 16) {
    const block = [...bytes.subarray(pos, pos + 16)];
    lines.push({
      offset: start + pos,
      hex: block.map(value => value.toString(16).padStart(2, '0')).join(' '),
      text: block.map(value => value >= 32 && value < 127 ? String.fromCharCode(value) : '.').join('')
    });
  }
  return {
    side,
    slot,
    path: file.path,
    digest: file.sha256,
    size: file.size,
    start,
    stop,
    more: stop < file.size,
    lines
  };
}
