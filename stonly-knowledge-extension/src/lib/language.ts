// Stonly's /guide/export endpoint is strict: passing a "language" value that is
// not one of the guide's own entityLanguages (returned by /folder/guide) fails
// with HTTP 404 "Language not found" instead of falling back to the guide's
// default. A single Knowledge Connector run can cover many guides that don't
// all support the same set of languages (a "public" folder might use en-GB
// while an "internal" folder uses en), so a single configured Language value
// cannot be trusted to work for every guide.
//
// IMPORTANT (found the hard way, twice): Stonly's own OpenAPI spec documents
// the "language" parameter as "If omitted, the default language is used" -
// but that is not reliable in practice. A real production guide (`3GopeKmCcf`,
// entityLanguages ["en-GB","nl","de","fr","it","da","es"]) returned the exact
// same "Language not found" 404 with the "language" parameter fully absent
// from the request (confirmed at the wire level - axios omits params whose
// value is undefined, it does not send "language=undefined"). So "omit the
// parameter and let Stonly pick a default" is NOT a safe fallback for every
// guide, despite what the spec says. The only fallback that has actually been
// confirmed to work is sending one of the guide's own entityLanguages
// explicitly - so this function now avoids returning undefined whenever
// entityLanguages is known, even when there's no request or no match: it
// falls back to the guide's first listed language (its default under
// Stonly's own List Guides ordering) rather than gambling on omission.
//
// resolveGuideLanguage:
//   1. An exact match (case-insensitive) against the guide's entityLanguages,
//      if a language was requested.
//   2. A same-base-language match (e.g. requested "en" matches an available
//      "en-GB" or "en-US"), if a language was requested but had no exact match.
//   3. The guide's first entityLanguages entry, if the guide's languages are
//      known but neither of the above applied (no language requested, or the
//      requested one isn't offered at all) - explicit and verified beats
//      omitted-and-hope.
//   4. undefined, only when the guide's available languages are themselves
//      unknown (entityLanguages missing or empty on the /folder/guide item).
//      This is the one case where there is truly no verified value to send;
//      the parameter is omitted and whatever Stonly does is out of this
//      function's control.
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
