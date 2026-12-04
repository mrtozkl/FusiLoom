import type {
  ColumnLineageTrace,
  DbtNode,
  DbtProjectGraph,
} from '../../src/core/types';

declare function acquireVsCodeApi(): {
  postMessage(msg: unknown): void;
};

const vscode = acquireVsCodeApi();

let graph: DbtProjectGraph | null = null;
let activeTrace: ColumnLineageTrace | null = null;
let layerFilter = 'all';
let searchQuery = '';
let activeView: 'dag' | 'catalog' | 'docs' | 'slimci' = 'dag';
let selectedDocsModel: string | null = null;
let currentVisibleIds = new Set<string>();
const MAX_RENDERED_NODES = 120;
let showAllNodes = false;
let catalogLimit = 200;

const nodePositions: Record<string, { x: number; y: number }> = {};
let scale = 1;
let panX = 40;
let panY = 40;

const stage = document.getElementById('stage') as HTMLDivElement;
const canvasWrap = document.getElementById('canvasWrap') as HTMLDivElement;
const edgesSvg = document.getElementById('edgesSvg') as unknown as SVGSVGElement;
const nodesLayer = document.getElementById('nodesLayer') as HTMLDivElement;
const emptyState = document.getElementById('emptyState') as HTMLDivElement;
const cliBadge = document.getElementById('cliBadge') as HTMLSpanElement;
const searchInput = document.getElementById('searchInput') as HTMLInputElement;
const inspector = document.getElementById('inspector') as HTMLElement;
const inspectorTitle = document.getElementById('inspectorTitle') as HTMLSpanElement;
const inspectorBody = document.getElementById('inspectorBody') as HTMLDivElement;
const catalogView = document.getElementById('catalogView') as HTMLDivElement;
const docsView = document.getElementById('docsView') as HTMLDivElement;
const slimCiView = document.getElementById('slimCiView') as HTMLDivElement;
const slimCiTab = document.getElementById('slimCiTab') as HTMLButtonElement;
const perfBanner = document.getElementById('perfBanner') as HTMLDivElement;

function applyTransform() {
  stage.style.transform = `translate(${panX}px, ${panY}px) scale(${scale})`;
}

// Panning
let isPanning = false;
let panStartX = 0;
let panStartY = 0;

canvasWrap.addEventListener('mousedown', (e) => {
  if ((e.target as HTMLElement).closest('.node')) return;
  isPanning = true;
  panStartX = e.clientX - panX;
  panStartY = e.clientY - panY;
  canvasWrap.classList.add('grabbing');
});

window.addEventListener('mousemove', (e) => {
  if (!isPanning) return;
  panX = e.clientX - panStartX;
  panY = e.clientY - panStartY;
  applyTransform();
});

window.addEventListener('mouseup', () => {
  isPanning = false;
  canvasWrap.classList.remove('grabbing');
});

// Zooming
canvasWrap.addEventListener(
  'wheel',
  (e) => {
    e.preventDefault();
    const rect = canvasWrap.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const delta = e.deltaY < 0 ? 1.1 : 0.9;
    const nextScale = Math.min(2.2, Math.max(0.25, scale * delta));
    panX = mx - ((mx - panX) / scale) * nextScale;
    panY = my - ((my - panY) / scale) * nextScale;
    scale = nextScale;
    applyTransform();
  },
  { passive: false }
);

// Toolbar actions (debounced search for 10,000+ model workspaces)
let searchTimer: number | undefined;
searchInput.addEventListener('input', () => {
  if (searchTimer) window.clearTimeout(searchTimer);
  searchTimer = window.setTimeout(() => {
    searchQuery = searchInput.value.trim().toLowerCase();
    catalogLimit = 200;
    render();
    if (activeView === 'dag') fitView();
  }, 180);
});

document.getElementById('layerFilters')?.addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest('.pill') as HTMLElement | null;
  if (!btn) return;
  document.querySelectorAll('#layerFilters .pill').forEach((p) => p.classList.remove('active'));
  btn.classList.add('active');
  layerFilter = btn.dataset.layer || 'all';
  render();
  fitView();
});

document.getElementById('viewTabs')?.addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest('.tab-btn') as HTMLElement | null;
  if (!btn) return;
  document.querySelectorAll('#viewTabs .tab-btn').forEach((p) => p.classList.remove('active'));
  btn.classList.add('active');
  activeView = (btn.dataset.view as 'dag' | 'catalog' | 'docs' | 'slimci') || 'dag';
  switchView();
});

function switchView() {
  canvasWrap.style.display = activeView === 'dag' ? 'block' : 'none';
  catalogView.classList.toggle('active', activeView === 'catalog');
  docsView.classList.toggle('active', activeView === 'docs');
  slimCiView.classList.toggle('active', activeView === 'slimci');
  if (activeView === 'catalog') renderCatalogView();
  if (activeView === 'docs') renderDocsView();
  if (activeView === 'slimci') renderSlimCiView();
}

document.getElementById('clearTraceBtn')?.addEventListener('click', () => {
  activeTrace = null;
  inspector.classList.add('hidden');
  render();
});

