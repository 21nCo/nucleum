export type GitHubExpressionContext = {
  github: Record<string, unknown>;
  vars?: Record<string, string>;
  matrix?: Record<string, unknown>;
  inputs?: Record<string, unknown>;
};

type Value = string | number | boolean;

const tokenPattern = /'[^']*'|\b(?:github|vars|matrix|inputs)(?:\.\w+)+|\bformat\b|&&|\|\||[!=]=|[!(),]/g;

/**
 * Evaluates the subset of GitHub expressions the workflow specs use: string literals, context properties,
 * `format`, parentheses, `!`, `==`, `!=`, `&&` and `||`. A missing property is an empty string; anything else throws.
 * `depot-pull-request-ci.spec.ts` keeps its own evaluator, because changing that existing test needs approval.
 */
export function evaluate(expression: string, context: GitHubExpressionContext): Value {
  const source = expression.replace(/^\$\{\{|\}\}$/g, "");
  const unsupported = source.replace(tokenPattern, "").trim();
  if (unsupported) throw new Error(`Unsupported GitHub expression syntax: ${unsupported}`);
  return new ExpressionParser(source.match(tokenPattern) ?? [], context).parse();
}

/** Evaluates a token list while parsing it, with one method per level of operator precedence. */
class ExpressionParser {
  constructor(
    private readonly tokens: string[],
    private readonly context: GitHubExpressionContext
  ) {}

  parse(): Value {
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

  private or(): Value {
    let value = this.and();
    while (this.take("||")) {
      const right = this.and();
      value = value || right;
    }
    return value;
  }

  private and(): Value {
    let value = this.equality();
    while (this.take("&&")) {
      const right = this.equality();
      value = value && right;
    }
    return value;
  }

  private equality(): Value {
    let value = this.unary();
    while (this.tokens[0] === "==" || this.tokens[0] === "!=") {
      const negated = this.tokens.shift() === "!=";
      value = isEqual(value, this.unary()) !== negated;
    }
    return value;
  }

  private unary(): Value {
    return this.take("!") ? !this.unary() : this.primary();
  }

  private primary(): Value {
    if (this.take("(")) {
      const value = this.or();
      this.expect(")");
      return value;
    }
    if (this.take("format")) return this.format();
    const token = this.tokens.shift() ?? "the end";
    if (token.startsWith("'")) return token.slice(1, -1);
    if (token.includes(".")) return lookup(token, this.context);
    throw new Error(`Expected a value but found ${token} in a GitHub expression`);
  }

  private format(): Value {
    this.expect("(");
    const text = String(this.or());
    const values: Value[] = [];
    while (this.take(",")) values.push(this.or());
    this.expect(")");
    return text.replace(/\{(\d)\}/g, (_, index) => String(values[Number(index)]));
  }
}

/** Compares two values as GitHub does: values of different types are compared as numbers. */
function isEqual(left: Value, right: Value) {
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
