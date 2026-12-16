export const formatDuration = (secs) => {
    if (!secs) {
        return undefined;
    }
    const hours = Math.floor(secs / 3600);
    const minutes = Math.round((secs % 3600) / 60);
    return hours ? `${hours}h ${minutes}m` : `${minutes}m`;
};

export const mediaLabel = (mediaType) => (mediaType === 'series' ? 'Series' : 'Film');

export const sourceTypeLabel = (type) => (type === 'xtream' ? 'Xtream' : 'M3U');

export const buildQuery = (params) => {
    const query = new URLSearchParams();
    Object.entries(params).forEach(([key, value]) => {
        if (value !== undefined && value !== null && value !== '') {
            query.set(key, value);
        }
    });
    return query.toString();
};
