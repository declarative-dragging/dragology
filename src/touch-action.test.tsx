// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { Draggable } from "./draggable";
import { DraggableRenderer } from "./DraggableRenderer";

afterEach(cleanup);

it("scopes touch-action: none to draggable elements, not the whole canvas", () => {
  // Issue #6: the root <svg> had touch-action: none, so a tap-drag on empty
  // canvas near a control was captured too, blocking the page's own scroll.
  const draggable: Draggable<{ x: number }> = ({ state, d }) => (
    <rect
      data-testid="handle"
      width={10}
      height={10}
      dragologyOnDrag={() => d.fixed(state)}
    />
  );

  const { container, getByTestId } = render(
    <DraggableRenderer
      draggable={draggable}
      initialState={{ x: 0 }}
      width={100}
      height={100}
    />,
  );

  const svg = container.querySelector("svg");
  expect(svg?.style.touchAction).not.toBe("none");
  expect(getByTestId("handle").style.touchAction).toBe("none");
});
