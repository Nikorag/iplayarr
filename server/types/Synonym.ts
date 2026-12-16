/** iPlayer's series N is season `season` in Sonarr, and its episode n is episode n + `episodeOffset` there */
export interface SeasonRule {
    series: number;
    season: number;
    episodeOffset: number;
}

/** One iPlayer programme that appears as a given season and episode in Sonarr, whatever iPlayer's numbering says */
export interface PinnedEpisode {
    pid: string;
    season: number;
    episode: number;
}

export interface Synonym {
    id: string;
    from: string;
    target: string;
    filenameOverride?: string;
    exemptions: string;
    seasonOffset?: number; // Season offset to translate between Sonarr/iPlayer
    /** Per-series rules that also shift episode numbers. They win over `seasonOffset` for the series they name. */
    seasonRules?: SeasonRule[];
    /** Single programmes with their numbering chosen by hand. These win over everything else. */
    pinnedEpisodes?: PinnedEpisode[];
}
