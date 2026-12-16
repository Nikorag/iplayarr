export enum VideoType {
    TV = 'TV',
    MOVIE = 'MOVIE',
    UNKNOWN = 'UNKNOWN',
}

export interface IPlayerSearchResult {
    number: number;
    title: string;
    channel: string;
    pid: string;
    request: IplayerSearchResultRequest;
    nzbName?: string;
    type: VideoType;
    series?: number;
    episode?: number;
    episodeTitle?: string;
    size?: number;
    pubDate?: Date;
    /** Set for results from a VOD source: the catalogue entry, for linking to its detail page */
    vodItemId?: string;
}

export interface IplayerSearchResultRequest {
    term: string;
    line: string;
}
