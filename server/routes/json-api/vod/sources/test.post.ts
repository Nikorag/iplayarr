import { defineEventHandler, getQuery, readBody } from 'h3';

import { getProvider } from '../../../../service/vod/providers';
import sourceService from '../../../../service/vod/sourceService';
import { vodError } from '../../../../utils/vodRoute';

/** Tests a form before it is saved. When editing, pass ?id= so blank credentials fall back to the stored ones. */
export default defineEventHandler(async (event) => {
    try {
        const { id } = getQuery(event) as { id?: string };
        const source = await sourceService.prepare(await readBody(event), id);
        return await getProvider(source.type).testConnection(source);
    } catch (error) {
        return vodError(event, error);
    }
});
