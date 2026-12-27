import DOMPurify, { type Config } from "dompurify";

/**
 * The markup the inline editor emits: inline styles, line breaks, inline code,
 * link and mention placeholders, and the anchors that replace them.
 */
const INLINE_EDITOR_HTML: Config = {
  ALLOWED_TAGS: ["a", "b", "br", "div", "em", "i", "placeholder", "s", "span", "strong", "u"],
  ALLOWED_ATTR: ["class", "data-href", "data-label", "data-record-id", "href", "id", "rel", "target", "title"],
  ALLOW_DATA_ATTR: false,
  ADD_URI_SAFE_ATTR: ["data-record-id"],
  FORCE_BODY: true
};

/**
 * A whole well-formed tag of stored text, or else a `<` that starts a tag or
 * comment.
 */
const STORED_TAG = /<(\/?)([a-z][\w:-]*)((?:\s+[^\s"'<>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)[\s/]*>|<(?=[a-z/!?])/gi;

const STORED_ATTRIBUTE = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

const FORMATTING_TAGS = new Set(["b", "br", "div", "em", "i", "s", "span", "strong", "u"]);

/**
 * True for an opening tag the editor renders: its own link and mention markup,
 * a link whose attributes the editor all keeps, or a formatting tag carrying at
 * most a class and an id.
 */
function isRenderedTag(tag: string, attributes: string): boolean {
  const values = new Map(
    Array.from(attributes.matchAll(STORED_ATTRIBUTE), (found) => [
      found[1].toLowerCase(),
      found[2] ?? found[3] ?? found[4] ?? ""
    ])
  );
  if (FORMATTING_TAGS.has(tag)) {
    return Array.from(values.keys()).every((name) => name === "class" || name === "id");
  }
  if (tag !== "a" && tag !== "placeholder") return false;
  if (/(^|\s)inline-(link|mention)(\s|$)/.test(values.get("class") ?? "")) return true;
  const href = values.get("href");
  return (
    tag === "a" &&
    href !== undefined &&
    LINK_DESTINATION.test(href) &&
    Array.from(values.keys()).every((name) => INLINE_EDITOR_HTML.ALLOWED_ATTR?.includes(name))
  );
}

/**
 * Escapes each tag or comment in stored block text that the editor does not
 * render, with its closing tag, so that it is shown as written and kept.
 */
export function escapeStoredTags(text: string): string {
  const opened = new Map<string, boolean[]>();
  const escape = (markup: string) => markup.replace(/<(?=[a-z/!?])/gi, "&lt;");
  return text.replace(STORED_TAG, (markup: string, closing?: string, name?: string, attributes?: string) => {
    if (!name) return "&lt;";
    const tag = name.toLowerCase();
    const stack = opened.get(tag) ?? [];
    opened.set(tag, stack);
    if (closing) return (stack.pop() ?? FORMATTING_TAGS.has(tag)) ? markup : escape(markup);
    const isRendered = isRenderedTag(tag, attributes ?? "");
    if (tag !== "br") stack.push(isRendered);
    return isRendered ? markup : escape(markup);
  });
}

const WEB_DESTINATION = /^https?:\/\//i;

/** A web, mail or relative address. */
const LINK_DESTINATION = /^(?:https?:\/\/|mailto:|[^:\s]*(?:[/?#]|$))/i;

/** Attributes whose stored value is put back as written when it passes. */
const KEPT_VALUES: Record<string, (value: string) => boolean> = {
  "data-label": () => true,
  "data-href": (value) => WEB_DESTINATION.test(value),
  href: (value) => LINK_DESTINATION.test(value),
  title: () => true
};

let purifier: ReturnType<typeof DOMPurify> | undefined;

function createPurifier(): ReturnType<typeof DOMPurify> {
  const instance = DOMPurify();
  const stored = new WeakMap<Element, [string, string][]>();
  instance.addHook("beforeSanitizeAttributes", (node) => {
    const values = Object.keys(KEPT_VALUES).flatMap((name): [string, string][] => {
      const value = node.getAttribute?.(name);
      return typeof value === "string" ? [[name, value]] : [];
    });
    stored.set(node, values);
  });
  instance.addHook("afterSanitizeAttributes", (node) => {
    for (const [name, value] of stored.get(node) ?? []) {
      if (KEPT_VALUES[name](value)) node.setAttribute(name, value);
      else node.removeAttribute(name);
    }
  });
  return instance;
}

/**
 * One whole tag or comment of serialised HTML, whose text never holds a raw `<`.
 */
const HTML_TAG = /<(?:[^<>"']|"[^"]*"|'[^']*')*>/g;

/** True when `index` is in text, not inside a tag. */
function textPositions(html: string): (index: number) => boolean {
  const tags = Array.from(html.matchAll(HTML_TAG), (tag) => [tag.index, tag.index + tag[0].length]);
  return (index) => !tags.some(([start, end]) => index > start && index < end);
}

/**
 * Replaces the matches of a global pattern that start and end in text, using
 * the replacement as written.
 */
export function replaceInText(
  html: string,
  pattern: RegExp,
  replacement: (match: string, ...groups: string[]) => string
): string {
  const inText = textPositions(html);
  return html.replace(pattern, (match: string, ...rest: unknown[]) => {
    const offsetAt = rest.findIndex((value) => typeof value === "number");
    const offset = rest[offsetAt] as number;
    return inText(offset) && inText(offset + match.length)
      ? replacement(match, ...(rest.slice(0, offsetAt) as string[]))
      : match;
  });
}

/** Index of the first occurrence of `needle` that starts and ends in text, or -1. */
export function indexInText(html: string, needle: string): number {
  const inText = textPositions(html);
  for (let index = html.indexOf(needle); index >= 0; index = html.indexOf(needle, index + 1)) {
    if (inText(index) && inText(index + needle.length)) return index;
  }
  return -1;
}

/**
 * Replaces the first occurrence of `needle` found by {@link indexInText},
 * taking `replacement` literally.
 */
export function replaceFirstInText(html: string, needle: string, replacement: string): string {
  const index = indexInText(html, needle);
  return index < 0 ? html : html.slice(0, index) + replacement + html.slice(index + needle.length);
}

/**
 * Limits a string to the editor's own tags and attributes before it is shown.
 */
export function sanitizeInlineEditorHtml(html: string): string {
  purifier ??= createPurifier();
  return String(purifier.sanitize(html, INLINE_EDITOR_HTML));
}
