import { expect, it, vi } from "vitest";
vi.mock("@/config/env", () => ({
  env: { NEXT_PUBLIC_SITE_URL: "https://shop.example.test" },
}));
import { buildShippingGroupMailInput } from "@/lib/shipping/admin/group-notifications";
import { buildOrderLabelCreatedEmail } from "@/lib/email/orders/label-created";
import { buildOrderInTransitEmail } from "@/lib/email/orders/in-transit";
import { buildOrderDeliveredEmail } from "@/lib/email/orders/delivered";
const ids = [
  "11111111-1111-4111-8111-111111111111",
  "22222222-2222-4222-8222-222222222222",
  "33333333-3333-4333-8333-333333333333",
];
const snapshot = {
  primaryOrderId: ids[0],
  orderIds: ids,
  recipientEmail: "buyer@example.invalid",
  transactionId: "transaction-1",
  trackingNumber: "tracking-1",
  carrier: "USPS",
  trackingUrl: "https://example.invalid/tracking",
};
const dependencies = () => ({
  readOwner: vi.fn(
    (_id: string): Promise<{ userId: string | null; email: string | null }> =>
      Promise.resolve({ userId: null, email: "buyer@example.invalid" }),
  ),
  createGuestLink: vi.fn((id: string) =>
    Promise.resolve("https://shop.example.test/order-status/" + id + "?token=synthetic"),
  ),
});
it("one combined email lists all orders at the correct physical milestone", async () => {
  const input = {
    ...snapshot,
    ...(await buildShippingGroupMailInput(snapshot, dependencies())),
  };
  for (const [build, message] of [
    [buildOrderLabelCreatedEmail, "will ship together"],
    [buildOrderInTransitEmail, "are in transit together"],
    [buildOrderDeliveredEmail, "were delivered together"],
  ] as const) {
    const output = build(input);
    for (const id of ids) {
      expect(output.html).toContain(id.slice(0, 8));
      expect(output.text).toContain(id.slice(0, 8));
    }
    expect(output.text).toContain(message);
    expect(output.text).not.toContain("Subtotal");
  }
  expect(buildOrderLabelCreatedEmail(input).text).toMatch(/first scan/i);
});
it("the captured recipient survives profile changes without minting a different recipient's guest link", async () => {
  const deps = dependencies();
  deps.readOwner.mockResolvedValue({ userId: null, email: "changed@example.invalid" });
  const result = await buildShippingGroupMailInput(snapshot, deps);
  expect(result.to).toBe("buyer@example.invalid");
  expect(deps.createGuestLink).not.toHaveBeenCalled();
  expect(result.shippingTogether.orderLinks.every((link) => link.url === null)).toBe(
    true,
  );
});
it("guest links require an exact normalized matching recipient", async () => {
  const deps = dependencies();
  deps.readOwner.mockImplementation((id) =>
    Promise.resolve({
      userId: id === ids[2] ? "account-owner" : null,
      email: id === ids[1] ? "other@example.invalid" : " BUYER@example.invalid ",
    }),
  );
  const result = await buildShippingGroupMailInput(snapshot, deps);
  expect(deps.createGuestLink).toHaveBeenCalledTimes(1);
  expect(deps.createGuestLink).toHaveBeenCalledWith(ids[0]);
  expect(result.shippingTogether.orderLinks[1].url).toBe(null);
});
it("unsafe links and order references cannot become HTML", () => {
  const input = {
    to: "buyer@example.invalid",
    orderId: ids[0],
    carrier: "<script>bad</script>",
    trackingUrl: "javascript:alert(1)",
    shippingTogether: {
      orderIds: [ids[0], "<script>"],
      orderLinks: [{ orderId: "<script>", url: "javascript:alert(2)" }],
    },
  };
  const output = buildOrderLabelCreatedEmail(input);
  expect(output.html).not.toContain("<script>");
  expect(output.html).not.toContain("javascript:");
  expect(output.html).toContain("&lt;");
});
