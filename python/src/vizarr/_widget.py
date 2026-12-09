"""Vizarr: an anywidget for viewing Zarr-based images."""

import asyncio
import ipaddress
import logging
import math
import os
import pathlib
from typing import Literal
from urllib.parse import urlsplit

import anywidget
import msgspec
import numpy as np
import traitlets
import zarr
import zarr.storage
from zarr.abc.store import Store
from zarr.core.buffer import default_buffer_prototype

__all__ = ["Viewer"]

logger = logging.getLogger(__name__)
REQUEST_TIMEOUT_ERROR = "request_timeout must be a positive finite number or None"


class RequestTimeout(traitlets.TraitType):
    """Trait for a positive finite store-request timeout or no timeout."""

    default_value = 3.0
    info_text = "a positive finite number or None"

    def validate(self, _obj: object, value: object) -> float | None:
        if value is None:
            return None
        if isinstance(value, bool):
            raise traitlets.TraitError(REQUEST_TIMEOUT_ERROR)
        if not isinstance(value, (int, float)):
            raise traitlets.TraitError(REQUEST_TIMEOUT_ERROR)
        timeout = float(value)
        if timeout <= 0 or not math.isfinite(timeout):
            raise traitlets.TraitError(REQUEST_TIMEOUT_ERROR)
        return timeout


def _widget_esm() -> pathlib.Path | str:
    """Return the packaged widget module or a validated local development URL."""
    dev_url = os.environ.get("VIZARR_WIDGET_DEV_URL")
    if dev_url is None:
        return pathlib.Path(__file__).parent / "_widget.js"

    msg = (
        "VIZARR_WIDGET_DEV_URL must be an absolute HTTP(S) URL on localhost "
        "or a loopback IP address, without credentials or a fragment"
    )
    try:
        parsed_url = urlsplit(dev_url)
        _ = parsed_url.port
        hostname = parsed_url.hostname
        is_loopback = hostname == "localhost"
        if hostname is not None and not is_loopback:
            is_loopback = ipaddress.ip_address(hostname).is_loopback
    except ValueError as exc:
        raise ValueError(msg) from exc

    if (
        parsed_url.scheme not in {"http", "https"}
        or hostname is None
        or not is_loopback
        or not parsed_url.path
        or parsed_url.username is not None
        or parsed_url.password is not None
        or parsed_url.fragment
    ):
        raise ValueError(msg)

    return dev_url


# ---------------------------------------------------------------------------
# Messages
# ---------------------------------------------------------------------------


class StoreOperation(msgspec.Struct):
    """An operation to perform against a store."""

    method: Literal["has", "get"]
    target: tuple[int, str]


class StoreResult(msgspec.Struct, omit_defaults=True):
    """The result of a store operation."""

    success: bool
    error: str | None = None


class Message[T](msgspec.Struct):
    """A message with a correlation id."""

    uuid: str
    payload: T


# ---------------------------------------------------------------------------
# Store helpers
# ---------------------------------------------------------------------------


def _resolve_store(
    obj: zarr.Array | zarr.Group | np.ndarray | Store,
) -> tuple[Store, str]:
    """Extract a store and key prefix from a zarr-compatible object."""
    if isinstance(obj, (zarr.Array, zarr.Group)):
        prefix = obj.path + "/" if obj.path else ""
        return obj.store, prefix

    if isinstance(obj, np.ndarray):
        store = zarr.storage.MemoryStore()
        zarr.create_array(
            store=store,
            data=obj,
            chunks=obj.shape,
            zarr_format=2,
        )
        return store, ""

    if isinstance(obj, Store):
        return obj, ""

    msg = "Cannot normalize store path"
    raise TypeError(msg)


# ---------------------------------------------------------------------------
# Widget
# ---------------------------------------------------------------------------


