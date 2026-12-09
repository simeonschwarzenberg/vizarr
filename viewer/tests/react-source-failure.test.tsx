import { Matrix4 } from "math.gl";
// @vitest-environment happy-dom
import { act, createElement } from "react";
import { type Root, createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";

import type { ZarrPixelSource } from "../src/ZarrPixelSource";
import VizarrViewer from "../src/components/VizarrViewer";
import * as io from "../src/io";
import type { SourceData } from "../src/state";

vi.mock("../src/components/LoadingIndicator", () => ({ default: () => null }));
vi.mock("../src/components/Menu", () => ({ default: () => "menu-mounted" }));
vi.mock("../src/components/Viewer", () => ({ default: () => "viewer-mounted" }));
vi.mock("../src/components/Snackbar", () => ({
  InfoSnackbar: ({ message }: { message: string }) => message,
  SnackbarHost: () => null,
}));

let root: Root;
let container: HTMLDivElement;

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
  vi.restoreAllMocks();
});

test("All-failed React batches leave the menu mounted and show a source-level notification", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  vi.spyOn(io, "loadSources").mockResolvedValue([{ status: "rejected", reason: new Error("private request details") }]);

  await act(async () => {
    root.render(createElement(VizarrViewer, { sources: ["https://example.test/broken.zarr?token=private"] }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  expect(container.textContent).toContain("menu-mounted");
  expect(container.textContent).toContain("viewer-mounted");
  expect(container.textContent).toContain("No images loaded");
  expect(container.textContent).toContain("broken: Failed to load source.");
  expect(container.textContent).not.toContain("private");
  expect(container.textContent).not.toContain("Failed to load image");
});

test("A mixed React batch keeps the successful source and records the failed entry", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  const healthyUrl = "https://example.test/healthy.zarr";
  const healthySource: SourceData = {
    loader: [{ shape: [32, 32], meta: {} } as ZarrPixelSource],
    channel_axis: null,
    colors: ["#FFFFFF"],
    names: ["channel_0"],
    contrast_limits: [[0, 255]],
    visibilities: [true],
    defaults: { selection: [0, 0], colormap: "", opacity: 1 },
    model_matrix: new Matrix4(),
    axis_labels: ["y", "x"],
  };
  vi.spyOn(io, "loadSources").mockResolvedValue([
    {
      status: "fulfilled",
      value: [
        {
          ...healthySource,
          id: "healthy",
          sourceIndex: 0,
          subIndex: 0,
          config: { source: healthyUrl, label: "Healthy" },
        },
      ],
    },
    { status: "rejected", reason: new Error("private request details") },
  ]);

  await act(async () => {
    root.render(
      createElement(VizarrViewer, {
        sources: [healthyUrl, "https://example.test/broken.zarr?token=private"],
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  expect(container.textContent).toContain("menu-mounted");
  expect(container.textContent).toContain("viewer-mounted");
  expect(container.textContent).not.toContain("No images loaded");
  expect(container.textContent).toContain("broken: Failed to load source.");
  expect(container.textContent).not.toContain("private");
});
