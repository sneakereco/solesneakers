import { AsyncLocalStorage } from "node:async_hooks";
import { appendFileSync } from "node:fs";
import { Server } from "node:http";
import { randomUUID } from "node:crypto";

// Synthetic platform boundary for owned fixture children only. A local Node
// process stays alive regardless; assert that Next actually registers its work.
const logPath = process.env.PRODUCT_CACHE_FIXTURE_LIFECYCLE_LOG;
if (logPath) {
  const storage = new AsyncLocalStorage();
  const contextKey = Symbol.for("@next/request-context");
  const previousContext = globalThis[contextKey];
  globalThis[contextKey] = {
    get: () => storage.getStore() ?? previousContext?.get(),
  };
  const emit = Server.prototype.emit;
  Server.prototype.emit = function (event, ...args) {
    if (event !== "request") return emit.call(this, event, ...args);
    const [request, response] = args;
    const id = request.headers["x-product-cache-lifecycle"] ?? randomUUID();
    const pending = new Set();
    const record = (phase, extra = {}) =>
      appendFileSync(
        logPath,
        JSON.stringify({
          id,
          phase,
          pending: pending.size,
          at: Date.now(),
          ...extra,
        }) + "\n",
        { mode: 0o600 },
      );
    response.once("finish", () => record("response_finished"));
    response.once("close", () => record("response_closed"));
    return storage.run(
      {
        waitUntil(promise) {
          const token = {};
          pending.add(token);
          record("retained");
          Promise.resolve(promise).then(
            () => {
              pending.delete(token);
              record("settled");
            },
            () => {
              pending.delete(token);
              record("settled", { rejected: true });
            },
          );
        },
      },
      () => emit.call(this, event, ...args),
    );
  };
}