document.getElementById('fitBtn')?.addEventListener('click', fitView);
document.getElementById('refreshBtn')?.addEventListener('click', () => {
  vscode.postMessage({ type: 'refresh' });
});
document.getElementById('agentBtn')?.addEventListener('click', () => {
  vscode.postMessage({
    type: 'openAgent',
    modelName: activeTrace?.targetModel,
    columnName: activeTrace?.targetColumn,
  });
});
document.getElementById('closeInspector')?.addEventListener('click', () => {
  inspector.classList.add('hidden');
});

function computeLayout(g: DbtProjectGraph) {
  const nodes = Object.values(g.nodes);
  if (nodes.length === 0) return;

  // Build undirected adjacency for connected-component swimlanes
  const undirected = new Map<string, Set<string>>();
  const parentsMap = new Map<string, string[]>();

  for (const n of nodes) {
    undirected.set(n.id, new Set());
    const parents = [
      ...n.refs,
      ...n.sources.map((s) => s.id),
    ].filter((p) => Boolean(g.nodes[p]));
    parentsMap.set(n.id, parents);
  }

  for (const e of g.modelEdges) {
    if (g.nodes[e.from] && g.nodes[e.to]) {
      undirected.get(e.from)?.add(e.to);
      undirected.get(e.to)?.add(e.from);
    }
  }

  // Extract connected components
  const visitedComp = new Set<string>();
  const components: DbtNode[][] = [];

  for (const n of nodes) {
    if (visitedComp.has(n.id)) continue;
    const comp: DbtNode[] = [];
    const queue = [n.id];
    visitedComp.add(n.id);
    while (queue.length > 0) {
      const curr = queue.shift()!;
      comp.push(g.nodes[curr]);
      for (const nb of undirected.get(curr) || []) {
        if (!visitedComp.has(nb)) {
          visitedComp.add(nb);
          queue.push(nb);
        }
      }
    }
    components.push(comp);
  }

  // Sort components: multi-node flows first (largest first), then standalone nodes
  components.sort((a, b) => {
    if (b.length !== a.length) return b.length - a.length;
    return a[0].name.localeCompare(b[0].name);
  });

  const colSpacing = 320;
  const rowSpacing = 285;
  const laneGap = 90;
  let laneStartY = 0;

  for (const comp of components) {
    const compIds = new Set(comp.map((n) => n.id));
    const depthMap: Record<string, number> = {};

    function getDepth(id: string, visiting = new Set<string>()): number {
      if (depthMap[id] !== undefined) return depthMap[id];
      if (visiting.has(id)) return 0;
      visiting.add(id);

      const node = g.nodes[id];
      if (!node || node.type === 'source') {
        depthMap[id] = 0;
        return 0;
      }

      const parents = (parentsMap.get(id) || []).filter((p) => compIds.has(p));
      if (parents.length === 0) {
        depthMap[id] = 0;
        return 0;
      }

      const maxParent = Math.max(...parents.map((p) => getDepth(p, visiting)));
      depthMap[id] = maxParent + 1;
      return depthMap[id];
    }

    for (const n of comp) {
      getDepth(n.id);
    }

    const columnsByDepth: Record<number, DbtNode[]> = {};
    let maxRowsInLane = 1;
    for (const n of comp) {
      const d = depthMap[n.id] ?? 0;
      if (!columnsByDepth[d]) columnsByDepth[d] = [];
      columnsByDepth[d].push(n);
      if (columnsByDepth[d].length > maxRowsInLane) {
        maxRowsInLane = columnsByDepth[d].length;
      }
    }

    const sortedDepths = Object.keys(columnsByDepth)
      .map(Number)
      .sort((a, b) => a - b);

    for (const d of sortedDepths) {
      const list = columnsByDepth[d];
      // Barycenter sort using parent Y positions to minimize edge crossings
      list.sort((a, b) => {
        const aParents = (parentsMap.get(a.id) || []).filter(
          (p) => nodePositions[p] !== undefined
        );
        const bParents = (parentsMap.get(b.id) || []).filter(
          (p) => nodePositions[p] !== undefined
        );
        const aAvg =
          aParents.length > 0
            ? aParents.reduce((s, p) => s + nodePositions[p].y, 0) / aParents.length
            : Number.MAX_SAFE_INTEGER;
        const bAvg =
          bParents.length > 0
            ? bParents.reduce((s, p) => s + nodePositions[p].y, 0) / bParents.length
            : Number.MAX_SAFE_INTEGER;
        if (aAvg !== bAvg) return aAvg - bAvg;
        return a.name.localeCompare(b.name);
      });

      list.forEach((n, idx) => {
        nodePositions[n.id] = {
          x: d * colSpacing,
          y: laneStartY + idx * rowSpacing,
        };
      });
    }

    laneStartY += maxRowsInLane * rowSpacing + laneGap;
  }
}

function fitView() {
  const keys =
    currentVisibleIds.size > 0
      ? Array.from(currentVisibleIds).filter((k) => Boolean(nodePositions[k]))
      : Object.keys(nodePositions);
  if (keys.length === 0) return;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const k of keys) {
    const p = nodePositions[k];
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x + 250);
    maxY = Math.max(maxY, p.y + 260);
  }

  const rect = canvasWrap.getBoundingClientRect();
  const w = maxX - minX || 1;
  const h = maxY - minY || 1;
  scale = Math.min(1.1, Math.max(0.3, Math.min((rect.width - 80) / w, (rect.height - 80) / h)));
  panX = 40 - minX * scale;
  panY = 40 - minY * scale;
  applyTransform();
}

