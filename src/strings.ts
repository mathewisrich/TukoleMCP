/** Small string helpers shared across Tukole. */

/** The text with the accents taken off its letters: "Société Générale" is "Societe Generale". */
export const withoutAccents = (text: string): string => text.normalize("NFKD").replace(/[\u0300-\u036f]/g, "");

/** The text with every character a regular expression treats specially escaped, so it matches only itself. */
export const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
