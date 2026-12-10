import { canonical, ordered } from '../evidence/contract.mjs';

// 图例由底稿与各展区覆盖层共同决定：每个层是一份「键 → 文字」的扁平 JSON
// 字典，栈中靠后的层对同一键覆盖靠前的层。本模块把清单引用顺序还原为
// 覆盖顺序，并比较两侧合并后的最终键值，而不是逐文件字节判等。

const DICTIONARY_LIMIT = 64 * 1024;

export function parseLegendDictionary(bytes) {
  if (!bytes || bytes.length === 0 || bytes.length > DICTIONARY_LIMIT || bytes.includes(0)) {
    return null;
  }
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  for (const item of Object.values(value)) {
    if (typeof item !== 'string') {
      return null;
    }
  }
  return value;
}

export function isLegendNamed(id, path) {
  if (id === 'legend') {
    return true;
  }
  if (typeof id === 'string' && /(^|-)legend(-|$)/.test(id)) {
    return true;
  }
  return typeof path === 'string' && /(^|\/)legend[^/]*\.json$/.test(path);
}

function stackLayer(build, slot, index) {
  const fact = build.facts.get(slot) ?? null;
  const file = fact ? build.files.get(fact.path) ?? null : null;
  const dictionary = file ? parseLegendDictionary(file.bytes) : null;
  const issues = fact ? [...fact.issues] : ['undeclared-reference'];
  return {
    index,
    slot,
    id: fact?.id ?? slot,
    path: fact?.path ?? null,
    kind: fact?.kind ?? 'data',
    issues,
    declared: fact ? { size: fact.declared.size, sha256: fact.declared.sha256 } : null,
    observed: fact?.observed ? { size: fact.observed.size, sha256: fact.observed.sha256 } : null,
    dictionary,
    readable: dictionary !== null
  };
}

// 按覆盖顺序合并图层：后层覆盖同键的前层。
export function mergeLegendLayers(layers) {
  const effective = {};
  const provenance = {};
  for (const layer of layers) {
    if (!layer?.dictionary) {
      continue;
    }
    for (const [key, value] of Object.entries(layer.dictionary)) {
      effective[key] = value;
      const chain = provenance[key] ?? (provenance[key] = []);
      if (!chain.includes(layer.slot)) {
        chain.push(layer.slot);
      }
    }
  }
  return { effective, provenance };
}

function finalizeStack(build, { anchorSlot, orderSource, layers }) {
  const { effective, provenance } = mergeLegendLayers(layers);
  const complete = layers.length > 0 && layers.every(layer =>
    layer.readable &&
    layer.issues.length === 0 &&
    layer.declared && layer.observed &&
    layer.observed.size === layer.declared.size &&
    layer.observed.sha256 === layer.declared.sha256
  );
  const anchorFact = anchorSlot ? build.facts.get(anchorSlot) ?? null : null;
  return {
    anchorSlot,
    anchorPath: anchorFact?.path ?? null,
    orderSource,
    layers: layers.map(layer => ({
      slot: layer.slot,
      id: layer.id,
      path: layer.path,
      index: layer.index,
      issues: layer.issues,
      readable: layer.readable,
      declared: layer.declared,
      observed: layer.observed,
      values: layer.dictionary
    })),
    order: layers.map(layer => layer.slot),
    effective,
    provenance,
    complete
  };
}

