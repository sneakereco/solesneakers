import { z } from "zod";
import { errorCodes, errorTypes } from "./error-diagnostics";

export const addressResults = ["valid", "invalid", "suggestion", "unavailable"] as const;
export const sdkStages = [
  "payment_request",
  "shipping_events",
  "initialize",
  "cleanup",
  "tokenize",
] as const;
export const addressActions = [
  "shown",
  "corrected",
  "accepted_suggestion",
  "kept_entered",
  "canceled",
] as const;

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
    outcome: z.enum([
      "observed",
      "delayed",
      "timed_out",
      "retired",
      "completed",
      "failed",
      "canceled",
      "review",
    ]),
    latencyMs: z.number().int().min(0).max(86_400_000),
    errorType: z.enum(errorTypes).optional(),
    errorCode: z.enum(errorCodes).optional(),
    sdkStage: z.enum(sdkStages).optional(),
    secureContext: z.boolean().optional(),
    applePaySessionAvailable: z.boolean().optional(),
    topLevel: z.boolean().optional(),
    userActivation: z.boolean().optional(),
    addressResult: z.enum(addressResults).optional(),
    addressAction: z.enum(addressActions).optional(),
  })
  .strict();
export type BrowserDiagnostic = z.infer<typeof browserDiagnosticSchema>;
