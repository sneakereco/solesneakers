import type { AdminShippingRepository } from "@/repositories/admin-shipping-repo";
export const listShippingCandidates = (
  input: { actorId: string; orderId: string; query: string; page: number },
  repo: Pick<AdminShippingRepository, "listCandidates">,
) => repo.listCandidates(input);
export const attachShippingCompanion = (
  input: {
    actorId: string;
    orderId: string;
    primaryOrderId: string;
    expectedRevision: number;
  },
  repo: Pick<AdminShippingRepository, "attachCompanion">,
) => repo.attachCompanion(input);
export const restoreShippingCompanion = (
  input: { actorId: string; orderId: string; expectedRevision: number },
  repo: Pick<AdminShippingRepository, "restoreCompanion">,
) => repo.restoreCompanion(input);
