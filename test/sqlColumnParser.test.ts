import test from 'node:test';
import assert from 'node:assert/strict';
import * as path from 'path';
import { parseDbtModelSql } from '../src/core/sqlColumnParser';
import { scanDbtProject } from '../src/core/dbtProjectScanner';
import { analyzeColumnImpact, traceColumnLineage } from '../src/core/lineageGraph';
import { profileRows } from '../src/core/dataProfiler';
import {
  generateSchemaYamlDraft,
  mergeModelIntoSchemaYaml,
} from '../src/core/schemaTestGenerator';

test('parseDbtModelSql resolves CTEs, aliases, and computed columns', () => {
  const sql = `
    {{ config(materialized='view') }}
    with base as (
      select id as order_id, amount_cents / 100.0 as amount
      from {{ source('raw_shop', 'orders') }}
    )
    select
      order_id,
      sum(amount) as total_amount
    from base
    group by 1
  `;

  const result = parseDbtModelSql('stg_orders', sql, {
    'raw_shop.orders': ['id', 'amount_cents'],
  });

  assert.deepEqual(result.refs, []);
  assert.equal(result.sources.length, 1);
  assert.equal(result.sources[0].id, 'raw_shop.orders');
  assert.equal(result.materialization, 'view');

  const totalCol = result.columns.find((c) => c.name === 'total_amount');
  assert.ok(totalCol);
  assert.equal(totalCol.transformation, 'aggregated');

  const edge = result.columnEdges.find(
    (e) => e.fromColumn === 'amount_cents' && e.toColumn === 'total_amount'
  );
  assert.ok(edge);
  assert.equal(edge.fromModel, 'raw_shop.orders');
});

test('scanDbtProject builds full end-to-end column lineage for sample project', async () => {
  const sampleRoot = path.resolve(__dirname, '../../sample-dbt-project');
  const graph = await scanDbtProject(sampleRoot);

  assert.equal(graph.projectName, 'jaffle_fusion_demo');
  assert.ok(graph.nodes['raw_shop.orders']);
  assert.ok(graph.nodes['stg_orders']);
  assert.ok(graph.nodes['int_customer_orders']);
  assert.ok(graph.nodes['dim_customers']);
  assert.ok(graph.nodes['fct_orders']);

  // Trace dim_customers.lifetime_value all the way back to raw_shop.orders.amount_cents
  const trace = traceColumnLineage(graph, 'dim_customers', 'lifetime_value');
  assert.ok(trace.upstreamEdges.length >= 3);
  assert.ok(
    trace.upstreamEdges.some(
      (e) => e.fromModel === 'raw_shop.orders' && e.fromColumn === 'amount_cents'
    ),
    'Expected lifetime_value to trace back to raw_shop.orders.amount_cents'
  );

  // Impact analysis on raw_shop.orders.amount_cents
  const impact = analyzeColumnImpact(graph, 'raw_shop.orders', 'amount_cents');
  assert.ok(impact.impactedModelsCount >= 4);
  assert.ok(
    impact.impactedColumns.some(
      (c) => c.model === 'dim_customers' && c.column === 'lifetime_value'
    )
  );
  assert.ok(
    impact.impactedColumns.some(
      (c) => c.model === 'fct_orders' && c.column === 'order_amount'
    )
  );
});

test('parseDbtModelSql captures cross-project Mesh ref(project, model)', () => {
  const sql = `
    select
      c.customer_id,
      c.lifetime_value
    from {{ ref('finance_core', 'dim_customers') }} c
  `;
  const parsed = parseDbtModelSql('rpt_vip_customers', sql, {
    dim_customers: ['customer_id', 'lifetime_value'],
  });
  assert.deepEqual(parsed.crossProjectRefs, [
    { project: 'finance_core', model: 'dim_customers' },
  ]);
  assert.deepEqual(parsed.refs, ['dim_customers']);
  assert.equal(parsed.columnEdges.length, 2);
});

