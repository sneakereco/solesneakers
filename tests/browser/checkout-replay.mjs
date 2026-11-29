import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { gunzipSync } from "node:zlib";
import { build } from "esbuild";
import { chromium } from "@playwright/test";

const { security } = createRequire(import.meta.url)("../../src/config/security.ts");

const site = "https://soles-stg.vercel.app";
const ingest = "https://us.i.posthog.com";
const assets = "https://us-assets.i.posthog.com";
const key = "phc_checkoutreplay0123456789012345";
const receipt = "123e4567-e89b-42d3-a456-426614174000";
const account = "b4fe8a30-08e4-4201-98b8-bb8f201b3073";
const buyer = "sole-buyer:v1:" + "a".repeat(64);
const existingChoice = { choice: "accepted", receiptId: receipt, consentVersion: 2 };
const canaries = {
  name: "Replay Testing Person",
  street: "85244 Replay Canary Street",
  email: "replay-canary-email@example.test",
  phone: "704-555-7462",
  card: "4111888888838270",
  cvv: "5792",
  url: "REPLAY_SECRET_SIGNED_URL_72346",
  attribute: "REPLAY_SECRET_ATTRIBUTE_62294",
  runtime: "REPLAY_FRAMEWORK_PAYLOAD_99521",
  provider: "REPLAY_WALLET_PRIVATE_PORTAL_55017",
  mutation: "REPLAY_CHANGED_TEXT_08746",
  network: "REPLAY_SECRET_NETWORK_56023",
};
const fixtureCss = `
  .fixture-grid { display:grid; grid-template-columns:220px 300px; gap:24px; padding:12px 36px; align-items:start }
  .fixture-controls button { display:block; width:120px; height:44px; margin:0 0 12px }
  .fixture-hidden { display:none }
  @media (max-width:800px) { .fixture-grid { grid-template-columns:1fr } }
  p { background-image:url(/private?style=${canaries.url}) }
`;
const bundle = await build({
  stdin: {
    sourcefile: "checkout-replay-fixture.tsx",
    resolveDir: process.cwd(),
    loader: "tsx",
    contents: `
      import { useState } from "react";
      import { createRoot } from "react-dom/client";
      import { SessionProvider } from "@/contexts/SessionContext";
      import { notifySessionUpdate } from "@/lib/auth/session-events";
      import { MeasurementProvider } from "@/Modules/Analytics/Source/Features/VisitorMeasurement/MeasurementProvider";
      import { CheckoutReplay } from "@/Modules/Analytics/Source/Features/VisitorMeasurement/CheckoutReplay";
      import { CheckoutPaymentDialog, CheckoutPaymentProvider } from "@/components/checkout/CheckoutPaymentDialog";
      import { getVerifiedMeasurementEpoch } from "@/Modules/Analytics/Source/Features/VisitorMeasurement/client";
      const c = ${JSON.stringify(canaries)};
      window.observeGrant = getVerifiedMeasurementEpoch;
      window.refreshIdentity = notifySessionUpdate;
      let player;
      window.renderReplay = async (records) => {
        const { Replayer } = await import("posthog-js/rrweb");
        player?.pause();
        document.getElementById("replay-player")?.remove();
        const root = document.createElement("div");
        root.id = "replay-player";
        document.body.append(root);
        player = new Replayer(records, { root, showWarning: false });
        player.play();
      };
      function Fixture() {
        const [payment, setPayment] = useState(false);
        const [changed, setChanged] = useState(false);
        return <CheckoutPaymentProvider>
          <main data-checkout-replay-root>
            <CheckoutReplay />
            <h1>Checkout</h1>
            <div className="fixture-grid">
              <p>Compact checkout</p>
              <div className="fixture-controls">
                <button id="interact" onClick={() => setChanged((previous) => !previous)}>Interact</button>
                <button id="pay" onClick={() => setPayment(true)}>Pay</button>
              </div>
            </div>
            <article className={changed ? "fixture-hidden" : ""}>Conditional checkout section</article>
            <section data-checkout-replay-block id="contact" style={{width:360,height:68,backgroundColor:"#ff4a77"}}>
              <input aria-label="Email" defaultValue={c.email} />
              <input aria-label="Phone" defaultValue={c.phone} />
            </section>
            <section key={String(changed)} data-checkout-replay-block id="delivery" style={{width:320,height:changed?62:82,backgroundColor:"#ff4a77"}}>
              <p>{c.name}</p><input aria-label="Address" defaultValue={c.street} />
            </section>
            <aside data-checkout-replay-block id="summary">{c.street}</aside>
            <section data-checkout-replay-block id="payment">
              <input aria-label="Card" defaultValue={c.card} />
              <input aria-label="CVV" defaultValue={c.cvv} />
              <iframe title="Embedded card provider" srcDoc={'<body>'+c.provider+'</body>'} />
            </section>
            <p title={c.attribute} style={{backgroundImage: 'url(/private?key='+c.url+')'}}>
              {changed ? <span data-private={c.mutation}>{c.mutation}</span> : c.attribute}
            </p>
            <a href={'https://example.test/?signature='+c.url}>Link</a>
            <img src={'/private?key='+c.url} alt={c.attribute} />
            <script type="application/json">{JSON.stringify({data:c.runtime})}</script>
            <style>{${JSON.stringify(fixtureCss)}}</style>
          </main>
          <CheckoutPaymentDialog open={payment} walletReview={<p>{c.provider}</p>} />
        </CheckoutPaymentProvider>;
      }
      createRoot(document.getElementById("root")).render(
        <SessionProvider initialUser={null} initialRole={null}>
          <MeasurementProvider><Fixture/></MeasurementProvider>
        </SessionProvider>
      );
    `,
  },
  bundle: true,
  write: false,
  platform: "browser",
  jsx: "automatic",
  define: {
    "process.env.NODE_ENV": '"test"',
    "process.env.NEXT_PUBLIC_POSTHOG_ENABLED": '"true"',
    "process.env.NEXT_PUBLIC_POSTHOG_REPLAY_ENABLED": '"true"',
    "process.env.NEXT_PUBLIC_MEASUREMENT_ENVIRONMENT": '"staging"',
    "process.env.NEXT_PUBLIC_POSTHOG_PROJECT_KEY": JSON.stringify(key),
    "process.env.NEXT_PUBLIC_POSTHOG_HOST": JSON.stringify(ingest),
  },
  plugins: [
    {
      name: "checkout-replay-browser-fixture",
      setup(builder) {
        builder.onResolve({ filter: /^next\/(link|navigation)$/ }, ({ path }) => ({
          path,
          namespace: "fixture-navigation",
        }));
        builder.onLoad({ filter: /.*/, namespace: "fixture-navigation" }, ({ path }) => ({
          contents:
            path === "next/link"
              ? "export const useLinkStatus=()=>({pending:false}); export default function Link({children,prefetch,...props}){return <a {...props}>{children}</a>}"
              : "export const usePathname=()=>window.location.pathname; export const useRouter=()=>({});",
          loader: "tsx",
          resolveDir: process.cwd(),
        }));
        builder.onResolve({ filter: /^posthog-js\/no-external$/ }, ({ path }) => ({
          path,
          namespace: "fixture-sdk",
        }));
        builder.onLoad({ filter: /.*/, namespace: "fixture-sdk" }, () => ({
          contents: `
            import { PostHog as InstalledPostHog } from "posthog-js/dist/module.no-external.js";
            export class PostHog extends InstalledPostHog {
              init(...args) {
                const buffers = [];
                window.readReplayBuffers = () => buffers;
                const instance = super.init(...args);
                instance.on("eventCaptured", () => {
                  const recorder = instance.sessionRecording?._lazyLoadedSessionRecording;
                  // The bundle minifies the recorder's private property name.
                  const buffer = Object.values(recorder ?? {}).find((value) =>
                    Array.isArray(value?.data) && Array.isArray(value?.sizes) &&
                    typeof value.sessionId === "string");
                  if (buffer?.data.length) buffers.push(structuredClone(buffer));
                });
                return instance;
              }
            }
          `,
          loader: "js",
          resolveDir: process.cwd(),
        }));
      },
    },
  ],
});

