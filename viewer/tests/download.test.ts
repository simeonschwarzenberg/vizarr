// @vitest-environment happy-dom
import { Provider } from "jotai";
import { type ForwardedRef, act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";

import Menu from "../src/components/Menu";
import Viewer from "../src/components/Viewer";
import * as png from "../src/download";
import { ViewStateContext } from "../src/hooks";
import { viewStateAtom } from "../src/state";

type RenderFrame = (context: { gl: { isContextLost: () => boolean } }) => void;
let renderFrame: RenderFrame;
const redraw = vi.fn();

vi.mock("deck.gl", async (importOriginal) => {
  const deck = await importOriginal<typeof import("deck.gl")>();
  const { forwardRef, useEffect, useImperativeHandle, useRef } = await import("react");
  return {
    ...deck,
    default: forwardRef(function TestDeck(
      { onLoad, onAfterRender }: { onLoad: () => void; onAfterRender: RenderFrame },
      ref: ForwardedRef<unknown>,
    ) {
      const canvas = useRef<HTMLCanvasElement>(null);
      useImperativeHandle(ref, () => ({
        deck: { width: 32, height: 32, isInitialized: true, getCanvas: () => canvas.current, redraw },
      }));
      useEffect(onLoad, [onLoad]);
      useEffect(() => {
        renderFrame = onAfterRender;
      }, [onAfterRender]);
      return createElement("canvas", { ref: canvas });
    }),
  };
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

test("downloads the canvas as a PNG and revokes its object URL", async () => {
  vi.useFakeTimers();
  const blob = new Blob(["png"], { type: "image/png" });
  const toBlob = vi.fn((callback: BlobCallback, type?: string) => {
    expect(type).toBe("image/png");
    callback(blob);
  });
  const canvas = document.createElement("canvas");
  Object.defineProperty(canvas, "toBlob", { value: toBlob });
  const createObjectURL = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:vizarr");
  const revokeObjectURL = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

  await png.downloadCanvasAsPng(canvas);

  expect(createObjectURL).toHaveBeenCalledWith(blob);
  expect(click).toHaveBeenCalledOnce();
  const link = click.mock.instances[0] as HTMLAnchorElement;
  expect(link.download).toBe("vizarr.png");
  expect(link.href).toBe("blob:vizarr");
  expect(revokeObjectURL).not.toHaveBeenCalled();

  vi.advanceTimersByTime(1000);
  expect(revokeObjectURL).toHaveBeenCalledWith("blob:vizarr");
});

test("reports when the browser cannot encode the canvas", async () => {
  const canvas = document.createElement("canvas");
  Object.defineProperty(canvas, "toBlob", { value: vi.fn((callback: BlobCallback) => callback(null)) });

  await expect(png.downloadCanvasAsPng(canvas)).rejects.toThrow("could not create a PNG");
});

test("the download control captures the requested redraw, not the previous WebGL frame", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const download = vi.spyOn(png, "downloadCanvasAsPng").mockResolvedValue(undefined);
  try {
    await act(async () => {
      root.render(
        createElement(
          Provider,
          null,
          createElement(
            ViewStateContext.Provider,
            { value: viewStateAtom },
            createElement(Menu),
            createElement(Viewer),
          ),
        ),
      );
    });

    const frame = { gl: { isContextLost: () => false } };
    const button = container.querySelector<HTMLButtonElement>('button[aria-label="Download current view as PNG"]');

    renderFrame(frame);
    button?.click();
    expect(redraw).toHaveBeenCalledOnce();
    expect(download).not.toHaveBeenCalled();

    renderFrame(frame);
    renderFrame(frame);
    expect(download).toHaveBeenCalledExactlyOnceWith(expect.any(HTMLCanvasElement));
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
