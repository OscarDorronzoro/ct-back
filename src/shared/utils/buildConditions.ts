import {
  eq, gt, gte, lt, lte, inArray, isNull, isNotNull, type Column, type SQL,
} from 'drizzle-orm';

export type Operator = 'eq' | 'lt' | 'lte' | 'gt' | 'gte' | 'in' | 'isNull' | 'isNotNull';

// { column: { operator: value } }, e.g. { collarId: { eq: 3 }, deletedAt: { isNull: true } }
export type Where = Record<string, Partial<Record<Operator, unknown>>>;

function condition(column: Column, op: string, value: unknown): SQL | null {
  switch (op) {
    case 'eq': return eq(column, value);
    case 'lt': return lt(column, value);
    case 'lte': return lte(column, value);
    case 'gt': return gt(column, value);
    case 'gte': return gte(column, value);
    case 'in': return inArray(column, value as unknown[]);
    case 'isNull': return value ? isNull(column) : null;
    case 'isNotNull': return value ? isNotNull(column) : null;
    default: throw new Error(`Operator not implemented: ${op}`);
  }
}

// The conditions of `where` on the columns of a table (to AND them)
export default function buildConditions(schema: object, where: Where = {}): SQL[] {
  const columns = schema as Record<string, Column | undefined>;

  return Object.entries(where).flatMap(([columnName, filter]) => {
    const column = columns[columnName];

    if (!column) {
      throw new Error(`Unknown filter field: ${columnName}`);
    }

    return Object.entries(filter)
      .map(([op, value]) => condition(column, op, value))
      .filter((c): c is SQL => c !== null);
  });
}
