import { runFusionCliCommand } from './fusionCliBridge';

export interface ColumnProfile {
  name: string;
  totalCount: number;
  nullCount: number;
  nullPct: number;
  distinctCount: number;
  min?: string;
  max?: string;
}

export interface ModelPreviewResult {
  modelName: string;
  success: boolean;
  rows: Record<string, unknown>[];
  profiles: ColumnProfile[];
  errorMessage?: string;
}

export function profileRows(rows: Record<string, unknown>[]): ColumnProfile[] {
  if (rows.length === 0) return [];
  const colNames = Object.keys(rows[0]);

  return colNames.map((name) => {
    let nullCount = 0;
    const distinct = new Set<string>();
    const nonNullValues: (string | number)[] = [];

    for (const row of rows) {
      const val = row[name];
      if (val === null || val === undefined || val === '') {
        nullCount++;
      } else {
        distinct.add(String(val));
        if (typeof val === 'number' || typeof val === 'string') {
          nonNullValues.push(val);
        } else {
          nonNullValues.push(String(val));
        }
      }
    }

    let min: string | undefined;
    let max: string | undefined;
    if (nonNullValues.length > 0) {
      const allNumbers = nonNullValues.every((v) => typeof v === 'number');
      if (allNumbers) {
        const nums = nonNullValues as number[];
        min = String(Math.min(...nums));
        max = String(Math.max(...nums));
      } else {
        const strs = nonNullValues.map(String).sort();
        min = strs[0];
        max = strs[strs.length - 1];
      }
    }

    return {
      name,
      totalCount: rows.length,
      nullCount,
      nullPct: Math.round((nullCount / rows.length) * 100),
      distinctCount: distinct.size,
      min,
      max,
    };
  });
}

export async function runLocalModelPreview(
  cliPath: string,
  projectRoot: string,
  modelName: string,
  limit = 50
): Promise<ModelPreviewResult> {
  const res = await runFusionCliCommand(
    cliPath,
    ['show', '--select', modelName, '--limit', String(limit), '--output', 'json'],
    projectRoot
  );

  if (!res.success) {
    return {
      modelName,
      success: false,
      rows: [],
      profiles: [],
      errorMessage: res.stderr || res.stdout || 'dbt show failed',
    };
  }

  try {
    // dbt show --output json may emit log lines before the JSON payload
    const jsonStart = res.stdout.indexOf('{');
    const arrayStart = res.stdout.indexOf('[');
    let parsed: unknown;
    if (arrayStart !== -1 && (jsonStart === -1 || arrayStart < jsonStart)) {
      parsed = JSON.parse(res.stdout.slice(arrayStart));
    } else if (jsonStart !== -1) {
      parsed = JSON.parse(res.stdout.slice(jsonStart));
    }

    let rows: Record<string, unknown>[] = [];
    if (Array.isArray(parsed)) {
      rows = parsed as Record<string, unknown>[];
    } else if (parsed && typeof parsed === 'object') {
      const obj = parsed as { preview?: unknown; show?: unknown };
      if (Array.isArray(obj.show)) {
        rows = obj.show as Record<string, unknown>[];
      } else if (Array.isArray(obj.preview)) {
        rows = obj.preview as Record<string, unknown>[];
      }
    }

    return {
      modelName,
      success: true,
      rows,
      profiles: profileRows(rows),
    };
  } catch (err: unknown) {
    return {
      modelName,
      success: false,
      rows: [],
      profiles: [],
      errorMessage: `Failed to parse dbt show JSON output: ${
        err instanceof Error ? err.message : String(err)
      }`,
    };
  }
}
