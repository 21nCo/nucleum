import "@tests/fixtures/match-media";
import { cleanup, fireEvent, render, screen } from "@testing-library/svelte";
import { afterEach, expect, it, vi } from "vitest";
import { ResourceActions } from "@nucleum/features/records/resource.actions";
import PropertyItem from "./PropertyItem.svelte";
import { PropertyType } from "./property.type";

afterEach(cleanup);

it("can duplicate again after the editor with a refused property closes", async () => {
  const item = { id: "node:test-property-owner", createdAt: new Date(0), updatedAt: new Date(0) };
  const save = vi.fn().mockRejectedValueOnce(new Error("Test property refused")).mockResolvedValue(undefined);
  const openEditor = () => render(PropertyItem, {
    props: {
      item,
      property: { id: "property:test-mood", label: "Mood", type: PropertyType.TEXT },
      onChange: save
    }
  });
  const type = (value: string) => fireEvent.input(screen.getByRole("textbox"), { target: { value } });
  const copy = vi.fn(async () => {});
  const duplicate = new ResourceActions(item).duplicate(copy)[0].callback!;

  const first = openEditor();
  await type("Refused value");
  await duplicate();
  expect(save).toHaveBeenCalledOnce();
  expect(copy).not.toHaveBeenCalled();
  first.unmount();

  openEditor();
  await type("New value");
  await duplicate();
  expect(save.mock.calls.at(-1)?.[0].detail).toBe("New value");
  expect(copy).toHaveBeenCalledOnce();
});
