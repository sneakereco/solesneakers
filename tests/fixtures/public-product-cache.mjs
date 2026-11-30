import { createServer } from "node:http";

export const tenantId = "20000000-0000-4000-8000-000000000001";
const timestamp = "2026-11-28T00:00:00.000Z";

function product(id, name, category = "sneakers") {
  return {
    id,
    tenant_id: tenantId,
    name,
    category,
    condition: "new",
    description: "Controlled catalog fixture",
    is_active: true,
    is_out_of_stock: false,
    go_live_at: timestamp,
    archived_at: null,
    brand_id: tenantId,
    model_id: null,
    product_created_at: timestamp,
    product_updated_at: timestamp,
    brand: { id: tenantId, canonical_label: "Fixture brand" },
    model: null,
    variants: [
      {
        id,
        product_id: id,
        tenant_id: tenantId,
        size_id: tenantId,
        sku: "FIXTURE",
        stock: 2,
        sale_price_cents: 12000,
        sort_order: 0,
        created_at: timestamp,
        updated_at: timestamp,
        size: { id: tenantId, canonical_label: "10" },
      },
    ],
    images: [],
  };
}

/** Only loopback synthetic data. Fault controls never enter application routes. */
export async function startPublicProductFixture() {
  const products = new Map();
  const modes = new Map();
  const delays = new Map();
  const gates = new Map();
  const reads = [];
  const unexpected = [];
  const sockets = new Set();
  const timers = new Set();
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, "http://fixture.invalid");
    const send = (rows, status = 200) => {
      const object = request.headers.accept?.includes("vnd.pgrst.object");
      response.writeHead(status, {
        "content-type": "application/json",
        "cache-control": "no-store",
        "content-range": "0-0/1",
      });
      response.end(JSON.stringify(object ? (rows[0] ?? null) : rows));
    };
    if (
      request.method === "POST" &&
      url.pathname === "/rest/v1/rpc/resolve_store_product_offer"
    ) {
      let input;
      try {
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        input = JSON.parse(Buffer.concat(chunks).toString());
      } catch {
        return send({ code: "INVALID_SELECTION" }, 400);
      }
      const row = products.get(input?.p_product_id);
      if (
        !row ||
        row.category === "specialty" ||
        !row.is_active ||
        row.is_out_of_stock ||
        row.archived_at
      )
        return send({ code: "PRODUCT_UNAVAILABLE" }, 404);
      return send({
        batch: {
          evaluatedAt: new Date().toISOString(),
          nextChangeAt: null,
          pricingRevision: "1",
          prices: row.variants.map((variant) => ({
            productId: row.id,
            variantId: variant.id,
            regularUnitCents: variant.sale_price_cents,
            unitPriceCents: variant.sale_price_cents,
            savingsUnitCents: 0,
            appliedSale: null,
          })),
        },
        availableVariantIds: row.variants
          .filter((variant) => variant.stock > 0)
          .map((variant) => variant.id),
      });
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      unexpected.push({ method: request.method, path: url.pathname });
      return send({ code: "FIXTURE_UNEXPECTED" }, 500);
    }
    if (url.pathname === "/rest/v1/tenants") {
      return send([
        {
          id: tenantId,
          name: "Fixture store",
          tenant_store_access_settings: [
            {
              site_lock_enabled: false,
              site_unlock_at: null,
              checkout_lock_enabled: false,
              checkout_lock_message: null,
            },
          ],
        },
      ]);
    }
    if (url.pathname === "/rest/v1/products") {
      const id = url.searchParams.get("id")?.replace(/^eq\./, "");
      if (!id) return send([]);
      const read = {
        productId: id,
        headersSent: false,
        aborted: false,
        startedAt: Date.now(),
      };
      reads.push(read);
      response.on("close", () => {
        read.aborted = !response.writableFinished;
        read.closedAt = Date.now();
      });
      const mode = modes.get(id) ?? "ok";
      if (mode === "network_reset") return request.socket.destroy();
      if (mode === "stall_headers") return;
      if (mode === "http_403")
        return send({ code: "42501", message: "Fixture denied" }, 403);
      if (mode === "stall_body") {
        response.writeHead(200, { "content-type": "application/json" });
        response.flushHeaders();
        read.headersSent = true;
        response.write("[");
        return;
      }
      const complete = () => {
        if (response.destroyed) return;
        read.headersSent = true;
        send(products.has(id) ? [products.get(id)] : []);
      };
      if (gates.has(id)) {
        gates.get(id).add(complete);
        return;
      }
      const delay = delays.get(id) ?? 0;
      if (!delay) return complete();
      const timer = setTimeout(() => {
        timers.delete(timer);
        complete();
      }, delay);
      timers.add(timer);
      return;
    }
    if (
      [
        "/rest/v1/tenant_store_access_settings",
        "/rest/v1/featured_items",
        "/rest/v1/product_variants",
        "/rest/v1/tag_brands",
        "/rest/v1/tag_models",
        "/rest/v1/tag_sizes",
        "/rest/v1/specialty_campaigns",
        "/rest/v1/specialty_claims",
      ].includes(url.pathname)
    )
      return send([]);
    unexpected.push({ method: request.method, path: url.pathname });
    send({ code: "FIXTURE_UNEXPECTED" }, 500);
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    url: "http://127.0.0.1:" + server.address().port,
    reads,
    unexpected,
    setProduct(id, name, category) {
      products.set(id, product(id, name, category));
    },
    setMode(id, mode) {
      if (
        !["ok", "network_reset", "stall_headers", "stall_body", "http_403"].includes(mode)
      )
        throw new Error("Unknown fixture mode");
      modes.set(id, mode);
    },
    setDelay(id, ms) {
      delays.set(id, ms);
    },
    holdProduct(id) {
      if (gates.has(id)) throw new Error("Product already held");
      const completions = new Set();
      gates.set(id, completions);
      return () => {
        gates.delete(id);
        for (const complete of completions) complete();
      };
    },
    async close() {
      for (const timer of timers) clearTimeout(timer);
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    },
  };
}
