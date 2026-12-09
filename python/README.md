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
