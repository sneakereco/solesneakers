import { chromium, expect } from "@playwright/test";
import { compileUxHarness, openUxHarness } from "./helpers/ux-harness.mjs";
const orderId = "11111111-1111-4111-8111-111111111111";
const bundle = await compileUxHarness(`
 import {createRoot} from "react-dom/client";
 import {CreateLabelForm} from "./src/components/admin/shipping/CreateLabelForm";
 createRoot(document.getElementById("root")).render(<CreateLabelForm open order={{id:"${orderId}",shipping:{name:"Fixture Buyer",phone:"123",line1:"10 Fixture Road",city:"Raleigh",state:"NC",postal_code:"27601",country:"US"}}} originLine="Fixture origin" onClose={()=>{}} onSuccess={()=>{window.completed=true;}} />);
`);
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage();
  await page.route("https://ux.test/api/**", async (route) => {
    const request = route.request(),
      path = new URL(request.url()).pathname,
      body = request.postDataJSON();
    const state = await page.evaluate(() => ({
      mode: window.mode,
      context: window.shippingContext,
      attempt: window.attempt,
    }));
    await page.evaluate(
      (value) => {
        window.calls.push(value);
      },
      { path, method: request.method(), body },
    );
    let status = 200,
      data = {};
    if (path.endsWith("/address") && request.method() === "GET")
      data = { context: state.context };
    if (path.endsWith("/companions"))
      data = {
        group: {
          primaryOrderId: state.context.primaryOrderId,
          orderIds: state.context.orderIds,
          revision: state.context.revision,
          canRestore: false,
          attention: state.context.attention,
          items: [],
        },
      };
    if (path.endsWith("/labels") && request.method() === "GET")
      data = { attempt: state.attempt ?? null };
    if (path.endsWith("/address") && request.method() === "PATCH") {
      if (state.mode === "outage") {
        status = 503;
        data = {
          error: "Address verification is temporarily unavailable.",
          code: "shipping_address_unavailable",
        };
      } else if (body.address.line1 === "10 Fixture Road") {
        status = 422;
        data = {
          error: "Review the suggested address.",
          suggestedAddress: { ...body.address, line1: "12 Fixture Road" },
        };
      } else {
        data = { context: { ...state.context, recipient: body.address, revision: 1 } };
        await page.evaluate((ctx) => {
          window.shippingContext = ctx;
        }, data.context);
      }
    }
    if (path.endsWith("/rates")) {
      if (state.mode === "sender") {
        status = 422;
        data = {
          error: "Shipping origin: Enter a complete US phone number.",
          issues: [{ side: "sender", code: "phone_invalid", field: "phone" }],
        };
      } else
        data = {
          shipment: {
            id: "shipment-1",
            quoteId: "22222222-2222-4222-8222-222222222222",
            revision: state.context.revision,
            expiresAt: new Date(Date.now() + 600000).toISOString(),
            rates: [
              {
                id: "rate-1",
                carrier: "USPS",
                service: "Ground",
                rate: "4.50",
                currency: "USD",
              },
            ],
          },
        };
    }
    if (path.endsWith("/labels") && request.method() === "POST") {
      if (state.mode === "stale") {
        status = 409;
        data = {
          error: "These rates are no longer current. Request fresh rates.",
          code: "shipping_quote_stale",
        };
      } else if (state.mode === "unknown") {
        status = 202;
        data = {
          success: false,
          code: "shipping_label_outcome_unknown",
          error: "Purchase requires review.",
          attempt: {
            attemptId: "33333333-3333-4333-8333-333333333333",
            state: "unknown",
            evidence: null,
          },
        };
        await page.evaluate((attempt) => {
          window.attempt = attempt;
        }, data.attempt);
      } else {
        data = { success: true };
      }
    }
    await route.fulfill({
      status,
      contentType: "application/json",
      body: JSON.stringify(data),
    });
  });
  await page.addInitScript(() => {
    const address = {
      name: "Fixture Buyer",
      phone: "123",
      line1: "10 Fixture Road",
      line2: null,
      city: "Raleigh",
      state: "NC",
      postalCode: "27601",
      country: "US",
    };
    window.shippingContext = {
      primaryOrderId: "11111111-1111-4111-8111-111111111111",
      orderIds: ["11111111-1111-4111-8111-111111111111"],
      revision: 0,
      original: address,
      recipient: address,
      origin: { ...address, name: "Fixture Shop" },
      attention: [],
      recipientEmail: "buyer@example.invalid",
      carrierConfig: ["USPS"],
    };
    window.calls = [];
    window.mode = "normal";
  });
  await openUxHarness(page, bundle);
  await expect(page.getByLabel("Phone *", { exact: true })).toBeEditable();
  await page.getByLabel("Phone *", { exact: true }).fill("9195550123");
  await page
    .getByRole("button", { name: "Validate and save address", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Use suggested address", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Use suggested address", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Get shipping rates", exact: true }),
  ).toBeDisabled();
  await page
    .getByRole("button", { name: "Validate and save address", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Get shipping rates", exact: true }),
  ).toBeEnabled();
  await page.getByRole("button", { name: "Get shipping rates", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Purchase shipping label", exact: true }),
  ).toBeEnabled();
  await page.getByLabel("Weight (oz)", { exact: true }).fill("20");
  await expect(
    page.getByRole("button", { name: "Purchase shipping label", exact: true }),
  ).toBeDisabled();
  await page.evaluate(() => {
    window.mode = "sender";
  });
  await page.getByRole("button", { name: "Get shipping rates", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Shipping origin");
  await page.evaluate(() => {
    window.mode = "stale";
  });
  await page.getByRole("button", { name: "Get shipping rates", exact: true }).click();
  await page
    .getByRole("button", { name: "Purchase shipping label", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Purchase shipping label", exact: true }),
  ).toBeDisabled();
  await expect(page.getByRole("alert")).toContainText("fresh rates");
  await page.getByLabel("Phone *", { exact: true }).fill("9195550124");
  await page.evaluate(() => {
    window.mode = "outage";
  });
  await page
    .getByRole("button", { name: "Validate and save address", exact: true })
    .click();
  await expect(page.getByRole("alert")).toContainText("temporarily unavailable");
  await expect(
    page.getByRole("button", { name: "Get shipping rates", exact: true }),
  ).toBeDisabled();
  await page.evaluate(() => {
    window.mode = "normal";
  });
  await page
    .getByRole("button", { name: "Validate and save address", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Get shipping rates", exact: true }),
  ).toBeEnabled();
  expect(await page.evaluate(() => window.shippingContext.original.phone)).toBe("123");
  await page.evaluate(() => {
    window.mode = "unknown";
  });
  await page.getByRole("button", { name: "Get shipping rates", exact: true }).click();
  await page
    .getByRole("button", { name: "Purchase shipping label", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Purchase shipping label", exact: true }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "Check order label", exact: true }).click();
  await expect(page.getByText(/Purchase status: unknown/)).toBeVisible();
  await expect(page.getByRole("checkbox", { name: /verified in Shippo/ })).toHaveCount(0);
  const purchases = await page.evaluate(
    () =>
      window.calls.filter(
        (call) => call.path.endsWith("/labels") && call.method === "POST",
      ).length,
  );
  await page.evaluate(() => {
    window.attempt = { ...window.attempt, state: "purchased" };
  });
  await page.getByRole("button", { name: "Check order label", exact: true }).click();
  await expect(page.getByText(/Purchase status: purchased/)).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Purchase shipping label", exact: true }),
  ).toBeDisabled();
  expect(
    await page.evaluate(
      () =>
        window.calls.filter(
          (call) => call.path.endsWith("/labels") && call.method === "POST",
        ).length,
    ),
  ).toBe(purchases);
  console.log(
    "PASS admin shipping: explicit correction, suggestion resubmit, package invalidation, sender guidance, stale quote",
  );
} finally {
  await browser.close();
}
