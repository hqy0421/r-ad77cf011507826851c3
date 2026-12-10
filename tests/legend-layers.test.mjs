import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { sandbox, serve, selected, approve } from './fixtures.mjs';
import { compileBuild } from '../build/compile.mjs';
import { collectBuild } from '../production/evidence/collect.mjs';
import { comparePair } from '../production/parity/report.mjs';

async function layeredService(t, candidate) {
  const { root, clean } = await sandbox();
  const service = await serve(root);
  t.after(async () => {
    await service.stop();
    await clean();
  });
  const spec = await service.workspace.create({
    name: '图例分层案卷',
    reference: 'identical',
    candidate,
    recipe: 'legend-layers'
  });
  const audit = await service.workspace.inspect(spec.id);
  return { ...service, root, spec, audit };
}

const cardOf = (audit, id) => audit.cards.find(card => card.id === id);
const statusOf = (audit, id) => audit.reviews.statuses.find(status => status.entry === id);

test('交换候选清单中两份图例附件的引用顺序会被保留，重开对照即显示内容变更', async t => {
  const { workspace, root, spec, origin } = await layeredService(t, 'identical');
  const manifestPath = join(root, 'cases', spec.id, 'candidate', 'manifest.json');
  const raw = JSON.parse(await readFile(manifestPath, 'utf8'));
  const legendAsset = raw.assets.find(item => item.id === 'legend');
  assert.deepEqual(legendAsset.refs, ['legend-base', 'legend-zones']);

  // 复现任务中的操作：只调换清单里两份图例附件的引用顺序，不动任何层文件。
  legendAsset.refs = [...legendAsset.refs].reverse();
  await writeFile(manifestPath, JSON.stringify(raw) + '\n');

  // 根因回归：规范化不得再把 refs 排序吞掉声明顺序。
  const candidate = await collectBuild(join(root, 'cases', spec.id, 'candidate'));
  assert.deepEqual(candidate.manifest.assets.get('legend').refs, ['legend-zones', 'legend-base']);

  // 重开原对照（重新采集）：顺序变化经覆盖合并表现为生效内容变更。
  const audit = await workspace.inspect(spec.id);
  assert.equal(audit.legend.status, 'changed');
  assert.deepEqual(audit.legend.keyChanges, [
    { key: 'map', before: '港区图志', after: '图集' }
  ]);
  const atlas = cardOf(audit, 'atlas');
  const aggregate = atlas.deltas.find(delta => delta.subject === 'legend');
  assert.ok(aggregate, '应有一个图例语义复核项');
  assert.equal(atlas.legend.deltaId, aggregate.id);
  const rawLegendDelta = atlas.deltas.find(delta => delta.subject === 'asset' && delta.slot === 'legend');
  assert.equal(rawLegendDelta.legendSubsumed, aggregate.id);

  const home = await (await fetch(origin + '/api/home')).json();
  assert.ok(home.recipes.some(recipe => recipe.id === 'legend-layers'));
});

