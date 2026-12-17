# Slow-store resilience: implementation handoff

## Purpose and working rules

This is the implementation basis for independent AI sessions. Implement **one
numbered feature per session**, including its tests and documentation. Read this
file's shared context and that feature's complete section before editing.

The goal is to make slow or failing stores usable without disabling the whole
viewer. Prefer precise, minimally invasive changes over redesigning storage,
rendering, or the public viewer API.

**This document is a plan, not implemented behavior.** The initial status of every
feature below is **not implemented**. Update its status and evidence after each
implementation; do not infer completion from earlier discussion.

Constraints:

- Do not modify the experimental application, notebooks, private image archive,
  or installed dependency code. In particular, leave
  [python/test_widget.py](../../python/test_widget.py) and the modified
  `python\.venv\Lib\site-packages\zarr\storage\_zip.py` alone.
- Preserve unrelated worktree changes. At planning time, the worktree contained
  existing changes to Python widget logging, documentation, tests, dependencies,
  and notebooks. Re-read current files; do not overwrite them with baseline code.
- Keep successful rendering, channel selection, navigation, plugin callbacks,
  and image transforms unchanged.
- Do not invent metadata, substitute zero-filled pixels for failed reads, treat
  timeouts as missing keys, or silently suppress backend errors.
- No automatic retry loops in the initial implementation.
- No dependency upgrades, package-version edits, or release workflow changes.
- Do not commit unless asked. Ordinary implementation branches start from
  `origin/dev`; PRs target `dev`. Establish an issue before a PR and inspect the
  repository PR template when preparing one.
- An implementation session must run focused tests plus `pnpm check` and
  `pnpm lint` before handoff. Record exact commands and outcomes, including
  unrelated baseline failures. Do not claim a check passed if it was not run.

## Verified problem and important distinctions

### Request bridge

The Python widget's [JavaScript module](../../python/src/vizarr/_widget.js)
adapts a Python store to `has(key)` and `get(key)`. Each operation sends a custom
message with a UUID and awaits a correlated reply. `send()` has a hard-coded
default of 3000 milliseconds. Its callers do not expose that option to Python.

On expiry, JavaScript rejects with a generic error and removes its reply
listener. Python can continue working and return a valid reply later, but that
reply cannot resolve the rejected request. A timeout is therefore a failed read,
not a slow read that eventually resumes.

The [Python handler](../../python/src/vizarr/_widget.py) schedules store requests
as asyncio tasks. Normal replies contain `success: true` and binary bytes, or
`success: false` for a missing key. Store exceptions currently do not produce an
explicit correlated error reply. Task tracking removes completed tasks but does
not itself report their failures.

### Initialization versus rendering

The decisive boundary is the **operation consuming the read**, not whether its
key represents metadata or a pixel chunk.

- [createSourceData](../../viewer/src/io.ts) and
  [loadOmeMultiscales](../../viewer/src/ome.ts) initialize sources.
- Without `omero` display metadata, `defaultMeta()` calculates contrast using a
  complete lowest-resolution raster.
- [calcDataRange/calcConstrastLimits](../../viewer/src/utils.ts) await that raster.
  A required chunk failure here rejects source initialization.
- Optional labels discovery catches `NodeNotFoundError`, not timeout errors.
  A missing labels group is acceptable; an unanswered probe cannot establish
  that the group is missing.
- Once initialized, [ZarrPixelSource](../../viewer/src/ZarrPixelSource.ts) serves
  rendering selections. Each request resolves only when its complete selection
  is available. A Zarr chunk is not necessarily a display tile.
- Its `onTileError()` is currently a no-op. Rendering failure can leave a blank
  image without the initialization error screen.

Do not promise progressive rendering of the successfully fetched pieces of an
incomplete raster. That would require a different rendering contract and is out
of scope.

### Evidence from the user's image

A temporary test used the actual archive, installed modified Python store,
widget request functions, and local viewer initialization. Both threshold cases
were checked; the temporary test was removed afterward. No production fix was
made.

The measured sequence was:

| Store get counter | Operation |
| --- | --- |
| 1-7 | Python `zarr.open()` |
| 8-14 | Viewer root and pyramid metadata |
| 15-30 | All 16 chunks of the lowest-resolution contrast raster |
| 31-35 | Pyramid metadata opened again |
| 36-38 | Optional labels-group probes |

With slowdown after count 30 and only `.zattrs`, `.zgroup`, and `.zarray`
exempted, request 38 (`labels/zarr.json`) timed out. The missing-key reply arrived
after its JavaScript listener had been removed. With cutoff 60, initialization
completed with five resolutions and contrast limits `[6, 184]`.

The user then exempted `zarr.json` too. Initialization no longer failed, but later
pixel requests were slow and the image was blank. That observation is consistent
with contrast reads finishing before the slowdown and rendering reads timing out.

These counter values are specific to that archive and trace, not product
invariants. Do not turn them into constant-checking tests. Use generated,
network-free fixtures and controlled delayed/rejected store reads instead.

