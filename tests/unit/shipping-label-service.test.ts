import { ShippoService } from "@/services/shipping-label-service";

function fakeClient() {
  return {
    shipments: { create: jest.fn() },
    rates: { get: jest.fn() },
    transactions: { create: jest.fn(), get: jest.fn() },
  };
}

describe("ShippoService rate provenance", () => {
  it("does not invent zero-dollar USD postage when the provider omits pricing", async () => {
    const client = fakeClient();
    client.rates.get.mockResolvedValue({
      objectId: "rate-1",
      shipment: "shipment-1",
      provider: "USPS",
    });
    await expect(new ShippoService(client).getRate("rate-1")).rejects.toThrow(
      "invalid provenance",
    );
  });
  it("recovers a transaction through a read without submitting a new label", async () => {
    const client = fakeClient();
    client.transactions.get.mockResolvedValue({
      objectId: "transaction-1",
      rate: "rate-1",
      metadata: "adminlabel:attempt-1",
      status: "SUCCESS",
    });
    await expect(
      new ShippoService(client).getTransaction("transaction-1"),
    ).resolves.toMatchObject({ id: "transaction-1", metadata: "adminlabel:attempt-1" });
    expect(client.transactions.create).not.toHaveBeenCalled();
  });
  it("retains string rate ids, transaction ids and recovery metadata", async () => {
    const client = fakeClient();
    client.transactions.create.mockResolvedValue({
      objectId: "transaction-1",
      rate: "rate-1",
      status: "SUCCESS",
      metadata: "adminlabel:attempt-1",
      trackingNumber: "tracking-1",
    });
    const result = await new ShippoService(client).purchaseLabel(
      "rate-1",
      "adminlabel:attempt-1",
    );
    expect(client.transactions.create).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: "adminlabel:attempt-1" }),
    );
    expect(result).toMatchObject({
      id: "transaction-1",
      rateId: "rate-1",
      metadata: "adminlabel:attempt-1",
      status: "SUCCESS",
    });
  });
  it("returns only shipment-bound rates from a newly created shipment", async () => {
    const client = fakeClient();
    client.shipments.create.mockResolvedValue({
      objectId: "shipment-1",
      messages: [
        {
          source: "address_from",
          type: "address",
          code: "invalid_postal_code",
          text: "private sender",
        },
      ],
      rates: [
        {
          objectId: "rate-1",
          shipment: "shipment-1",
          provider: "USPS",
          servicelevel: { name: "Ground Advantage" },
          amount: "8.25",
          currency: "USD",
        },
        { objectId: "rate-without-shipment", provider: "UPS", amount: "9.50" },
      ],
    });
    const service = new ShippoService(client);

    const shipment = await service.createShipment(
      {
        name: "Store",
        street1: "1 Main St",
        city: "New York",
        state: "NY",
        zip: "10001",
        country: "US",
      },
      {
        name: "Customer",
        street1: "2 Main St",
        city: "New York",
        state: "NY",
        zip: "10002",
        country: "US",
      },
      { weight: 16, length: 12, width: 8, height: 4 },
    );

    expect(shipment.rates).toEqual([
      expect.objectContaining({
        id: "rate-1",
        carrier: "USPS",
        shipmentId: "shipment-1",
      }),
    ]);
    expect(shipment.issues).toContainEqual(
      expect.objectContaining({ side: "sender", field: "postalCode" }),
    );
    expect(JSON.stringify(shipment.issues)).not.toContain("private sender");
  });

  it("retrieves and normalizes a rate before purchase", async () => {
    const client = fakeClient();
    client.rates.get.mockResolvedValue({
      objectId: "rate-1",
      shipment: "shipment-1",
      provider: "FedEx",
      servicelevel: { name: "Ground" },
      amount: "10.00",
      currency: "USD",
    });
    const service = new ShippoService(client);

    await expect(service.getRate("rate-1")).resolves.toEqual(
      expect.objectContaining({
        id: "rate-1",
        carrier: "FedEx",
        shipmentId: "shipment-1",
      }),
    );
    expect(client.rates.get).toHaveBeenCalledWith("rate-1");
  });
});
