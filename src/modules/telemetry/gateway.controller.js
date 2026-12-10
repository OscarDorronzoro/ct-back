import gatewayService from './gateway.service';

const notFound = (res) => res.status(404)
  .json({ error: 'Gateway not found' });

function gatewayController() {
  async function getAll(req, res, next) {
    try {
      return res.status(200)
        .json(await gatewayService.getAll());
    } catch (err) {
      return next(err);
    }
  }

  async function get(req, res, next) {
    try {
      const gateway = await gatewayService.get(req.validated.params.gatewayId);

      return gateway ? res.status(200).json(gateway) : notFound(res);
    } catch (err) {
      return next(err);
    }
  }

  // { gateway, apiKey }: the key is shown only here
  async function post(req, res, next) {
    try {
      return res.status(201)
        .json(await gatewayService.create(req.validated.body));
    } catch (err) {
      return next(err);
    }
  }

  async function put(req, res, next) {
    try {
      const { params, body } = req.validated;
      const gateway = await gatewayService.update(params.gatewayId, body);

      return gateway ? res.status(200).json({ gateway }) : notFound(res);
    } catch (err) {
      return next(err);
    }
  }

  // { gateway, apiKey }: the new key, shown only here
  async function rotateApiKey(req, res, next) {
    try {
      const result = await gatewayService.rotateApiKey(req.validated.params.gatewayId);

      return result ? res.status(200).json(result) : notFound(res);
    } catch (err) {
      return next(err);
    }
  }

  return {
    getAll, get, post, put, rotateApiKey,
  };
}

export default gatewayController;
