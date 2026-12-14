import collarRepository from './collar.repository';
import collarService from './collar.service';
import cowService from '../livestock/cow.service';
import cowRepository from '../livestock/cow.repository';
import eventRepository from '../telemetry/event.repository';
import { EVENT_TYPE_NAMES } from '../telemetry/rf.constants';

function collarController() {
  async function get(req, res, next) {
    try {
      const { collarId } = req.validated.params;

      const collar = await collarRepository.findById(collarId);

      if (!collar) {
        return res.status(404)
          .json({ error: 'Collar not found' });
      }

      // The cow that wears it now
      const cow = await cowRepository.findByCurrentCollar(collarId);

      return res.status(200)
        .json({ ...collar, cow: cow && { id: cow.id, alias: cow.alias, earTag: cow.earTag } });
    } catch (err) {
      return next(err);
    }
  }

  async function putCow(req, res, next) {
    try {
      const { collarId } = req.validated.params;
      const cow = await cowService.setCollarCow(collarId, req.validated.body.cowId, req.user.sub);

      return res.status(200)
        .json({ cow: cow && { id: cow.id, alias: cow.alias, earTag: cow.earTag } });
    } catch (err) {
      return next(err);
    }
  }

  async function getAll(req, res, next) {
    try {
      const collars = await collarRepository.findAll();

      return res.status(200)
        .json(collars);
    } catch (err) {
      return next(err);
    }
  }

  async function post(req, res, next) {
    try {
      // { code?, mac?, firmwareVersion?, description? }, normalized
      const values = { ...req.validated.body };

      const collarCreated = await collarService.create(values);

      return res.status(201)
        .json({ collar: collarCreated });
    } catch (err) {
      return next(err);
    }
  }

  async function put(req, res, next) {
    const { collarId } = req.validated.params;

    try {
      const values = { ...req.validated.body };

      values.updatedAt = new Date();

      const collar = await collarService.update(collarId, values);

      if (!collar) {
        return res.status(404)
          .json({ error: 'Collar not found' });
      }

      return res.status(200)
        .json({ collar });
    } catch (err) {
      return next(err);
    }
  }

  async function del(req, res, next) {
    const { collarId } = req.validated.params;

    try {
      const collar = await collarService.delete(collarId);

      if (!collar) {
        return res.status(404)
          .json({ error: 'Collar not found' });
      }

      return res.status(204).send();
    } catch (err) {
      return next(err);
    }
  }

  // Latest events of the collar (boot, diag, battery, OTA...), with the name of their type
  async function getEvents(req, res, next) {
    try {
      const { collarId } = req.validated.params;
      const { limit } = req.validated.query;

      if (!await collarRepository.findById(collarId)) {
        return res.status(404)
          .json({ error: 'Collar not found' });
      }

      const events = await eventRepository.findByCollar(collarId, limit);

      return res.status(200)
        .json(events.map(({ eventTypeId, ...event }) => ({
          ...event,
          type: EVENT_TYPE_NAMES[eventTypeId] ?? String(eventTypeId),
        })));
    } catch (err) {
      return next(err);
    }
  }

  return {
    get,
    putCow,
    getEvents,
    getAll,
    post,
    put,
    del,
  };
}

export default collarController;
