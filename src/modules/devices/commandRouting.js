import { computeSignalStrength } from '../telemetry/rawRfMessage.util';

// A gateway is told to poll this long after hearing a collar with commands, and the server hands
// them only once the collar's latest reception is older than COMMAND_SETTLE_MS: by then every
// gateway that heard the transmission has posted it, and the best one can be chosen.
export const POLL_AFTER_S = 30;
export const COMMAND_SETTLE_MS = 20 * 1000;
// A command handed to a gateway that hasn't heard the collar for this long goes to another one
export const REASSIGN_AFTER_MS = 30 * 60 * 1000;
// The signal of each gateway is the average of its receptions of the collar in this window
export const SIGNAL_WINDOW_MS = 60 * 60 * 1000;
// The gateway that served the collar last keeps it unless another one is better by this much
// (signal strength 0..100): the collar doesn't jump between gateways that hear it about the same
export const SIGNAL_MARGIN = 10;

// receptions: [{ gatewayId, rssi, snr }] of one collar. lastGatewayId: the one that served it last.
// Returns the gateway that should serve it, or null if none heard it.
export function chooseGateway(receptions, lastGatewayId) {
  const totals = new Map();

  receptions.forEach(({ gatewayId, rssi, snr }) => {
    const total = totals.get(gatewayId) ?? { sum: 0, count: 0 };
    // A reception without signal values counts as the weakest
    total.sum += computeSignalStrength(rssi, snr) ?? 0;
    total.count += 1;
    totals.set(gatewayId, total);
  });

  if (totals.size === 0) {
    return null;
  }

  const averages = [...totals].map(([gatewayId, { sum, count }]) => ({
    gatewayId, signal: sum / count,
  }));
  // The strongest; on a tie, the lowest id, so every poll chooses the same one
  const best = averages.reduce((a, b) => (
    b.signal > a.signal || (b.signal === a.signal && b.gatewayId < a.gatewayId) ? b : a
  ));
  const last = averages.find((a) => a.gatewayId === lastGatewayId);

  return last && last.signal >= best.signal - SIGNAL_MARGIN ? last.gatewayId : best.gatewayId;
}
