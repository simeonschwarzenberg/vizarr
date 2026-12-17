# vizarr

```sh
pip install vizarr
```

```python
import vizarr
import zarr

viewer = vizarr.Viewer()
viewer.add_image(source=zarr.open("path/to/ome.zarr"))
viewer
```

The widget loads the viewer from [this fork's GitHub Pages site](https://simeonschwarzenberg.github.io/vizarr/index.js).
The browser needs network access to load it. The URL is unversioned, so a new
Pages deployment can update the viewer without reinstalling Python Vizarr.
Before using the hosted viewer, set this fork's Pages source to **GitHub
Actions** and run the **Deploy app** workflow from a ref that includes the
viewer entry point.

### Debugging store requests

For Python-backed sources, enable Python debug logging and the browser-side
trace before displaying the widget:

```python
import logging

logger = logging.getLogger("vizarr._widget")
logger.setLevel(logging.DEBUG)
if not logger.handlers:
    logger.addHandler(logging.StreamHandler())
logger.propagate = False
viewer = vizarr.Viewer(debug=True)
```

Python logs go to the configured logging handler (often the kernel or server
console); JavaScript logs appear in the browser developer console with verbose
logging enabled. Match requests and replies using their UUID. Logs include the
store ID, requested path, result, and binary buffer sizes, not buffer contents.
Paths may contain sensitive information. Set `viewer.debug = False` to disable
the browser trace, and change the Python logger level to disable its trace.
URL sources are fetched directly by the browser and do not use this message
bridge; inspect those requests in the browser's Network tab.

### Request timeout

For Python-backed sources, the bridge expires each store request after three
seconds by default. Set a longer deadline in seconds when a store needs more
time:

```python
viewer = vizarr.Viewer(request_timeout=30.0)
```

Set `request_timeout=None` to wait without a JavaScript deadline. This setting
does not affect URL sources. Changes apply only to requests sent after the
change; it does not reset a request that is already in progress. Invalid values
such as zero, negatives, NaN, or infinities are rejected.

### Backend errors

For Python-backed sources, a missing key remains a normal `false`/`undefined`
result. If `store.exists` or `store.get` raises, the JavaScript request rejects
promptly with a `StoreBackendError` instead of waiting for its deadline. The
client error identifies the exception class and failed operation, but does not
include the exception text because it may contain credentials or signed URLs.
The original exception and traceback are written to the Python
`vizarr._widget` logger. Cancellation is not converted into a backend error.

### Testing local viewer changes in the Python widget

To test local viewer source instead of the hosted viewer with the real Python
message bridge, start the local bundle server from the repository root:

```powershell
pnpm widget:dev
```

Wait for `[widget:dev] Ready: http://127.0.0.1:10002/widget.js`. In the terminal
that starts your existing Python widget host, set the override **before
importing `vizarr`**:

```powershell
$env:VIZARR_WIDGET_DEV_URL = 'http://localhost:10002/widget.js'
```

Then start or restart the host as usual. The command bundles the real widget
entry and local viewer source, watches both for changes, and serves the entry
and generated assets from loopback only. A successful rebuild is reported in
the server terminal. While a rebuild is running or after a failed rebuild,
asset requests return HTTP 503 rather than silently serving an old bundle.
Stop the server with Ctrl+C; it owns and closes its watcher and HTTP server.

Rebuilding does not replace a JavaScript module already imported into a browser
document. After a rebuild, recreate/restart the Python widget and reload the
page. If the browser still uses a previously imported module, change the
override URL's revision query (for example `?revision=2`), then restart the
Python host so it reads the new value. The local server sends no-cache headers.

To restore production behavior, remove the override and restart the Python
host:

```powershell
Remove-Item Env:\VIZARR_WIDGET_DEV_URL
```

The override is selected when `vizarr` is imported; changing the environment
in an already-running host does not change the widget module. Without the
override, the widget loads the hosted viewer. This integration path requires a
browser-based Python widget host; the normal `pnpm dev` viewer preview and
mocked bridge tests do not verify it.

### development

```sh
ANYWIDGET_HMR=1 uv run --group examples jupyter lab notebooks/
```

```sh
uv run ruff check # lint
uv run ty check   # typecheck
uv run pytest     # Python tests
node --test tests/test_widget_js.mjs # JavaScript bridge test
```
