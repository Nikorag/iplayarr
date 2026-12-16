import { defineEventHandler } from 'h3';

import catalogueService from '../../../service/vod/catalogueService';

export default defineEventHandler(() => catalogueService.facets());
