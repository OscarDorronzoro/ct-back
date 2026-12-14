import { sql, type SQL, type SQLWrapper } from 'drizzle-orm';

export default function unaccentIlike(column: SQLWrapper, pattern: string): SQL {
  return sql`unaccent(${column}) ILIKE unaccent(${pattern})`;
}