The experimental `time.sleep(4)` inside an async method blocks Python's event
loop. It is not a simulation of independent asynchronous requests. Do not change
the experiment as part of this plan, and do not claim a generic asynchronous
backend will have identical queueing behavior.

### There are two viewer entry points

1. [createViewer](../../viewer/src/api.tsx), used by the widget:
   `addImageAtom` records a global `sourceErrorAtom`; the API component removes
   the viewer and menu when that error is set. There is no automatic reset.
2. [VizarrViewer](../../viewer/src/components/VizarrViewer.tsx), used by composed
   React applications:
   [loadSources](../../viewer/src/io.ts) already uses `Promise.allSettled`.
   Successful sources in a mixed batch survive. Failed entries are logged and
   dropped; when all fail, a global error is shown. The component's menu visibility
   also depends on that error.

Additionally, `setAcquisitionAtom` and `replaceSource()` in
  [state](../../viewer/src/state.ts) record global errors on failed replacements,
although they do not replace the successful source data until a load succeeds.

Do not describe all entry points as having the same current behavior. Reuse
existing independent settlement instead of adding a second loading framework.

### Distribution boundary

The widget imports the published viewer from:

```text
https://esm.sh/@biongff/vizarr?deps=react@18,react-dom@18
```

During investigation this resolved to viewer 1.5.0. This is a historical
observation, not a pin or guarantee about the current response.

Editing local viewer TypeScript does **not** automatically change the viewer used
by the widget. Bridge unit tests mock the viewer; they cannot verify published
viewer behavior. Validate viewer changes locally, and use a test-only local build
or controlled integration harness for widget/viewer integration. Do not silently
rewrite the production CDN import to a development path. Feature 0 below provides
an explicit opt-in local testing path while preserving production behavior.
Release viewer-side features before production bridge code requires a new public
viewer method.

## Implementation order and dependencies

| Order | Feature | Prerequisites | Initial status |
| --- | --- | --- | --- |
| 0 | Local viewer/widget integration testing | None | Not implemented |
| 1 | Configurable bridge deadline and reliable disposal | None | Not implemented |
| 2 | Explicit backend-error replies | None; integrate with 1 if present | Not implemented |
| 3 | Isolate source failures without unmounting the viewer | None | Not implemented |
| 4 | Persistent failed-source entries with Retry / Remove | 3 | Not implemented |
| 5 | Visible tile failures and explicit rendering retry | 3, 4 | Not implemented |
| 6 | Abort-signal support in the bridge | 1 | Not implemented |
| 7 | Opt-in bounded cache for Python-backed reads | 1, 6 | Not implemented |

Implement 0 first so subsequent sessions can test local changes in the actual
Python widget without publishing. It is an integration-validation prerequisite,
not a dependency of the runtime features or their isolated unit tests.

Then implement 1-4: they address access to slow stores, honest errors, and
recoverable source loading. Feature 5 addresses blank/degraded images.
Features 6-7 are subsequent efficiency/lifecycle improvements, not substitutes
for timeout configuration or recovery.

Dependencies are actual prerequisites, not just table order. Feature 2 can be
implemented before 1; feature 3 is independent of the Python bridge.

## 0. Local viewer/widget integration testing

**Status:** Implemented and browser/Python-host round trip verified.

### Problem

Local TypeScript changes are not visible inside the Python widget merely because
the repository was rebuilt. Releasing each intermediate change to test it would
be slow and unsafe. Mocked bridge tests also cannot establish that a changed
viewer works with real Python custom messages and binary replies.

### Two complementary testing paths

**Viewer-only development:** run `pnpm dev` from the repository root.
[The application Vite configuration](../../sites/app/vite.config.js) aliases
`@biongff/vizarr` to local source in development mode. This is already implemented
and suitable for fast React/viewer iteration. It does not test the Python bridge.

**Python/widget integration:** build and serve an opt-in local bundle of the real
widget entry, with its viewer import resolved to local source. Use the unchanged
experimental application or another existing Python widget host.

### Minimal implementation contract

Add a dedicated development Vite build configuration that:

- Uses [the existing widget module](../../python/src/vizarr/_widget.js) as its
  entry point. Do not copy its request/render code into a second widget.
- Aliases its exact esm.sh viewer import to
  [viewer/src/index.tsx](../../viewer/src/index.tsx).
- Resolves its esm.sh debounce import to the locally installed
  `just-debounce-it` package. It is already a
  [sites/app dependency](../../sites/app/package.json); resolve it from that
  package instead of adding a redundant dependency without necessity.
- Bundles React and browser dependencies consistently. Do not inherit the normal
  viewer library's externalization rules: its bare external imports are not
  directly browser-resolvable.
- Preserves working codec/dynamic-import/asset URLs. Serve any generated chunks
  or WASM alongside the entry; do not assume concatenating the entry into Python
  makes relative asset URLs work.
- Writes generated output into an explicitly git-ignored development directory,
  for example `python/.widget-dev`. Never commit generated bundles.

Add a documented root command, `pnpm widget:dev`, to build/watch and serve that
output on a loopback address, with a default URL such as
`http://localhost:10002/widget.js`. Prefer existing tooling and a small
development-only launcher over introducing a framework or production server.
The launcher must own and clean up its watcher/server processes.

