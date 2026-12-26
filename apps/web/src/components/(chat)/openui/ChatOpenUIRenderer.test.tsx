/** @vitest-environment jsdom */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ChatOpenUIRenderer } from "./ChatOpenUIRenderer";
import { OPENUI_EDGE_FIXTURE } from "./openuiFixtures";

vi.mock("@/i18n/react", () => ({ useTranslations: () => (key: string) => key }));

it("renders streamed answers and enables follow-up only after completion", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  const onSubmit = vi.fn(() => true);
  const render = (source: string, isStreaming: boolean) =>
    act(async () => {
      root.render(
        <ChatOpenUIRenderer
          source={source}
          isStreaming={isStreaming}
          disabled={false}
          onSubmit={onSubmit}
        />,
      );
    });
  try {
    await render(OPENUI_EDGE_FIXTURE.split("\nfollowup =")[0], true);
    expect(container.textContent).toContain("Quarterly change");
    await render(OPENUI_EDGE_FIXTURE, true);
    expect(container.querySelector("input")?.disabled).toBe(true);
    await render(OPENUI_EDGE_FIXTURE, false);
    expect(container.querySelector('[role="status"]')).toBeNull();
    expect(container.querySelector("input")?.disabled).toBe(false);
    expect(onSubmit).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
