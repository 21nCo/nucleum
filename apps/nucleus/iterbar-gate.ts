/** What the Nucleum Vite config does with Iterbar for one Vite command. */
export type IterbarMode = "dev" | "build" | "off";

/** The parts of Vite's config environment and the process environment the Iterbar gate reads. */
export interface IterbarGateInput {
  readonly command: "serve" | "build";
  readonly isPreview?: boolean;
  readonly env: Readonly<Record<string, string | undefined>>;
}

/**
 * Decides how the Nucleum app uses Iterbar. `vite dev` with `ITERBAR=1` gets the bar, the daemon and the dev controls
 * (`dev`). Every `vite build` gets the plugin's build-time analysis and production stripping only (`build`). Plain
 * `vite dev` and `vite preview` get nothing (`off`).
 */
export function resolveIterbarMode({ command, isPreview, env }: IterbarGateInput): IterbarMode {
  if (command === "build") return "build";
  if (isPreview) return "off";
  return env.ITERBAR === "1" ? "dev" : "off";
}
