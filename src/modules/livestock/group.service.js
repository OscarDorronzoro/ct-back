import db from '../../shared/db/drizzle';
import groupRepository from './group.repository';
import fenceProgramRepository from '../fences/fenceProgram.repository';
import fenceProgramService from '../fences/fenceProgram.service';

import AppError from '../../shared/errors/AppError';

const groupService = {

  async delete(groupId) {
    return db.transaction(async (tx) => {
      const collarIds = await fenceProgramRepository.findCollarIdsOfGroup(groupId, tx);
      const group = await groupRepository.delete(groupId, tx);

      if (!group) {
        throw new AppError('GROUP_NOT_FOUND', 404);
      }

      // Its program goes with it: the collars delete it
      await fenceProgramService.syncCollars(collarIds, tx);

      return group;
    });
  },

};

export default groupService;
