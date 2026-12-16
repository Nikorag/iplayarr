import { defineEventHandler } from 'h3';

import queueService from '../../../service/queueService';

export default defineEventHandler(() => ({ paused: queueService.isPaused() }));