The command must:

- Wait for a successful initial build before reporting readiness.
- Make the entry and associated assets reachable and provide cross-origin access
  for the local widget host. Keep the server loopback-only; avoid exposing
  repository files, directory listings, or arbitrary filesystem paths.
- Rebuild when local widget/viewer source changes.
- Report build/serve errors explicitly instead of claiming an old bundle is the
  new successful build.
- Document that rebuilding is not equivalent to replacing an already-imported
  JavaScript module in a running widget.

Add an environment-selected Python `_esm` override:

```powershell
$env:VIZARR_WIDGET_DEV_URL = 'http://localhost:10002/widget.js'
```

When configured, the Python widget loads this URL instead of its packaged
JavaScript module. When absent, it keeps the existing production `_esm` behavior
and CDN import exactly. Validate a configured development URL and report invalid
configuration clearly; do not silently fall back to production.

Use this development override at module import/class initialization, with its
lifetime documented: set the environment variable **before** importing `vizarr`,
and restart the Python host when changing it. Do not add a synchronized model
property or modify image-source configuration to select widget implementation.

Serve with suitable development cache headers. A same-URL ES module can still be
cached within a browser document, so document a reliable reload procedure:
restart/recreate the Python widget and reload the page, or change the development
URL's revision query when necessary. No automatic HMR guarantee is required.

### Files and documentation

- [Python Viewer](../../python/src/vizarr/_widget.py): opt-in `_esm` selection.
- A small dedicated Vite config/development launcher at repository scope or under
  `python`, with root [package.json](../../package.json) commands as needed.
- The relevant `.gitignore` for generated output.
- [Python README](../../python/README.md): exact startup, rebuild/reload, shutdown,
  cache-busting, and production-restoration instructions.
- Existing [Python tests](../../python/tests/test_widget.py): default/override/
  invalid URL behavior, isolated from the process's ambient environment.
- A focused integration smoke check using the local bundle and a real Python
  widget host. Keep this separate from mocked bridge unit tests.

Do not modify the experimental application, installed store, notebooks, normal
production viewer build, package versions, or release workflows.

### Acceptance tests and manual verification

1. With no override, Python still selects the packaged widget JavaScript.
2. With a valid local override, Python selects exactly the configured URL;
   invalid configuration fails explicitly.
3. `pnpm widget:dev` builds successfully, serves its entry/assets, and reports
   readiness only after success. Verify HTTP responses, not just a running PID.
4. Inside the Python widget, a temporary harmless local viewer change is visible,
   proving the local source is used rather than the published viewer.
5. Python-backed store requests reach Python; correlated binary replies produce
   a visible image using an existing/generated small fixture.
6. A second local change is visible after the documented rebuild/reload procedure.
7. Removing the override and restarting restores production behavior.
8. Shutting down the development command leaves no watcher/server children.
9. Remove the temporary proof change; only tooling, override, docs, and focused
   tests remain.

Do not count a normal app preview or a mocked viewer test as proof of 4-6.
If browser/widget-host access is unavailable, mark integration verification
outstanding instead of claiming feature 0 fully verified.

**Done when:** subsequent AI sessions can run a documented local command and test
the updated viewer with real Python store messages, without publishing or
editing the experimental setup.

### Implementation evidence

- `uv run --group dev pytest tests/test_widget.py` — passed, 18 tests.
- `uv run --group dev ruff check src/vizarr/_widget.py tests/test_widget.py` —
  passed.
- `pnpm widget:dev` — the corrected build emitted a default-exporting widget
  entry and its viewer bundle chunk. Both returned HTTP 200 with CORS enabled;
  the chunk included a temporary local-source proof marker and no unresolved
  `process.env.NODE_ENV`. Editing viewer source caused a successful watched
  rebuild.
- `pnpm check` — passed with exit code 0. The viewer declaration build printed
  TS2742 diagnostics for existing `DenseSlider`/`DenseInput` declarations.
- `pnpm lint` — failed with 115 Biome formatting errors across existing files;
  no unrelated formatting changes were applied.
- `pnpm test` — 44 of 46 tests passed. Both failures were in
  `viewer/tests/acquisition.test.ts` because the EBI endpoint refused the
  connection (`ECONNREFUSED 193.62.54.231:443`).
- A temporary Shiny host served a generated 128x128 OME-Zarr fixture from a
  Python `MemoryStore`. The browser loaded
  `http://localhost:10002/widget.js?revision=2`, displayed the viewer and
  rendered image, and exposed the temporary `round-trip-revision-2` marker from
  local viewer source after a host restart and page reload. Python logs recorded
  correlated successful metadata replies and four binary chunk replies (305
  bytes each). This verifies the actual bridge and the documented rebuild/reload
  flow without the experimental app or a published viewer.
- The temporary source marker, generated bundle, and test hosts were removed or
  stopped after verification. The tests above cover restoring the packaged
  `_esm` when the override is absent.

## 1. Configurable bridge deadline and reliable disposal

