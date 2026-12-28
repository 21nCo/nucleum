import { render } from "@testing-library/svelte";
import { describe, expect, it, vi } from "vitest";
import { AnalyticsCardType } from "@nucleum/features/focus/analytics/analytics.types";
import { userPreferences } from "@nucleum/shared-state/preferences/user-preferences.store";
import AnalyticsChart from "./AnalyticsChart.svelte";

const drawn = vi.hoisted(() => ({ typeface: "" }));
vi.mock("@21n/ui/compositions/charts/EChart.svelte", () => ({
  default: (_anchor: unknown, props: { options: typeof drawn }) => {
    drawn.typeface = props.options.typeface;
  }
}));

describe("chart font", () => {
  it.each([
    { saved: "Sen", family: "Sen Variable" },
    { saved: undefined, family: "Sen Variable" },
    { saved: "Poppins", family: "Poppins" }
  ])("draws $family with fallback fonts when $saved is saved", ({ saved, family }) => {
    userPreferences.setAppearance({ typeface: saved, darkTypeface: saved });
    render(AnalyticsChart, {
      chart: { type: AnalyticsCardType.PIE, period: { scale: "DAYS", value: { type: "RELATIVE", param: -7 } } } as any,
      rawData: [{ focus: 60, brek: 0, objectiveLabel: "Example", start: "2026-01-01T10:00:00Z" }] as any,
      objectiveColors: []
    });

    expect(drawn.typeface).toBe(`"${family}", "Twenty One Native", system-ui, sans-serif`);
  });
});