class Viewer(anywidget.AnyWidget):
    """An anywidget for viewing Zarr-based images."""

    _esm = _widget_esm()
    _configs = traitlets.List().tag(sync=True)
    view_state = traitlets.Dict().tag(sync=True)
    height = traitlets.Unicode("500px").tag(sync=True)
    debug = traitlets.Bool(default_value=False).tag(sync=True)
    request_timeout = RequestTimeout(default_value=3.0).tag(sync=True)

    def __init__(self, **kwargs: object) -> None:
        super().__init__(**kwargs)
        self._store_paths: list[tuple[Store, str]] = []
        self._pending_tasks: set[asyncio.Task[None]] = set()
        self.on_msg(self._handle_custom_message)

    def _handle_custom_message(
        self,
        _widget: object,
        msg: object,
        _buffers: list[object],
    ) -> None:
        task = asyncio.create_task(self._handle_store_request(msg))
        self._pending_tasks.add(task)
        task.add_done_callback(self._store_request_done)

    def _store_request_done(self, task: asyncio.Task[None]) -> None:
        self._pending_tasks.discard(task)
        if task.cancelled():
            return
        error = task.exception()
        if error is not None:
            logger.error(
                "Unexpected exception while handling store request",
                exc_info=(type(error), error, error.__traceback__),
            )

    async def _handle_store_request(self, msg: object) -> None:
        message = msgspec.convert(msg, type=Message[StoreOperation])
        store_id, path = message.payload.target
        logger.debug(
            "Received JS request uuid=%s method=%s store=%s path=%r",
            message.uuid,
            message.payload.method,
            store_id,
            path,
        )
        store, key_prefix = self._store_paths[store_id]
        key = key_prefix + path.lstrip("/")

        if message.payload.method == "has":
            try:
                success = await store.exists(key)
            except Exception as error:  # noqa: BLE001
                self._send_store_error(message, store_id, path, error)
                return
            reply = Message(message.uuid, StoreResult(success))
            self.send(msgspec.to_builtins(reply))
            logger.debug(
                "Sent Python reply uuid=%s success=%s buffers=0 bytes=0",
                message.uuid,
                success,
            )
            return

        if message.payload.method == "get":
            try:
                buf = await store.get(key, prototype=default_buffer_prototype())
            except Exception as error:  # noqa: BLE001
                self._send_store_error(message, store_id, path, error)
                return
            if buf is not None:
                reply = Message(message.uuid, StoreResult(success=True))
                data = buf.to_bytes()
                self.send(msgspec.to_builtins(reply), [data])
                logger.debug(
                    "Sent Python reply uuid=%s success=True buffers=1 bytes=%d",
                    message.uuid,
                    len(data),
                )
            else:
                reply = Message(message.uuid, StoreResult(success=False))
                self.send(msgspec.to_builtins(reply))
                logger.debug(
                    "Sent Python reply uuid=%s success=False buffers=0 bytes=0",
                    message.uuid,
                )
            return

    def _send_store_error(
        self,
        message: Message[StoreOperation],
        store_id: int,
        path: str,
        error: Exception,
    ) -> None:
        operation = message.payload.method
        logger.exception(
            "Store %s failed uuid=%s store=%s path=%r",
            operation,
            message.uuid,
            store_id,
            path,
        )
        description = f"{type(error).__name__}: backend {operation} failed"
        reply = Message(
            message.uuid,
            StoreResult(success=False, error=description),
        )
        self.send(msgspec.to_builtins(reply))
        logger.debug(
            "Sent Python error reply uuid=%s method=%s buffers=0",
            message.uuid,
            operation,
        )

    def add_image(
        self,
        source: str | zarr.Array | zarr.Group | np.ndarray | Store,
        **config: object,
    ) -> None:
        """Add an image source to the viewer."""
        if isinstance(source, str):
            config["source"] = source
        else:
            store, key_prefix = _resolve_store(source)
            config["source"] = {"id": len(self._store_paths)}
            self._store_paths.append((store, key_prefix))
        self._configs = [*self._configs, config]
