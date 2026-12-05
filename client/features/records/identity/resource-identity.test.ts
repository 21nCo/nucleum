import { describe, expect, it } from "vitest";
import {
  resolveAddChoices,
  resolveIdentityInitial,
  resolveIdentityLabel,
  resolveIdentityStack,
  type IdentityCollection
} from "@nucleum/features/records/identity/resource-identity";

function collections(...labels: string[]): IdentityCollection[] {
  return labels.map((label, index) => ({
    id: `collection:${index}` as never,
    label
  }));
}

describe("resolveIdentityStack", () => {
  it("shows every collection up to the limit with no overflow", () => {
    const stack = resolveIdentityStack(collections("A", "B", "C"));
    expect(stack.shown.map((c) => c.label)).toEqual(["A", "B", "C"]);
    expect(stack.overflow).toBe(0);
  });

  it("counts the collections past the limit as overflow", () => {
    const stack = resolveIdentityStack(collections("A", "B", "C", "D", "E"));
    expect(stack.shown).toHaveLength(3);
    expect(stack.overflow).toBe(2);
  });
});

describe("resolveIdentityLabel", () => {
  it("names the type when the resource is in no collection", () => {
    expect(resolveIdentityLabel([], "Web page")).toBe(
      "Web page, not in a collection"
    );
  });

  it("lists one, two and three collections in plain English", () => {
    expect(resolveIdentityLabel(collections("Travel"), "Note")).toBe(
      "In Travel · Note"
    );
    expect(resolveIdentityLabel(collections("Travel", "Ideas"), "Note")).toBe(
      "In Travel and Ideas · Note"
    );
    expect(
      resolveIdentityLabel(collections("Reading", "Travel", "Ideas"), "Note")
    ).toBe("In Reading, Travel and Ideas · Note");
  });

  it("calls an unnamed collection Untitled", () => {
    expect(resolveIdentityLabel(collections(""), "Note")).toBe(
      "In Untitled · Note"
    );
  });
});

describe("resolveIdentityInitial", () => {
  it("uses the first letter, upper-cased, or ? for a blank label", () => {
    expect(resolveIdentityInitial(" travel")).toBe("T");
    expect(resolveIdentityInitial("")).toBe("?");
  });
});

describe("resolveAddChoices", () => {
  const all = collections("Travel", "Reading", "Trips");

  it("leaves out collections the resource is already in", () => {
    const choices = resolveAddChoices(all, [all[0]], "");
    expect(choices.matches.map((c) => c.label)).toEqual(["Reading", "Trips"]);
    expect(choices.createLabel).toBeUndefined();
  });

  it("matches by name and offers to create a new name", () => {
    const choices = resolveAddChoices(all, [], " tr ");
    expect(choices.matches.map((c) => c.label)).toEqual(["Travel", "Trips"]);
    expect(choices.createLabel).toBe("tr");
  });

  it("does not offer to create a name that already exists", () => {
    expect(resolveAddChoices(all, [all[0]], "travel").createLabel).toBe(
      undefined
    );
  });
});
