import cron from 'node-cron';

import resendService from './resend.service';
import logger from '../../shared/utils/logger';

let running = false;

// Every 30 s: the frames of the collars no gateway got are asked again (resend.service)
function startResendMissingJob() {
  const job = cron.schedule('*/30 * * * * *', async () => {
    if (running) {
      logger.warn({
        message: 'resendMissing job already running',
      });

      return;
    }

    running = true;

    try {
      await resendService.requestMissing();
    } finally {
      running = false;
    }
  });

  job.on('execution:missed', (ctx) => {
    logger.warn({
      message: 'resendMissing execution missed',
      execution: ctx.execution,
    });
  });

  job.on('execution:failed', (ctx) => {
    logger.error({
      message: 'resendMissing execution failed',
      execution: ctx.execution,
    });
  });

  return job;
}

export default startResendMissingJob;
