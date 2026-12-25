export type GitHubExpressionContext = {
  github: Record<string, unknown>;
  vars?: Record<string, string>;
  matrix?: Record<string, unknown>;
  inputs?: Record<string, unknown>;
};

type Value = string | number | boolean;
type Operand = () => Value;

const tokenPattern = /'(?:[^']|'')*'|\b(?:github|vars|matrix|inputs)(?:\.\w+)+|\bformat\b|&&|\|\||[!=]=|[!(),]/g;

/**
 * Evaluates the subset of GitHub expressions the workflow specs use: string literals, context properties,
 * `format`, parentheses, `!`, `==`, `!=`, `&&` and `||`. A missing property is an empty string; anything else throws.
 * `depot-pull-request-ci.spec.ts` keeps its own evaluator, because changing that existing test needs approval.
 */
export function evaluate(expression: string, context: GitHubExpressionContext): Value {
  const source = expression.replace(/^\$\{\{|\}\}$/g, "");
  const unsupported = source.replace(tokenPattern, "").trim();
  if (unsupported) throw new Error(`Unsupported GitHub expression syntax: ${unsupported}`);
  return new ExpressionParser(source.match(tokenPattern) ?? [], context).parse()();
}

/**
 * Parses a token list, with one method per level of operator precedence. Each method returns a function that reads
 * the value, so `&&` and `||` never evaluate a right side that the left side makes irrelevant.
 */
class ExpressionParser {
  constructor(
    private readonly tokens: string[],
    private readonly context: GitHubExpressionContext
  ) {}

  parse(): Operand {
    const value = this.or();
    if (this.tokens.length > 0) throw new Error(`Unexpected ${this.tokens[0]} in a GitHub expression`);
    return value;
  }

  private take(token: string) {
    if (this.tokens[0] !== token) return false;
    this.tokens.shift();
    return true;
  }

  private expect(token: string) {
    if (!this.take(token)) throw new Error(`Expected ${token} but found ${this.tokens[0] ?? "the end"}`);
  }

  private or(): Operand {
    let value = this.and();
    while (this.take("||")) {
      const left = value;
      const right = this.and();
      value = () => left() || right();
    }
    return value;
  }

  private and(): Operand {
    let value = this.equality();
    while (this.take("&&")) {
      const left = value;
      const right = this.equality();
      value = () => left() && right();
    }
    return value;
  }

  private equality(): Operand {
    let value = this.unary();
    while (this.tokens[0] === "==" || this.tokens[0] === "!=") {
      const negated = this.tokens.shift() === "!=";
      const left = value;
      const right = this.unary();
      value = () => isEqual(left(), right()) !== negated;
    }
    return value;
  }

  private unary(): Operand {
    if (!this.take("!")) return this.primary();
    const value = this.unary();
    return () => !value();
  }

  private primary(): Operand {
    if (this.take("(")) {
      const value = this.or();
      this.expect(")");
      return value;
    }
    if (this.take("format")) return this.format();
    const token = this.tokens.shift() ?? "the end";
    if (token.startsWith("'")) return () => token.slice(1, -1).replaceAll("''", "'");
    if (token.includes(".")) return () => lookup(token, this.context);
    throw new Error(`Expected a value but found ${token} in a GitHub expression`);
  }

  private format(): Operand {
    this.expect("(");
    const text = this.or();
    const values: Operand[] = [];
    while (this.take(",")) values.push(this.or());
    this.expect(")");
    return () => formatText(String(text()), values.map((value) => value()));
  }
}

/** Fills `{0}` style placeholders and reads `{{` and `}}` as literal braces. A placeholder without a value throws. */
function formatText(text: string, values: Value[]) {
  return text.replace(/\{\{|\}\}|\{(\d+)\}/g, (match: string, index?: string) => {
    if (index === undefined) return match.charAt(0);
    const value = values[Number(index)];
    if (value === undefined) throw new Error(`No value for the placeholder ${match} in a GitHub expression`);
    return String(value);
  });
}

/** Compares two values as GitHub does: strings without regard to case, and values of different types as numbers. */
function isEqual(left: Value, right: Value) {
  if (typeof left === "string" && typeof right === "string") return left.toUpperCase() === right.toUpperCase();
  return typeof left === typeof right ? left === right : Number(left) === Number(right);
}

/** Reads a dotted context path. */
function lookup(path: string, context: GitHubExpressionContext): Value {
  const value = path
    .split(".")
    .reduce<unknown>((parent, key) => (parent as Record<string, unknown> | null | undefined)?.[key], context);
  if (value === undefined || value === null) return "";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  throw new Error(`${path} is not a string, number or boolean`);
}
