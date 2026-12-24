import type {
  RecordOutcomeInput,
  PaymentAttempt,
} from "@/Modules/Checkout/Source/Features/Payments/attempt-contract";
import { readOrIssueGuestContext } from "@/Modules/Checkout/Source/Features/Preparation/guest-context";
export const TEST_SECRET = "test-secret-for-shipping-confirmations";
export const guestContext = readOrIssueGuestContext(
  new Request("https://shop.example.com"),
  TEST_SECRET,
);
export const cookie = guestContext.setCookie!.split(";")[0];
export const PRODUCT_ID = "11111111-1111-4111-8111-111111111111";
export const VARIANT_ID = "22222222-2222-4222-8222-222222222222";
export const IDEMPOTENCY_KEY = "33333333-3333-4333-8333-333333333333";
export const DEVICE_ID = "44444444-4444-4444-8444-444444444444";
export const QUOTE_FINGERPRINT =
  "610ae04d8f9e17f9c643e5d21637d830251ddeedd427e1ac9a32d3947d3e649b";

export function preparationRequest(quoteFingerprint = QUOTE_FINGERPRINT) {
  return new Request("https://shop.example.com/api/checkout/prepare", {
    headers: { cookie },
    method: "POST",
    body: JSON.stringify({
      items: [{ productId: PRODUCT_ID, variantId: VARIANT_ID, quantity: 1 }],
      fulfillment: "ship",
      idempotencyKey: IDEMPOTENCY_KEY,
      deviceSessionId: DEVICE_ID,
      quoteFingerprint,
      buyerEmail: "buyer@example.com",
      paymentMethod: "card",
      shippingAddress: {
        name: "Buyer",
        phone: "5555555555",
        line1: "1 Main Street",
        line2: null,
        city: "Charleston",
        state: "SC",
        postalCode: "29401",
        country: "US",
      },
      billingAddress: {
        givenName: "Buyer",
        familyName: "Example",
        phone: null,
        line1: "1 Billing Street",
        line2: null,
        city: "Charleston",
        state: "SC",
        postalCode: "29401",
        country: "US",
      },
    }),
  }) as never;
}

export function preparationDependencies() {
  const item = {
    productId: PRODUCT_ID,
    variantId: VARIANT_ID,
    quantity: 1,
    unitPriceCents: 10000,
    unitCostCents: 6000,
    lineTotalCents: 10000,
    variantSku: "SKU-1",
    productName: "Dunk Low",
    brand: "Nike",
    model: "Dunk",
    category: "shoes",
    condition: "new",
    sizeLabel: "10",
  };
  return {
    shippingConfirmationSecret: () => "test-secret-for-shipping-confirmations",
    checkAddressValidationAttempt: jest
      .fn()
      .mockResolvedValue({ allowed: true, retryAfterSeconds: null }),
    validateShippingAddress: jest.fn().mockResolvedValue({ status: "valid" }),
    findTenantId: jest.fn().mockResolvedValue("tenant-1"),
    getAccess: jest.fn().mockResolvedValue({ open: true }),
    verifyBrowser: jest.fn().mockResolvedValue({ allowed: true, reason: "passed" }),
    getClientIp: jest.fn().mockReturnValue("203.0.113.2"),
    getSession: jest.fn().mockResolvedValue(null),
    hashEmail: jest.fn().mockReturnValue("email-hash"),
    findExisting: jest.fn().mockResolvedValue(null),
    readRetryExpiration: jest.fn().mockResolvedValue(null),
    checkResume: jest.fn().mockResolvedValue({ allowed: true, retryAfterSeconds: null }),
    checkAttempt: jest.fn().mockResolvedValue({ allowed: true, retryAfterSeconds: null }),
    resolveCart: jest.fn().mockResolvedValue({ items: [item], subtotalCents: 10000 }),
    quote: jest.fn().mockResolvedValue({
      shippingCents: 1000,
      taxCents: 0,
      taxCalculationId: "square:pending",
      customerState: "SC",
    }),
    calculateSquareOrder: jest.fn().mockResolvedValue({
      subtotalCents: 10000,
      shippingCents: 1000,
      taxCents: 800,
      totalCents: 11800,
    }),
    inspectUnavailable: jest.fn(),
    reserve: jest.fn().mockResolvedValue({
      kind: "reserved",
      orderId: "order-1",
      reused: false,
      expiresAt: "2026-09-06T12:15:00.000Z",
      squareOrderId: null,
    }),
    createGuestAccessToken: jest.fn().mockResolvedValue("guest-token"),
    getSquareClientConfig: jest.fn().mockReturnValue({
      applicationId: "sandbox-app-id",
      locationId: "location-1",
      environment: "sandbox",
    }),
    createSquareOrder: jest.fn().mockResolvedValue({
      id: "square-order-1",
      version: 1,
      subtotalCents: 10000,
      shippingCents: 1000,
      taxCents: 800,
      totalCents: 11800,
      taxCalculationId: "square:square-order-1:v1",
    }),
    attachSquareOrder: jest.fn().mockResolvedValue(undefined),
    rejectBeforeAttach: jest.fn().mockResolvedValue(true),
    cancelSquareOrder: jest.fn().mockResolvedValue(undefined),
    releaseReservation: jest.fn().mockResolvedValue(true),
    reportError: jest.fn(),
    now: jest.fn(() => new Date("2026-09-06T12:00:00.000Z")),
  };
}