**Status:** Implemented and verified.

**Files changed:**
- `python/src/vizarr/_widget.py`: synchronized `request_timeout` traitlet with positive-finite/`None` validation.
- `python/src/vizarr/_widget.js`: per-render pending request cleanup, configurable deadlines, disposal rejection, and debounced view-state cancellation.
- `python/tests/test_widget.py` and `python/tests/test_widget_js.mjs`: traitlet and bridge lifecycle coverage.
- `python/README.md`: timeout units, `None` behavior, scope, and validation documentation.

**Verification:**
- `node --test tests/test_widget_js.mjs` from `python`: 2 passed.
- `uv run pytest tests/test_widget.py` from `python`: 25 passed.

### Problem

Users cannot accommodate stores taking more than three seconds or opt out of the
deadline. Disabling expiry without disposal would leave unresolved listeners and
promises alive indefinitely.

### Implementation contract

Add a synchronized Python traitlet named `request_timeout`:

```python
viewer = vizarr.Viewer(request_timeout=30.0)  # seconds
viewer.request_timeout = None               # no deadline
```

- Default: `3.0` seconds, preserving existing behavior.
- Accept positive finite numbers or `None`. Reject zero, negatives, NaN, and
  infinities explicitly through traitlets validation. Do not interpret invalid
  values as disabling the deadline.
- Constructor and assignment use the same validation and synchronization.
- Read the value when sending each new request; convert seconds to milliseconds.
- Changes affect new requests only. Existing timers are not reset.
- `None` means do not schedule a timeout, not `setTimeout(..., 0)` or infinity.
- This setting applies to Python-backed `has` and `get` only. URL sources bypass
  the bridge and must not inherit a fictitious network timeout setting.
- Timeout errors identify the operation and key as well as the deadline; do not
  include store data or buffers.
- Preserve normal and missing-key reply behavior and existing debug logging.

Use a small per-render pending-request collection and one idempotent cleanup
path for success, timeout, synchronous send failure, and widget disposal. Return
the anywidget render cleanup function; unsubscribe the model listeners registered
by that render, reject pending requests with an abort/disposal error, clear
timers, and call the existing viewer `destroy()`. Store the debounced view-state
callback so its pending work can be cancelled using the debounce library's actual
API. Do not introduce a global request service.

No Python cancellation protocol is needed in this feature. Disposal releases
JavaScript resources; it does not promise to stop already-running store I/O.

### Files and prior art

- [Python Viewer](../../python/src/vizarr/_widget.py): traitlets and constructor.
- [Bridge](../../python/src/vizarr/_widget.js): `send`, `get_source`, render cleanup,
  model typedef and JSDoc.
- [Python tests](../../python/tests/test_widget.py): traitlet validation/sync.
- [Bridge tests](../../python/tests/test_widget_js.mjs): existing fake model and
  mocked viewer.
- [Python README](../../python/README.md): new setting, units, scope, and cleanup.

### Acceptance tests

1. A delayed correlated reply succeeds under a sufficiently long configured
   deadline, and rejects under a shorter one.
2. With `None`, no expiry timer is created and a delayed reply still resolves.
3. Changing the setting affects a new request but not an existing one.
4. Invalid values fail Python validation; default remains three seconds.
5. Success, timeout, send failure, and disposal all remove request resources.
6. Disposal rejects an unresolved no-deadline request; late replies are ignored.
7. URL sources remain strings and do not send bridge requests.

Use controlled timers rather than repeated real multi-second sleeps. Preserve
the current UUID and binary-reply tests. Check the installed Node test-mocking
API rather than assuming a particular timer API is available.

**Done when:** tests pass, documentation matches the API, and no disabled-timeout
request can survive render disposal with its JavaScript resources attached.

## 2. Explicit backend-error replies

**Status:** Implemented and verified.

**Files changed:**
- `python/src/vizarr/_widget.py`: optional, omitted-by-default error field; narrow backend-operation error replies; unexpected task exception logging.
- `python/src/vizarr/_widget.js`: prompt rejection with the distinct `StoreBackendError`.
- `python/tests/test_widget.py` and `python/tests/test_widget_js.mjs`: correlated safe-error, cancellation, and unexpected-task coverage.
- `python/README.md`: distinction between missing keys, backend errors, and cancellation.

### Problem

A raised store exception is different from a missing key and from an unanswered
request. Currently only the last two outcomes are represented at the bridge.

### Implementation contract

Extend `StoreResult` with an optional error description, omitted on ordinary
replies. Keep the existing `success` field and binary layout:

```text
existing key:  { success: true } + binary buffer
missing key:  { success: false }
store error:  { success: false, error: "<safe description>" }
```

Older JavaScript can still read ordinary replies. New JavaScript rejects when an
error field is present; it must not return `undefined` or `false` for that reply.
Use a distinct backend-error name or class so it is distinguishable from timeout
and cancellation without parsing message wording.

Catch exceptions narrowly around `store.exists` and `store.get`, log the original
exception using the repository logger, and send one correlated error reply with
no buffers. A caught error is handled explicitly, not swallowed.

