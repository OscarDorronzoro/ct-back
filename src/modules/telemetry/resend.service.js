import db from '../../shared/db/drizzle';
import rawRfMessageRepository from './rawRfMessage.repository';
import collarRepository from '../devices/collar.repository';
import commandRepository from '../devices/command.repository';
import commandService from '../devices/command.service';

import logger from '../../shared/utils/logger';
import { FACTORY_PARAMS } from '../devices/collarParams.constants';
import { findGaps, MAX_GAP_MS } from './resend.util';

// A gap already asked for is not asked again (the collar keeps its frames 3 h)
const ASKED_WINDOW_MS = 3 * 60 * 60 * 1000;

// Below its low battery threshold the collar saves energy: nothing is asked of it. (Which frame
// was lost can't be known, so the priority of fence events, boot, OTA and program state over
// positions can't be applied: a collar with normal battery gets every gap asked for.)
function batteryNormal(collar, voltage) {
  const low = collar.params?.batteryLow ?? FACTORY_PARAMS.batteryLow;
  return voltage == null || voltage * 1000 >= low;
}

const resendService = {

  // Asks each collar, with a resend command, for the frames it sent that no gateway got
  // (resend.util). Returns how many commands were created.
  async requestMissing(now = Date.now()) {
    const frames = await rawRfMessageRepository.findRecentFrames(new Date(now - 2 * MAX_GAP_MS));
    const byCode = new Map();
    frames.forEach((f) => byCode.set(f.collarCode, [...(byCode.get(f.collarCode) ?? []), f]));

    const gapsByCode = new Map();
    byCode.forEach((list, code) => {
      const gaps = findGaps(list, now);
      if (gaps.length > 0) {
        gapsByCode.set(code, { gaps, voltage: list.findLast((f) => f.voltage != null)?.voltage });
      }
    });

    if (gapsByCode.size === 0) {
      return 0;
    }

    return db.transaction(async (tx) => {
      const collars = await collarRepository.findByCodes([...gapsByCode.keys()], tx);
      const asked = await commandRepository.findRecentPayloads(
        collars.map((c) => c.id),
        'resend',
        new Date(now - ASKED_WINDOW_MS),
        tx,
      );
      const askedKeys = new Set(asked.map((a) => `${a.collarId}:${a.payload?.after}`));

      let created = 0;
      // eslint-disable-next-line no-restricted-syntax
      for (const collar of collars) {
        const { gaps, voltage } = gapsByCode.get(collar.code);
        // eslint-disable-next-line no-continue
        if (!batteryNormal(collar, voltage)) continue;

        // eslint-disable-next-line no-restricted-syntax
        for (const gap of gaps) {
          if (!askedKeys.has(`${collar.id}:${gap.after}`)) {
            // eslint-disable-next-line no-await-in-loop
            await commandService.createForCollar(collar.id, 'resend', gap, tx);
            created += 1;
          }
        }
      }

      if (created > 0) {
        logger.info({ message: 'Resend requested', commands: created });
      }

      return created;
    });
  },

};

export default resendService;
