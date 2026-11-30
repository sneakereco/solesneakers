import { OrderEmailService } from "@/services/order-email-service";
import { sendEmailWithRetry } from "@/lib/email/mailer";

jest.mock("@/lib/email/mailer");

const input = { to: "buyer@example.com", orderId: "order-1", trackingNumber: "track-1" };
const rows: Array<Record<string, unknown>> = [];

it.each(["customer", "reseller"])(
  "sends %s the recorded discount as escaped HTML and intact plain text",
  async (recipient) => {
    const service = new OrderEmailService(admin as never, "tenant-1");
    const params = {
      to: input.to,
      order: {
        orderId: input.orderId,
        subtotal: 160,
        total: 160,
        shipping: 0,
        tax: 0,
        fulfillment: "pickup" as const,
        currency: "USD",
        createdAt: "2026-11-29T12:00:00Z",
      },
      itemsDetailed: [
        {
          product: null,
          variant: null,
          quantity: 1,
          unit_price: 160,
          line_total: 160,
          pricing_snapshot: {
            version: 1,
            productId: crypto.randomUUID(),
            variantId: crypto.randomUUID(),
            regularUnitCents: 20000,
            savingsUnitCents: 4000,
            unitPriceCents: 16000,
            appliedSale: {
              id: crypto.randomUUID(),
              revision: 1,
              name: "<b>Holiday</b>",
              percentage: 20,
            },
          },
        },
      ],
    };
    if (recipient === "customer") await service.sendOrderConfirmationFromDetailed(params);
    else await service.sendResellerOrderPlacedFromDetailed(params);
    expect(rows[0].html_snapshot).toEqual(
      expect.stringContaining("&lt;b&gt;Holiday&lt;/b&gt;"),
    );
    expect(rows[0].plain_text_snapshot).toEqual(
      expect.stringContaining("<b>Holiday</b>"),
    );
    expect(rows[0].plain_text_snapshot).toEqual(
      expect.stringContaining("Total: $160.00"),
    );
    expect(rows[0].plain_text_snapshot).toEqual(
      expect.stringContaining("Regular merchandise: $200.00"),
    );
  },
);
let writeError: Error | null;
const admin = {
  from: () => ({
    insert: (row: Record<string, unknown>) => {
      if (!writeError) {
        rows.push({ ...row, id: "audit-1" });
      }
      return {
        select: () => ({
          single: () => Promise.resolve({ data: { id: "audit-1" }, error: writeError }),
        }),
      };
    },
    update: (patch: Record<string, unknown>) => ({
      eq: () => {
        Object.assign(rows[0], patch);
        return Promise.resolve({ error: null });
      },
    }),
  }),
};

beforeEach(() => {
  rows.length = 0;
  writeError = null;
  jest.mocked(sendEmailWithRetry).mockReset().mockResolvedValue({ messageId: "ses-1" });
});

it("records the actual shipment email and SES acceptance identifier", async () => {
  await new OrderEmailService(admin as never, "tenant-1").sendOrderInTransit(input);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    order_id: "order-1",
    tenant_id: "tenant-1",
    email_type: "in_transit",
    recipient_email: "buyer@example.com",
    delivery_status: "sent",
    message_id: "ses-1",
  });
  expect(rows[0].html_snapshot).toEqual(expect.stringContaining("track-1"));
});

it("records a failed delivery email and propagates the error for retry", async () => {
  jest.mocked(sendEmailWithRetry).mockRejectedValue(new Error("SMTP unavailable"));
  await expect(
    new OrderEmailService(admin as never, "tenant-1").sendOrderDelivered(input),
  ).rejects.toThrow("SMTP unavailable");
  expect(rows[0]).toMatchObject({ email_type: "delivered", delivery_status: "failed" });
});

it("does not send an untraceable email when creating its audit fails", async () => {
  writeError = new Error("audit unavailable");
  await expect(
    new OrderEmailService(admin as never, "tenant-1").sendOrderInTransit(input),
  ).rejects.toThrow("audit unavailable");
  expect(sendEmailWithRetry).not.toHaveBeenCalled();
});