Do not serialize a traceback or blindly expose arbitrary exception text: store
exceptions can include credentials or signed URLs. A safe client message can name
the exception class and say the backend operation failed; detailed diagnostics
stay in the Python log. Existing key-path debug logging already has documented
privacy implications.

Do not catch `BaseException` or turn asyncio cancellation into a backend failure.
Ensure task completion retrieves/logs unexpected exceptions outside the normal
store-operation path. Invalid protocol messages must not be reported as success;
do not invent a correlation ID when a malformed message has none.

### Files

[Python handler](../../python/src/vizarr/_widget.py),
[bridge](../../python/src/vizarr/_widget.js), both existing Python/bridge test
files, and [Python README](../../python/README.md).

### Acceptance tests

- Both `exists` and `get` raising produce a matching UUID, safe error field, and
  no buffers; the original exception is logged.
- JavaScript rejects promptly with a backend error, even with no deadline.
- Missing keys retain `false` / `undefined` semantics.
- Normal binary replies remain unchanged, including omission of the error field.
- Cancellation is not serialized as a missing-key or backend-error reply.
- Unexpected task exceptions are observed, not left as un-retrieved task errors.

**Done when:** backend failure, absence, timeout, and cancellation remain distinct
through the full bridge.

### Implementation evidence

- From `python`, `node --test tests\test_widget_js.mjs` — passed, 2 tests.
- From `python`, `uv run --group dev pytest tests\test_widget.py` — passed, 29 tests.
- From `python`, `uv run --group dev ruff check src\vizarr\_widget.py tests\test_widget.py` — passed.
- From `python`, `uv run --group dev ty check` — passed.
- `pnpm check` — passed with exit code 0; declaration generation reported the existing `DenseSlider`/`DenseInput` TS2742 diagnostics.
- `pnpm lint` — failed on existing repository formatting errors; no unrelated formatting changes were applied.

Store errors are tested in the Python handler and JavaScript bridge unit tests;
the real widget-host integration path was not repeated for this error case. The
published esm.sh viewer boundary is unchanged. Feature 3 must preserve the
backend error as distinct from missing-key, timeout, and cancellation outcomes.

## 3. Isolate source failures without unmounting the viewer

**Status:** Implemented. All entry points retain typed, viewer-local failure
records and report source errors without replacing healthy viewer content.
Persistent Retry / Remove controls remain the next feature (4).

### Problem

A source error disables healthy sources and controls in the embedded viewer.
Failed replacement actions can set a global error even though old source data
remains usable. React all-failed loading lacks a usable recovery surface.

### Minimal implementation idea

Separate recoverable source-load failures from the existing viewer-wide error.
Introduce one small typed failure record/atom in
[state](../../viewer/src/state.ts), shared by all loading entry points. Keep
`sourceInfoAtom` restricted to successfully initialized `SourceData`; do not
create fake loaders or force every layer consumer to handle failed-source unions.

Retain enough information now for feature 4:

- Stable attempt/entry identifier, not just a URL (duplicate sources are valid).
- Display name and safe error message.
- Attempted `ImageLayerConfig`, including the original readable-store object.
- Operation kind: initial add/batch load, acquisition replacement, or navigation.
- For replacements, the target successful-source ID and exact proposed operation
  context, including acquisition/history/name where applicable.

These records are local JavaScript state, not serializable widget traitlets.
Do not serialize store objects into URLs.

Modify only source-loading error paths:

- `addImageAtom`: record and log failure; do not poison the viewer globally.
  Successful sources still append normally and can be added after a failed one.
- `setAcquisitionAtom` / `replaceSource`: retain the old working source and record
  the failed attempted replacement. On failure, do not change acquisition,
  navigation history, layer selection, or view state.
- React batch loading: reuse `allSettled`, retain successful results, and record
  failed input entries instead of only logging/dropping them.
- Both entry points keep viewer/menu mounted for recoverable source errors.
  When none loaded, show a non-blocking, honest empty/error state.
- Do not remove existing redirect behavior or reinterpret genuinely
  viewer-wide/unexpected errors as recoverable storage failures.
- Existing source warnings continue to work.

Use [SnackbarHost/InfoSnackbar](../../viewer/src/components/Snackbar.tsx) for a
source-level notification. Mount one host per viewer. A notification is not the
persistent recovery UI (feature 4).
Do not move notifications into a global cross-viewer singleton.

Retain balanced `beginLoadAtom` / `endLoadAtom` accounting on every outcome.
Keep the React effect's stale-result cancellation guard. Clear only obsolete
recoverable errors; do not clear unrelated errors merely because another source
loads.

### Files and context

[state](../../viewer/src/state.ts),
[embedded API](../../viewer/src/api.tsx),
[React component](../../viewer/src/components/VizarrViewer.tsx),
[loadSources](../../viewer/src/io.ts),
[Menu](../../viewer/src/components/Menu.tsx),
[Snackbar](../../viewer/src/components/Snackbar.tsx).

Extend existing viewer tests where suitable; a focused new source-recovery test
file is acceptable. Use the installed Jotai version's real test/store APIs.
Do not assume newer Jotai APIs are present.

