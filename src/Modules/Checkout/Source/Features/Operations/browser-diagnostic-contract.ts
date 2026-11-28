import { z } from "zod";
import { errorCodes, errorTypes } from "./error-diagnostics";

export const browserDiagnosticSchema = z
  .object({
    interactionId: z.uuid().optional(),
    paymentMethod: z.enum(["card", "applePay", "cashAppPay", "afterpay"]),
    phase: z.enum([
      "load",
      "create",
      "attach",
      "identity",
      "review",
      "tokenize",
      "submission",
    ]),
    outcome: z.enum(["observed", "completed", "failed", "canceled", "review"]),
    latencyMs: z.number().int().min(0).max(86_400_000),
    errorType: z.enum(errorTypes).optional(),
    errorCode: z.enum(errorCodes).optional(),
  })
  .strict();
export type BrowserDiagnostic = z.infer<typeof browserDiagnosticSchema>;
