import { defineEventHandler, getRouterParam } from 'h3';

import catalogueService from '../../../../../service/vod/catalogueService';

export default defineEventHandler((event) => catalogueService.getEpisodes(getRouterParam(event, 'id') as string));
