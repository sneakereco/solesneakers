import { chromium, expect } from "@playwright/test";
import { compileUxHarness, openUxHarness } from "./helpers/ux-harness.mjs";
const a = "11111111-1111-4111-8111-111111111111",
  b = "22222222-2222-4222-8222-222222222222",
  c = "33333333-3333-4333-8333-333333333333";
const bundle = await compileUxHarness(`
 import {createRoot} from "react-dom/client";
 import {useState} from "react";
 import {ShippingCompanions} from "./src/components/admin/shipping/ShippingCompanions";
 function Harness(){const [id,setId]=useState("${b}");return <><button onClick={()=>setId("${b}")}>Open order B</button><button onClick={()=>setId("${c}")}>Open order C</button><ShippingCompanions key={id} orderId={id} financialStatus="paid" onChanged={()=>{window.changed=(window.changed??0)+1;}} /></>;}
 createRoot(document.getElementById("root")).render(<Harness/>);
`);
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage();
  let ambiguous = false,
    stale = false;
  const linked = new Set();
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
    const source =
      request.method() === "GET"
        ? new URL(request.url()).searchParams.get("orderId")
        : request.postDataJSON().orderId;
    if (request.method() === "POST") linked.add(source);
    if (request.method() === "DELETE") linked.delete(source);
    const included = linked.has(source),
      members = included ? [a, ...linked] : [source];
    const group = {
      primaryOrderId: included ? a : source,
      orderIds: members,
      revision: included ? 1 : 0,
      canRestore: included,
      attention: [],
      items: included
        ? members.map((id) => ({
            orderId: id,
            name: "Fixture shoe " + (id === a ? "A" : id === b ? "B" : "C"),
            quantity: 1,
            sizeLabel: "9",
          }))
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
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  stale = false;
  const attach = async () => {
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
  };
  await attach();
  await page.getByRole("button", { name: "Open order C", exact: true }).click();
  await attach();
  await expect(page.getByText("Fixture shoe B", { exact: false })).toBeVisible();
  await expect(page.getByText("Fixture shoe C", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "Open order B", exact: true }).click();
  await page.getByRole("button", { name: "Restore to label queue", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Ship with another order", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Open order C", exact: true }).click();
  await expect(page.getByText("Fixture shoe A", { exact: false })).toBeVisible();
  await expect(page.getByText("Fixture shoe C", { exact: false })).toBeVisible();
  await expect(page.getByText("Fixture shoe B", { exact: false })).toHaveCount(0);
  console.log(
    "PASS ship-together selection, restore, ambiguous reference and stale selection",
  );
} finally {
  await browser.close();
}
