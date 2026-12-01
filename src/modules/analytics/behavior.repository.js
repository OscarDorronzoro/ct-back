import { sql, desc } from 'drizzle-orm';

import db from '../../shared/db/drizzle';
import { mlRuns } from './dw.schema';

// Results of the machine learning models (../ctml) for one cow
const behaviorRepository = {
  // Days of the cow between from and to (dates 'YYYY-MM-DD', inclusive) with a behavior or an
  // anomaly result. A day can have its behavior without an anomaly result (incomplete day, not
  // enough history) and the other way around.
  async findCowDays(cowId, from, to) {
    const { rows } = await db.execute(sql`
      SELECT to_char(coalesce(b.date_key, a.date_key), 'YYYY-MM-DD') AS date,
        b.resting_min, b.grazing_min, b.walking_min, b.observed_min,
        a.score, a.is_anomaly, a.reasons
      FROM (SELECT * FROM dw.fact_behavior_daily
            WHERE cow_id = ${cowId} AND date_key BETWEEN ${from}::date AND ${to}::date) b
      FULL JOIN (SELECT * FROM dw.fact_activity_anomaly
            WHERE cow_id = ${cowId} AND date_key BETWEEN ${from}::date AND ${to}::date) a
        ON a.date_key = b.date_key
      ORDER BY 1`);

    return rows;
  },

  async findLastRun() {
    const [run] = await db.select().from(mlRuns).orderBy(desc(mlRuns.finishedAt)).limit(1);

    return run ?? null;
  },
};

export default behaviorRepository;
