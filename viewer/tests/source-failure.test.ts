import { atom } from "jotai";
import { createStore } from "jotai/vanilla";
import { Matrix4 } from "math.gl";
import { afterEach, expect, test, vi } from "vitest";

import * as io from "../src/io";
import {
  type ImageLayerConfig,
  type SourceData,
  type ViewState,
  addImageAtom,
  clearBatchSourceFailuresAtom,
  isLoadingAtom,
  navigateIntoAtom,
  recordSourceFailureAtom,
  setAcquisitionAtom,
  sourceErrorAtom,
  sourceFailuresAtom,
  sourceInfoAtom,
  viewStateAtom,
} from "../src/state";

afterEach(() => {
  vi.restoreAllMocks();
});

const seedViewerAtom = atom(
  null,
  (_get, set, state: { sources: Array<SourceData & { id: string }>; viewState?: ViewState }) => {
    set(sourceInfoAtom, state.sources);
    if (state.viewState) {
      set(viewStateAtom, state.viewState);
    }
  },
);

function sourceData(): SourceData {
  return {
    loader: [],
    channel_axis: null,
    colors: [],
    names: [],
    contrast_limits: [],
    visibilities: [],
    defaults: { selection: [], colormap: "", opacity: 1 },
    model_matrix: new Matrix4(),
    axis_labels: [],
  };
}

test("A failed add is source-scoped, safe to display, and does not prevent a later add", async () => {
  const store = createStore();
  const config: ImageLayerConfig = { source: "https://example.test/secret.zarr?token=private" };
  const existing: SourceData & { id: string } = {
    ...sourceData(),
    id: "working-source",
    name: "Working image",
    config: { source: "https://example.test/working.zarr" },
  };
  store.set(seedViewerAtom, { sources: [existing] });
  const failure = new Error("request failed for token=private");
  vi.spyOn(io, "createSourceData").mockRejectedValueOnce(failure).mockResolvedValueOnce([sourceData()]);

  await store.set(addImageAtom, config);

  const [recorded] = store.get(sourceFailuresAtom);
  expect(recorded).toMatchObject({
    name: "secret",
    message: "Failed to load source.",
    config,
    operation: { kind: "add" },
  });
  expect(recorded.message).not.toContain("private");
  expect(store.get(sourceInfoAtom)).toEqual([existing]);
  expect(store.get(sourceErrorAtom)).toBeNull();
  expect(store.get(isLoadingAtom)).toBe(false);

  await store.set(addImageAtom, config);

  expect(store.get(sourceInfoAtom)).toHaveLength(2);
  expect(store.get(sourceFailuresAtom)).toHaveLength(1);
  expect(store.get(isLoadingAtom)).toBe(false);
});

test("A failed acquisition replacement keeps the working source and records its operation", async () => {
  const store = createStore();
  const source: SourceData & { id: string } = {
    ...sourceData(),
    id: "working-source",
    name: "Working image",
    config: { source: "https://example.test/working.zarr" },
  };
  const sources: Array<SourceData & { id: string }> = [source];
  const viewState: ViewState = { zoom: 2, target: [4, 5] };
  const seedState: { sources: Array<SourceData & { id: string }>; viewState?: ViewState } = {
    sources,
    viewState,
  };
  store.set(seedViewerAtom, seedState);
  vi.spyOn(io, "createSourceData").mockRejectedValue(new Error("acquisition unavailable"));

  await store.set(setAcquisitionAtom, { id: source.id, acquisitionId: 7 });

  expect(store.get(sourceInfoAtom)).toEqual([source]);
  expect(store.get(viewStateAtom)).toBe(viewState);
  expect(store.get(sourceFailuresAtom)).toMatchObject([
    {
      config: { source: "https://example.test/working.zarr", acquisition: "7" },
      operation: { kind: "acquisition", targetSourceId: source.id, acquisitionId: 7 },
    },
  ]);
  expect(store.get(sourceErrorAtom)).toBeNull();
  expect(store.get(isLoadingAtom)).toBe(false);
});

test("A failed navigation retains source history and records the exact attempted target", async () => {
  const store = createStore();
  const source: SourceData & { id: string } = {
    ...sourceData(),
    id: "working-source",
    name: "Plate",
    config: { source: "https://example.test/plate.zarr" },
    history: [],
  };
  const sources: Array<SourceData & { id: string }> = [source];
  store.set(seedViewerAtom, { sources });
  vi.spyOn(io, "createSourceData").mockRejectedValue(new Error("field unavailable"));

  const request: { id: string; source: string; name?: string } = {
    id: source.id,
    source: "https://example.test/plate.zarr/A/1",
    name: "Well A1",
  };
  await store.set(navigateIntoAtom, request);

  expect(store.get(sourceInfoAtom)).toEqual([source]);
  expect(store.get(sourceFailuresAtom)).toMatchObject([
    {
      name: "Well A1",
      config: { source: "https://example.test/plate.zarr/A/1" },
      operation: {
        kind: "navigation",
        targetSourceId: source.id,
        history: [{ source: "https://example.test/plate.zarr", name: "Plate", acquisition: undefined }],
        name: "Well A1",
      },
    },
  ]);
  expect(store.get(isLoadingAtom)).toBe(false);
});

test("Failure records for duplicate inputs have independent attempt identifiers", () => {
  const store = createStore();
  const attempted: ImageLayerConfig = { source: "https://example.test/repeated.zarr" };

  store.set(recordSourceFailureAtom, {
    config: attempted,
    operation: { kind: "batch" },
  });
  store.set(recordSourceFailureAtom, {
    config: attempted,
    operation: { kind: "batch" },
  });
  store.set(recordSourceFailureAtom, {
    config: attempted,
    operation: { kind: "add" },
  });

  const failures = store.get(sourceFailuresAtom);
  expect(failures).toHaveLength(3);
  expect(new Set(failures.map(({ id }) => id)).size).toBe(3);
  expect(failures[0].config).toBe(attempted);

  store.set(clearBatchSourceFailuresAtom, null);

  expect(store.get(sourceFailuresAtom).map(({ operation }) => operation.kind)).toEqual(["add"]);
});
