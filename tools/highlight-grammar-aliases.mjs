import hljs from "highlight.js";

const languages = hljs.listLanguages();
const canonicalNames = new Map(languages.map((name) => [hljs.getLanguage(name), name]));
const aliases = new Set(languages.flatMap((name) => hljs.getLanguage(name)?.aliases ?? []));

/** Vite define value matching the full library registry when aliases overlap. */
export const highlightGrammarAliases = JSON.stringify(Object.fromEntries(
  [...aliases].map((alias) => [alias, canonicalNames.get(hljs.getLanguage(alias))])
));
