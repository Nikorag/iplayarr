import { v4 } from 'uuid';

import searchFacade from '../facade/searchFacade';
import { QueuedStorage } from '../types/QueuedStorage';
import { Synonym } from '../types/Synonym';
import { normalizeTitle, normalizeTitleWithoutYear } from '../utils/titleMatching';

const storage: QueuedStorage = new QueuedStorage();

// Looked up once per programme when the schedule is refreshed, so keep the list in memory between changes
let cachedSynonyms: Promise<Synonym[]> | undefined;

const change = async (apply: (synonyms: Synonym[]) => Synonym[]): Promise<void> => {
    try {
        await storage.update<Synonym[]>('synonyms', (current) => apply(current ?? []));
    } finally {
        cachedSynonyms = undefined;
    }
};

const synonymService = {
    /** Drops the in-memory copy of the synonyms, for when the stored list was changed behind this service's back. */
    invalidateCache: (): void => {
        cachedSynonyms = undefined;
    },

    getSynonym: async (inputTerm: string, options?: { fromOnly?: boolean }): Promise<Synonym | undefined> => {
        const allSynonyms = await synonymService.getAllSynonyms();
        const matches = (value: string, candidate: string) => !!candidate && normalizeTitle(value) === candidate;
        const matchesSynonym = ({ from, target }: Synonym, candidate: string) =>
            matches(from, candidate) || (!options?.fromOnly && matches(target, candidate));

        // The closest match wins: the spelling as given (ignoring case, punctuation, accents and "&" vs "and"),
        // then the same without a trailing year, since a search for "Show 2020" is run as a search for "Show"
        const exact = normalizeTitle(inputTerm);
        const withoutYear = normalizeTitleWithoutYear(inputTerm);
        return (
            allSynonyms.find((synonym) => matchesSynonym(synonym, exact)) ??
            allSynonyms.find((synonym) => matchesSynonym(synonym, withoutYear))
        );
    },

    getAllSynonyms: async (): Promise<Synonym[]> => {
        if (!cachedSynonyms) {
            const loading: Promise<Synonym[]> = storage.getItem('synonyms').then((synonyms) => synonyms || []);
            cachedSynonyms = loading;
            loading.catch(() => {
                if (cachedSynonyms === loading) {
                    cachedSynonyms = undefined;
                }
            });
        }
        // A copy, so callers can't alter the cached list
        return [...(await cachedSynonyms)];
    },

    addSynonym: async (synonym: Synonym): Promise<void> => {
        if (!synonym.id) {
            const id = v4();
            synonym.id = id;
        }
        await change((synonyms) => [...synonyms, synonym]);
        searchFacade.removeFromSearchCache(synonym.target);
    },

    updateSynonym: async (synonym: Synonym): Promise<void> => {
        let previous: Synonym | undefined;
        await change((synonyms) => {
            previous = synonyms.find(({ id }) => id == synonym.id);
            return [...synonyms.filter(({ id }) => id != synonym.id), synonym];
        });
        if (previous) {
            searchFacade.removeFromSearchCache(previous.target);
        }
        searchFacade.removeFromSearchCache(synonym.target);
    },

    removeSynonym: async (id: string): Promise<void> => {
        let foundSynonym: Synonym | undefined;
        await change((synonyms) => {
            foundSynonym = synonyms.find(({ id: savedId }) => savedId == id);
            return synonyms.filter(({ id: savedId }) => savedId != id);
        });
        if (foundSynonym) {
            searchFacade.removeFromSearchCache(foundSynonym.target);
        }
    },
};

export default synonymService;
