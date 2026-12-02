import { ColumnEdge, ColumnNode, CrossProjectRef, SourceRef, TransformationType } from './types';

export interface ParsedModelResult {
  refs: string[];
  crossProjectRefs: CrossProjectRef[];
  sources: SourceRef[];
  materialization?: string;
  columns: ColumnNode[];
  columnEdges: ColumnEdge[];
}

interface TableRef {
  alias: string;
  target: string; // cte name, __dbt_ref__x, or __dbt_src__s__t
}

interface ColumnOrigin {
  model: string; // upstream model/source id or local cte
  column: string;
}

interface CteColumnInfo {
  name: string;
  origins: ColumnOrigin[];
  transformation: TransformationType;
  expression: string;
}

const SQL_KEYWORDS = new Set([
  'SELECT', 'FROM', 'WHERE', 'GROUP', 'ORDER', 'HAVING', 'LIMIT', 'OFFSET',
  'JOIN', 'INNER', 'LEFT', 'RIGHT', 'FULL', 'CROSS', 'ON', 'USING', 'UNION',
  'ALL', 'DISTINCT', 'AS', 'AND', 'OR', 'NOT', 'IN', 'IS', 'NULL', 'TRUE',
  'FALSE', 'CASE', 'WHEN', 'THEN', 'ELSE', 'END', 'CAST', 'BETWEEN', 'LIKE',
  'ILIKE', 'OVER', 'PARTITION', 'BY', 'ROWS', 'RANGE', 'ASC', 'DESC', 'WITH',
  'QUALIFY', 'WINDOW', 'VALUES', 'FETCH', 'FIRST', 'NEXT', 'ONLY', 'EXISTS',
]);

const AGG_FUNCTIONS = new Set([
  'SUM', 'COUNT', 'AVG', 'MIN', 'MAX', 'ARRAY_AGG', 'STRING_AGG', 'LISTAGG',
  'MEDIAN', 'STDDEV', 'VARIANCE', 'ANY_VALUE', 'BOOL_AND', 'BOOL_OR', 'COUNT_IF',
]);

