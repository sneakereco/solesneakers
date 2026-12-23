// Local App Router qualification. Only synthetic checkout state and loopback requests.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, writeFile, mkdir, rm } from "node:fs/promises";
import { join, resolve, dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium, webkit, expect } from "@playwright/test";
import {
  spawnOwnedProcess,
  stopOwnedProcess,
} from "../fixtures/public-product-cache-process.mjs";

const order = "10000000-0000-4000-8000-000000000001";
const receipt = {
  id: order,
  status: "shipped",
  subtotal: 20,
  total: 20,
  tax: 0,
  shipping: 0,
  fulfillment: "ship",
  updatedAt: "2026-11-24T00:00:00Z",
  events: [],
  financial: { source: "legacy" },
  supportEmail: "support@example.test",
  purchasedLines: [
    {
      productId: "20000000-0000-4000-8000-000000000001",
      variantId: "30000000-0000-4000-8000-000000000001",
      quantity: 2,
    },
  ],
};
const root = resolve(".");
const app = await mkdtemp(join(root, ".next-checkout-handoff-"));
const source = resolve(root, "src");
const put = async (path, content) => {
  const file = join(app, path);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, content);
};
const listen = async (server) => {
  await new Promise((yes, no) => server.once("error", no).listen(0, "127.0.0.1", yes));
  return server.address().port;
};
const gates = new Map();
const control = createServer(async (req, res) => {
  const gate = gates.get(req.url);
  if (gate) {
    gate.entered = true;
    await gate.release.promise;
  }
  res.end("ready");
});
let child, browser;
try {
  const controlPort = await listen(control);
  const reserve = createServer();
  const port = await listen(reserve);
  await new Promise((resolve) => reserve.close(resolve));
  const base = "http://127.0.0.1:" + port;
  const aliases = {
    "@/contexts/SessionContext$": join(app, "boundary.js"),
    "@/Modules/Cart/Source/Client$": join(app, "boundary.js"),
    "@/Modules/Checkout/Source/Client$": join(app, "outcomes.js"),
    "@/Modules/Analytics/Source/Features/VisitorMeasurement/replay-controller$": join(
      app,
      "boundary.js",
    ),
    "@": source,
  };
  await put(
    "package.json",
    JSON.stringify({ private: true, name: "checkout-handoff-fixture" }),
  );
  await put(
    "next.config.mjs",
    `export default {reactStrictMode:false,devIndicators:false,webpack(config){config.resolve.alias={...config.resolve.alias,...${JSON.stringify(aliases)}};return config;}};`,
  );
  await put(
    "boundary.js",
    `
 const session={user:null,status:"ready",isCurrent:()=>true};
 export const useSession=()=>session;
 export function stopCheckoutReplayForPayment(){}
 const cart={isReady:true,scopeValidationToOrder:()=>()=>{},consumeConfirmedPurchase:async(id,lines,signal,current)=>{
  if(signal.aborted||!current())throw new Error("Retired consumption");
  window.settlements.push({id,lines});
  return {status:"matched",attemptKey:sessionStorage.getItem("checkout_idempotency_key")};
 }};
 export const useCart=()=>cart;
 `,
  );
  await put(
    "outcomes.js",
    `export {CheckoutOutcome} from "@/Modules/Checkout/Source/Features/Outcomes/CheckoutOutcome";
 export {CheckoutOutcomeProvider} from "@/Modules/Checkout/Source/Features/Outcomes/CheckoutOutcomeProvider";`,
  );
  await put(
    "app/layout.jsx",
    `export default function Root({children}){return <html lang="en"><body>{children}</body></html>}`,
  );
  await put(
    "app/checkout/layout.jsx",
    `import {CheckoutLayoutProviders} from "@/app/checkout/CheckoutLayoutProviders";
 export default function Layout({children}){return <CheckoutLayoutProviders>{children}</CheckoutLayoutProviders>}`,
  );
  await put(
    "app/checkout/page.jsx",
    `"use client";
 import {useRouter} from "next/navigation";
 import {useEffect,useState} from "react";
 import {captureProcessingTarget,useProcessingHandoff} from "@/components/checkout/CheckoutPaymentDialog";
 export default function Start(){
 const router=useRouter();const begin=useProcessingHandoff();
 const [ready,setReady]=useState(false);
 useEffect(()=>setReady(true),[]);
 function pay(){
 const orderId="${order}", token="fixture-guest",key="70000000-0000-4000-8000-000000000001";
 window.settlements=[];
 sessionStorage.setItem("rdk_guest_order_id",orderId);
 sessionStorage.setItem("rdk_guest_order_token",token);
 sessionStorage.setItem("rdk_checkout_device_session_id","40000000-0000-4000-8000-000000000001");
 sessionStorage.setItem("checkout_idempotency_key",key);
 sessionStorage.setItem("checkout_cart_fingerprint","fixture");
 sessionStorage.setItem("checkout_prepared_housekeeping_v1",JSON.stringify({key,orderId,ownerId:null,fingerprint:"fixture",guestToken:token}));
 begin(captureProcessingTarget(orderId,null,token,"processing"));
 router.replace("/checkout/processing?orderId="+orderId);
 }
 return <button disabled={!ready} onClick={pay}>Submit fixture</button>;
 }`,
  );
  for (const entry of ["processing", "success"]) {
    await put(
      "app/checkout/" + entry + "/loading.jsx",
      `export default function Loading(){return <p>Loading ${entry} boundary</p>}`,
    );
    await put(
      "app/checkout/" + entry + "/page.jsx",
      `import {CheckoutOutcome} from "@/Modules/Checkout/Source/Features/Outcomes/CheckoutOutcome";
   export default async function Page(){
    await fetch("http://127.0.0.1:${controlPort}/${entry}",{cache:"no-store"});
    return <CheckoutOutcome entry="${entry}"/>;
   }`,
    );
  }
  child = spawnOwnedProcess(
    process.execPath,
    [
      join(root, "node_modules/next/dist/bin/next"),
      "dev",
      "--webpack",
      "-H",
      "127.0.0.1",
      "-p",
      String(port),
    ],
    {
      cwd: app,
      env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  child.stdout.on("data", (data) => process.stdout.write(data));
  child.stderr.on("data", (data) => process.stderr.write(data));
  await expect
    .poll(
      async () => {
        if (child.exitCode !== null) throw Error("Next server stopped");
        return fetch(base + "/checkout")
          .then((r) => r.status)
          .catch(() => 0);
      },
      { timeout: 60000 },
    )
    .toBe(200);
  browser = await (
    process.env.CHECKOUT_TEST_BROWSER === "webkit" ? webkit : chromium
  ).launch();
  for (const entry of ["processing", "success"]) {
    const gate = { entered: false, release: Promise.withResolvers() };
    gates.set("/" + entry, gate);
    const page = await browser.newPage();
    const reads = [],
      errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== base) return route.abort();
      if (url.pathname.startsWith("/api/")) {
        reads.push([
          route.request().method(),
          url.pathname,
          url.searchParams.get("token"),
        ]);
        return route.fulfill({ json: receipt });
      }
      return route.continue();
    });
    await page.goto(base + "/checkout");
    const flight = page.waitForResponse(
      (response) =>
        response.url().startsWith(base + "/checkout/" + entry + "?") &&
        response.headers()["content-type"]?.includes("text/x-component"),
      { timeout: 30000 },
    );
    await page.getByRole("button", { name: "Submit fixture" }).click();
    await page.getByText("Loading " + entry + " boundary").waitFor({ timeout: 20000 });
    await expect.poll(() => gate.entered).toBe(true);
    assert.equal(reads.length, entry === "processing" ? 0 : 1);
    if (entry === "processing") {
      await page
        .getByRole("button", { name: "Check order status" })
        .click({ timeout: 15000 });
    }
    await page.getByText("Order Confirmed!").waitFor({ timeout: 15000 });
    await expect.poll(() => page.evaluate(() => window.settlements.length)).toBe(1);
    gate.release.resolve();
    assert.equal(await (await flight).finished(), null);
    await delay(250);
    await expect(page.getByText("Order Confirmed!")).toBeVisible();
    assert.deepEqual(reads, [["GET", "/api/orders/" + order, "fixture-guest"]]);
    assert.deepEqual(await page.evaluate(() => window.settlements), [
      { id: order, lines: receipt.purchasedLines },
    ]);
    assert.equal(
      await page.evaluate(() => sessionStorage.getItem("checkout_idempotency_key")),
      null,
    );
    assert.deepEqual(errors, []);
    console.log(
      "PASS installed Next App Router: held " +
        entry +
        " loading boundary, one authorized GET and one cart settlement",
    );
    await page.close();
    gates.delete("/" + entry);
  }
} finally {
  for (const gate of gates.values()) gate.release.resolve();
  await browser?.close();
  await stopOwnedProcess(child);
  control.closeAllConnections();
  control.close();
  if (dirname(app) === root && app.startsWith(join(root, ".next-checkout-handoff-")))
    await rm(app, { recursive: true, force: true, maxRetries: 3 });
}
