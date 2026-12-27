import { fireEvent, render } from "@testing-library/svelte";
import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { INode } from "@nucleum/features/memory/node/node.type";
import NodeThumbnailWebLink from "./NodeThumbnailWebLink.svelte";

function webLink(url: string): INode {
  return { id: "node:test-web-link", contentType: NodeType.LINK, url } as unknown as INode;
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("NodeThumbnailWebLink", () => {
  it("does not render a javascript: URL as a link", () => {
    const { container } = render(NodeThumbnailWebLink, {
      props: { item: webLink("javascript:alert(document.domain)//example.com") }
    });
    expect(container.querySelector("a")).toBeNull();
  });

  it("links an https URL and shows its domain", () => {
    const { container } = render(NodeThumbnailWebLink, {
      props: { item: webLink("https://example.com/article") }
    });
    const anchor = container.querySelector("a");
    expect(anchor?.getAttribute("href")).toBe("https://example.com/article");
    expect(anchor?.getAttribute("rel")).toBe("noopener noreferrer");
    expect(anchor?.textContent?.trim()).toBe("example.com");
  });

  it("adds https to a URL saved without a scheme", () => {
    const { container } = render(NodeThumbnailWebLink, {
      props: { item: webLink("example.com/article") }
    });
    expect(container.querySelector("a")?.getAttribute("href")).toBe("https://example.com/article");
  });

  it("puts the link in no button and keeps its click from the thumbnail around it", async () => {
    const { container } = render(NodeThumbnailWebLink, {
      props: { item: webLink("https://example.com/article") }
    });
    const onOuterClick = vi.fn();
    document.body.addEventListener("click", onOuterClick);
    const anchor = container.querySelector("a") as HTMLAnchorElement;
    anchor.addEventListener("click", (event) => event.preventDefault());

    expect(anchor.closest("button")).toBeNull();
    await fireEvent.click(anchor);
    document.body.removeEventListener("click", onOuterClick);
    expect(onOuterClick).not.toHaveBeenCalled();
  });

  it("keeps a click on the icon from the thumbnail around it", async () => {
    const { container } = render(NodeThumbnailWebLink, {
      props: { item: webLink("https://example.com/article") }
    });
    const onOuterClick = vi.fn();
    document.body.addEventListener("click", onOuterClick);
    const anchor = container.querySelector("a") as HTMLAnchorElement;
    anchor.addEventListener("click", (event) => event.preventDefault());
    const icon = anchor.firstElementChild as Element;

    expect(icon).not.toBeNull();
    await fireEvent.click(icon);
    document.body.removeEventListener("click", onOuterClick);
    expect(onOuterClick).not.toHaveBeenCalled();
  });
});