function render() {
  if (!graph) return;
  const allNodes = Object.values(graph.nodes);

  if (allNodes.length === 0) {
    emptyState.textContent = 'No dbt models or sources found in this workspace.';
    emptyState.style.display = 'flex';
    nodesLayer.innerHTML = '';
    edgesSvg.innerHTML = '';
    return;
  }
  emptyState.style.display = 'none';

  cliBadge.textContent = graph.fusionCliAvailable
    ? `Fusion CLI: ${graph.fusionVersion || 'Ready'}`
    : 'Local Static Engine';

  const modCount = graph.slimCiReport?.modifiedModels.length || 0;
  const impCount = graph.slimCiReport?.impactedModels.length || 0;
  slimCiTab.textContent =
    modCount > 0 ? `Slim CI (${modCount}M / ${impCount}I)` : 'Slim CI';

  if (activeView === 'catalog') {
    renderCatalogView();
  } else if (activeView === 'docs') {
    renderDocsView();
  } else if (activeView === 'slimci') {
    renderSlimCiView();
  }

  const matchedIds: string[] = [];
  const involvedSet = activeTrace ? new Set(activeTrace.involvedNodes) : null;

  for (const n of allNodes) {
    if (layerFilter !== 'all' && n.layer !== layerFilter) continue;
    if (searchQuery) {
      const nameMatch = n.name.toLowerCase().includes(searchQuery);
      const colMatch = n.columns.some((c) => c.name.toLowerCase().includes(searchQuery));
      if (!nameMatch && !colMatch) continue;
    }
    matchedIds.push(n.id);
  }

  // Prioritize trace-involved nodes when capping for 10,000+ model projects
  let renderedIds: string[];
  if (!showAllNodes && matchedIds.length > MAX_RENDERED_NODES) {
    if (involvedSet) {
      const prioritized = matchedIds.filter((id) => involvedSet.has(id));
      const rest = matchedIds.filter((id) => !involvedSet.has(id));
      renderedIds = [...prioritized, ...rest].slice(0, MAX_RENDERED_NODES);
    } else {
      renderedIds = matchedIds.slice(0, MAX_RENDERED_NODES);
    }
    perfBanner.classList.remove('hidden');
    perfBanner.innerHTML = `<span>Showing <strong>${renderedIds.length}</strong> of <strong>${matchedIds.length}</strong> models (use Search or Layer filter)</span><button id="showAllBtn" class="btn">Show All</button>`;
    document.getElementById('showAllBtn')?.addEventListener('click', () => {
      showAllNodes = true;
      render();
    });
  } else {
    renderedIds = matchedIds;
    perfBanner.classList.add('hidden');
  }

  const visibleIds = new Set<string>(renderedIds);
  currentVisibleIds = visibleIds;

  nodesLayer.innerHTML = '';
  const nodesFragment = document.createDocumentFragment();

  for (const n of allNodes) {
    if (!visibleIds.has(n.id)) continue;
    const pos = nodePositions[n.id] || { x: 0, y: 0 };

    const el = document.createElement('div');
    el.className = 'node';
    el.dataset.nodeId = n.id;
    el.style.left = `${pos.x}px`;
    el.style.top = `${pos.y}px`;

    if (involvedSet && !involvedSet.has(n.id)) {
      el.classList.add('dimmed');
    }
    if (activeTrace && activeTrace.targetModel === n.id) {
      el.classList.add('selected');
    }

    const isMultiProject = (graph.projects?.length || 0) > 1;
    const slimBadgeHtml =
      n.slimCiStatus === 'modified'
        ? `<span class="slim-badge slim-modified">MOD</span>`
        : n.slimCiStatus === 'impacted'
          ? `<span class="slim-badge slim-impacted">IMP</span>`
          : '';
    const meshBadgeHtml =
      isMultiProject && n.projectName
        ? `<span class="mesh-badge">${escapeHtml(n.projectName)}</span>`
        : '';

    const header = document.createElement('div');
    header.className = 'node-header';
    header.innerHTML = `
      <div class="node-title-wrap">
        <span class="layer-dot layer-${n.layer}"></span>
        <span class="node-name" title="${escapeHtml(n.name)}">${escapeHtml(n.name)}</span>
        ${slimBadgeHtml}
        ${meshBadgeHtml}
      </div>
      <div class="node-actions">
        ${n.filePath ? `<button class="icon-btn" data-action="open" title="Open SQL file"><svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor"><path d="M13.71 4.29l-3-3L10 1H4L3 2v12l1 1h9l1-1V5l-.29-.71zM13 14H4V2h5v4h4v8zm-3-9V2l3 3h-3z"/></svg></button>` : ''}
        ${n.type === 'model' ? `<button class="icon-btn" data-action="docs" title="Generate Docs & Tests"><svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor"><path d="M3 2v12h10V2H3zm9 11H4V3h8v10zM5 5h6v1H5V5zm0 3h6v1H5V8zm0 3h4v1H5v-1z"/></svg></button>` : ''}
        ${n.type === 'model' ? `<button class="icon-btn" data-action="preview" title="Preview Data"><svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor"><path d="M1 3v10h14V3H1zm13 9H2V6h12v6zm0-7H2V4h12v1z"/></svg></button>` : ''}
        ${n.type === 'model' ? `<button class="icon-btn" data-action="run" title="Run Model"><svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor"><path d="M4 2l10 6-10 6V2z"/></svg></button>` : ''}
        <button class="icon-btn" data-action="agent" title="Ask FusiLoom Agent"><svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor"><path d="M14 2H2a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h2v3l3.5-3H14a1 1 0 0 0 1-1V3a1 1 0 0 0-1-1zm0 9H7.1L5 12.8V11H2V3h12v8z"/></svg></button>
      </div>
    `;

    header.addEventListener('mousedown', (ev) => {
      if ((ev.target as HTMLElement).closest('button')) return;
      ev.stopPropagation();
      const startX = ev.clientX;
      const startY = ev.clientY;
      const origX = pos.x;
      const origY = pos.y;

      const onMove = (me: MouseEvent) => {
        pos.x = origX + (me.clientX - startX) / scale;
        pos.y = origY + (me.clientY - startY) / scale;
        el.style.left = `${pos.x}px`;
        el.style.top = `${pos.y}px`;
        renderEdges();
      };

      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };

      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });

    header.addEventListener('click', (ev) => {
      const btn = (ev.target as HTMLElement).closest('button') as HTMLElement | null;
      if (!btn) return;
      const action = btn.dataset.action;
      if (action === 'open' && n.filePath) {
        vscode.postMessage({ type: 'openFile', filePath: n.filePath });
      } else if (action === 'docs') {
        vscode.postMessage({ type: 'generateDocs', modelName: n.name });
      } else if (action === 'preview') {
        vscode.postMessage({ type: 'previewModel', modelName: n.name });
      } else if (action === 'run') {
        vscode.postMessage({ type: 'runModel', modelName: n.name });
      } else if (action === 'agent') {
        vscode.postMessage({ type: 'openAgent', modelName: n.name });
      }
    });

    const meta = document.createElement('div');
    meta.className = 'node-meta';
    meta.innerHTML = `<span>${n.layer.toUpperCase()}</span><span>${n.columns.length} cols</span>`;

    const colList = document.createElement('div');
    colList.className = 'col-list';

    for (const col of n.columns) {
      const row = document.createElement('div');
      row.className = 'col-row';
      row.dataset.colName = col.name;

      if (activeTrace) {
        const match = activeTrace.involvedColumns.find(
          (ic) =>
            ic.model.toLowerCase() === n.id.toLowerCase() &&
            ic.column.toLowerCase() === col.name.toLowerCase()
        );
        if (match) {
          row.classList.add(`col-${match.role}`);
        }
      }

      row.innerHTML = `
        <span class="col-name" title="${escapeHtml(col.expression || col.name)}">${escapeHtml(col.name)}</span>
        <span class="col-tag">${escapeHtml(col.transformation)}</span>
      `;

      row.addEventListener('click', () => {
        vscode.postMessage({
          type: 'traceColumn',
          modelName: n.id,
          columnName: col.name,
        });
      });

      colList.appendChild(row);
    }

    el.appendChild(header);
    el.appendChild(meta);
    el.appendChild(colList);
    nodesFragment.appendChild(el);
  }

  nodesLayer.appendChild(nodesFragment);
  renderEdges();
}

function renderEdges() {
  if (!graph) return;
  edgesSvg.innerHTML = '';

  const defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs');
  defs.innerHTML = `
    <marker id="arrow-default" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
      <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--vscode-descriptionForeground, #8c8c8c)" />
    </marker>
    <marker id="arrow-up" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--upstream, #3794ff)" />
    </marker>
    <marker id="arrow-down" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--downstream, #cca700)" />
    </marker>
  `;
  edgesSvg.appendChild(defs);

  // Base model edges (only between currently visible nodes)
  for (const edge of graph.modelEdges) {
    if (!currentVisibleIds.has(edge.from) || !currentVisibleIds.has(edge.to)) continue;
    const fromPos = nodePositions[edge.from];
    const toPos = nodePositions[edge.to];
    if (!fromPos || !toPos) continue;

    const x1 = fromPos.x + 245;
    const y1 = fromPos.y + 38;
    const x2 = toPos.x;
    const y2 = toPos.y + 38;
    const cx = Math.abs(x2 - x1) * 0.5;

    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', `M ${x1} ${y1} C ${x1 + cx} ${y1}, ${x2 - cx} ${y2}, ${x2} ${y2}`);
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', 'var(--vscode-descriptionForeground, #8c8c8c)');
    path.setAttribute('stroke-opacity', activeTrace ? '0.2' : '0.55');
    path.setAttribute('stroke-width', '1.4');
    path.setAttribute('marker-end', 'url(#arrow-default)');
    edgesSvg.appendChild(path);
  }

  // Highlighted column lineage edges
  if (activeTrace) {
    const drawColEdges = (
      edges: ColumnLineageTrace['upstreamEdges'],
      color: string,
      markerId: string
    ) => {
      for (const ce of edges) {
        if (!currentVisibleIds.has(ce.fromModel) || !currentVisibleIds.has(ce.toModel)) continue;
        const p1 = getColumnAnchor(ce.fromModel, ce.fromColumn, 'right');
        const p2 = getColumnAnchor(ce.toModel, ce.toColumn, 'left');
        if (!p1 || !p2) continue;

        const cx = Math.max(40, Math.abs(p2.x - p1.x) * 0.5);
        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.setAttribute(
          'd',
          `M ${p1.x} ${p1.y} C ${p1.x + cx} ${p1.y}, ${p2.x - cx} ${p2.y}, ${p2.x} ${p2.y}`
        );
        path.setAttribute('fill', 'none');
        path.setAttribute('stroke', color);
        path.setAttribute('stroke-width', '2');
        path.setAttribute('marker-end', `url(#${markerId})`);
        edgesSvg.appendChild(path);
      }
    };

    drawColEdges(activeTrace.upstreamEdges, 'var(--upstream, #3794ff)', 'arrow-up');
    drawColEdges(activeTrace.downstreamEdges, 'var(--downstream, #cca700)', 'arrow-down');
  }
}

