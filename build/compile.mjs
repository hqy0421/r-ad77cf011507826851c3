import { mkdir, mkdtemp, writeFile, readFile, rename, rm } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { canonical, digest, token, ordered, relativeFile } from '../production/evidence/contract.mjs';

export const scenarios = Object.freeze([
  'identical', 'revision', 'missing', 'mispacked', 'extra',
  'legend-order', 'legend-recut', 'legend-missing'
]);

const legendScenarios = new Set(['legend-order', 'legend-recut', 'legend-missing']);

// 单份图例的原始加载器，保持基线产物字节不变。
const readerSourceFlat = "const root=document.querySelector('main');const get=async p=>(await fetch(p)).json();const [cards,legend]=await Promise.all([get('data/'+root.dataset.catalog+'.json'),get('data/legend.json')]);for(const card of cards){const li=document.createElement('li');li.textContent=card.title+' · '+legend[card.tag];root.querySelector('ol').append(li)}root.dataset.ready='yes';";

// 分层图例加载器：data/legend.json 是有序组合描述，按声明顺序拉取各层并
// 以后层覆盖前层的方式合并，使发行页实际渲染与获准的生效键值一致。
const readerSourceLayers = "const root=document.querySelector('main');const get=async p=>(await fetch(p)).json();const [cards,legendDoc]=await Promise.all([get('data/'+root.dataset.catalog+'.json'),get('data/legend.json')]);const layerRefs=Array.isArray(legendDoc?.layers)?legendDoc.layers:null;const layerDocs=layerRefs?await Promise.all(layerRefs.map(layer=>get(typeof layer==='string'?layer:layer.path))):null;const legend=layerDocs?Object.assign({},...layerDocs.map(doc=>doc&&typeof doc==='object'&&!Array.isArray(doc)?doc:{})):legendDoc;for(const card of cards){const li=document.createElement('li');li.textContent=card.title+' · '+legend[card.tag];root.querySelector('ol').append(li)}root.dataset.ready='yes';";

function legendLayerFromRecipe(layer, index) {
  if (!layer || typeof layer !== 'object') {
    throw new Error('图例层配方无效');
  }
  const id = token(layer.id ?? 'legend-layer-' + (index + 1), 'legendLayers.id');
  const path = relativeFile(layer.path ?? 'data/legend-layer-' + (index + 1) + '.json', id);
  const values = layer.values;
  if (!values || typeof values !== 'object' || Array.isArray(values)) {
    throw new Error('图例层须为键值对象');
  }
  for (const [key, value] of Object.entries(values)) {
    if (typeof key !== 'string' || !key) {
      throw new Error('图例键无效');
    }
    if (typeof value !== 'string') {
      throw new Error('图例值须为文字');
    }
  }
  return { id, path, values: { ...values } };
}

// 依据配方与场景生成有序图层计划。配方显式给出 legendLayers 时以其为准；
// 仅在图例类场景下为内置单图图例合成「底稿＋展区覆盖层」两份附件。
function canonicalLegendPlan(recipe, scenario) {
  let plan;
  if (Array.isArray(recipe.legendLayers) && recipe.legendLayers.length > 0) {
    plan = recipe.legendLayers.map(legendLayerFromRecipe);
  } else if (legendScenarios.has(scenario)) {
    plan = [
      { id: 'legend-base', path: 'data/legend-base.json', values: { ...recipe.legend } },
      { id: 'legend-zones', path: 'data/legend-zones.json', values: { map: '港区图志' } }
    ];
  } else {
    return null;
  }
  if (scenario === 'legend-order') {
    // 只调换图层引用顺序：层文件内容不变；存在同键覆盖时合并结果随之改变。
    plan = [...plan].reverse();
  } else if (scenario === 'legend-recut') {
    // 重切层次：把底稿层的键拆到两个互不重叠的切片，覆盖层位置与内容不变，
    // 因此最终合并键值与原栈完全相同。
    const recut = [];
    plan.forEach((layer, index) => {
      const entries = Object.entries(layer.values);
      if (index !== 0 || entries.length < 2) {
        recut.push(layer);
        return;
      }
      const mid = Math.ceil(entries.length / 2);
      const first = Object.fromEntries(entries.slice(0, mid));
      const second = Object.fromEntries(entries.slice(mid));
      recut.push({ id: layer.id + '-a', path: layer.path.replace(/\.json$/, '-a.json'), values: first });
      if (Object.keys(second).length > 0) {
        recut.push({ id: layer.id + '-b', path: layer.path.replace(/\.json$/, '-b.json'), values: second });
      }
    });
    plan = recut;
  }
  return plan;
}

