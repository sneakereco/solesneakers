import { factParityCases } from "../CommerceFacts/fact-parity";
import { analyticsFactSchema } from "../../../Source/Features/CommerceFacts/contract";
import { createDeliveryRepository } from "../../../Source/Features/EventDelivery/delivery-repository";
import type { AdminSupabaseClient } from "@/lib/supabase/service-role";
import { base, id, payloads } from "../CommerceFacts/fixtures";

jest.mock("server-only", () => ({}), { virtual: true });
const fact = analyticsFactSchema.parse({ ...base, payload: payloads.order });
it("calls the purchase-only RPC, decodes its leases, and refuses malformed rows", async () => {
  const rpc = jest
    .fn()
    .mockResolvedValueOnce({
      data: {
        exhausted: 0,
        jobs: [
          {
            publication_id: id,
            lease_token: id,
            lease_expires_at: base.effectiveAt,
            attempt: 1,
            environment: "staging",
            fact,
          },
        ],
      },
      error: null,
    })
    .mockResolvedValueOnce({ data: { exhausted: 0, jobs: [{}] }, error: null });
  const repo = createDeliveryRepository(
    { rpc } as unknown as AdminSupabaseClient,
    base.datasetId,
  );
  expect((await repo.claimPublications(10, 30))[0]).toMatchObject({
    id,
    leaseToken: id,
    attempt: 1,
    fact,
  });
  expect(rpc).toHaveBeenCalledWith("analytics_claim_purchase_batch", {
    p_dataset_id: base.datasetId,
    p_limit: 10,
    p_lease_seconds: 30,
  });
  await expect(repo.claimPublications(10, 30)).rejects.toThrow();
});
it("stores sanitized failures and fences completion by token", async () => {
  const rpc = jest.fn().mockResolvedValue({ data: false, error: null });
  const repo = createDeliveryRepository(
    { rpc } as unknown as AdminSupabaseClient,
    base.datasetId,
  );
  await expect(
    repo.failPublication(id, id, {
      status: "retryable",
      reason: "network",
      retryAfterMs: 2500,
    }),
  ).resolves.toBe(false);
  expect(rpc).toHaveBeenCalledWith("analytics_fail_publication", {
    p_dataset_id: base.datasetId,
    p_id: id,
    p_lease_token: id,
    p_category: "network",
    p_terminal: false,
    p_retry_after_seconds: 3,
  });
  await expect(repo.completePublication(id, id)).resolves.toBe(false);
  expect(rpc).toHaveBeenCalledWith("analytics_complete_publication", {
    p_dataset_id: base.datasetId,
    p_id: id,
    p_lease_token: id,
  });
});

it("returns healthy purchase leases and quarantines incompatible facts individually", async () => {
  const packet = factParityCases.map((entry, index) => ({
    publication_id: "fdee0191-8256-47cc-9520-" + String(index + 1).padStart(12, "0"),
    lease_token: id,
    lease_expires_at: base.effectiveAt,
    attempt: 1,
    environment: "staging",
    fact: entry.candidate,
  }));
  const rpc = jest.fn().mockImplementation((method: string) => {
    if (method === "analytics_claim_purchase_batch")
      return Promise.resolve({ data: { exhausted: 0, jobs: packet }, error: null });
    return Promise.resolve({ data: true, error: null });
  });
  const jobs = await createDeliveryRepository(
    { rpc } as unknown as AdminSupabaseClient,
    base.datasetId,
  ).claimPublications(100, 30);
  const eligible = (value: unknown) => {
    const result = analyticsFactSchema.safeParse(value);
    return (
      result.success &&
      result.data.kind === "order" &&
      result.data.revision === 1 &&
      result.data.orderId !== null
    );
  };
  expect(jobs.map((job) => job.id)).toEqual(
    packet.filter((row) => eligible(row.fact)).map((row) => row.publication_id),
  );
  const quarantined = rpc.mock.calls.slice(1).map((call) => call[1]);
  expect(quarantined).toEqual(
    packet
      .filter((row) => !eligible(row.fact))
      .map((row) => ({
        p_dataset_id: base.datasetId,
        p_id: row.publication_id,
        p_lease_token: id,
        p_category: "invalid-events",
        p_terminal: true,
        p_retry_after_seconds: 0,
      })),
  );
});
it("reports quarantined and fenced invalid rows to the drain for exact claim accounting", async () => {
  const raw = { publication_id: id, lease_token: id, fact: {} };
  const rpc = jest
    .fn()
    .mockResolvedValueOnce({ data: { exhausted: 2, jobs: [raw, raw] }, error: null })
    .mockResolvedValueOnce({ data: true, error: null })
    .mockResolvedValueOnce({ data: false, error: null });
  const notify = jest.fn();
  const repo = createDeliveryRepository(
    { rpc } as unknown as AdminSupabaseClient,
    base.datasetId,
  );
  expect(await repo.claimPublications(50, 30, notify)).toEqual([]);
  expect(notify).toHaveBeenCalledWith({ failed: 3, deferred: 1 });
});
