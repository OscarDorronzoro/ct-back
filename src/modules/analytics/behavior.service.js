import behaviorRepository from './behavior.repository';
import { farmDateKey, anomalyReasonLabel } from './analytics.constants';

const DAY_MS = 24 * 60 * 60 * 1000;

const toNumber = (value) => (value === null || value === undefined ? null : Number(value));

function toDay(row) {
  const hasBehavior = row.observed_min !== null;
  const hasAnomaly = row.is_anomaly !== null;

  return {
    date: row.date,
    behavior: hasBehavior ? {
      restingMin: toNumber(row.resting_min),
      grazingMin: toNumber(row.grazing_min),
      walkingMin: toNumber(row.walking_min),
      observedMin: toNumber(row.observed_min),
    } : null,
    // Only the complete days of a cow with enough history are compared
    anomaly: hasAnomaly ? {
      isAnomaly: row.is_anomaly,
      score: toNumber(row.score),
      // The strongest deviation first
      reasons: [...(row.reasons ?? [])]
        .sort((a, b) => Math.abs(b.z) - Math.abs(a.z))
        .map((reason) => ({ ...reason, label: anomalyReasonLabel(reason) })),
    } : null,
  };
}

const behaviorService = {
  // Behavior and anomalies of the cow in the last `days` days of the farm (today included), and
  // the last run of the models (results are as of that run)
  async getCowBehavior(cowId, days, now = new Date()) {
    const to = farmDateKey(now);
    const from = farmDateKey(new Date(now.getTime() - (days - 1) * DAY_MS));

    const [rows, run] = await Promise.all([
      behaviorRepository.findCowDays(cowId, from, to),
      behaviorRepository.findLastRun(),
    ]);

    return {
      from,
      to,
      days: rows.map(toDay),
      lastRun: run && {
        finishedAt: run.finishedAt,
        ok: !run.error,
      },
    };
  },
};

export default behaviorService;