export function extractRefsAndSources(rawSql: string): {
  refs: string[];
  crossProjectRefs: CrossProjectRef[];
  sources: SourceRef[];
  materialization?: string;
} {
  const refs = new Set<string>();
  const crossProjectRefs: CrossProjectRef[] = [];
  const sourcesMap = new Map<string, SourceRef>();

  const refRegex = /\{\{\s*ref\s*\(\s*(?:['"]([^'"]+)['"]\s*,\s*)?['"]([^'"]+)['"]\s*\)\s*\}\}/g;
  let match: RegExpExecArray | null;
  while ((match = refRegex.exec(rawSql)) !== null) {
    if (match[1]) {
      crossProjectRefs.push({ project: match[1], model: match[2] });
    }
    refs.add(match[2]);
  }

  const srcRegex = /\{\{\s*source\s*\(\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]+)['"]\s*\)\s*\}\}/g;
  while ((match = srcRegex.exec(rawSql)) !== null) {
    const id = `${match[1]}.${match[2]}`;
    sourcesMap.set(id, { sourceName: match[1], tableName: match[2], id });
  }

  let materialization: string | undefined;
  const matMatch = rawSql.match(/materialized\s*=\s*['"]([^'"]+)['"]/i);
  if (matMatch) {
    materialization = matMatch[1];
  }

  return {
    refs: Array.from(refs),
    crossProjectRefs,
    sources: Array.from(sourcesMap.values()),
    materialization,
  };
}

export function preprocessDbtSql(rawSql: string): string {
  let sql = rawSql;

  // Strip Jinja comments {# ... #}
  sql = sql.replace(/\{#[\s\S]*?#\}/g, ' ');

  // Strip SQL block comments /* ... */ and line comments -- ...
  sql = sql.replace(/\/\*[\s\S]*?\*\//g, ' ');
  sql = sql.replace(/--[^\r\n]*/g, ' ');

  // Replace {{ ref(...) }} with __dbt_ref__<model>
  sql = sql.replace(
    /\{\{\s*ref\s*\(\s*(?:['"][^'"]+['"]\s*,\s*)?['"]([^'"]+)['"]\s*\)\s*\}\}/g,
    (_, modelName) => `__dbt_ref__${modelName}`
  );

  // Replace {{ source('s', 't') }} with __dbt_src__<s>__<t>
  sql = sql.replace(
    /\{\{\s*source\s*\(\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]+)['"]\s*\)\s*\}\}/g,
    (_, s, t) => `__dbt_src__${s}__${t}`
  );

  // Strip {{ config(...) }} and other {{ ... }} expressions
  sql = sql.replace(/\{\{\s*config\s*\([\s\S]*?\)\s*\}\}/g, ' ');
  sql = sql.replace(/\{\{[\s\S]*?\}\}/g, '1');

  // Strip {% ... %} control tags while keeping inner SQL
  sql = sql.replace(/\{%[\s\S]*?%\}/g, ' ');

  return sql.replace(/\s+/g, ' ').trim();
}

/**
 * Splits a string by a delimiter only at parenthesis depth 0 and outside single/double quotes.
 */
function splitTopLevel(input: string, delimiterChar: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let start = 0;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    const prev = i > 0 ? input[i - 1] : '';

    if (ch === "'" && !inDouble && prev !== '\\') {
      inSingle = !inSingle;
    } else if (ch === '"' && !inSingle && prev !== '\\') {
      inDouble = !inDouble;
    } else if (!inSingle && !inDouble) {
      if (ch === '(') depth++;
      else if (ch === ')' && depth > 0) depth--;
      else if (ch === delimiterChar && depth === 0) {
        parts.push(input.slice(start, i).trim());
        start = i + 1;
      }
    }
  }
  const tail = input.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

/**
 * Finds the matching closing parenthesis index for the '(' at `openIdx`.
 */
function findMatchingParen(sql: string, openIdx: number): number {
  let depth = 0;
  let inSingle = false;
  let inDouble = false;

  for (let i = openIdx; i < sql.length; i++) {
    const ch = sql[i];
    const prev = i > 0 ? sql[i - 1] : '';
    if (ch === "'" && !inDouble && prev !== '\\') inSingle = !inSingle;
    else if (ch === '"' && !inSingle && prev !== '\\') inDouble = !inDouble;
    else if (!inSingle && !inDouble) {
      if (ch === '(') depth++;
      else if (ch === ')') {
        depth--;
        if (depth === 0) return i;
      }
    }
  }
  return -1;
}

/**
 * Finds a top-level keyword (depth 0, outside quotes) starting from `fromIdx`.
 */
function findTopLevelKeyword(sql: string, keyword: string, fromIdx = 0): number {
  const upper = sql.toUpperCase();
  const kwUpper = keyword.toUpperCase();
  let depth = 0;
  let inSingle = false;
  let inDouble = false;

  for (let i = fromIdx; i < sql.length; i++) {
    const ch = sql[i];
    const prev = i > 0 ? sql[i - 1] : '';
    if (ch === "'" && !inDouble && prev !== '\\') inSingle = !inSingle;
    else if (ch === '"' && !inSingle && prev !== '\\') inDouble = !inDouble;
    else if (!inSingle && !inDouble) {
      if (ch === '(') depth++;
      else if (ch === ')' && depth > 0) depth--;
      else if (depth === 0 && upper.startsWith(kwUpper, i)) {
        const beforeOk = i === 0 || !/[A-Z0-9_]/i.test(sql[i - 1]);
        const afterIdx = i + kwUpper.length;
        const afterOk = afterIdx >= sql.length || !/[A-Z0-9_]/i.test(sql[afterIdx]);
        if (beforeOk && afterOk) return i;
      }
    }
  }
  return -1;
}

function splitTopLevelUnion(sql: string): string[] {
  const branches: string[] = [];
  let start = 0;
  let idx = 0;
  while (idx < sql.length) {
    const unionIdx = findTopLevelKeyword(sql, 'UNION', idx);
    if (unionIdx === -1) break;
    branches.push(sql.slice(start, unionIdx).trim());
    let nextStart = unionIdx + 5;
    const rest = sql.slice(nextStart).trimStart();
    if (/^ALL\b/i.test(rest)) {
      nextStart = sql.indexOf(rest, nextStart) + 3;
    } else if (/^DISTINCT\b/i.test(rest)) {
      nextStart = sql.indexOf(rest, nextStart) + 8;
    }
    start = nextStart;
    idx = nextStart;
  }
  branches.push(sql.slice(start).trim());
  return branches.filter(Boolean);
}

function extractCtesAndMainQuery(sql: string): {
  ctes: { name: string; body: string }[];
  mainQuery: string;
} {
  const ctes: { name: string; body: string }[] = [];
  const trimmed = sql.trim().replace(/;+$/, '').trim();

  if (!/^WITH\b/i.test(trimmed)) {
    return { ctes, mainQuery: trimmed };
  }

  let pos = 4; // after WITH
  while (pos < trimmed.length) {
    while (pos < trimmed.length && /\s/.test(trimmed[pos])) pos++;
    // Optional RECURSIVE
    if (/^RECURSIVE\b/i.test(trimmed.slice(pos))) {
      pos += 9;
      while (pos < trimmed.length && /\s/.test(trimmed[pos])) pos++;
    }

    const nameMatch = trimmed.slice(pos).match(/^([a-zA-Z_][a-zA-Z0-9_]*)\s+AS\s*\(/i);
    if (!nameMatch) break;

    const cteName = nameMatch[1];
    const openParenIdx = pos + nameMatch[0].length - 1;
    const closeParenIdx = findMatchingParen(trimmed, openParenIdx);
    if (closeParenIdx === -1) break;

    const body = trimmed.slice(openParenIdx + 1, closeParenIdx).trim();
    ctes.push({ name: cteName, body });

    pos = closeParenIdx + 1;
    while (pos < trimmed.length && /\s/.test(trimmed[pos])) pos++;
    if (trimmed[pos] === ',') {
      pos++;
      continue;
    }
    break;
  }

  return {
    ctes,
    mainQuery: trimmed.slice(pos).trim(),
  };
}

function extractFromAndJoinTables(selectQuery: string): TableRef[] {
  const fromIdx = findTopLevelKeyword(selectQuery, 'FROM');
  if (fromIdx === -1) return [];

  let endIdx = selectQuery.length;
  for (const kw of ['WHERE', 'GROUP', 'HAVING', 'QUALIFY', 'ORDER', 'LIMIT', 'WINDOW', 'UNION']) {
    const kwIdx = findTopLevelKeyword(selectQuery, kw, fromIdx + 4);
    if (kwIdx !== -1 && kwIdx < endIdx) endIdx = kwIdx;
  }

  const fromClause = selectQuery.slice(fromIdx + 4, endIdx).trim();
  const tables: TableRef[] = [];

  // Match FROM/JOIN <table> [AS <alias>]
  const tablePattern =
    /(?:^|(?:,|\bJOIN)\s+)([a-zA-Z_][a-zA-Z0-9_.$]*)(?:\s+(?:AS\s+)?([a-zA-Z_][a-zA-Z0-9_]*))?/gi;

  let m: RegExpExecArray | null;
  while ((m = tablePattern.exec(fromClause)) !== null) {
    const target = m[1];
    if (SQL_KEYWORDS.has(target.toUpperCase())) continue;
    let alias: string | undefined = m[2];
    if (alias && SQL_KEYWORDS.has(alias.toUpperCase())) {
      alias = undefined;
    }
    tables.push({
      target,
      alias: alias || target,
    });
  }

  return tables;
}

function parseSelectClauseColumns(
  selectQuery: string,
  knownTableColumns: Record<string, string[]>
): CteColumnInfo[] {
  const selectIdx = findTopLevelKeyword(selectQuery, 'SELECT');
  if (selectIdx === -1) return [];

  let projStart = selectIdx + 6;
  const afterSelect = selectQuery.slice(projStart).trimStart();
  if (/^DISTINCT\b/i.test(afterSelect)) {
    projStart = selectQuery.indexOf(afterSelect, projStart) + 8;
  }

  const fromIdx = findTopLevelKeyword(selectQuery, 'FROM', projStart);
  const projStr = (fromIdx === -1 ? selectQuery.slice(projStart) : selectQuery.slice(projStart, fromIdx)).trim();
  if (!projStr) return [];

  const tables = extractFromAndJoinTables(selectQuery);
  const aliasToTarget = new Map<string, string>();
  for (const t of tables) {
    aliasToTarget.set(t.alias.toLowerCase(), t.target);
    aliasToTarget.set(t.target.toLowerCase(), t.target);
  }

  const items = splitTopLevel(projStr, ',');
  const results: CteColumnInfo[] = [];

  for (const item of items) {
    if (!item) continue;

    // Wildcard: * or alias.*
    const wildcardMatch = item.match(/^(?:([a-zA-Z_][a-zA-Z0-9_]*)\s*\.\s*)?\*$/);
    if (wildcardMatch) {
      const qual = wildcardMatch[1];
      const candidateTables = qual
        ? [aliasToTarget.get(qual.toLowerCase()) || qual]
        : tables.map((t) => t.target);

      for (const tbl of candidateTables) {
        const cols = knownTableColumns[tbl] || [];
        for (const c of cols) {
          results.push({
            name: c,
            origins: [{ model: tbl, column: c }],
            transformation: 'wildcard',
            expression: item,
          });
        }
      }
      continue;
    }

    // Extract alias and expression
    let expr = item;
    let colName = '';

    const asMatch = item.match(/^([\s\S]+?)\s+AS\s+["`]?([a-zA-Z_][a-zA-Z0-9_]*)["`]?\s*$/i);
    if (asMatch) {
      expr = asMatch[1].trim();
      colName = asMatch[2];
    } else {
      // Check implicit alias: `<expr> <ident>` where `<ident>` is not preceded by operator/dot
      const implicitMatch = item.match(/^([\s\S]+?)\s+["`]?([a-zA-Z_][a-zA-Z0-9_]*)["`]?\s*$/);
      if (
        implicitMatch &&
        !SQL_KEYWORDS.has(implicitMatch[2].toUpperCase()) &&
        !/[+\-*/|(,]$/.test(implicitMatch[1].trim())
      ) {
        expr = implicitMatch[1].trim();
        colName = implicitMatch[2];
      } else {
        // Bare column like `u.email` or `email`
        const bareMatch = item.match(/^(?:[a-zA-Z_][a-zA-Z0-9_]*\.)?["`]?([a-zA-Z_][a-zA-Z0-9_]*)["`]?\s*$/);
        colName = bareMatch ? bareMatch[1] : item.replace(/[^a-zA-Z0-9_]/g, '_').slice(0, 40);
      }
    }

    // Identify column references inside `expr`
    const origins = extractColumnOriginsFromExpr(expr, tables, aliasToTarget, knownTableColumns);
    const transformation = classifyTransformation(expr, origins);

    results.push({
      name: colName,
      origins,
      transformation,
      expression: expr,
    });
  }

  return results;
}

function extractColumnOriginsFromExpr(
  expr: string,
  tables: TableRef[],
  aliasToTarget: Map<string, string>,
  knownTableColumns: Record<string, string[]>
): ColumnOrigin[] {
  // Remove string literals before scanning identifiers
  const stripped = expr.replace(/'[^']*'/g, ' ');
  const origins: ColumnOrigin[] = [];
  const seen = new Set<string>();

  // 1. Qualified references: alias.col
  const qualRegex = /\b([a-zA-Z_][a-zA-Z0-9_]*)\s*\.\s*([a-zA-Z_][a-zA-Z0-9_]*)\b/g;
  let m: RegExpExecArray | null;
  const coveredSpans: [number, number][] = [];

  while ((m = qualRegex.exec(stripped)) !== null) {
    coveredSpans.push([m.index, m.index + m[0].length]);
    const qual = m[1];
    const col = m[2];
    const target = aliasToTarget.get(qual.toLowerCase()) || qual;
    const key = `${target}::${col}`;
    if (!seen.has(key)) {
      seen.add(key);
      origins.push({ model: target, column: col });
    }
  }

  // 2. Unqualified identifiers (not followed by '(' and not SQL keywords)
  const identRegex = /\b([a-zA-Z_][a-zA-Z0-9_]*)\b/g;
  while ((m = identRegex.exec(stripped)) !== null) {
    const idx = m.index;
    const ident = m[1];
    if (coveredSpans.some(([s, e]) => idx >= s && idx <= e)) continue;
    if (SQL_KEYWORDS.has(ident.toUpperCase())) continue;

    // Skip function calls like SUM(x)
    const after = stripped.slice(idx + ident.length).trimStart();
    if (after.startsWith('(')) continue;

    // Resolve against tables
    let resolvedTarget: string | undefined;
    if (tables.length === 1) {
      resolvedTarget = tables[0].target;
    } else if (tables.length > 1) {
      for (const t of tables) {
        const cols = knownTableColumns[t.target] || [];
        if (cols.some((c) => c.toLowerCase() === ident.toLowerCase())) {
          resolvedTarget = t.target;
          break;
        }
      }
      if (!resolvedTarget) {
        resolvedTarget = tables[0].target;
      }
    }

    if (resolvedTarget) {
      const key = `${resolvedTarget}::${ident}`;
      if (!seen.has(key)) {
        seen.add(key);
        origins.push({ model: resolvedTarget, column: ident });
      }
    }
  }

  return origins;
}

function classifyTransformation(expr: string, origins: ColumnOrigin[]): TransformationType {
  const trimmed = expr.trim();
  if (origins.length === 0) {
    return 'literal';
  }

  // Check if bare direct column reference (e.g. `a.col` or `col`)
  if (/^(?:[a-zA-Z_][a-zA-Z0-9_]*\.)?["`]?[a-zA-Z_][a-zA-Z0-9_]*["`]?$/.test(trimmed)) {
    return 'direct';
  }

  // Check aggregate functions
  const funcRegex = /\b([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/g;
  let m: RegExpExecArray | null;
  while ((m = funcRegex.exec(trimmed)) !== null) {
    if (AGG_FUNCTIONS.has(m[1].toUpperCase())) {
      return 'aggregated';
    }
  }

  return 'computed';
}

function tokenToExternalModelId(token: string): string | null {
  if (token.startsWith('__dbt_ref__')) {
    return token.slice('__dbt_ref__'.length);
  }
  if (token.startsWith('__dbt_src__')) {
    const rest = token.slice('__dbt_src__'.length);
    const sep = rest.indexOf('__');
    if (sep !== -1) {
      return `${rest.slice(0, sep)}.${rest.slice(sep + 2)}`;
    }
  }
  return null;
}

/**
 * Parses a dbt model SQL string and resolves its column-level lineage against known upstream columns.
 */
export function parseDbtModelSql(
  modelName: string,
  rawSql: string,
  upstreamColumnsByModel: Record<string, string[]> = {}
): ParsedModelResult {
  const { refs, crossProjectRefs, sources, materialization } = extractRefsAndSources(rawSql);
  const cleanSql = preprocessDbtSql(rawSql);

  // Build lookup including __dbt_ref__<name> and __dbt_src__<s>__<t>
  const knownTableColumns: Record<string, string[]> = {};
  for (const [mId, cols] of Object.entries(upstreamColumnsByModel)) {
    knownTableColumns[mId] = cols;
    if (mId.includes('.')) {
      const [s, t] = mId.split('.', 2);
      knownTableColumns[`__dbt_src__${s}__${t}`] = cols;
    } else {
      knownTableColumns[`__dbt_ref__${mId}`] = cols;
    }
  }

  const { ctes, mainQuery } = extractCtesAndMainQuery(cleanSql);
  const cteColumnsMap = new Map<string, Map<string, CteColumnInfo>>();

  for (const cte of ctes) {
    const branches = splitTopLevelUnion(cte.body);
    const branchCols = branches.map((b) => parseSelectClauseColumns(b, knownTableColumns));
    const merged = mergeUnionBranches(branchCols);

    const colMap = new Map<string, CteColumnInfo>();
    for (const c of merged) {
      colMap.set(c.name.toLowerCase(), c);
    }
    cteColumnsMap.set(cte.name.toLowerCase(), colMap);
    knownTableColumns[cte.name] = merged.map((c) => c.name);
  }

  const mainBranches = splitTopLevelUnion(mainQuery);
  const mainBranchCols = mainBranches.map((b) => parseSelectClauseColumns(b, knownTableColumns));
  const finalCols = mergeUnionBranches(mainBranchCols);

  const columns: ColumnNode[] = [];
  const columnEdges: ColumnEdge[] = [];
  const edgeKeys = new Set<string>();

  for (const col of finalCols) {
    const resolved = resolveOriginsThroughCtes(col, cteColumnsMap);

    columns.push({
      name: col.name,
      expression: col.expression,
      transformation: col.transformation,
    });

    for (const origin of resolved.origins) {
      const extModel = tokenToExternalModelId(origin.model);
      if (!extModel) continue;

      const key = `${extModel}.${origin.column}->${modelName}.${col.name}`;
      if (edgeKeys.has(key)) continue;
      edgeKeys.add(key);

      columnEdges.push({
        id: key,
        fromModel: extModel,
        fromColumn: origin.column,
        toModel: modelName,
        toColumn: col.name,
        transformation: col.transformation,
        expression: col.expression,
      });
    }
  }

  return {
    refs,
    crossProjectRefs,
    sources,
    materialization,
    columns,
    columnEdges,
  };
}

function mergeUnionBranches(branches: CteColumnInfo[][]): CteColumnInfo[] {
  if (branches.length === 0) return [];
  if (branches.length === 1) return branches[0];

  const base = branches[0].map((c) => ({
    ...c,
    origins: [...c.origins],
  }));

  for (let b = 1; b < branches.length; b++) {
    const other = branches[b];
    for (let i = 0; i < Math.min(base.length, other.length); i++) {
      base[i].origins.push(...other[i].origins);
    }
  }
  return base;
}

function resolveOriginsThroughCtes(
  col: CteColumnInfo,
  cteColumnsMap: Map<string, Map<string, CteColumnInfo>>,
  visited = new Set<string>()
): { origins: ColumnOrigin[] } {
  const resolved: ColumnOrigin[] = [];

  for (const origin of col.origins) {
    const cteMap = cteColumnsMap.get(origin.model.toLowerCase());
    if (!cteMap) {
      resolved.push(origin);
      continue;
    }

    const visitKey = `${origin.model.toLowerCase()}.${origin.column.toLowerCase()}`;
    if (visited.has(visitKey)) continue;
    visited.add(visitKey);

    const cteCol = cteMap.get(origin.column.toLowerCase());
    if (!cteCol) continue;

    const deeper = resolveOriginsThroughCtes(cteCol, cteColumnsMap, visited);
    resolved.push(...deeper.origins);
  }

  return { origins: resolved };
}
