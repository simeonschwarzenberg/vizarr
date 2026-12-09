import asyncio
import importlib
import logging
from unittest.mock import Mock

import numpy as np
import pytest
import traitlets
import zarr
import zarr.storage
from inline_snapshot import snapshot

import vizarr
import vizarr._widget as widget_module


def viewer_state(viewer: vizarr.Viewer) -> str:
    """Serialize viewer internal state to a readable string for snapshot testing."""
    lines = [f"height: {viewer.height}", f"stores: {len(viewer._store_paths)}"]
    if viewer.view_state:
        lines.append(f"view_state: {viewer.view_state}")
    for i, cfg in enumerate(viewer._configs):
        parts = [f"  {k}={v}" for k, v in cfg.items()]
        lines.append(f"image[{i}]:")
        lines.extend(parts)
    return "\n".join(lines)


def test_includes_version():
    assert isinstance(vizarr.__version__, str)


def test_widget_uses_packaged_esm_without_dev_url(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.delenv("VIZARR_WIDGET_DEV_URL", raising=False)
    module = importlib.reload(widget_module)
    expected_path = module.pathlib.Path(module.__file__).parent / "_widget.js"
    assert module._widget_esm() == expected_path


@pytest.mark.parametrize(
    "url",
    [
        "http://localhost:10002/widget.js",
        "http://localhost/widget.js",
        "http://127.0.0.1:10002/widget.js?revision=2",
        "http://[::1]:10002/widget.js",
    ],
)
def test_widget_uses_validated_dev_url(monkeypatch: pytest.MonkeyPatch, url: str):
    monkeypatch.setenv("VIZARR_WIDGET_DEV_URL", url)
    module = importlib.reload(widget_module)
    assert module.Viewer._esm == url


@pytest.mark.parametrize(
    "url",
    [
        "",
        "/widget.js",
        "http://example.com:10002/widget.js",
        "http://localhost:99999/widget.js",
        "http://user@localhost:10002/widget.js",
        "http://localhost:10002/widget.js#fragment",
    ],
)
def test_widget_rejects_invalid_dev_url(monkeypatch: pytest.MonkeyPatch, url: str):
    monkeypatch.setenv("VIZARR_WIDGET_DEV_URL", url)
    with pytest.raises(ValueError, match="VIZARR_WIDGET_DEV_URL"):
        importlib.reload(widget_module)

    monkeypatch.delenv("VIZARR_WIDGET_DEV_URL", raising=False)
    importlib.reload(widget_module)


def test_viewer_defaults():
    v = vizarr.Viewer()
    assert viewer_state(v) == snapshot("""\
height: 500px
stores: 0\
""")
    assert v.request_timeout == 3.0


@pytest.mark.parametrize(
    "value",
    [True, 0, -1, float("nan"), float("inf"), float("-inf")],
)
def test_request_timeout_rejects_invalid_values(value: float):
    with pytest.raises(traitlets.TraitError):
        vizarr.Viewer(request_timeout=value)

    viewer = vizarr.Viewer()
    with pytest.raises(traitlets.TraitError):
        viewer.request_timeout = value


def test_request_timeout_accepts_none_and_synchronizes():
    viewer = vizarr.Viewer(request_timeout=None)
    assert viewer.request_timeout is None
    assert viewer.get_state()["request_timeout"] is None

    viewer.request_timeout = 12.5
    assert viewer.request_timeout == 12.5
    assert viewer.get_state()["request_timeout"] == 12.5


def test_add_image_string_source():
    v = vizarr.Viewer()
    v.add_image("https://example.com/data.zarr")
    assert viewer_state(v) == snapshot("""\
height: 500px
stores: 0
image[0]:
  source=https://example.com/data.zarr\
""")


def test_add_image_numpy_array():
    v = vizarr.Viewer()
    v.add_image(np.zeros((10, 10), dtype=np.uint8), name="test")
    assert viewer_state(v) == snapshot("""\
height: 500px
stores: 1
image[0]:
  name=test
  source={'id': 0}\
""")


def test_add_image_zarr_array():
    store = zarr.storage.MemoryStore()
    arr = zarr.create_array(store=store, data=np.ones((5, 5)), zarr_format=2)
    v = vizarr.Viewer()
    v.add_image(arr)
    assert viewer_state(v) == snapshot("""\
height: 500px
stores: 1
image[0]:
  source={'id': 0}\
""")


def test_add_multiple_images():
    v = vizarr.Viewer()
    v.add_image("https://a.zarr")
    v.add_image("https://b.zarr")
    v.add_image(np.zeros((3, 3)))
    assert viewer_state(v) == snapshot("""\
height: 500px
stores: 1
image[0]:
  source=https://a.zarr
image[1]:
  source=https://b.zarr
image[2]:
  source={'id': 0}\
""")


def test_store_request_logging_and_binary_replies(
    caplog: pytest.LogCaptureFixture, monkeypatch: pytest.MonkeyPatch
):
    viewer = vizarr.Viewer(debug=True)
    assert viewer.get_state()["debug"] is True
    viewer.add_image(np.array([[42]], dtype=np.uint8))
    send = Mock()
    monkeypatch.setattr(viewer, "send", send)
    caplog.set_level(logging.DEBUG, logger="vizarr._widget")

    async def request(method: str, path: str, uuid: str) -> None:
        await viewer._handle_store_request(
            {"uuid": uuid, "payload": {"method": method, "target": [0, path]}}
        )

    asyncio.run(request("has", "/0.0", "has-id"))
    asyncio.run(request("get", "/0.0", "get-id"))
    asyncio.run(request("get", "/missing", "missing-id"))

    calls = send.call_args_list
    assert calls[0].args == ({"uuid": "has-id", "payload": {"success": True}},)
    assert calls[1].args[0] == {"uuid": "get-id", "payload": {"success": True}}
    data = calls[1].args[1][0]
    assert isinstance(data, bytes)
    assert calls[2].args == ({"uuid": "missing-id", "payload": {"success": False}},)
    assert "uuid=get-id method=get store=0 path='/0.0'" in caplog.text
    assert f"uuid=get-id success=True buffers=1 bytes={len(data)}" in caplog.text
    assert "uuid=has-id success=True buffers=0 bytes=0" in caplog.text
    assert "uuid=missing-id success=False buffers=0 bytes=0" in caplog.text
