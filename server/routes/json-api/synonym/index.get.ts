import { defineEventHandler } from 'h3';

import synonymService from '../../../service/synonymService';
import { synonymForClient } from '../../../utils/episodeNumbering';

export default defineEventHandler(async () => (await synonymService.getAllSynonyms()).map(synonymForClient));
