import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';

import logger from '../utils/logger';

const {
  DB_NAME,
  DB_USERNAME,
  DB_PASSWORD,
  DB_HOST,
  DB_PORT = 5432,
} = process.env;

const pool = new Pool({
  connectionString: `postgres://${DB_USERNAME}:${DB_PASSWORD}@${DB_HOST}:${DB_PORT}/${DB_NAME}`,
});

pool.on('error', (err) => {
  logger.error({
    message: 'Caught unexpected PostgreSQL pool error on drizzle.js',
    error: err,
  });
});

const db = drizzle(pool);

export type Db = typeof db;
// A transaction, or the database itself: what the repositories take as `tx`
export type Executor = Db | Parameters<Parameters<Db['transaction']>[0]>[0];

export default db;