const remoteConfig = {
  sessionRecording: {
    endpoint: "/s/",
    sampleRate: "1",
    networkPayloadCapture: { recordHeaders: true, recordBody: true },
    consoleLogRecordingEnabled: true,
    recordCanvas: true,
    masking: { maskAllInputs: false, maskAllElementAttributes: false },
  },
  capturePerformance: { network_timing: true, web_vitals: true },
  hasFeatureFlags: true,
};

function decode(request) {
  let bytes = request.postDataBuffer();
  if (!bytes) return [];
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = gunzipSync(bytes);
  const json = JSON.parse(bytes.toString("utf8"));
  return json.batch ?? [json];
}

function assertNoPrivateValue(value) {
  const serialized = JSON.stringify(value);
  for (const [label, canary] of Object.entries(canaries)) {
    // The short CVV is checked as a JSON string so timestamps are never false hits.
    assert.ok(
      !serialized.includes(label === "cvv" ? JSON.stringify(canary) : canary),
      label,
    );
  }
  for (const id of [receipt, account, buyer]) assert.ok(!serialized.includes(id), id);
}

function findSerializedElement(node, tagName) {
  if (node.tagName === tagName) return node;
  for (const child of node.childNodes ?? []) {
    const found = findSerializedElement(child, tagName);
    if (found) return found;
  }
  return null;
}