### Acceptance tests

- Adding a failing source beside a working source leaves the latter and controls
  mounted and produces an explicit failure notification.
- Adding a working source after an earlier failure works without reconstructing
  the viewer.
- Mixed React batches retain their successful entries and record failed entries.
- All-failed loading leaves usable controls/empty state, not an irreversible
  full-screen replacement.
- Acquisition and navigation failures leave the old source and state intact.
- A chunk rejection during contrast initialization follows the same recoverable
  source-failure path as metadata rejection.
- Loading counts settle, redirects are preserved, and stale batch results do not
  overwrite newer inputs.

**Done when:** a recoverable source failure cannot unmount healthy viewer content.
Document the temporary limitation that persistent Retry / Remove arrives in 4.

### Implementation evidence

- `pnpm exec vitest run viewer/tests/source-failure.test.ts viewer/tests/react-source-failure.test.tsx` — passed, 6 tests.
- `pnpm exec vitest run viewer/tests/error-handling.test.ts viewer/tests/local-fixtures.test.ts viewer/tests/grid-geometry.test.ts viewer/tests/fit-to-viewport.test.ts viewer/tests/navigation-trail.test.ts viewer/tests/tooltip.test.ts viewer/tests/source-failure.test.ts viewer/tests/react-source-failure.test.tsx` — passed, 50 tests.
- `pnpm check` — passed; declaration generation still reports the existing `DenseSlider` / `DenseInput` TS2742 diagnostics.
- `pnpm test` — 50 passed, 2 failed because `viewer/tests/acquisition.test.ts` could not connect to EBI (`ECONNREFUSED 193.62.54.231:443`).
- `pnpm lint` — failed with 115 repository formatting errors; `biome lint` on the changed TypeScript files passed.

## 4. Persistent failed-source entries with Retry / Remove

**Status:** Not implemented. The successful-layer controller assumes a valid loader.

### Problem

A toast disappears and cannot explain a persistently blank/missing source.
Silently dropping failed sources makes retrying awkward, especially for
Python-readable objects without a URL.

### Minimal implementation idea

Render compact failed-attempt cards alongside successful layer controllers in
[Menu](../../viewer/src/components/Menu.tsx). A small separate failed-source
component is preferable to making the existing successful `LayerController`
accept invalid loader data.

Each card shows name, failure summary, and accessible **Retry** / **Remove**
buttons:

- Retry replays the recorded operation/configuration, not a reconstructed URL.
- Retry initial add/batch load creates the corresponding source results.
  Preserve existing v0.6 scene flattening and source/sub-index behavior.
- Retry replacement targets the retained successful source and replays the
  attempted acquisition/navigation operation.
- A pending retry disables duplicate retry clicks and shows loading.
- Success removes that failure card; failure updates the same card, not another.
- Remove dismisses the failed attempt. For a replacement failure, it does **not**
  remove the old healthy image.
- Removing a failed batch entry is viewer-local. Do not mutate host-owned React
  props or the widget's append-only `_configs`.
- Duplicate source URLs/stores have independent identifiers and actions.

Use a small attempt-generation guard so a late retry cannot resurrect a removed
card/source or overwrite a newer attempt. This is logical stale-result protection,
not a new Python cancellation protocol. Balance loading counts even if a result
is discarded.

Do not add remove controls for healthy images unless required by feature 5's
explicit retry implementation. General source management is outside this scope.

### Files

[state](../../viewer/src/state.ts), [Menu](../../viewer/src/components/Menu.tsx),
a small failed-source component under `viewer/src/components/`, and the loading
entry points from feature 3 if needed to preserve input-entry identity.
Update [viewer docs](./introduction.md) and relevant public API documentation.

### Acceptance tests

- Failed Python-readable configuration retries the same store object successfully.
- A repeat failure updates one card; duplicate URLs remain independent.
- Retry and Remove work when no source ever initialized.
- Failed replacement retry preserves the old source until success.
- Removing while retrying prevents late-result resurrection.
- Double retry cannot append duplicate images.
- Scene/multi-result retry preserves source and sub-index attribution.
- Healthy sources, view state, and plugins are not reset by unrelated retry.

**Done when:** every recorded load failure has a persistent explanation and
working recovery/dismissal actions in both viewer entry points.

## 5. Visible tile failures and explicit rendering retry

**Status:** Not implemented. `ZarrPixelSource.onTileError` is a no-op.

### Problem

Initialized sources can be blank or degraded when display requests fail.
Neither successful contrast reads nor late Python replies ensure visible pixels.
Users need a notification, persistent degraded status, and a way to retry.

### Minimal implementation idea

Wire the existing Viv/deck.gl tile-error callback at source-layer construction,
where the source ID and state setter can be captured. Prefer this over putting
UI/Jotai state inside `ZarrPixelSource`.

Store a source-scoped degraded/error summary separate from initialization failure
records. Keep healthy layers and successful tiles mounted. Show the summary in
the successful-source controller and emit a deduplicated source-level toast.

