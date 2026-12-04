export type DbtLayer = 'source' | 'staging' | 'intermediate' | 'mart' | 'other';

export type TransformationType =
  | 'source'
  | 'direct'
  | 'computed'
  | 'aggregated'
  | 'wildcard'
  | 'literal';

export interface ColumnNode {
  name: string;
  dataType?: string;
  description?: string;
  tests?: string[];
  expression?: string;
  transformation: TransformationType;
}

export interface SourceRef {
  sourceName: string;
  tableName: string;
  id: string;
}

export interface CrossProjectRef {
  project: string;
  model: string;
}

export type SlimCiStatus = 'modified' | 'impacted' | 'unchanged';

export interface DbtNode {
  id: string;
  name: string;
  type: 'model' | 'source';
  layer: DbtLayer;
  projectName?: string;
  filePath?: string;
  sql?: string;
  schema?: string;
  database?: string;
  description?: string;
  materialization?: string;
  columns: ColumnNode[];
  refs: string[];
  crossProjectRefs?: CrossProjectRef[];
  sources: SourceRef[];
  slimCiStatus?: SlimCiStatus;
}

export interface BreakingColumnChange {
  model: string;
  column: string;
  reason: string;
  downstreamImpactCount: number;
}

export interface SlimCiReport {
  modifiedModels: string[];
  impactedModels: string[];
  breakingChanges: BreakingColumnChange[];
  addedColumns: { model: string; column: string }[];
  gitAvailable: boolean;
}

export interface ModelEdge {
  id: string;
  from: string;
  to: string;
}

export interface ColumnEdge {
  id: string;
  fromModel: string;
  fromColumn: string;
  toModel: string;
  toColumn: string;
  transformation: TransformationType;
  expression?: string;
}

export interface DbtProjectGraph {
  projectName: string;
  projects?: string[];
  projectRoot: string;
  fusionCliAvailable: boolean;
  fusionVersion?: string;
  nodes: Record<string, DbtNode>;
  modelEdges: ModelEdge[];
  columnEdges: ColumnEdge[];
  slimCiReport?: SlimCiReport;
  lastScannedAt: string;
}

export interface InvolvedColumn {
  model: string;
  column: string;
  role: 'upstream' | 'target' | 'downstream';
  transformation?: TransformationType;
  expression?: string;
}

export interface ColumnLineageTrace {
  targetModel: string;
  targetColumn: string;
  upstreamEdges: ColumnEdge[];
  downstreamEdges: ColumnEdge[];
  involvedNodes: string[];
  involvedColumns: InvolvedColumn[];
}