const browser = await chromium.launch({ headless: true });
let current;

async function fixture({
  path = "/checkout",
  url = site,
  consent,
  role = null,
  delayConfig = false,
  withoutNavigation = false,
} = {}) {
  const context = await browser.newContext({
    userAgent:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/142.0.0.0 Safari/537.36",
  });
  const page = await context.newPage();
  await page.addInitScript(() =>
    Object.defineProperties(navigator, {
      webdriver: { get: () => false },
      userAgentData: { get: () => ({ brands: [{ brand: "Chromium", version: "142" }] }) },
    }),
  );
  if (withoutNavigation)
    await page.addInitScript(() =>
      Object.defineProperty(window, "navigation", { value: undefined }),
    );
  const requests = [];
  const errors = [];
  const failed = [];
  const pending = [];
  let choice = consent ?? { choice: "unknown" };
  let session = role
    ? { user: { id: account, email: canaries.email }, role }
    : { user: null, role: null };
  let configPaused = delayConfig;
  let capturePost;
  page.on("pageerror", (error) => errors.push(error.stack));
  page.on("requestfailed", (request) => failed.push(request.url()));
  const json = (route, data, status = 200) => route.fulfill({ status, json: data });
  await page.route("**/*", async (route) => {
    const request = route.request();
    const target = new URL(request.url());
    if (target.hostname.endsWith(".posthog.com")) {
      const record = { url: target, method: request.method(), events: decode(request) };
      requests.push(record);
      if (target.origin === assets && target.pathname === "/array/" + key + "/config") {
        if (configPaused) {
          await new Promise((resolve) => pending.push(resolve));
          return json(route, remoteConfig).catch(() => {});
        }
        return json(route, remoteConfig);
      }
      if (target.origin === ingest) {
        if (target.pathname === "/s/" && capturePost) {
          const { entered, released } = capturePost;
          entered();
          await released;
          return json(route, {}).catch(() => {});
        }
        return json(route, {});
      }
      return route.abort();
    }
    if (target.pathname === "/api/auth/session")
      return json(route, session, session ? 200 : 503);
    if (target.pathname === "/api/analytics/identity")
      return json(route, { buyerKey: buyer });
    if (target.pathname === "/api/analytics/preferences") {
      if (request.method() === "POST") {
        const input = request.postDataJSON();
        if (input.choice === "accepted") {
          assert.equal(input.consentVersion, 2);
          choice = existingChoice;
        } else {
          choice = { choice: "declined" };
        }
      }
      return json(route, choice);
    }
    if (target.pathname === "/fixture.js")
      return route.fulfill({
        contentType: "text/javascript",
        body: bundle.outputFiles[0].text,
      });
    if (target.pathname === "/network")
      return json(route, { password: canaries.network });
    if (target.pathname.startsWith("/private")) return route.abort();
    return route.fulfill({
      contentType: "text/html",
      headers: {
        "content-security-policy": security.proxy.securityHeaders.csp.prod.join("; "),
      },
      body: "<!doctype html><div id=root></div><script src=/fixture.js></script>",
    });
  });
  await page.goto(url + path);
  await page.locator("#interact").waitFor();
  current = {
    page,
    requests,
    errors,
    failed,
    replay: () =>
      requests.filter(({ url }) => url.origin === ingest && url.pathname === "/s/"),
    config: () => requests.filter(({ url }) => url.origin === assets),
    resetConfig: () => {
      configPaused = false;
      for (const resolve of pending.splice(0)) resolve();
    },
    holdPost() {
      return new Promise((entered) => {
        capturePost = {
          entered,
          released: new Promise((resolve) => pending.push(resolve)),
        };
      });
    },
    denyAuth: async () => {
      session = null;
      await page.evaluate(() => window.refreshIdentity());
    },
    close: () => {
      for (const resolve of pending.splice(0)) resolve();
      return context.close();
    },
  };
  return current;
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const waitFor = async (test, description) => {
  for (let attempt = 0; attempt < 90; attempt++) {
    if (test()) return;
    await pause(100);
  }
  assert.fail(description);
};
const storage = (page) =>
  page.evaluate(() => ({
    persistent: { ...localStorage },
    session: { ...sessionStorage },
    cookies: document.cookie,
  }));

try {
  const baseline = await fixture();
  const { page } = baseline;
  await page.getByRole("button", { name: "Close privacy choices" }).click();
  await page.locator("#interact").click();
  assert.deepEqual(baseline.requests, []);
  assert.deepEqual(await storage(page), { persistent: {}, session: {}, cookies: "" });
  await page.getByRole("button", { name: "Privacy choices", exact: true }).click();
  await page.getByRole("button", { name: "Allow analytics and recordings" }).click();
  await waitFor(
    () => baseline.config().length > 0,
    "verified checkout never requested replay configuration",
  );
  await page.waitForFunction(() => Boolean(window.__PosthogExtensions__?.rrweb?.record));
  const pendingPost = baseline.holdPost();
  const buttonBeforeClick = await page.locator("#interact").boundingBox();
  const contactBeforeClick = await page.locator("#contact").boundingBox();
  await page.locator("#interact").click();
  await page.evaluate(
    (secret) =>
      fetch("/network?secret=" + secret, {
        method: "POST",
        headers: { authorization: secret },
        body: secret,
      }),
    canaries.network,
  );
  await Promise.race([
    pendingPost,
    pause(12000).then(() =>
      assert.fail("no replay snapshot reached the intercepted transport"),
    ),
  ]);
  const events = baseline.replay().flatMap(({ events }) => events);
  const records = events.flatMap((event) => event.properties.$snapshot_data);
  assert.ok(events.every(({ event }) => event === "$snapshot"));
  const fullSnapshot = records.find(({ type }) => type === 2);
  assert.ok(fullSnapshot, "real rrweb full snapshot");
  const checkout = findSerializedElement(fullSnapshot.data.node, "main");
  assert.ok(checkout, "the serialized checkout surface is present");
  assert.ok(findSerializedElement(checkout, "h1"), "the checkout heading is present");
  assert.ok(
    findSerializedElement(checkout, "button"),
    "the checkout controls are present",
  );
  const blockedContact = findSerializedElement(checkout, "section");
  assert.deepEqual(blockedContact.childNodes, [], "contact subtree stays blocked");
  const addedDelivery = records
    .filter(({ type, data }) => type === 3 && data.source === 0)
    .flatMap(({ data }) => data.adds)
    .map(({ node }) => node)
    .find(({ attributes }) => attributes?.rr_height === "82px");
  assert.ok(addedDelivery, "real rrweb mutation adds a blocked section");
  assert.deepEqual(addedDelivery.childNodes, [], "added delivery subtree stays blocked");
  assert.ok(
    records.some(({ type, data }) => type === 4 && data.href === site + "/checkout"),
    "fixed checkout metadata",
  );
  assert.ok(
    records.some(({ type, data }) => type === 3 && data.source === 2),
    "real checkout interaction",
  );
  assert.ok(
    records.every(
      ({ type, data }) =>
        type < 5 && (type !== 3 || [0, 1, 2, 3, 4, 5, 6, 12].includes(data.source)),
    ),
  );
  assertNoPrivateValue(events);
  const buffers = await page.evaluate(() => window.readReplayBuffers());
  assert.ok(
    buffers.some(({ data }) => data.some(({ type }) => type === 2)),
    "the in-memory buffer contains the real rrweb full snapshot",
  );
  assert.ok(
    buffers.some(({ data }) =>
      data.some(({ type, data }) => type === 3 && data.source === 0),
    ),
    "the in-memory buffer includes checkout DOM changes",
  );
  assertNoPrivateValue(buffers);
  const optionalStorage = await storage(page);
  assertNoPrivateValue(optionalStorage);
  assert.doesNotMatch(
    JSON.stringify(optionalStorage),
    /checkout_replay|replay_pending_buffer/,
  );
  assert.ok(
    baseline.requests
      .flatMap(({ events }) => events)
      .some(({ event }) => event === "public_page_viewed"),
    "behavior measurement continued under the verified grant",
  );
  assert.equal(
    baseline.requests.filter(({ url }) => url.pathname.includes("/flags/")).length,
    0,
  );
  assert.equal(baseline.config().length, 1);

  await page.getByRole("button", { name: "Privacy choices", exact: true }).click();
  await page.getByRole("button", { name: "Decline analytics and recordings" }).click();
  await waitFor(
    () => baseline.failed.some((url) => new URL(url).pathname === "/s/"),
    "withdrawal did not abort an in-flight replay",
  );
  const sent = baseline.replay().length;
  await page.locator("#interact").click();
  await pause(2100);
  assert.equal(baseline.replay().length, sent);
  assert.deepEqual(baseline.errors, []);
  const initialEnd = records.indexOf(fullSnapshot) + 1;
  await page.evaluate(
    (events) => window.renderReplay(events),
    records.slice(0, initialEnd),
  );
  await page.waitForFunction(() => {
    const doc = document.querySelector("#replay-player iframe")?.contentDocument;
    const article = doc?.querySelector("main article");
    return article && doc.defaultView.getComputedStyle(article).display === "none";
  });
  const replayedContact = await page.evaluate(() => {
    const doc = document.querySelector("#replay-player iframe").contentDocument;
    const contact = doc.querySelector("main > section");
    const styles = doc.defaultView.getComputedStyle(contact);
    return {
      bounds: contact.getBoundingClientRect().toJSON(),
      fill: styles.backgroundColor,
      outline: styles.outlineStyle,
      dialogDisplay: doc.defaultView.getComputedStyle(doc.querySelector("dialog"))
        .display,
    };
  });
  assert.equal(
    replayedContact.dialogDisplay,
    "none",
    "closed payment dialog stays hidden",
  );
  for (const dimension of ["x", "y", "width", "height"])
    assert.ok(
      Math.abs(replayedContact.bounds[dimension] - contactBeforeClick[dimension]) <= 2,
      dimension,
    );
  await page.evaluate((events) => window.renderReplay(events), records);
  await page.waitForFunction(() => {
    const doc = document.querySelector("#replay-player iframe")?.contentDocument;
    const article = doc?.querySelector("main article");
    return article && doc.defaultView.getComputedStyle(article).display !== "none";
  });
  const replayedButton = await page.evaluate(() => {
    const doc = document.querySelector("#replay-player iframe").contentDocument;
    return doc.querySelector("main button").getBoundingClientRect().toJSON();
  });
  const replayedDelivery = await page.evaluate(() => {
    const doc = document.querySelector("#replay-player iframe").contentDocument;
    const delivery = doc.querySelector("main > section:nth-of-type(2)");
    const styles = doc.defaultView.getComputedStyle(delivery);
    return {
      width: delivery.getBoundingClientRect().width,
      height: delivery.getBoundingClientRect().height,
      fill: styles.backgroundColor,
      outline: styles.outlineStyle,
    };
  });
  assert.equal(replayedDelivery.width, 320);
  assert.equal(replayedDelivery.height, 82);
  assert.deepEqual(
    [replayedContact, replayedDelivery].map(({ fill, outline }) => ({ fill, outline })),
    [
      { fill: "rgb(229, 231, 235)", outline: "solid" },
      { fill: "rgb(229, 231, 235)", outline: "solid" },
    ],
    "full and incrementally added protected sections have visible replay paint",
  );
  for (const dimension of ["x", "y", "width", "height"])
    assert.ok(
      Math.abs(replayedButton[dimension] - buttonBeforeClick[dimension]) <= 2,
      dimension,
    );
  const click = records.find(({ type, data }) => type === 3 && data.source === 2);
  assert.ok(click.data.x >= replayedButton.left && click.data.x <= replayedButton.right);
  assert.ok(click.data.y >= replayedButton.top && click.data.y <= replayedButton.bottom);
  await baseline.close();

  const signedIn = await fixture({
    consent: existingChoice,
    role: "customer",
    withoutNavigation: true,
  });
  await signedIn.page.waitForFunction(() =>
    Boolean(window.__PosthogExtensions__?.rrweb?.record),
  );
  void signedIn.holdPost();
  await signedIn.page.locator("#interact").click();
  await waitFor(
    () => signedIn.replay().length > 0,
    "verified customer replay was not uploaded",
  );
  assertNoPrivateValue(signedIn.replay().flatMap(({ events }) => events));
  await signedIn.page.evaluate(() =>
    history.pushState(null, "", "/checkout?walletToken=PRIVATE"),
  );
  await waitFor(
    () => signedIn.failed.some((url) => new URL(url).pathname === "/s/"),
    "route exit did not abort an in-flight replay",
  );
  const exitCount = signedIn.replay().length;
  await signedIn.page.evaluate(() => history.replaceState(null, "", "/checkout"));
  await signedIn.page.locator("#interact").click();
  await pause(2100);
  assert.equal(signedIn.replay().length, exitCount);
  assert.deepEqual(signedIn.errors, []);
  await signedIn.close();

  for (const options of [
    { consent: { choice: "accepted", receiptId: receipt, consentVersion: 1 } },
    { consent: { choice: "declined" } },
    { consent: existingChoice, role: "admin" },
    { consent: existingChoice, path: "/store" },
    { consent: existingChoice, path: "/checkout/processing?orderId=PRIVATE" },
    { consent: existingChoice, path: "/checkout?walletToken=PRIVATE" },
    { consent: existingChoice, path: "/checkout#PRIVATE" },
    { consent: existingChoice, url: "https://wrong.example.test" },
  ]) {
    const denied = await fixture(options);
    await denied.page.locator("#interact").click();
    await pause(550);
    assert.deepEqual(denied.config(), [], JSON.stringify(options));
    assert.deepEqual(denied.replay(), [], JSON.stringify(options));
    if (
      options.role ||
      !options.consent.receiptId ||
      options.consent.consentVersion === 1
    )
      assert.deepEqual(denied.requests, []);
    assert.deepEqual(denied.errors, []);
    await denied.close();
  }

  for (const exit of [
    async ({ page }) => {
      await page.locator("#pay").click();
      await page.locator("dialog[open]").waitFor();
    },
    ({ page }) =>
      page.evaluate(() =>
        history.pushState(null, "", "/checkout/processing?orderId=PRIVATE"),
      ),
    ({ page }) =>
      page.evaluate(() => history.pushState(null, "", "/checkout?walletToken=PRIVATE")),
    ({ denyAuth }) => denyAuth(),
  ]) {
    const late = await fixture({ consent: existingChoice, delayConfig: true });
    await waitFor(() => late.config().length > 0, "could not hold replay configuration");
    await exit(late);
    await waitFor(
      () => late.failed.some((url) => url.startsWith(assets)),
      "leaving eligible checkout did not abort the delayed replay configuration",
    );
    late.resetConfig();
    await late.page.locator("#interact").evaluate((button) => button.click());
    await pause(2100);
    assert.deepEqual(late.replay(), []);
    assert.deepEqual(late.errors, []);
    await late.close();
  }
  console.log("Installed PostHog checkout replay wire and lifecycle checks passed.");
} finally {
  await current?.close();
  await browser.close();
}
