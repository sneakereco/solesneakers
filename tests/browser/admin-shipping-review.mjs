import assert from "node:assert/strict";
import { build } from "esbuild";
import { chromium, expect } from "@playwright/test";
import { compileUxHarness, openUxHarness } from "./helpers/ux-harness.mjs";
const a = "11111111-1111-4111-8111-111111111111",
  b = "22222222-2222-4222-8222-222222222222";
const address = {
  name: "Fixture Buyer",
  phone: "+19195550123",
  line1: "10 Fixture Road",
  line2: null,
  city: "Raleigh",
  state: "NC",
  postalCode: "27601",
  country: "US",
};
const original = {
  primaryOrderId: a,
  orderIds: [a],
  revision: 0,
  original: address,
  recipient: address,
  origin: { ...address, name: "Fixture Shop" },
  recipientEmail: "buyer@example.invalid",
  carrierConfig: ["USPS"],
  attention: [],
};
const mailBundle = await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: "ts",
    contents: `
import {buildShippingGroupMailInput} from './src/lib/shipping/admin/group-notifications';
import {buildOrderLabelCreatedEmail} from './src/lib/email/orders/label-created';
export async function render(){const snapshot={primaryOrderId:'${a}',orderIds:['${a}','${b}'],recipientEmail:'buyer@example.invalid',transactionId:'fixture-transaction',trackingNumber:'TRACK-SHARED',carrier:'USPS',trackingUrl:null};
return buildOrderLabelCreatedEmail({...snapshot,...await buildShippingGroupMailInput(snapshot,{readOwner:async()=>({userId:'owner',email:'buyer@example.invalid'}),createGuestLink:async()=>{throw Error('Authenticated owner must not mint a guest link');}})}).html;}
`,
  },
  bundle: true,
  write: false,
  platform: "node",
  format: "esm",
  plugins: [
    {
      name: "mail-boundaries",
      setup(builder) {
        builder.onResolve(
          {
            filter:
              /^(server-only|@\/config\/env|@\/services\/order-access-token-service)$/,
          },
          ({ path }) => ({ path, namespace: "mail-boundary" }),
        );
        builder.onLoad({ filter: /.*/, namespace: "mail-boundary" }, ({ path }) => ({
          contents:
            path === "@/config/env"
              ? `export const env={NEXT_PUBLIC_SITE_URL:'https://ux.test'};`
              : path === "server-only"
                ? ""
                : `export class OrderAccessTokenService {}`,
        }));
      },
    },
  ],
});
const renderedMail = await (
  await import(
    "data:text/javascript;base64," +
      Buffer.from(mailBundle.outputFiles[0].text).toString("base64")
  )
).render();
const authenticatedOrderUrl = renderedMail.match(
  new RegExp('href="(https://ux.test/order-status/' + a + ')"'),
)?.[1];
assert.ok(
  authenticatedOrderUrl,
  "The real email must contain the individually authorized owner link",
);
const bundle = await compileUxHarness(
  `
import {createRoot} from 'react-dom/client';
import {CreateLabelForm} from './src/components/admin/shipping/CreateLabelForm';
import TransactionPage from './src/app/admin/transactions/[orderId]/page';
import OrderPage from './src/app/(store)/order-status/[orderId]/page';
createRoot(document.getElementById('root')).render(location.pathname.startsWith('/order-status')?<OrderPage/>:location.pathname.startsWith('/admin/transactions')?<TransactionPage/>:<CreateLabelForm open order={{id:'${a}',shipping:${JSON.stringify({ ...address, postal_code: address.postalCode })}}} originLine='Old page origin' onClose={()=>{}} onSuccess={()=>{}}/>);
`,
  {
    plugins: [
      {
        name: "review-boundaries",
        setup(builder) {
          builder.onResolve(
            { filter: /^(next\/(navigation|link|image)|@\/contexts\/SessionContext)$/ },
            ({ path }) => ({ path, namespace: "review-boundary" }),
          );
          builder.onLoad({ filter: /.*/, namespace: "review-boundary" }, ({ path }) => ({
            loader: "tsx",
            resolveDir: process.cwd(),
            contents: path.includes("SessionContext")
              ? `export const useSession=()=>({user:window.sessionMode==='owner'?{id:'owner'}:null,isLoading:false,isSessionUnavailable:window.sessionMode==='unavailable'});`
              : path === "next/navigation"
                ? `export const useParams=()=>({orderId:location.pathname.split('/').at(-1)}); export const useSearchParams=()=>new URLSearchParams(location.search); export const useRouter=()=>({push(){},refresh(){}});`
                : path === "next/image"
                  ? `export default function Image({priority,fill,unoptimized,...props}){return <img {...props}/>}`
                  : `export const useLinkStatus=()=>({pending:false}); export default function Link({onNavigate,...props}){return <a {...props}/>}`,
          }));
        },
      },
    ],
  },
);
const browser = await chromium.launch();
let failed = 0;
async function run(name, fn) {
  const page = await browser.newPage();
  try {
    await fn(page);
    console.log("PASS review browser: " + name);
  } catch (error) {
    failed++;
    console.error("FAIL review browser: " + name + " " + error.message);
  } finally {
    await page.close();
  }
}
async function fixture(page, { groupFails = false, session = "owner" } = {}) {
  let context = structuredClone(original);
  const calls = [];
  await page.addInitScript((mode) => {
    window.sessionMode = mode;
  }, session);
  await page.route("https://ux.test/api/**", async (route) => {
    const req = route.request(),
      url = new URL(req.url());
    const body = req.postData() ? req.postDataJSON() : null;
    calls.push({ path: url.pathname, method: req.method(), body, query: url.search });
    let status = 200,
      data = {};
    if (url.pathname.endsWith("/address")) data = { context };
    if (url.pathname.endsWith("/companions")) {
      status = groupFails ? 503 : 200;
      data = groupFails
        ? { error: "Group unavailable" }
        : {
            group: {
              primaryOrderId: a,
              orderIds: context.orderIds,
              revision: context.revision,
              canRestore: false,
              attention: [],
              items: context.orderIds.map((id) => ({
                orderId: id,
                name: id === a ? "Fixture primary" : "Fixture child",
                quantity: 1,
                sizeLabel: "9",
              })),
            },
          };
    }
    if (url.pathname.endsWith("/rates")) {
      if (JSON.stringify(body.reviewedContext) !== JSON.stringify(context)) {
        status = 409;
        data = {
          code: "shipping_context_changed",
          error:
            "Shipping details changed. Review the refreshed package and request rates again.",
        };
      } else
        data = {
          shipment: {
            id: "shipment",
            quoteId: b,
            revision: context.revision,
            expiresAt: new Date(Date.now() + 600000).toISOString(),
            rates: [{ id: "rate", carrier: "USPS", rate: "4.50", currency: "USD" }],
          },
        };
    }
    if (url.pathname.endsWith("/labels"))
      data = {
        attempt: page.url().includes("/admin/transactions/")
          ? {
              attemptId: b,
              state: url.searchParams.has("transactionId") ? "succeeded" : "unknown",
              quoteId: b,
              rateId: "rate",
              evidence: null,
            }
          : null,
      };
    if (url.pathname.startsWith("/api/admin/transactions/"))
      data = {
        order: {
          id: a,
          status: "refunded",
          fulfillment: "ship",
          total: 110,
          subtotal: 100,
          shipping: 10,
          tax_amount: 0,
          items: [],
        },
        paymentTransaction: null,
        paymentEvents: [],
        emailLogs: [],
      };
    if (url.pathname === `/api/orders/${a}`)
      data = {
        id: a,
        status: "paid",
        fulfillment: "ship",
        fulfillmentStatus: "shipped",
        subtotal: 100,
        shipping: 10,
        tax: 0,
        total: 110,
        events: [],
        tracking: { number: "TRACK-SHARED", carrier: "USPS" },
        updatedAt: new Date().toISOString(),
      };
    await route.fulfill({ status, json: data });
  });
  return {
    calls,
    change(value) {
      context = value;
    },
  };
}
try {
  await run(
    "stale membership and origin require a new displayed review",
    async (page) => {
      const f = await fixture(page);
      await openUxHarness(page, bundle, "https://ux.test/label");
      await expect(
        page.getByRole("button", { name: "Get shipping rates", exact: true }),
      ).toBeEnabled();
      f.change({
        ...original,
        orderIds: [a, b],
        revision: 1,
        origin: { ...original.origin, line1: "Changed origin" },
      });
      await page.getByRole("button", { name: "Get shipping rates", exact: true }).click();
      assert.deepEqual(
        f.calls.find((c) => c.path.endsWith("/rates")).body.reviewedContext,
        original,
      );
      await expect(page.getByText("Fixture child", { exact: false })).toBeVisible();
      await expect(page.getByText(/Changed origin/)).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Purchase shipping label", exact: true }),
      ).toBeDisabled();
    },
  );
  await run(
    "group read failure blocks rating and whole-group correction",
    async (page) => {
      await fixture(page, { groupFails: true });
      await openUxHarness(page, bundle, "https://ux.test/label");
      await expect(
        page.getByText(/Unable to load current shipping details/),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Get shipping rates", exact: true }),
      ).toBeDisabled();
      await expect(
        page.getByRole("button", { name: "Validate and save address", exact: true }),
      ).toBeDisabled();
    },
  );
  await run("refunded primary retains read-only label reconciliation", async (page) => {
    const f = await fixture(page);
    await openUxHarness(page, bundle, `https://ux.test/admin/transactions/${a}`);
    await page.getByRole("button", { name: "Check order label", exact: true }).click();
    await expect(page.getByText(/Purchase status: unknown/)).toBeVisible();
    await page.getByLabel(/Shippo transaction ID/).fill("matching-transaction");
    await page.getByRole("button", { name: "Check order label", exact: true }).click();
    await expect(page.getByText(/Purchase status: succeeded/)).toBeVisible();
    assert.equal(
      f.calls.filter((c) => c.method === "POST" && c.path.endsWith("/labels")).length,
      0,
    );
  });
  await run(
    "authenticated email destination reads only after verified session",
    async (page) => {
      await fixture(page);
      await openUxHarness(page, bundle, authenticatedOrderUrl);
      await expect(page.getByText(/TRACK-SHARED/)).toBeVisible();
    },
  );
  for (const session of ["guest", "unavailable"])
    await run(session + " cannot read a tokenless order", async (page) => {
      const f = await fixture(page, { session });
      await openUxHarness(page, bundle, `https://ux.test/order-status/${a}`);
      await expect(page.getByText(/Missing secure order link/)).toBeVisible();
      assert.equal(f.calls.filter((c) => c.path.startsWith("/api/orders/")).length, 0);
    });
} finally {
  await browser.close();
}
if (failed) process.exitCode = 1;
