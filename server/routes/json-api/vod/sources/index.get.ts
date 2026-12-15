import { defineEventHandler } from 'h3';

import sourceService from '../../../../service/vod/sourceService';

export default defineEventHandler(() => sourceService.list());