export function paymentDependencies() {
  const ready: PaymentAttempt = {
    id: "attempt-1",
    orderId: "order-1",
    sequence: 1,
    state: "ready",
    method: "card",
    amountCents: 11800,
    currency: "USD",
    squareIdempotencyKey: "11111111-1111-4111-8111-111111111111",
    providerPaymentId: null,
    requestDigest: null,
  };
  return {
    canReportNegative: jest.fn().mockResolvedValue(true),
    getClientIp: jest.fn().mockReturnValue("203.0.113.3"),
    acquireGateway: jest.fn().mockResolvedValue({ allowed: true, release: jest.fn() }),
    getSession: jest.fn().mockResolvedValue({ user: { id: "account-1" } }),
    getAccess: jest.fn().mockResolvedValue({ open: true }),
    enqueueLegacyInquiry: jest.fn().mockResolvedValue(undefined),
    readCurrentAttempt: jest.fn().mockResolvedValue(ready),
    beginDispatch: jest.fn().mockResolvedValue({
      kind: "dispatch",
      attempt: {
        id: "attempt-1",
        orderId: "order-1",
        method: "card",
        amountCents: 11800,
        squareIdempotencyKey: "11111111-1111-4111-8111-111111111111",
      },
    }),
    recordAttemptOutcome: jest.fn(
      (input: RecordOutcomeInput): Promise<PaymentAttempt> =>
        Promise.resolve({
          ...ready,
          state: input.state,
          providerPaymentId: input.providerPaymentId,
          requestDigest: "a".repeat(64),
        }),
    ),
    fingerprints: jest
      .fn()
      .mockReturnValue({ requestDigest: "a".repeat(64), sourceDigest: "b".repeat(64) }),
    validateShippingAddress: jest.fn().mockResolvedValue({ status: "valid" }),
    consumePermit: jest.fn().mockResolvedValue({
      tenantId: "tenant-1",
      orderId: "order-1",
      cartHash: "cart-hash",
      totalCents: 11800,
      method: "card",
      deviceSessionId: "device-1",
      normalizedEmailHash: "email-hash",
      squareIdempotencyKey: "11111111-1111-4111-8111-111111111111",
    }),
    loadOrder: jest.fn().mockResolvedValue({
      userId: "account-1",
      guestContextHash: "a".repeat(64),
      squareOrderVersion: 1,
      orderId: "order-1",
      tenantId: "tenant-1",
      cartHash: "cart-hash",
      totalCents: 11800,
      status: "pending",
      expiresAt: "2026-09-06T12:15:00.000Z",
      squareOrderId: "square-order-1",
      deviceSessionId: "device-1",
      fulfillment: "pickup",
      pickupContact: { name: "Pickup Buyer", phone: "3365550100" },
      shippingAddress: null,
      billingAddress: {
        line1: "2 Billing Street",
        line2: null,
        city: "Charleston",
        state: "SC",
        postalCode: "29402",
        country: "US",
      },
    }),
    createPayment: jest.fn().mockResolvedValue({
      id: "payment-1",
      orderId: "square-order-1",
      status: "COMPLETED",
      totalCents: 11800,
    }),
    savePaymentId: jest.fn().mockResolvedValue(undefined),
    recordDecline: jest
      .fn()
      .mockResolvedValue({ allowed: true, retryAfterSeconds: null }),
    declineCode: jest.fn().mockReturnValue(null),
    reportError: jest.fn(),
    now: jest.fn(() => new Date("2026-09-06T12:00:00.000Z")),
  };
}
