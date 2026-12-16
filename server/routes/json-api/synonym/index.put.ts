import { createError, defineEventHandler, readBody } from 'h3';

import synonymService from '../../../service/synonymService';
import { synonymForClient, synonymFromRequest } from '../../../utils/episodeNumbering';

export default defineEventHandler(async (event) => {
    let synonym;
    try {
        synonym = synonymFromRequest(await readBody(event));
    } catch (error: any) {
        throw createError({ statusCode: 400, statusMessage: error.message });
    }
    await synonymService.updateSynonym(synonym);
    return (await synonymService.getAllSynonyms()).map(synonymForClient);
});