test('层齐全且重切层次后最终键值与参照相同时等价放行，无需批准即可发行', async t => {
  const { workspace, origin, spec, audit } = await layeredService(t, 'legend-recut');

  assert.equal(audit.legend.status, 'equivalent');
  assert.equal(audit.legend.complete, true);
  assert.deepEqual(audit.legend.keyChanges, []);
  assert.deepEqual(audit.legend.candidate.order, ['legend-base-a', 'legend-base-b', 'legend-zones']);

  const atlas = cardOf(audit, 'atlas');
  assert.equal(atlas.legend.status, 'equivalent');
  assert.ok(atlas.deltas.length >= 3, '重切产生的逐槽位差异仍保留在证据中');
  assert.ok(atlas.deltas.every(delta => delta.legendReconciled === true));
  const status = statusOf(audit, 'atlas');
  assert.equal(status.state, 'ready');
  assert.deepEqual(status.pending, []);

  const selection = selected(audit, 'atlas');
  const plan = await workspace.preview(spec.id, selection);
  assert.equal(plan.eligible, true, JSON.stringify(plan.holds));
  assert.deepEqual(plan.holds, []);
  assert.equal(plan.files.length, 8, 'atlas 闭包：页面/目录/reader/样式/锚点/三个图层');

  const issue = await workspace.publish(spec.id, selection);
  assert.equal(issue.legend.status, 'equivalent');
  assert.equal(issue.legend.candidate.effective.map, '港区图志');

  // 发行侧从封存字节重新合并，结论与回执一致。
  const sealed = workspace.issueLegend(issue.number, 'atlas');
  assert.equal(sealed.layered, true);
  assert.deepEqual(sealed.order, ['legend-base-a', 'legend-base-b', 'legend-zones']);
  assert.deepEqual(sealed.effective, {
    map: '港区图志', plate: '图版', note: '编目笺', zone: '港湾展区'
  });
  assert.equal(sealed.consistent, true);
  assert.equal(sealed.layers.length, 3);

  const apiLegend = await (await fetch(`${origin}/api/issues/${issue.number}/legend?entry=atlas`)).json();
  assert.equal(apiLegend.layered, true);
  assert.equal(apiLegend.effective.map, '港区图志');
  assert.equal(apiLegend.consistent, true);

  // 发布页、分层加载器、组合描述与全部重切图层均从封存库可达。
  for (const path of [
    'atlas.html', 'assets/reader.js', 'data/legend.json',
    'data/legend-base-a.json', 'data/legend-base-b.json', 'data/legend-zones.json'
  ]) {
    const response = await fetch(`${origin}/issues/${issue.number}/${path}`);
    assert.equal(response.status, 200, path);
  }
  const descriptor = await (await fetch(`${origin}/issues/${issue.number}/data/legend.json`)).json();
  assert.deepEqual(descriptor.layers.map(layer => layer.id),
    ['legend-base-a', 'legend-base-b', 'legend-zones']);
  const reader = await (await fetch(`${origin}/issues/${issue.number}/assets/reader.js`)).text();
  assert.match(reader, /layerRefs/);

  assert.equal(workspace.verify(issue.number).complete, true);
});

test('清单列了图例层但实际层文件未收到时，复核不能批准、预览与发行仍阻断', async t => {
  const { workspace, spec, audit } = await layeredService(t, 'legend-missing');

  assert.equal(audit.legend.status, 'incomplete');
  assert.equal(audit.legend.complete, false);
  for (const id of ['atlas', 'desk', 'print']) {
    const card = cardOf(audit, id);
    assert.ok(
      card.faults.some(fault => fault.code === 'file-missing' && fault.slot === 'legend-zones'),
      id + ' 应带 legend-zones 文件缺失 fault'
    );
    assert.equal(statusOf(audit, id).state, 'broken');
  }

  await assert.rejects(approve(workspace, audit, 'atlas'), { code: 'broken-evidence' });

  const selection = selected(audit, 'atlas');
  const plan = await workspace.preview(spec.id, selection);
  assert.equal(plan.eligible, false);
  assert.ok(plan.holds.some(row => row.entry === 'atlas' && row.reason === 'file-missing'));
  assert.equal(plan.files.length, 0);

  await assert.rejects(workspace.publish(spec.id, selection), { code: 'release-held' });
  assert.equal((await workspace.home()).active, null);

  // 缺失层未进入封存，图例复验同样不能给出一致结论。
  const issueCount = workspace.db.prepare('SELECT COUNT(*) AS n FROM issues').get().n;
  assert.equal(issueCount, 0);
});

