import fenceProgramService from './fenceProgram.service';

function fenceProgramController() {
  async function get(req, res, next) {
    try {
      return res.json(await fenceProgramService.get(req.validated.params.groupId));
    } catch (err) {
      return next(err);
    }
  }

  async function put(req, res, next) {
    try {
      const result = await fenceProgramService.saveDraft(
        req.validated.params.groupId,
        req.validated.body,
        req.user.sub,
      );
      return res.json(result);
    } catch (err) {
      return next(err);
    }
  }

  async function preview(req, res, next) {
    try {
      return res.json(await fenceProgramService.preview(
        req.validated.params.groupId,
        req.validated.query.date,
      ));
    } catch (err) {
      return next(err);
    }
  }

  async function publish(req, res, next) {
    try {
      const result = await fenceProgramService.publish(req.validated.params.groupId, req.user.sub);
      return res.status(201).json(result);
    } catch (err) {
      return next(err);
    }
  }

  async function del(req, res, next) {
    try {
      await fenceProgramService.delete(req.validated.params.groupId);
      return res.status(204).send();
    } catch (err) {
      return next(err);
    }
  }

  // The file of a version, for the gateway_32 (it downloads it and serves it to the collars)
  async function getFile(req, res, next) {
    try {
      const { group, version } = req.validated.params;
      const found = await fenceProgramService.getFile(group, version);

      if (!found) {
        return res.status(404).json({ error: 'PROGRAM_NOT_FOUND' });
      }

      // A Buffer: Express sends it with Content-Length (the gateway doesn't take chunked)
      res.set({
        'Content-Type': 'application/octet-stream',
        'X-Program-SHA256': found.sha256,
      });
      return res.send(Buffer.from(found.file));
    } catch (err) {
      return next(err);
    }
  }

  return {
    get, put, preview, publish, del, getFile,
  };
}

export default fenceProgramController;
