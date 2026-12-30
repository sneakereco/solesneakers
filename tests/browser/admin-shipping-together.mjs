import { chromium, expect } from "@playwright/test";
import { compileUxHarness, openUxHarness } from "./helpers/ux-harness.mjs";
const a = "11111111-1111-4111-8111-111111111111",
  b = "22222222-2222-4222-8222-222222222222";
const bundle = await compileUxHarness(`
 import {createRoot} from "react-dom/client";
 import {ShippingCompanions} from "./src/components/admin/shipping/ShippingCompanions";
 createRoot(document.getElementById("root")).render(<ShippingCompanions orderId="${b}" financialStatus="paid" onChanged={()=>{window.changed=(window.changed??0)+1;}} />);
`);
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage();
  let linked = false,
    ambiguous = false,
    stale = false;
  const calls = [];
  await page.route("https://ux.test/api/admin/shipping/companions**", async (route) => {
    const request = route.request();
    calls.push(request.method());
    if (request.method() === "POST" && stale) {
      await route.fulfill({
        status: 409,
        json: { error: "Shipping details changed. Refresh and try again." },
      });
      return;
    }
    if (request.method() === "POST") linked = true;
    if (request.method() === "DELETE") linked = false;
    const group = {
      primaryOrderId: linked ? a : b,
      orderIds: linked ? [a, b] : [b],
      revision: linked ? 1 : 0,
      canRestore: linked,
      attention: [],
      items: linked
        ? [
            { orderId: a, name: "Fixture shoe A", quantity: 1, sizeLabel: "9" },
            { orderId: b, name: "Fixture shoe B", quantity: 1, sizeLabel: "10" },
          ]
        : [],
    };
    await route.fulfill({
      json: {
        group,
        orders: [
          { orderId: a, createdAt: "2026-12-30T12:00:00Z", itemCount: 1, revision: 0 },
        ],
        hasMore: false,
        ambiguous,
      },
    });
  });
  await openUxHarness(page, bundle);
  await page
    .getByRole("button", { name: "Ship with another order", exact: true })
    .click();
  await page.getByRole("radio").check();
  await page
    .getByRole("button", { name: "Ship these orders together", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Restore to label queue", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Fixture shoe A", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "Restore to label queue", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Ship with another order", exact: true }),
  ).toBeVisible();
  ambiguous = true;
  await page
    .getByRole("button", { name: "Ship with another order", exact: true })
    .click();
  await page.getByRole("radio").check();
  await expect(
    page.getByRole("button", { name: "Ship these orders together", exact: true }),
  ).toBeDisabled();
  ambiguous = false;
  stale = true;
  await page.getByRole("button", { name: "Search orders", exact: true }).click();
  await page.getByRole("radio").check();
  await page
    .getByRole("button", { name: "Ship these orders together", exact: true })
    .click();
  await expect(page.getByRole("alert")).toContainText("changed");
  expect(calls.filter((value) => value === "POST")).toHaveLength(2);
  console.log(
    "PASS ship-together selection, restore, ambiguous reference and stale selection",
  );
} finally {
  await browser.close();
}
