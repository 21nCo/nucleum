/** The parts of Vite's config environment and the process environment the Iterbar gate reads. */
export interface IterbarGateInput {
  readonly command: "serve" | "build";
  readonly isPreview?: boolean;
  readonly env: Readonly<Record<string, string | undefined>>;
}

/**
 * Whether the Nucleum app runs with Iterbar: only `vite dev` with `ITERBAR=1` gets the bar, the daemon and the dev
 * controls. Plain `vite dev`, `vite preview` and every `vite build` run without the plugin, and the controls' branch
 * is compiled out.
 */
export function isIterbarDevServe({ command, isPreview, env }: IterbarGateInput): boolean {
  return command === "serve" && !isPreview && env.ITERBAR === "1";
}
