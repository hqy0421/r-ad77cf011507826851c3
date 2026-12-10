import { canonical } from '../evidence/contract.mjs';
import { DecisionError } from '../review/decisions.mjs';
import { readIssue, archivedFile } from './archive.mjs';
import { parseLegendDictionary, mergeLegendLayers } from '../parity/legend.mjs';

// 发行页的图例不是某一份静态文件，而是由封存的组合描述＋有序图层在浏览器中
// 合并得到。这里从发行库封存字节出发，按描述顺序重新合并同一栈，并与复核
// 获准、写入发行回执的生效键值交叉核对，确保「页面实际打开的图例」与
// 「获准的生效内容」严格一致。
export function sealedLegend(db, number, entryId) {
  const issue = readIssue(db, number);
  if (!issue) {
    throw new DecisionError('unknown-issue', '没有这份发行封存');
  }
  const entry = issue.entries?.find(item => item.id === entryId) ?? issue.entries?.[0] ?? null;

  const anchorRecord = issue.files.find(file => file.slot === 'legend')
    ?? issue.files.find(file => file.path === 'data/legend.json')
    ?? null;
  if (!anchorRecord) {
    throw new DecisionError('archive-incomplete', '发行封存中缺少图例锚点');
  }
  const anchor = archivedFile(db, number, anchorRecord.path);
  if (!anchor) {
    throw new DecisionError('archive-incomplete', '图例锚点未封存');
  }

  let descriptor = null;
  try {
    descriptor = JSON.parse(anchor.bytes.toString('utf8'));
  } catch {
    descriptor = null;
  }

  const layers = [];
  let layered = false;

  if (descriptor && typeof descriptor === 'object' && !Array.isArray(descriptor) &&
      Array.isArray(descriptor.layers)) {
    layered = true;
    for (const ref of descriptor.layers) {
      const layerPath = typeof ref === 'string' ? ref : ref?.path;
      const layerSlot = typeof ref === 'object' && ref?.id ? ref.id : layerPath;
      if (typeof layerPath !== 'string') {
        throw new DecisionError('legend-broken', '图例组合描述缺少图层路径');
      }
      const layerFile = archivedFile(db, number, layerPath);
      if (!layerFile) {
        throw new DecisionError('archive-incomplete', '图例层未随发行封存：' + layerPath);
      }
      const values = parseLegendDictionary(layerFile.bytes);
      if (values === null) {
        throw new DecisionError('legend-broken', '封存图例层无法解析为键值字典：' + layerPath);
      }
      layers.push({
        slot: layerSlot,
        path: layerPath,
        digest: layerFile.digest,
        size: layerFile.size,
        values
      });
    }
  } else {
    const values = parseLegendDictionary(anchor.bytes);
    if (values === null) {
      throw new DecisionError('legend-broken', '封存图例无法解析为键值字典');
    }
    layers.push({
      slot: anchorRecord.slot,
      path: anchorRecord.path,
      digest: anchor.digest,
      size: anchor.size,
      values
    });
  }

  const { effective } = mergeLegendLayers(layers.map(layer => ({
    slot: layer.slot,
    dictionary: layer.values
  })));
  const order = layers.map(layer => layer.slot);

  const approved = issue.legend?.candidate ?? null;
  let consistent = true;
  if (approved?.effective && canonical(approved.effective) !== canonical(effective)) {
    consistent = false;
    throw new DecisionError('legend-mismatch', '发行页图例与获准的生效内容不一致', {
      expected: approved.effective,
      observed: effective
    });
  }

  return {
    number,
    entry: entry ? { id: entry.id, title: entry.title, page: entry.page } : null,
    layered,
    orderSource: layered ? 'sealed-descriptor' : 'sealed-flat',
    order,
    layers: layers.map(layer => ({
      slot: layer.slot,
      path: layer.path,
      digest: layer.digest,
      size: layer.size,
      values: layer.values
    })),
    effective,
    approved: approved ? {
      status: issue.legend.status,
      order: approved.order ?? null,
      effective: approved.effective ?? null
    } : null,
    consistent
  };
}