test('换序导致同键结果不同须认作内容变更；批准后封存页图例与获准值逐键一致', async t => {
  const { workspace, origin, spec, audit } = await layeredService(t, 'legend-order');
  const atlas = cardOf(audit, 'atlas');
  const aggregateId = atlas.legend.deltaId;
  assert.equal(audit.legend.status, 'changed');
  assert.deepEqual(audit.legend.keyChanges, [
    { key: 'map', before: '港区图志', after: '图集' }
  ]);

  // 走真实 HTTP 复核接口批准图例聚合项（既有复核闸门）。
  const decideResponse = await fetch(`${origin}/api/cases/${spec.id}/decide`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      entry: 'atlas',
      stamp: atlas.stamp,
      deltaId: aggregateId,
      action: 'approve',
      reviewer: '本地复核员',
      note: '确认展区覆盖层换到底稿之前后的生效图例'
    })
  });
  assert.equal(decideResponse.status, 201);
  const decision = await decideResponse.json();
  assert.equal(decision.slot, 'legend');

  const latest = await workspace.inspect(spec.id);
  const latestAtlas = cardOf(latest, 'atlas');
  const status = statusOf(latest, 'atlas');
  assert.equal(status.state, 'approved');
  const aggregateChange = status.changes.find(change => change.deltaId === aggregateId);
  assert.equal(aggregateChange.accepted, true);
  // 聚合图例项是真正的内容变更，属于阻断类；批准后由 pending 移除。
  assert.equal(aggregateChange.blocking, true);
  const physicalLegendDelta = latestAtlas.deltas.find(
    delta => delta.subject === 'asset' && delta.slot === 'legend'
  );
  const subsumedChange = status.changes.find(change => change.deltaId === physicalLegendDelta.id);
  assert.equal(subsumedChange.subsumed, true);
  assert.equal(physicalLegendDelta.legendSubsumed, aggregateId);
  assert.equal(subsumedChange.blocking, false);

  const selection = selected(latest, 'atlas');
  const plan = await workspace.preview(spec.id, selection);
  assert.equal(plan.eligible, true, JSON.stringify(plan.holds));

  const publishResponse = await fetch(`${origin}/api/cases/${spec.id}/publish`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...selection, previous: plan.previous, operator: '本地发行员' })
  });
  assert.equal(publishResponse.status, 201);
  const issue = await publishResponse.json();

  const approvedEffective = latestAtlas.deltas.find(delta => delta.subject === 'legend').to.effective;
  assert.deepEqual(approvedEffective, {
    map: '图集', plate: '图版', note: '编目笺', zone: '港湾展区'
  });
  assert.equal(issue.legend.status, 'changed');
  assert.deepEqual(issue.legend.candidate.effective, approvedEffective);

  // 规则 D：发行页实际使用的封存字节重并结果必须等于获准生效内容。
  const sealed = workspace.issueLegend(issue.number, 'atlas');
  assert.equal(sealed.consistent, true);
  assert.deepEqual(sealed.effective, approvedEffective);
  assert.deepEqual(sealed.order, ['legend-zones', 'legend-base']);

  const apiLegend = await (await fetch(`${origin}/api/issues/${issue.number}/legend?entry=atlas`)).json();
  assert.equal(apiLegend.consistent, true);
  assert.deepEqual(apiLegend.effective, approvedEffective);

  const receipt = workspace.receipt(issue.number);
  assert.equal(receipt.decisions.length, 1);
  assert.equal(receipt.decisions[0].slot, 'legend');
  assert.equal(workspace.verify(issue.number).complete, true);

  for (const path of [
    'atlas.html', 'assets/reader.js', 'data/legend.json',
    'data/legend-base.json', 'data/legend-zones.json'
  ]) {
    const response = await fetch(`${origin}/issues/${issue.number}/${path}`);
    assert.equal(response.status, 200, path);
  }
  const descriptor = await (await fetch(`${origin}/issues/${issue.number}/data/legend.json`)).json();
  assert.deepEqual(descriptor.layers.map(layer => layer.id), ['legend-zones', 'legend-base']);
});

test('两层键互不重叠时，仅调换层顺序不改变合并结果，仍判等价', async t => {
  const { root, clean } = await sandbox();
  t.after(clean);
  const recipePath = join(root, 'disjoint-legend.json');
  await writeFile(recipePath, JSON.stringify({
    collection: 'disjoint-folio',
    legend: { a: '甲' },
    entries: [{
      id: 'atlas', title: '分散图例',
      cards: [{ title: '甲目', tag: 'a' }, { title: '乙目', tag: 'b' }]
    }],
    legendLayers: [
      { id: 'legend-a', path: 'data/legend-a.json', values: { a: '甲层' } },
      { id: 'legend-b', path: 'data/legend-b.json', values: { b: '乙层' } }
    ]
  }));

  const refDir = join(root, 'reference');
  const candDir = join(root, 'candidate');
  await compileBuild(refDir, recipePath, 'identical');
  await compileBuild(candDir, recipePath, 'legend-order');

  const pair = comparePair(await collectBuild(refDir), await collectBuild(candDir));
  assert.equal(pair.legend.status, 'equivalent');
  assert.equal(pair.legend.orderChanged, true);
  assert.deepEqual(pair.legend.keyChanges, []);
  assert.deepEqual(pair.legend.candidate.effective, { a: '甲层', b: '乙层' });

  const atlas = pair.cards.get('atlas');
  assert.equal(atlas.legend.status, 'equivalent');
  assert.ok(atlas.deltas.length >= 1);
  assert.ok(atlas.deltas.every(delta => delta.legendReconciled === true));
});