function escape(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

function page(entry) {
  return [
    '<!doctype html><html lang="zh-CN"><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    '<title>' + escape(entry.title) + '</title>',
    '<link rel="stylesheet" href="assets/folio.css">',
    '<main data-catalog="' + entry.id + '"><small>馆藏目录 · 本地发行</small>',
    '<h1>' + escape(entry.title) + '</h1><ol></ol></main>',
    '<script type="module" src="assets/reader.js"></script></html>'
  ].join('\n');
}

export async function compileBuild(directory, recipeFile, scenario) {
  if (!scenarios.includes(scenario)) {
    throw new Error('未知的构建配方');
  }
  const recipe = JSON.parse(await readFile(recipeFile, 'utf8'));
  const assets = [];
  const entries = [];
  const output = new Map();
  function add(id, path, kind, refs, content) {
    const bytes = Buffer.from(content);
    output.set(path, bytes);
    assets.push({ id, path, kind, refs, size: bytes.length, sha256: digest(bytes) });
  }
  add('folio', 'assets/folio.css', 'style', [],
    'body{background:#f3eee3;color:#292b24;font:18px Georgia,serif;margin:8vw}main{max-width:48rem}li{padding:.8rem;border-bottom:1px solid #aaa}');
  const legendPlan = canonicalLegendPlan(recipe, scenario);
  add('reader', 'assets/reader.js', 'module', ['legend'],
    legendPlan ? readerSourceLayers : readerSourceFlat);
  if (legendPlan) {
    // 组合锚点本身是一份有序描述（不是字典）；它的 refs 顺序就是覆盖顺序。
    const descriptor = {
      format: 1,
      order: legendPlan.map(layer => layer.id),
      layers: legendPlan.map(layer => ({ id: layer.id, path: layer.path }))
    };
    add('legend', 'data/legend.json', 'data',
      legendPlan.map(layer => layer.id), canonical(descriptor));
    for (const layer of legendPlan) {
      add(layer.id, layer.path, 'data', [], canonical(layer.values));
    }
    if (scenario === 'legend-missing') {
      // 清单已声明最后一层，但实际层文件未送达：保留声明与摘要，只撤掉字节，
      // 由采集阶段的 file-missing fault 阻断准入。
      output.delete(legendPlan[legendPlan.length - 1].path);
    }
  } else {
    add('legend', 'data/legend.json', 'data', [], canonical(recipe.legend));
  }
  for (const entry of recipe.entries) {
    const id = token(entry.id, 'recipe');
    const cards = structuredClone(entry.cards);
    if (id === 'atlas' && scenario === 'revision') {
      cards[0].title = recipe.revision;
    }
    const dataId = id + '-cards';
    add(dataId, 'data/' + id + '.json', 'data', [], canonical(cards));
    const root = id + '-page';
    add(root, id + '.html', 'page', [dataId, 'reader', 'folio'], page(entry));
    entries.push({ id, title: entry.title, root });
  }
  if (scenario === 'missing') {
    output.delete('data/atlas.json');
  }
  if (scenario === 'mispacked') {
    output.set('data/desk.json', output.get('data/print.json'));
  }
  if (scenario === 'extra') {
    output.set('data/old.txt', Buffer.from('retired exhibition'));
  }
  await mkdir(dirname(directory), { recursive: true });
  const stage = await mkdtemp(join(dirname(directory), '.compile-'));
  try {
    for (const path of ordered(output.keys())) {
      const destination = join(stage, 'public', path);
      await mkdir(dirname(destination), { recursive: true });
      await writeFile(destination, output.get(path));
    }
    const manifest = { format: 1, collection: recipe.collection, entries, assets };
    await writeFile(join(stage, 'manifest.json'), canonical(manifest) + '\n');
    await rename(stage, directory);
  } finally {
    await rm(stage, { force: true, recursive: true });
  }
}
