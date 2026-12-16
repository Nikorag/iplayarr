import { H3Event, setResponseStatus } from 'h3';

import { SourceValidationError } from '../service/vod/sourceService';
import { VodRequestError } from '../service/vod/vodDownloadService';
import { ApiError, ApiResponse } from '../types/responses/ApiResponse';
import { scrubMessage } from './safeHttp';

/** Turns what a VOD route throws into the API's usual error bodies; never echoes a secret */
export function vodError(event: H3Event, error: any): ApiResponse {
    if (error instanceof SourceValidationError) {
        setResponseStatus(event, 400);
        return { error: ApiError.INVALID_INPUT, invalid_fields: error.fields, message: error.message };
    }
    if (error instanceof VodRequestError) {
        setResponseStatus(event, error.status);
        return { error: error.status === 404 ? ApiError.API_NOT_FOUND : ApiError.INVALID_INPUT, message: error.message };
    }
    setResponseStatus(event, 500);
    return { error: ApiError.INTERNAL_ERROR, message: scrubMessage(error?.message ?? 'Something went wrong') };
}

export const asList = (value: unknown): string[] | undefined => {
    const list = (Array.isArray(value) ? value : value == null ? [] : String(value).split(',')).map((v) => String(v).trim()).filter(Boolean);
    return list.length ? list : undefined;
};

export const asInt = (value: unknown): number | undefined => {
    const n = parseInt(String(value ?? ''));
    return isNaN(n) ? undefined : n;
};
