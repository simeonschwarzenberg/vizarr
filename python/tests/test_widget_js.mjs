import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("store requests trace correlated replies without logging their contents", async () => {
	const source = await readFile(new URL("../src/vizarr/_widget.js", import.meta.url), "utf8");
	const code = source
		.replace(/^import \* as vizarr.*$/m, "const vizarr = globalThis.__vizarrTest;")
		.replace(/^import debounce.*$/m, "const debounce = (fn) => fn;");
	const originalDocument = globalThis.document;
	const originalDebug = console.debug;
	const logs = [];
	let image;
	const listeners = new Map();
	let debug = true;
	let response;
	const model = {
		get(key) {
			return { debug, height: "500px", request_timeout: 3, _configs: [{ source: { id: 2 } }] }[key];
		},
		on(event, handler) {
			if (!listeners.has(event)) listeners.set(event, new Set());
			listeners.get(event).add(handler);
		},
		off(event, handler) {
			listeners.get(event).delete(handler);
		},
		send(message) {
			queueMicrotask(() => {
				for (const handler of listeners.get("msg:custom")) {
					handler({ uuid: message.uuid, payload: response.payload }, response.buffers);
				}
			});
		},
		set() {},
		save_changes() {},
	};
	try {
		globalThis.document = { createElement: () => ({ style: {} }) };
		globalThis.__vizarrTest = {
			createViewer: async () => ({
				on() {},
				setViewState() {},
				destroy() {},
				addImage(config) {
					image = config;
				},
			}),
		};
		console.debug = (...args) => logs.push(args);
		const { default: widget } = await import(`data:text/javascript,${encodeURIComponent(code)}#trace`);
		await widget.render({ model, el: { appendChild() {} } });

		response = { payload: { success: true }, buffers: [new DataView(Uint8Array.of(42).buffer)] };
		assert.deepEqual(await image.source.get("/chunk"), Uint8Array.of(42));
		assert.equal(logs.length, 2);
		assert.equal(logs[0][1].method, "get");
		assert.deepEqual(logs[0][1].target, [2, "/chunk"]);
		assert.equal(logs[1][1].uuid, logs[0][1].uuid);
		assert.deepEqual(logs[1][1].bufferBytes, [1]);
		assert.equal(logs[1][1].success, true);
		assert.equal("buffers" in logs[1][1], false);

		response = { payload: { success: false }, buffers: [] };
		assert.equal(await image.source.get("/missing"), undefined);
		assert.equal(logs[3][1].success, false);
		assert.equal(logs[3][1].bufferCount, 0);
		assert.deepEqual(logs[3][1].bufferBytes, []);
		debug = false;
		assert.equal(await image.source.has("/missing"), false);
		assert.equal(logs.length, 4);
	} finally {
		globalThis.document = originalDocument;
		delete globalThis.__vizarrTest;
		console.debug = originalDebug;
	}
});

test("bridge deadlines, disabled expiry, and disposal release pending requests", async () => {
	const source = await readFile(new URL("../src/vizarr/_widget.js", import.meta.url), "utf8");
	const code = source
		.replace(/^import \* as vizarr.*$/m, "const vizarr = globalThis.__vizarrTest;")
		.replace(/^import debounce.*$/m, "const debounce = (fn) => fn;");
	const originalDocument = globalThis.document;
	const originalSetTimeout = globalThis.setTimeout;
	const originalClearTimeout = globalThis.clearTimeout;
	const listeners = new Map();
	let requestTimeout = 0.25;
	let response;
	const timers = [];
	let destroyed = 0;
	let image;
	const model = {
		get(key) {
			return {
				debug: false,
				height: "500px",
				request_timeout: requestTimeout,
				_configs: [{ source: { id: 7 } }],
			}[key];
		},
		on(event, handler) {
			if (!listeners.has(event)) listeners.set(event, new Set());
			listeners.get(event).add(handler);
		},
		off(event, handler) {
			listeners.get(event)?.delete(handler);
		},
		send(message) {
			if (response) {
				queueMicrotask(() => {
					for (const handler of listeners.get("msg:custom")) {
						handler({ uuid: message.uuid, payload: response }, []);
					}
				});
			}
		},
		set() {},
		save_changes() {},
	};
	try {
		globalThis.document = { createElement: () => ({ style: {} }) };
		globalThis.__vizarrTest = {
			createViewer: async () => ({
				on() {},
				setViewState() {},
				addImage(config) {
					image = config;
				},
				destroy() {
					destroyed += 1;
				},
			}),
		};
		globalThis.setTimeout = (callback, delay) => {
			const timer = { callback, delay };
			timers.push(timer);
			return timer;
		};
		globalThis.clearTimeout = (timer) => {
			timer.cleared = true;
		};
		const { default: widget } = await import(`data:text/javascript,${encodeURIComponent(code)}#pending`);
		const cleanup = await widget.render({ model, el: { appendChild() {} } });

		const timed = image.source.get("/slow/chunk");
		assert.equal(timers.length, 1);
		assert.equal(timers[0].delay, 250);
		timers[0].callback();
		await assert.rejects(timed, /get "\/slow\/chunk" after 250 ms/);
		assert.equal(timers[0].cleared, true);
		assert.equal(listeners.get("msg:custom").size, 0);

		requestTimeout = null;
		response = { success: false, error: "OSError: backend get failed" };
		await assert.rejects(image.source.get("/broken"), (error) => {
			assert.equal(error.name, "StoreBackendError");
			assert.equal(error.message, "OSError: backend get failed");
			return true;
		});
		assert.equal(timers.length, 1);
		response = undefined;
		const noExpiry = image.source.has("/unbounded");
		assert.equal(timers.length, 1);
		cleanup();
		await assert.rejects(noExpiry, /widget view was disposed/);
		assert.equal(destroyed, 1);
		assert.equal(listeners.get("msg:custom").size, 0);
		cleanup();
		assert.equal(destroyed, 1);
	} finally {
		globalThis.document = originalDocument;
		globalThis.setTimeout = originalSetTimeout;
		globalThis.clearTimeout = originalClearTimeout;
		delete globalThis.__vizarrTest;
	}
});