- Ignore ordinary abort/cancellation, using actual error types/names rather than
  substring matching.
- Do not show one toast per failed chunk/tile.
- Support both multiscale tile loading and the single-resolution image/raster
  error path. Inspect installed Viv behavior before choosing its callback.
- Add an explicit **Retry loading** action for the affected source.
- First inspect the existing layer-instance/atom invalidation helpers and
  installed deck.gl cache lifecycle. Reuse them to invalidate only that source's
  rendering requests, retaining its initialized loaders and channel/view state.
- If reliable source-local rendering invalidation cannot be achieved without
  internal dependency hooks, use an explicit source reload through feature 4's
  operation machinery. Document that it rereads metadata/contrast and restore
  compatible successful layer state; do not merely clear an error badge.
- Define status conservatively: retry moves to "retrying"; a new failure restores
  degraded status; report recovery only from a verified relevant loading-success
  callback. Do not claim all missing tiles recovered after one tile succeeds.

Do not implement partial-raster rendering, automatic backoff retries, or global
deck.gl cache resets. Do not mutate the installed Viv package.

### Files

[state/layer construction](../../viewer/src/state.ts),
[typed Viv wrappers](../../viewer/src/layers/viv-layers.ts),
[pixel source](../../viewer/src/ZarrPixelSource.ts) only if needed for a narrow
error contract,
[LayerController](../../viewer/src/components/LayerController/index.tsx),
[Snackbar](../../viewer/src/components/Snackbar.tsx), viewer tests/docs.

### Acceptance tests

- Rendering rejection marks only its source degraded and preserves other sources.
- Repeated tile errors do not flood notifications.
- Abort is not shown as a storage failure.
- Single-resolution raster errors are visible too.
- Retry actually issues new reads after a transient failure; clearing a badge
  alone does not satisfy the test.
- Compatible channel settings/view state survive retry.
- Already successful content is retained where the renderer supports it.

Use targeted layer callbacks/fake loaders for unit tests and a local
browser-rendering check for actual cache invalidation. Without the latter, mark
visual retry verification outstanding rather than claiming it works.

**Done when:** a blank/degraded initialized source is explainable and can issue
fresh rendering reads without disabling the viewer.

## 6. Abort-signal support in the bridge

**Status:** Not implemented. Viewer pixel requests carry signals, but the widget's
store adapter ignores request options.

### Problem

Obsolete reads keep listeners/timers alive and compete with currently visible
tiles. No-deadline mode makes lifecycle cleanup especially important.

### Minimal implementation idea

Accept the actual Zarrita readable-store `get` options in `get_source`; forward
its `AbortSignal` to `send`. Reuse feature 1's cleanup path.

- Already-aborted requests reject without sending.
- An in-flight abort rejects promptly, unregisters the signal/reply listeners,
  clears the deadline, and ignores late replies.
- Successful settlement also removes the abort listener.
- Preserve the signal when passing through any future store wrappers.
- Do not add an unsupported signal parameter to `has` or other APIs.
- Use abort errors compatible with the rendering error classification in 5.

This feature is **local cancellation**. It does not promise Python I/O has
stopped. Do not add cancellation messages, generic `to_thread` wrappers, or a
task scheduler here. Those need a separate demonstrated requirement and backend
safety review.

### Files and tests

[bridge](../../python/src/vizarr/_widget.js),
[bridge tests](../../python/tests/test_widget_js.mjs),
[Python README](../../python/README.md).

Test pre-abort, in-flight abort, response/abort races, timeout/abort races,
no-deadline cancellation, cleanup, and late replies. Check that non-aborted
requests preserve bytes and missing-key behavior.

**Done when:** aborting an obsolete display read releases its local resources and
cannot become a later successful reply or user-visible storage failure.

## 7. Opt-in bounded cache for Python-backed reads

**Status:** Not implemented for custom widget sources. The current remote-store
[LRU](../../viewer/src/lru-store.ts) is used only for string/remote sources.

### Problem

Contrast and rendering can reread identical bytes, and concurrent tiles can
request the same chunk. Raising deadlines does not reduce that repeated work.

### Minimal implementation contract

Add a widget-only synchronized `cache_max_bytes` non-negative integer traitlet:
default `0` means caching disabled, preserving mutable-store behavior.
Positive values opt into caching immutable/read-only data for that render.
Document an example such as `cache_max_bytes=64 * 1024 * 1024`.

Use one small per-source cache inside the bridge:

- Key by exact requested key within that source; do not share across store IDs.
- Count successful buffer bytes, evict least-recently-used fulfilled entries
  until under the configured byte budget, and do not retain oversize entries.
- Share equivalent in-flight reads when caching is enabled.
- Do not cache errors, aborted reads, or missing-key replies.
- Do not cache `has` results.
- A changed budget clears old entries for simplicity; disposal clears everything.
- Document that changing data behind a cached store requires disabling/clearing
  the cache or creating a new widget. No implicit invalidation guarantee.

