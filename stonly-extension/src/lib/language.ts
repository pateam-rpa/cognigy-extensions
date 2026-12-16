/**
 * Picks the language to request for one guide.
 *
 * Stonly's /guide/export returns 404 "Language not found" for a language the guide does not
 * offer. Its spec says omitting the parameter selects the default language, but production
 * guides with known languages returned the same 404 without it. So whenever the guide's
 * entityLanguages are known, always send one of them:
 *
 *   1. an exact, case-insensitive match with the configured language
 *   2. a match on the base language, for example en -> en-GB
 *   3. the guide's first listed language
 *
 * Only a guide without known languages returns undefined, because nothing can be verified.
 */
export const resolveGuideLanguage = (
	requestedLanguage: string | undefined,
	availableLanguages: string[] | undefined
): string | undefined => {
	if (!availableLanguages || availableLanguages.length === 0) {
		return undefined;
	}

	if (requestedLanguage) {
		const normalizedRequested = requestedLanguage.trim().toLowerCase();
		const exactMatch = availableLanguages.find(language => language.toLowerCase() === normalizedRequested);

		if (exactMatch) {
			return exactMatch;
		}

		const requestedBaseLanguage = normalizedRequested.split("-")[0];
		const baseLanguageMatch = availableLanguages.find(language => language.toLowerCase().split("-")[0] === requestedBaseLanguage);

		if (baseLanguageMatch) {
			return baseLanguageMatch;
		}
	}

	return availableLanguages[0];
};
