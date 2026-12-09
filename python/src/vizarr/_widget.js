import * as vizarr from "https://esm.sh/@biongff/vizarr?deps=react@18,react-dom@18";
import debounce from "https://esm.sh/just-debounce-it@3";

/**
 * @typedef StoreOperation
 * @property {"has" | "get"} method
 * @property {[number, string]} target
 */

/**
 * @typedef StoreResult
 * @property {boolean} success
 * @property {string=} error
 */

/**
 * @template T
 * @typedef Message
 * @property {string} uuid
 * @property {T} payload
 */

class StoreBackendError extends Error {
	constructor(message) {
		super(message);
		this.name = "StoreBackendError";
	}
}

/**
 * @param {import("npm:@anywidget/types").AnyModel} model
 * @param {StoreOperation} payload
 * @param {Map<string, { reject: (reason: Error) => void }>} pending
 * @returns {Promise<{ data: StoreResult, buffers: DataView[] }>}
 */
function send(model, payload, pending) {
	let uuid = globalThis.crypto.randomUUID();
	let started = performance.now();
	if (model.get("debug")) {
		console.debug("[vizarr] JS sending store request", { uuid, ...payload });
	}
	return new Promise((resolve, reject) => {
		const configured = model.get("request_timeout");
		const timeoutSeconds = configured === undefined ? 3 : configured;
		const timeout = timeoutSeconds === null ? null : timeoutSeconds * 1000;
		let timer = undefined;
		let settled = false;
		/**
		 * @param {Message<StoreResult>} msg
		 * @param {DataView[]} buffers
		 */
		function handler(msg, buffers) {
			if (!(msg.uuid === uuid)) return;
			if (settled) return;
			const backendError = "error" in msg.payload
				? new StoreBackendError(msg.payload.error)
				: undefined;
			settle(() => {
				if (backendError) reject(backendError);
				else resolve({ data: msg.payload, buffers });
			});
			if (model.get("debug")) {
				console.debug("[vizarr] JS received store reply", {
					uuid,
					...payload,
					success: msg.payload.success,
					error: msg.payload.error,
					bufferCount: buffers.length,
					bufferBytes: buffers.map((buffer) => buffer.byteLength),
					elapsedMs: performance.now() - started,
				});
			}
		}
		/**
		 * @param {() => void} action
		 */
		function settle(action) {
			if (settled) return;
			settled = true;
			if (timer !== undefined) clearTimeout(timer);
			model.off("msg:custom", handler);
			pending.delete(uuid);
			action();
		}
		const entry = {
			reject(reason) {
				settle(() => reject(reason));
			},
		};
		pending.set(uuid, entry);
		model.on("msg:custom", handler);
		if (timeout !== null) {
			timer = setTimeout(() => {
				if (settled) return;
				const [, key] = payload.target;
				const deadline = `${payload.method} "${key}" after ${timeout} ms`;
				if (model.get("debug")) {
					console.debug("[vizarr] JS store request timed out", {
						uuid,
						...payload,
						timeoutMs: timeout,
					});
				}
				settle(() => reject(new Error(`Store request timed out: ${deadline}`)));
			}, timeout);
		}
		try {
			model.send({ payload, uuid });
		} catch (error) {
			const [, key] = payload.target;
			const reason =
				error instanceof Error
					? error
					: new Error("Widget message send failed");
			if (model.get("debug")) {
				console.debug("[vizarr] JS store request send failed", {
					uuid,
					...payload,
					error: reason.message,
				});
			}
			entry.reject(new Error(
				`Store request send failed: ${payload.method} "${key}": ${reason.message}`,
			));
		}
	});
}

/**
 * @param {import("npm:@anywidget/types").AnyModel} model
 * @param {string | { id: number }} source
 * @param {Map<string, { reject: (reason: Error) => void }>} pending
 */
function get_source(model, source, pending) {
	if (typeof source === "string") {
		return source;
	}
	return {
		/**
		 * @param {string} key
		 * @return {Promise<boolean>}
		 */
		async has(key) {
			const { data } = await send(model, {
				method: "has",
				target: [source.id, key],
			}, pending);
			return data.success;
		},
		/**
		 * @param {string} key
		 * @return {Promise<Uint8Array | undefined>}
		 */
		async get(key) {
			const { data, buffers } = await send(model, {
				method: "get",
				target: [source.id, key],
			}, pending);
			if (!data.success) {
				return undefined;
			}
			return new Uint8Array(buffers[0].buffer);
		},
	};
}

/**
 * @typedef Model
 * @property {string} height
 * @property {boolean} debug
 * @property {number | null=} request_timeout
 * @property {ViewState=} view_state
 * @property {{ source: string | { id: number }}[]} _configs
 */

/**
 * @typedef ViewState
 * @property {number} zoom
 * @property {[x: number, y: number]} target
 */

export default {
	/** @type {import("npm:@anywidget/types").Render<Model>} */
	async render({ model, el }) {
		let div = document.createElement("div");
		/** @type {Map<string, { reject: (reason: Error) => void }>} */
		const pending = new Map();
		let disposed = false;
		const onChangeHeight = () => {
			div.style.height = model.get("height");
		};
		const onChangeViewState = () => {
			viewer.setViewState(model.get("view_state"));
		};
		{
			div.style.height = model.get("height");
			div.style.backgroundColor = "black";
			model.on("change:height", onChangeHeight);
		}
		let viewer = await vizarr.createViewer(div);
		const debouncedViewState = debounce((/** @type {ViewState} */ update) => {
			model.set("view_state", update);
			model.save_changes();
		}, 200);
		{
			model.on("change:view_state", onChangeViewState);
			viewer.on("viewStateChange", debouncedViewState);
		}
		const onChangeConfigs = () => {
			const last = model.get("_configs").at(-1);
			if (!last) return;
			const source = get_source(model, last.source, pending);
			viewer.addImage({ ...last, source });
		};
		{
			// sources are append-only now
			for (const config of model.get("_configs")) {
				const source = get_source(model, config.source, pending);
				viewer.addImage({ ...config, source });
			}
			model.on("change:_configs", onChangeConfigs);
		}
		el.appendChild(div);
		return () => {
			if (disposed) return;
			disposed = true;
			model.off("change:height", onChangeHeight);
			model.off("change:view_state", onChangeViewState);
			model.off("change:_configs", onChangeConfigs);
			debouncedViewState.cancel?.();
			for (const entry of [...pending.values()]) {
				entry.reject(new Error("Store request aborted: widget view was disposed"));
			}
			pending.clear();
			viewer.destroy();
		};
	},
};