function getColumnAnchor(
  modelId: string,
  colName: string,
  side: 'left' | 'right'
): { x: number; y: number } | null {
  const pos = nodePositions[modelId];
  if (!pos || !graph) return null;
  const node = graph.nodes[modelId];
  if (!node) return null;

  const idx = node.columns.findIndex(
    (c) => c.name.toLowerCase() === colName.toLowerCase()
  );
  const offsetY = idx >= 0 ? Math.min(235, 62 + idx * 20) : 38;
  return {
    x: side === 'right' ? pos.x + 245 : pos.x,
    y: pos.y + offsetY,
  };
}

function renderInspector(trace: ColumnLineageTrace) {
  inspector.classList.remove('hidden');
  inspectorTitle.textContent = `${trace.targetModel}.${trace.targetColumn}`;

  const node = graph?.nodes[trace.targetModel];
  const col = node?.columns.find(
    (c) => c.name.toLowerCase() === trace.targetColumn.toLowerCase()
  );

  let html = '';
  if (col?.description || node?.description) {
    html += `<div>
      <div class="section-title">Documentation (schema.yml)</div>
      <div style="font-size:11.5px;color:var(--text);line-height:1.4;">
        ${col?.description ? `<div><strong>Column:</strong> ${escapeHtml(col.description)}</div>` : ''}
        ${node?.description ? `<div style="color:var(--muted);margin-top:2px;"><strong>Model:</strong> ${escapeHtml(node.description)}</div>` : ''}
      </div>
    </div>`;
  } else {
    html += `<div>
      <div class="section-title">Documentation (schema.yml)</div>
      <div style="font-size:11px;color:var(--muted);">Not documented in schema.yml yet.</div>
    </div>`;
  }

  if (col?.expression) {
    html += `<div>
      <div class="section-title">Transformation (${escapeHtml(col.transformation)})</div>
      <div class="code-expr">${escapeHtml(col.expression)}</div>
    </div>`;
  }

  html += `<div>
    <div class="section-title">Upstream Sources (${trace.upstreamEdges.length})</div>
    ${
      trace.upstreamEdges.length === 0
        ? '<div style="color:var(--muted)">No upstream column edges.</div>'
        : trace.upstreamEdges
            .map(
              (e) => `<div class="trace-item" data-model="${escapeHtml(e.fromModel)}" data-col="${escapeHtml(e.fromColumn)}">
                <strong>${escapeHtml(e.fromModel)}.${escapeHtml(e.fromColumn)}</strong>
                <div style="color:var(--muted);font-size:10px;">→ ${escapeHtml(e.toModel)}.${escapeHtml(e.toColumn)} (${escapeHtml(e.transformation)})</div>
              </div>`
            )
            .join('')
    }
  </div>`;

  html += `<div>
    <div class="section-title">Downstream Impact (${trace.downstreamEdges.length})</div>
    ${
      trace.downstreamEdges.length === 0
        ? '<div style="color:var(--muted)">No downstream consumers.</div>'
        : trace.downstreamEdges
            .map(
              (e) => `<div class="trace-item" data-model="${escapeHtml(e.toModel)}" data-col="${escapeHtml(e.toColumn)}">
                <strong>${escapeHtml(e.toModel)}.${escapeHtml(e.toColumn)}</strong>
                <div style="color:var(--muted);font-size:10px;">← ${escapeHtml(e.fromModel)}.${escapeHtml(e.fromColumn)} (${escapeHtml(e.transformation)})</div>
              </div>`
            )
            .join('')
    }
  </div>`;

  html += `<button id="askInspectorAgent" class="btn btn-primary" style="width:100%">Ask Copilot About This Column</button>`;
  if (node?.type === 'model') {
    html += `<button id="genInspectorDocs" class="btn" style="width:100%">Generate Docs &amp; Tests (schema.yml)</button>`;
  }
  inspectorBody.innerHTML = html;

  inspectorBody.querySelectorAll('.trace-item').forEach((item) => {
    item.addEventListener('click', () => {
      const m = (item as HTMLElement).dataset.model;
      const c = (item as HTMLElement).dataset.col;
      if (m && c) {
        vscode.postMessage({ type: 'traceColumn', modelName: m, columnName: c });
      }
    });
  });

  document.getElementById('askInspectorAgent')?.addEventListener('click', () => {
    vscode.postMessage({
      type: 'openAgent',
      modelName: trace.targetModel,
      columnName: trace.targetColumn,
    });
  });

  document.getElementById('genInspectorDocs')?.addEventListener('click', () => {
    vscode.postMessage({
      type: 'generateDocs',
      modelName: trace.targetModel,
    });
  });
}

