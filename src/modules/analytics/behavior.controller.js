import behaviorService from './behavior.service';

function behaviorController() {
  async function getCowBehavior(req, res, next) {
    try {
      const { cowId } = req.validated.params;
      const { days } = req.validated.query;

      return res.status(200).json(await behaviorService.getCowBehavior(cowId, days));
    } catch (err) {
      return next(err);
    }
  }

  return { getCowBehavior };
}

export default behaviorController;
