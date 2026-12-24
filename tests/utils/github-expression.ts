export type GitHubExpressionContext = {
  github: Record<string, unknown>;
  vars?: Record<string, string>;
  matrix?: Record<string, unknown>;
  inputs?: Record<string, unknown>;
};

/** Evaluates the subset of GitHub expressions the workflow specs use; a missing property is an empty string. */
export function evaluate(expression: string, context: GitHubExpressionContext): unknown {
  const lookup = (path: string) =>
    path.split(".").reduce<unknown>((value, key) => (value as Record<string, unknown> | undefined)?.[key], context) ?? "";
  const format = (text: string, ...values: unknown[]) =>
    text.replace(/\{(\d)\}/g, (_, index) => String(values[Number(index)]));
  const source = expression
    .replace(/^\$\{\{|\}\}$/g, "")
    .replace(/'[^']*'|\b(?:github|vars|matrix|inputs)(?:\.\w+)+/g, (token) =>
      token.startsWith("'") ? token : `lookup("${token}")`
    );
  return new Function("lookup", "format", `return (${source});`)(lookup, format);
}
