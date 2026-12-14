/**
 * The key two container names share when they count as the same name. The server compares names in SQL with SQLite's
 * lower(), which folds only ASCII letters, so this folds only ASCII letters too: the inbox, the model's proposals, and
 * the database then agree on which names match.
 */
export const nameKey = (name: string): string => name.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());