window.addEventListener('message', (event) => {
  const msg = event.data;
  if (msg.type === 'graphData') {
    graph = msg.graph as DbtProjectGraph;
    computeLayout(graph);
    if (msg.trace) {
      activeTrace = msg.trace;
      renderInspector(activeTrace!);
    }
    render();
    fitView();
  } else if (msg.type === 'columnTrace') {
    activeTrace = msg.trace as ColumnLineageTrace;
    renderInspector(activeTrace);
    render();
  }
});

function renderCatalogView() {
  if (!graph) return;
  const nodes = Object.values(graph.nodes)
    .filter((n) => {
      if (layerFilter !== 'all' && n.layer !== layerFilter) return false;
      if (searchQuery) {
        const nm = n.name.toLowerCase().includes(searchQuery);
        const desc = (n.description || '').toLowerCase().includes(searchQuery);
        const col = n.columns.some((c) => c.name.toLowerCase().includes(searchQuery));
        return nm || desc || col;
      }
      return true;
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  const pagedNodes = nodes.slice(0, catalogLimit);
  const rows = pagedNodes
    .map((n) => {
      const meshLinks = (n.crossProjectRefs || [])
        .map((r) => `${r.project}.${r.model}`)
        .join(', ');
      return `<tr>
        <td><strong>${escapeHtml(n.name)}</strong></td>
        <td>${escapeHtml(n.projectName || graph!.projectName)}</td>
        <td><span class="col-tag">${escapeHtml(n.layer)}</span></td>
        <td>${escapeHtml(n.materialization || n.type)}</td>
        <td>${n.columns.length}</td>
        <td style="color:var(--muted);max-width:260px;">${escapeHtml(n.description || 'Missing docs')}</td>
        <td style="color:var(--vscode-charts-purple, #b180d7);">${escapeHtml(meshLinks || '—')}</td>
        <td style="white-space:nowrap;">
          <button class="btn" data-cat-viewdocs="${escapeHtml(n.name)}">View Docs</button>
          ${n.filePath ? `<button class="btn" data-cat-open="${escapeHtml(n.filePath)}">Open</button>` : ''}
          ${n.type === 'model' ? `<button class="btn" data-cat-docs="${escapeHtml(n.name)}">Generate Docs</button>` : ''}
          ${n.type === 'model' ? `<button class="btn" data-cat-preview="${escapeHtml(n.name)}">Preview</button>` : ''}
        </td>
      </tr>`;
    })
    .join('');

  const loadMoreHtml =
    nodes.length > catalogLimit
      ? `<div style="margin-top:12px;display:flex;align-items:center;gap:10px;">
           <span style="color:var(--muted);font-size:12px;">Showing ${pagedNodes.length} of ${nodes.length} assets</span>
           <button id="catalogLoadMore" class="btn">Show +200 more</button>
         </div>`
      : '';

  catalogView.innerHTML = `
    <h2 style="font-size:15px;margin-bottom:12px;">Local Data Catalog &amp; Cross-Project Mesh (${nodes.length} assets)</h2>
    <table class="catalog-table">
      <thead>
        <tr>
          <th>Asset</th>
          <th>Project</th>
          <th>Layer</th>
          <th>Materialization</th>
          <th>Columns</th>
          <th>Description</th>
          <th>Mesh Refs</th>
          <th>Actions</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
    ${loadMoreHtml}
  `;

  document.getElementById('catalogLoadMore')?.addEventListener('click', () => {
    catalogLimit += 200;
    renderCatalogView();
  });

  catalogView.querySelectorAll('[data-cat-open]').forEach((btn) => {
    btn.addEventListener('click', () => {
      vscode.postMessage({ type: 'openFile', filePath: (btn as HTMLElement).dataset.catOpen });
    });
  });
  catalogView.querySelectorAll('[data-cat-preview]').forEach((btn) => {
    btn.addEventListener('click', () => {
      vscode.postMessage({ type: 'previewModel', modelName: (btn as HTMLElement).dataset.catPreview });
    });
  });
  catalogView.querySelectorAll('[data-cat-docs]').forEach((btn) => {
    btn.addEventListener('click', () => {
      vscode.postMessage({ type: 'generateDocs', modelName: (btn as HTMLElement).dataset.catDocs });
    });
  });
  catalogView.querySelectorAll('[data-cat-viewdocs]').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedDocsModel = (btn as HTMLElement).dataset.catViewdocs || null;
      document.querySelectorAll('#viewTabs .tab-btn').forEach((p) => {
        p.classList.toggle('active', (p as HTMLElement).dataset.view === 'docs');
      });
      activeView = 'docs';
      switchView();
    });
  });
}

