// Days of the dw are days of the farm, whatever the time zone of the server
export const FARM_TIMEZONE = 'America/Argentina/Buenos_Aires';

const dayFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: FARM_TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit',
});

// Date -> 'YYYY-MM-DD' of the farm
export const farmDateKey = (date) => dayFormat.format(date);

// Measures compared by the anomaly model of ctml (fact_activity_anomaly.reasons[].feature), and how
// a deviation of each one reads for the producer
export const ANOMALY_FEATURES = {
  distance_per_hour: { high: 'Caminó más que lo habitual', low: 'Caminó menos que lo habitual' },
  moving_share: { high: 'Más tiempo en movimiento', low: 'Menos tiempo en movimiento' },
  resting_share: { high: 'Más tiempo de descanso', low: 'Menos tiempo de descanso' },
  grazing_share: { high: 'Más tiempo de pastoreo', low: 'Menos tiempo de pastoreo' },
  walking_share: { high: 'Más tiempo de desplazamiento', low: 'Menos tiempo de desplazamiento' },
};

// Text of a reason of the model ({ feature, direction }), or the feature if it is a new one
export const anomalyReasonLabel = ({ feature, direction }) => ANOMALY_FEATURES[feature]?.[direction]
  ?? feature;