test('profileRows computes null%, distinct count, and min/max accurately', () => {
  const profiles = profileRows([
    { id: 1, amount: 100, email: 'a@x.com' },
    { id: 2, amount: 250, email: null },
    { id: 3, amount: 100, email: 'b@x.com' },
    { id: 4, amount: 50, email: '' },
  ]);

  const amountProf = profiles.find((p) => p.name === 'amount');
  assert.ok(amountProf);
  assert.equal(amountProf.distinctCount, 3);
  assert.equal(amountProf.min, '50');
  assert.equal(amountProf.max, '250');
  assert.equal(amountProf.nullPct, 0);

  const emailProf = profiles.find((p) => p.name === 'email');
  assert.ok(emailProf);
  assert.equal(emailProf.nullCount, 2);
  assert.equal(emailProf.nullPct, 50);
  assert.equal(emailProf.distinctCount, 2);
});

test('traceColumnLineage handles 10,000 models and 50,000 column edges in <200ms', () => {
  const nodes: Record<string, any> = {};
  const modelEdges: any[] = [];
  const columnEdges: any[] = [];

  for (let i = 0; i < 10000; i++) {
    const name = `model_${i}`;
    nodes[name] = {
      id: name,
      name,
      type: 'model',
      layer: 'staging',
      columns: [
        { name: 'col_0', transformation: 'direct' },
        { name: 'col_1', transformation: 'direct' },
        { name: 'col_2', transformation: 'direct' },
        { name: 'col_3', transformation: 'direct' },
        { name: 'col_4', transformation: 'direct' },
      ],
      refs: i > 0 ? [`model_${i - 1}`] : [],
      sources: [],
    };
    if (i > 0) {
      modelEdges.push({ id: `${i - 1}->${i}`, from: `model_${i - 1}`, to: name });
      for (let c = 0; c < 5; c++) {
        columnEdges.push({
          id: `${i - 1}.${c}->${i}.${c}`,
          fromModel: `model_${i - 1}`,
          fromColumn: `col_${c}`,
          toModel: name,
          toColumn: `col_${c}`,
          transformation: 'direct',
        });
      }
    }
  }

  const bigGraph: any = {
    projectName: 'huge_project',
    projectRoot: '.',
    fusionCliAvailable: false,
    nodes,
    modelEdges,
    columnEdges,
    lastScannedAt: new Date().toISOString(),
  };

  const t0 = performance.now();
  const trace = traceColumnLineage(bigGraph, 'model_500', 'col_0');
  const elapsedMs = performance.now() - t0;

  assert.equal(trace.upstreamEdges.length, 500);
  assert.equal(trace.downstreamEdges.length, 9499);
  assert.ok(
    elapsedMs < 200,
    `Expected traceColumnLineage on 50k edges to finish in <200ms, took ${elapsedMs.toFixed(1)}ms`
  );
});

test('generateSchemaYamlDraft infers PK/FK tests and merges cleanly into schema.yml', async () => {
  const sampleRoot = path.resolve(__dirname, '../../sample-dbt-project');
  const graph = await scanDbtProject(sampleRoot);

  const draft = generateSchemaYamlDraft(graph, 'fct_orders');
  assert.ok(draft);
  assert.equal(draft.modelName, 'fct_orders');

  const orderIdCol = draft.columns.find((c) => c.columnName === 'order_id');
  assert.ok(orderIdCol);
  assert.ok(orderIdCol.tests.includes('unique'));
  assert.ok(orderIdCol.tests.includes('not_null'));

  const custIdCol = draft.columns.find((c) => c.columnName === 'customer_id');
  assert.ok(custIdCol);
  assert.ok(
    custIdCol.tests.some(
      (t) => typeof t === 'object' && t.relationships.to.includes('ref(')
    )
  );

  const existing = `version: 2\nmodels:\n  - name: dim_customers\n    description: Existing\n`;
  const merged = mergeModelIntoSchemaYaml(existing, draft.yamlSnippet);
  assert.ok(merged.includes('dim_customers'));
  assert.ok(merged.includes('fct_orders'));
});
