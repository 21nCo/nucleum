import highlightCore from "highlight.js/lib/core";
import apache from "highlight.js/lib/languages/apache";
import bash from "highlight.js/lib/languages/bash";
import c from "highlight.js/lib/languages/c";
import csharp from "highlight.js/lib/languages/csharp";
import cpp from "highlight.js/lib/languages/cpp";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import dockerfile from "highlight.js/lib/languages/dockerfile";
import go from "highlight.js/lib/languages/go";
import graphql from "highlight.js/lib/languages/graphql";
import http from "highlight.js/lib/languages/http";
import ini from "highlight.js/lib/languages/ini";
import java from "highlight.js/lib/languages/java";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import kotlin from "highlight.js/lib/languages/kotlin";
import less from "highlight.js/lib/languages/less";
import lua from "highlight.js/lib/languages/lua";
import makefile from "highlight.js/lib/languages/makefile";
import markdown from "highlight.js/lib/languages/markdown";
import nginx from "highlight.js/lib/languages/nginx";
import objectivec from "highlight.js/lib/languages/objectivec";
import php from "highlight.js/lib/languages/php";
import plaintext from "highlight.js/lib/languages/plaintext";
import powershell from "highlight.js/lib/languages/powershell";
import python from "highlight.js/lib/languages/python";
import r from "highlight.js/lib/languages/r";
import ruby from "highlight.js/lib/languages/ruby";
import rust from "highlight.js/lib/languages/rust";
import scss from "highlight.js/lib/languages/scss";
import shell from "highlight.js/lib/languages/shell";
import sql from "highlight.js/lib/languages/sql";
import swift from "highlight.js/lib/languages/swift";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";

const grammarLoaders = import.meta.glob<{ default: import("highlight.js").LanguageFn }>(
  "../../../../../node_modules/highlight.js/es/languages/!(*.js).js"
);
declare const __HIGHLIGHT_GRAMMAR_ALIASES__: Readonly<Record<string, string>>;
const aliases = __HIGHLIGHT_GRAMMAR_ALIASES__;
const hljs = highlightCore.newInstance();
let grammarQueue = Promise.resolve();
let fullHighlighter: typeof hljs | undefined;
const httpStartLine =
  /^(?:HTTP\/(?:[23]|1\.[01]) \d{3}\b|[A-Z]+ .+ HTTP\/(?:[23]|1\.[01])$)/;

function hasHttpBody(source: string) {
  let hasStartLine = false;
  let hasBodySeparator = false;
  for (const line of source.split(/\r?\n/)) {
    if (hasBodySeparator && line.trim()) return true;
    if (!hasStartLine) hasStartLine = httpStartLine.test(line);
    else if (line === "") hasBodySeparator = true;
  }
  return false;
}

/** Resolves stored language labels against the full library alias table. */
export function canonicalLanguage(language: unknown) {
  if (typeof language !== "string") return "plaintext";
  const normalized = language.trim().toLowerCase() || "plaintext";
  return Object.hasOwn(aliases, normalized) ? aliases[normalized] : normalized;
}

/** Recursively loads embedded grammars, guarding dependency cycles. */
async function resolveGrammar(language: string, visited: Set<string>) {
  if (hljs.listLanguages().includes(language) || visited.has(language)) return;
  const load = grammarLoaders[`../../../../../node_modules/highlight.js/es/languages/${language}.js`];
  if (!load) return;
  visited.add(language);
  const { default: grammar } = await load();
  const dependencies = new Set<string>();
  const modes = new Set<object>();
  function collect(mode: unknown) {
    if (!mode || typeof mode !== "object" || modes.has(mode)) return;
    modes.add(mode);
    const { subLanguage, contains, starts, variants } = mode as {
      subLanguage?: string | string[];
      contains?: unknown[];
      starts?: unknown;
      variants?: unknown[];
    };
    for (const name of typeof subLanguage === "string" ? [subLanguage] : subLanguage ?? []) {
      dependencies.add(canonicalLanguage(name));
    }
    contains?.forEach(collect);
    variants?.forEach(collect);
    collect(starts);
  }
  collect(grammar(hljs));
  for (const dependency of dependencies) await resolveGrammar(dependency, visited);
  hljs.registerLanguage(language, grammar);
}

/** Returns an already available grammar so the block can render immediately. */
export function getReadyHighlighter(language: string) {
  if (language === "http" && fullHighlighter) return fullHighlighter;
  return hljs.listLanguages().includes(language) ? hljs : undefined;
}

/** Loads only missing grammars, using the full registry for HTTP bodies. */
export async function loadHighlighter(language: string, source: string) {
  if (language === "http" && hasHttpBody(source)) {
    fullHighlighter ??= (await import("highlight.js")).default;
    return fullHighlighter;
  }
  const ready = getReadyHighlighter(language);
  if (ready) return ready;
  grammarQueue = grammarQueue.catch(() => {}).then(() => resolveGrammar(language, new Set()));
  await grammarQueue;
  return getReadyHighlighter(language);
}

hljs.registerLanguage("apache", apache);
hljs.registerLanguage("bash", bash);
hljs.registerLanguage("c", c);
hljs.registerLanguage("csharp", csharp);
hljs.registerLanguage("cpp", cpp);
hljs.registerLanguage("css", css);
hljs.registerLanguage("diff", diff);
hljs.registerLanguage("dockerfile", dockerfile);
hljs.registerLanguage("go", go);
hljs.registerLanguage("graphql", graphql);
hljs.registerLanguage("http", http);
hljs.registerLanguage("ini", ini);
hljs.registerLanguage("java", java);
hljs.registerLanguage("javascript", javascript);
hljs.registerLanguage("json", json);
hljs.registerLanguage("kotlin", kotlin);
hljs.registerLanguage("less", less);
hljs.registerLanguage("lua", lua);
hljs.registerLanguage("makefile", makefile);
hljs.registerLanguage("markdown", markdown);
hljs.registerLanguage("nginx", nginx);
hljs.registerLanguage("objectivec", objectivec);
hljs.registerLanguage("php", php);
hljs.registerLanguage("plaintext", plaintext);
hljs.registerLanguage("powershell", powershell);
hljs.registerLanguage("python", python);
hljs.registerLanguage("r", r);
hljs.registerLanguage("ruby", ruby);
hljs.registerLanguage("rust", rust);
hljs.registerLanguage("scss", scss);
hljs.registerLanguage("shell", shell);
hljs.registerLanguage("sql", sql);
hljs.registerLanguage("swift", swift);
hljs.registerLanguage("typescript", typescript);
hljs.registerLanguage("xml", xml);
hljs.registerLanguage("yaml", yaml);
