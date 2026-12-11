import rawRfMessageRepository from './rawRfMessage.repository';
import collarRepository from '../devices/collar.repository';
import rawRfMessageService from './rawRfMessage.service';
import collarService from '../devices/collar.service';
import commandService from '../devices/command.service';
import firmwareService, { FIRMWARE_DIR } from '../devices/firmware.service';
import gatewayRepository from './gateway.repository';

import logger from '../../shared/utils/logger';
import { INTEGRITY, MESSAGE_TYPES } from './rf.constants';

const MAC_REGEX = /^[0-9a-f]{12}$/;

function rawRfMessageController() {
  async function get(req, res, next) {
    try {
      const { dateFrom, dateTo, order } = req.validated.query;

      // By date (the id breaks ties: the reception order), whatever index the database uses
      const rawRfMessages = await rawRfMessageRepository.findAll({
        where: {
          recordedAt: {
            lt: dateTo,
            gte: dateFrom,
          },
        },
        orderBy: [
          { field: 'recordedAt', direction: order },
          { field: 'id', direction: order },
        ],
      });

      return res.json(rawRfMessages);
    } catch (err) {
      return next(err);
    }
  }

  async function post(req, res, next) {
    try {
      // A duplicate (heard by another gateway too) is stored already processed
      const raw = await rawRfMessageService.store(req.validated.body, req.gateway.id);

      // Downlink: the code for a collar that joined, the cancellations, and whether to poll for the
      // commands of the collar (pollAfter). Collars with old firmware (gateway without message
      // types), a damaged frame or a frame forwarded by a repeater don't receive commands.
      let downlink = { commands: [], cancel: [], pollAfter: null };
      const { queueFree } = req.validated.body;

      try {
        if (Number.isInteger(queueFree)) {
          await gatewayRepository.setQueueFree(req.gateway.id, queueFree);
        }

        let collar = null;
        let join = false;

        const canReceive = raw.type
          && (raw.integrity === INTEGRITY.OK || raw.integrity === INTEGRITY.REPAIRED);
        const mac = raw.data?.mac;

        if (canReceive && raw.type === MESSAGE_TYPES.JOIN && MAC_REGEX.test(mac)) {
          collar = await collarService.join(mac);
          join = true;
        } else if (canReceive && raw.collarCode) {
          collar = await collarRepository.findByCode(raw.collarCode);
        }

        // Through a repeater the collar can't get its code (it joins again until a gateway hears it
        // directly), but it's registered
        const relayed = raw.relayId != null;
        downlink = await commandService.getForMessage(collar, req.gateway, { join, relayed });
      } catch (err) {
        // The message is already stored: commands will be delivered on the next one
        logger.error({
          message: 'Failed to get commands for the gateway',
          rawRfMessage: raw.id,
          error: err,
        });
      }

      return res.status(202) // 202 Accepted. The request has been received but not yet acted upon
        .json({
          rawRfMessage: raw.id,
          status: raw.invalidReasonId === 0 ? 'queued' : 'invalid',
          invalidReasonId: raw.invalidReasonId,
          commands: downlink.commands,
          cancel: downlink.cancel,
          pollAfter: downlink.pollAfter,
        });
    } catch (err) {
      return next(err);
    }
  }

  // Results of the commands handed to the gateway: { results: [{ id, result }] }
  async function postResults(req, res, next) {
    try {
      const result = await commandService.reportResults(req.validated.body.results, req.gateway.id);

      return res.status(200)
        .json(result);
    } catch (err) {
      return next(err);
    }
  }

  // The gateway asks for the commands of the collars it serves: after the pollAfter of a response,
  // or whenever it has room in its queue
  async function pollCommands(req, res, next) {
    try {
      const { queueFree } = req.validated.body;

      await gatewayRepository.setQueueFree(req.gateway.id, queueFree);
      const downlink = await commandService.getForPoll(req.gateway, { queueFree });

      return res.status(200)
        .json(downlink);
    } catch (err) {
      return next(err);
    }
  }

  // Firmware binary for the gateway, which serves it to the collars over WiFi. ?boardVersion: the
  // board of the collar (gateways before boards don't send it: the prototype)
  async function getFirmware(req, res, next) {
    try {
      const { code } = req.validated.params;
      const { boardVersion } = req.validated.query;

      const firmware = await firmwareService.getFile(code, boardVersion);

      if (!firmware) {
        return res.status(404)
          .json({ error: 'Firmware not found' });
      }

      res.set({
        'Content-Type': 'application/octet-stream',
        'X-Firmware-Code': firmware.code,
        'X-Firmware-Version': firmware.version,
        'X-Firmware-Board': String(firmware.boardVersion),
        'X-Firmware-MD5': firmware.md5,
        'X-Firmware-SHA256': firmware.sha256,
      });

      // root: Express resolves the name inside the folder and rejects anything outside it
      return res.sendFile(firmware.filename, { root: FIRMWARE_DIR });
    } catch (err) {
      return next(err);
    }
  }

  return {
    get, post, postResults, pollCommands, getFirmware,
  };
}

export default rawRfMessageController;