function renderDocsView() {
  if (!graph) return;
  const assets = Object.values(graph.nodes)
    .filter((n) => {
      if (layerFilter !== 'all' && n.layer !== layerFilter) return false;
      if (searchQuery) {
        const nm = n.name.toLowerCase().includes(searchQuery);
        const desc = (n.description || '').toLowerCase().includes(searchQuery);
        const col = n.columns.some((c) => c.name.toLowerCase().includes(searchQuery));
        return nm || desc || col;
      }
      return true;
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  if (!selectedDocsModel || !graph.nodes[selectedDocsModel]) {
    selectedDocsModel =
      assets.find((a) => a.type === 'model')?.id || assets[0]?.id || null;
  }

  const activeNode = selectedDocsModel ? graph.nodes[selectedDocsModel] : undefined;

  const listHtml = assets
    .slice(0, 200)
    .map((a) => {
      const isSelected = a.id === selectedDocsModel;
      const hasDoc = Boolean(a.description);
      return `<div class="trace-item" data-doc-select="${escapeHtml(a.id)}" style="display:flex;justify-content:space-between;align-items:center;${isSelected ? 'border-color:var(--accent);background:var(--vscode-list-activeSelectionBackground);color:var(--vscode-list-activeSelectionForeground);' : ''}">
        <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(a.name)}</span>
        <span class="col-tag">${hasDoc ? 'DOC' : escapeHtml(a.layer)}</span>
      </div>`;
    })
    .join('');

  let detailHtml = '<div style="color:var(--muted);">Select a model or source to view documentation.</div>';
  if (activeNode) {
    const upstream = graph.modelEdges
      .filter((e) => e.to === activeNode.id)
      .map((e) => e.from);
    const downstream = graph.modelEdges
      .filter((e) => e.from === activeNode.id)
      .map((e) => e.to);

    const colRows = activeNode.columns
      .map((c) => {
        const testsHtml =
          c.tests && c.tests.length > 0
            ? c.tests.map((t) => `<span class="col-tag" style="margin-right:3px;">${escapeHtml(t)}</span>`).join('')
            : '<span style="color:var(--muted);">—</span>';
        return `<tr>
          <td><strong>${escapeHtml(c.name)}</strong></td>
          <td><span class="col-tag">${escapeHtml(c.transformation)}</span></td>
          <td>${testsHtml}</td>
          <td>${escapeHtml(c.description || '—')}</td>
          <td style="font-family:var(--vscode-editor-font-family,monospace);font-size:11px;color:var(--muted);">${escapeHtml(c.expression || '—')}</td>
        </tr>`;
      })
      .join('');

    detailHtml = `
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;margin-bottom:14px;flex-wrap:wrap;">
        <div>
          <h2 style="font-size:16px;font-weight:600;margin-bottom:4px;">${escapeHtml(activeNode.name)}</h2>
          <div style="font-size:11.5px;color:var(--muted);">
            Layer: <strong>${escapeHtml(activeNode.layer)}</strong> · Materialization: <strong>${escapeHtml(activeNode.materialization || activeNode.type)}</strong>${activeNode.projectName ? ` · Project: <strong>${escapeHtml(activeNode.projectName)}</strong>` : ''}
          </div>
        </div>
        <div style="display:flex;gap:6px;">
          ${activeNode.filePath ? `<button class="btn" id="docOpenSqlBtn">Open File</button>` : ''}
          ${activeNode.type === 'model' ? `<button class="btn" id="docPreviewBtn">Preview Data</button>` : ''}
          ${activeNode.type === 'model' ? `<button class="btn btn-primary" id="docGenBtn">Generate / Update Docs &amp; Tests</button>` : ''}
        </div>
      </div>

      <div class="ci-card" style="margin-bottom:14px;">
        <h3>Description (schema.yml)</h3>
        <div style="font-size:12.5px;color:${activeNode.description ? 'var(--text)' : 'var(--muted)'};">
          ${escapeHtml(activeNode.description || 'No description in schema.yml yet. Click "Generate / Update Docs & Tests" to create one with FusiLoom Agent.')}
        </div>
      </div>

      <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:14px;">
        <div class="ci-card">
          <h3>Upstream Dependencies (${upstream.length})</h3>
          ${upstream.length ? upstream.map((u) => `<button class="btn" style="margin:2px;" data-doc-jump="${escapeHtml(u)}">${escapeHtml(u)}</button>`).join('') : '<span style="color:var(--muted);font-size:12px;">None</span>'}
        </div>
        <div class="ci-card">
          <h3>Downstream Consumers (${downstream.length})</h3>
          ${downstream.length ? downstream.map((d) => `<button class="btn" style="margin:2px;" data-doc-jump="${escapeHtml(d)}">${escapeHtml(d)}</button>`).join('') : '<span style="color:var(--muted);font-size:12px;">None</span>'}
        </div>
      </div>

      <h3 style="font-size:12px;font-weight:600;margin-bottom:6px;text-transform:uppercase;color:var(--muted);">Columns &amp; Tests (${activeNode.columns.length})</h3>
      <table class="catalog-table" style="margin-bottom:14px;">
        <thead>
          <tr><th>Column</th><th>Transform</th><th>Tests</th><th>Description</th><th>Expression</th></tr>
        </thead>
        <tbody>${colRows}</tbody>
      </table>

      ${
        activeNode.sql
          ? `<h3 style="font-size:12px;font-weight:600;margin-bottom:6px;text-transform:uppercase;color:var(--muted);">SQL Definition</h3>
             <pre class="code-expr" style="white-space:pre-wrap;overflow-x:auto;">${escapeHtml(activeNode.sql)}</pre>`
          : ''
      }
    `;
  }

  docsView.innerHTML = `
    <div style="display:grid;grid-template-columns:230px 1fr;gap:16px;height:100%;">
      <div style="border-right:1px solid var(--border);padding-right:12px;overflow-y:auto;">
        <div class="section-title" style="margin-bottom:8px;">Models &amp; Sources (${assets.length})</div>
        ${listHtml}
      </div>
      <div style="overflow-y:auto;padding-right:4px;">
        ${detailHtml}
      </div>
    </div>
  `;

  docsView.querySelectorAll('[data-doc-select]').forEach((el) => {
    el.addEventListener('click', () => {
      selectedDocsModel = (el as HTMLElement).dataset.docSelect || null;
      renderDocsView();
    });
  });
  docsView.querySelectorAll('[data-doc-jump]').forEach((el) => {
    el.addEventListener('click', () => {
      selectedDocsModel = (el as HTMLElement).dataset.docJump || null;
      renderDocsView();
    });
  });
  document.getElementById('docOpenSqlBtn')?.addEventListener('click', () => {
    if (activeNode?.filePath) {
      vscode.postMessage({ type: 'openFile', filePath: activeNode.filePath });
    }
  });
  document.getElementById('docPreviewBtn')?.addEventListener('click', () => {
    if (activeNode) {
      vscode.postMessage({ type: 'previewModel', modelName: activeNode.name });
    }
  });
  document.getElementById('docGenBtn')?.addEventListener('click', () => {
    if (activeNode) {
      vscode.postMessage({ type: 'generateDocs', modelName: activeNode.name });
    }
  });
}

function renderSlimCiView() {
  if (!graph) return;
  const ci = graph.slimCiReport;
  if (!ci || !ci.gitAvailable) {
    slimCiView.innerHTML = `<div class="ci-card"><h3>Slim CI (Git State Comparison)</h3><p style="color:var(--muted);font-size:12px;">Git repository not detected in this workspace. Initialize git to track modified models and breaking schema changes.</p></div>`;
    return;
  }

  const modHtml =
    ci.modifiedModels.length === 0
      ? '<div style="color:var(--muted);font-size:12px;">No modified dbt models in working tree.</div>'
      : ci.modifiedModels.map((m) => `<div class="ci-item"><span class="slim-badge slim-modified">MOD</span> <strong>${escapeHtml(m)}</strong></div>`).join('');

  const impHtml =
    ci.impactedModels.length === 0
      ? '<div style="color:var(--muted);font-size:12px;">No downstream impacted models.</div>'
      : ci.impactedModels.map((m) => `<div class="ci-item"><span class="slim-badge slim-impacted">IMP</span> ${escapeHtml(m)}</div>`).join('');

  const breakHtml =
    ci.breakingChanges.length === 0
      ? '<div style="color:var(--vscode-charts-green, #89d185);font-size:12px;">No breaking column removals detected vs git HEAD.</div>'
      : ci.breakingChanges
          .map(
            (b) => `<div class="ci-item" style="border-left:2px solid var(--vscode-editorError-foreground, #f14c4c);">
              <strong>${escapeHtml(b.model)}.${escapeHtml(b.column)}</strong>
              <div style="color:var(--muted);font-size:11px;">${escapeHtml(b.reason)} (impacts ${b.downstreamImpactCount} downstream models)</div>
            </div>`
          )
          .join('');

  slimCiView.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
      <h2 style="font-size:15px;">Slim CI &amp; Breaking Schema Diff (<code>state:modified+</code>)</h2>
      <button id="runSlimCiBtn" class="btn btn-primary" ${ci.modifiedModels.length === 0 ? 'disabled' : ''}>Run Modified+ (${ci.modifiedModels.length + ci.impactedModels.length} models)</button>
    </div>
    <div class="ci-grid">
      <div class="ci-card"><h3>Modified Models (${ci.modifiedModels.length})</h3>${modHtml}</div>
      <div class="ci-card"><h3>Downstream Impacted (${ci.impactedModels.length})</h3>${impHtml}</div>
      <div class="ci-card"><h3>Breaking Schema Changes (${ci.breakingChanges.length})</h3>${breakHtml}</div>
    </div>
  `;

  document.getElementById('runSlimCiBtn')?.addEventListener('click', () => {
    vscode.postMessage({ type: 'runSlimCi' });
  });
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