// 从一次采集的构建中还原图例栈。识别优先级：
// 1. id 为 legend 的组合锚点，其有序 refs 即图层顺序（锚点自身若是字典则作为底稿）；
// 2. legend 锚点自身就是单份字典（基线形态 data/legend.json）；
// 3. reader 模块的有序 refs 指向图例层；
// 4. 清单声明顺序中的全部 legend 命名字典槽位。
export function resolveLegendStack(build) {
  const facts = [...build.facts.values()];
  const dictionarySlots = new Set();
  for (const fact of facts) {
    if (fact.kind !== 'data') {
      continue;
    }
    const file = build.files.get(fact.path);
    if (parseLegendDictionary(file?.bytes)) {
      dictionarySlots.add(fact.id);
    }
  }

  const anchor = build.facts.get('legend') ?? null;
  if (anchor && anchor.refs.length > 0) {
    const layers = [];
    const anchorDictionary = parseLegendDictionary(build.files.get(anchor.path)?.bytes);
    if (anchorDictionary) {
      layers.push(stackLayer(build, anchor.id, layers.length));
    }
    for (const ref of anchor.refs) {
      layers.push(stackLayer(build, ref, layers.length));
    }
    return finalizeStack(build, { anchorSlot: anchor.id, orderSource: 'legend-refs', layers });
  }

  if (anchor && (dictionarySlots.has(anchor.id) || parseLegendDictionary(build.files.get(anchor.path)?.bytes))) {
    return finalizeStack(build, {
      anchorSlot: anchor.id,
      orderSource: 'legend-self',
      layers: [stackLayer(build, anchor.id, 0)]
    });
  }

  const reader = facts.find(fact => fact.kind === 'module' && fact.id === 'reader') ??
    facts.find(fact => fact.kind === 'module' &&
      fact.refs.some(ref => dictionarySlots.has(ref) || isLegendNamed(ref, build.facts.get(ref)?.path)));
  if (reader && reader.refs.length > 0) {
    const refs = reader.refs.filter(ref => {
      const fact = build.facts.get(ref);
      return dictionarySlots.has(ref) || isLegendNamed(ref, fact?.path) || fact?.kind === 'data';
    });
    if (refs.length > 0) {
      return finalizeStack(build, {
        anchorSlot: reader.id,
        orderSource: 'reader-refs',
        layers: refs.map((ref, index) => stackLayer(build, ref, index))
      });
    }
  }

  const standalone = facts
    .filter(fact => fact.kind === 'data' && (dictionarySlots.has(fact.id) || isLegendNamed(fact.id, fact.path)))
    .map(fact => fact.id);
  if (standalone.length > 0) {
    return finalizeStack(build, {
      anchorSlot: null,
      orderSource: 'declaration',
      layers: standalone.map((id, index) => stackLayer(build, id, index))
    });
  }

  return null;
}

function legendView(stack) {
  if (!stack) {
    return null;
  }
  return {
    anchorSlot: stack.anchorSlot,
    anchorPath: stack.anchorPath,
    orderSource: stack.orderSource,
    order: stack.order,
    effective: stack.effective,
    complete: stack.complete,
    layers: stack.layers
  };
}

// 比较两侧图例：
// - incomplete：清单列了层但实物缺失/不符，交由既有 fault 通道阻断；
// - equivalent：层齐全且合并后最终键值相同（允许重切层次、无效果换序）；
// - changed：合并结果不同（换序覆盖导致键值变化等），须认作内容变更。
export function compareLegendStacks(referenceBuild, candidateBuild) {
  const left = resolveLegendStack(referenceBuild);
  const right = resolveLegendStack(candidateBuild);
  if (!left || !right) {
    return {
      status: 'none',
      complete: false,
      sameEffective: false,
      keyChanges: [],
      orderChanged: false,
      structureChanged: false,
      orderDependentKeys: [],
      reference: legendView(left),
      candidate: legendView(right)
    };
  }
  const keys = ordered(new Set([...Object.keys(left.effective), ...Object.keys(right.effective)]));
  const keyChanges = keys
    .filter(key => canonical(left.effective[key]) !== canonical(right.effective[key]))
    .map(key => ({ key, before: left.effective[key] ?? null, after: right.effective[key] ?? null }));
  const sameEffective = keyChanges.length === 0;
  const orderChanged = canonical(left.order) !== canonical(right.order);
  const structureChanged = left.layers.length !== right.layers.length ||
    left.order.some((slot, index) => slot !== right.order[index]);

  const conflictingKeys = new Set();
  for (const stack of [left, right]) {
    for (const [key, chain] of Object.entries(stack.provenance)) {
      const values = chain.map(slot =>
        stack.layers.find(layer => layer.slot === slot)?.values?.[key]);
      if (new Set(values.map(value => JSON.stringify(value))).size > 1) {
        conflictingKeys.add(key);
      }
    }
  }

  const complete = left.complete && right.complete;
  const status = !complete ? 'incomplete' : sameEffective ? 'equivalent' : 'changed';
  return {
    status,
    complete,
    sameEffective,
    keyChanges,
    orderChanged,
    structureChanged,
    orderDependentKeys: ordered(conflictingKeys),
    reference: legendView(left),
    candidate: legendView(right)
  };
}

// 写入发行回执的精简生效结论，供封存复验与发行页核对。
export function legendVerdict(legend) {
  if (!legend || legend.status === 'none') {
    return null;
  }
  return {
    status: legend.status,
    complete: legend.complete,
    keyChanges: legend.keyChanges,
    orderDependentKeys: legend.orderDependentKeys,
    reference: {
      anchorSlot: legend.reference?.anchorSlot ?? null,
      order: legend.reference?.order ?? null,
      effective: legend.reference?.effective ?? null
    },
    candidate: {
      anchorSlot: legend.candidate?.anchorSlot ?? null,
      order: legend.candidate?.order ?? null,
      effective: legend.candidate?.effective ?? null
    }
  };
}