Feature 6's per-consumer abort must remain correct: one consumer aborting must
not reject another consumer's shared read. Use a shared transport plus independent
consumer settlement; release the transport when all consumers leave. If this
requires more than a small local mechanism, defer in-flight deduplication and
implement fulfilled-read caching first, recording that limitation explicitly.

Inspect existing cache helpers before adding logic, but do not change remote
store defaults or retrofit a byte budget into every store. The existing
`lru().get` retains rejected promises, whereas `getRange` evicts on error; do not
copy that rejected-promise behavior into the new cache. Unrelated remote-cache
fixes belong in their own task.

### Files and tests

[Python Viewer](../../python/src/vizarr/_widget.py),
[bridge](../../python/src/vizarr/_widget.js), both Python/bridge test files,
[Python README](../../python/README.md).

Tests prove enabled reuse, disabled rereads, per-source separation, byte-budget
eviction, oversize bypass, error/absence eviction, budget-change invalidation,
disposal, and independent cancellation if deduplication is included.
Measure request counts with a fake model, not elapsed-time assertions.

**Done when:** opt-in caching reduces repeated successful bridge requests without
changing default semantics, exceeding its fulfilled-byte budget, or preventing
retry after failure.

## Deferred ideas and explicit non-goals

These are suggestions, not required work for the numbered features:

- **Soft "still loading" notification:** a threshold distinct from the failure
  deadline can warn without rejecting. Add only if the configurable deadline and
  recovery UX prove insufficient. Do not quietly change the preserved default.
- **Python cancellation protocol / bounded concurrency:** local abort does not
  stop backend work. Introduce only after measuring real backlog on a
  non-blocking store; never pretend cancelling a task interrupts synchronous I/O.
- **Automatic retries:** require explicit retryability policy, bounded attempts,
  cancellation, and backoff. Blind retries can amplify slow-store overload.
- **Bypassing contrast reads:** correct explicit display metadata can avoid
  estimation. Do not fabricate `omero` attributes or silently fall back to
  guessed contrast after failures. The OME multiscale path currently chooses
  metadata/default estimation separately from generic image config overrides;
  adding a consistent override is a distinct feature.
- **Partial raster rendering:** substantial renderer-contract change, excluded.
- **Global source registry rewrite, global scheduler, dependency patching,
  experiment changes:** excluded.

## Validation and isolated-session handoff

### Running updated implementations

After feature 0 is implemented:

1. Run `pnpm dev` for fast viewer-only checks against workspace source.
2. Run `pnpm widget:dev` in a separate terminal for Python/widget integration.
3. In the terminal that starts the existing Python host, set
   `VIZARR_WIDGET_DEV_URL` before any `vizarr` import. Start the host unchanged.
4. Verify the development bundle/asset HTTP responses and use the documented
   rebuild/reload procedure after changes.
5. Run the chosen feature's focused tests and end-to-end acceptance checks.
6. Stop the local tooling and unset the override when returning to production:

```powershell
Remove-Item Env:\VIZARR_WIDGET_DEV_URL
```

Restart the Python host after unsetting it. The proposed `pnpm widget:dev`
command and environment override do not exist until feature 0 is implemented.

After the reviewed viewer changes are published through the normal release
process, verify the Python widget against the published viewer too. Local
integration does not prove npm packaging/CDN behavior. Do not publish intermediate
changes merely to run these implementation checks.

### Commands

From the repository root, focused JavaScript viewer tests:

```powershell
pnpm --dir viewer exec vitest run tests\<relevant-file>.test.ts
```

From `python`, bridge/Python checks as applicable:

```powershell
node --test tests\test_widget_js.mjs
uv run pytest tests\test_widget.py
uv run ruff check src\vizarr tests\test_widget.py
uv run ty check
```

If `uv` is unavailable, use the existing environment's Python/test executables
without modifying it blindly. Restore/install dependencies only after an actual
missing-tool/dependency failure or a relevant manifest change.

Before handing implementation over, from the root:

```powershell
pnpm check
pnpm lint
```

Run the offline suite (`pnpm exec vitest run`) when changes span shared loading or
state behavior. Do not use the remote corpus as a substitute for deterministic
failure tests. Documentation-only work does not require these code checks.

### Required completion record for each feature

Replace that feature's status with one of:
`not implemented`, `in progress`, `implemented; verification outstanding`,
`implemented and verified`, or `blocked`.

Add:

1. Files changed and concrete behavior implemented.
2. Exact test/check commands and results.
3. Scope deviations or explicitly deferred parts.
4. Remaining integration/release boundary, especially local versus CDN viewer.
5. Any prerequisite the next feature must read or preserve.

An isolated session must recheck status and current source before starting.
Do not recreate already implemented machinery or expand the chosen feature to
complete the whole plan.

### Planning-state record

- This document was created after reading current bridge, handler, viewer loading,
  recovery-related components, existing tests, and documented commands.
- At document creation, no implementation feature in this file had been applied.
- Feature 2 has since been implemented; see its completion record above.
- The experimental setup and existing user changes were left untouched.
- The earlier archive investigation verified the two initialization outcomes
  described above; it did not verify a resilience fix.
- No build/typecheck/lint was run for creating this documentation-only handoff.
