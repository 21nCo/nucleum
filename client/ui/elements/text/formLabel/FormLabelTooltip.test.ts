import { cleanup, render, screen } from "@testing-library/svelte";
import { afterEach, describe, expect, it } from "vitest";
import FormControlLabel from "./FormControlLabel.svelte";
import FormLabelTooltip from "./FormLabelTooltip.svelte";

afterEach(cleanup);

describe("Form label help button", () => {
  const info = { body: "Fake help text." };

  it("has a name when the caller gives none", () => {
    render(FormLabelTooltip, { props: { info } });
    expect(
      screen.getByRole("button", { name: "More information" })
    ).toBeTruthy();
  });

  it("has a name beside a form label", () => {
    render(FormControlLabel, {
      props: { props: { label: "Fake field", tooltip: info } }
    });
    expect(
      screen.getByRole("button", { name: "More information" })
    ).toBeTruthy();
  });

  it("uses the caller's name", () => {
    render(FormLabelTooltip, { props: { info, label: "About Fake panel" } });
    expect(
      screen.getByRole("button", { name: "About Fake panel" })
    ).toBeTruthy();
  });
});
