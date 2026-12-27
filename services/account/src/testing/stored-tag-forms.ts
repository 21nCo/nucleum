/** Numbers from 0 up to `limit`, the same ones on every run. */
function sequence(seed: number) {
  let state = seed;
  return (limit: number) => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return Math.floor((state / 4_294_967_296) * limit);
  };
}

type Pick = ReturnType<typeof sequence>;

const parts = [
  'a', 'tag', 'q"q', 'b\\s', 'sl/ash', 'n\nl', 't\tb', '\u00e9', '\u{1f600}', '\u{1f600}\u{1f601}', 'nul\0', '\ud83d', '\ude00',
  '[x]', '","', ' ', '\\u0041', '\\"', '\\', 'null', '\u001f', '\ufffd', '\\p', '\\ud83d'
];
const shortEscapes: Record<string, string> = {
  '"': '\\"', '\\': '\\\\', '/': '\\/', '\b': '\\b', '\f': '\\f', '\n': '\\n', '\r': '\\r', '\t': '\\t'
};

function escapeUnit(unit: string, pick: Pick) {
  const digits = unit.charCodeAt(0).toString(16).padStart(4, '0');
  return `\\u${pick(2) ? digits : digits.toUpperCase()}`;
}

/** `text` as JSON text, each UTF-16 unit on its own written plainly, as a short escape or as a `\u` escape. */
function quote(text: string, pick: Pick) {
  const units = text.split('').map((unit) => {
    const mustEscape = unit < ' ' || unit === '"' || unit === '\\';
    const choice = pick(4);
    if (choice === 0) return escapeUnit(unit, pick);
    if (shortEscapes[unit] && (mustEscape || choice === 1)) return shortEscapes[unit];
    return mustEscape ? escapeUnit(unit, pick) : unit;
  });
  return `"${units.join('')}"`;
}

function space(pick: Pick) {
  return ['', '', '', ' ', '\n', '\t\r '][pick(6)];
}

function name(pick: Pick) {
  return Array.from({ length: 1 + pick(2) }, () => parts[pick(parts.length)]).join('');
}

function listText(pick: Pick) {
  const items = Array.from({ length: pick(4) }, () => {
    const other = ['7', 'null', '1e999999', `{${quote(name(pick), pick)}:1}`, `[${quote(name(pick), pick)}]`];
    return `${space(pick)}${pick(6) ? quote(name(pick), pick) : other[pick(other.length)]}${space(pick)}`;
  });
  return `${space(pick)}[${items.join(',')}]${space(pick)}`;
}

/**
 * Values a `jsonb` column can hold for a link's tags, each with how often its
 * list was put into JSON text: 0 for the list itself, 1 for its text, 2 for a
 * JSON string holding that text, and so on. Some texts are cut off.
 */
export function storedTagForms(count: number): { depth: number; tags: unknown }[] {
  const pick = sequence(7);
  return Array.from({ length: count }, (_, index) => {
    const depth = index % 5;
    if (depth === 0) {
      const names = Array.from({ length: pick(4) }, () => name(pick).replace(/\0|[\uD800-\uDFFF]/gu, ''));
      return { depth, tags: [...names, ...[[], [7, null], [{ a: 1 }, ['a']]][pick(3)]] };
    }
    let text = listText(pick);
    for (let level = 1; level < depth; level += 1) text = `${space(pick)}${quote(text, pick)}${space(pick)}`;
    if (pick(10) === 0) text = text.slice(0, -1 - pick(4));
    return { depth, tags: text.replace(/[\uD800-\uDFFF]/gu, (unit) => escapeUnit(unit, pick)) };
  });
}
