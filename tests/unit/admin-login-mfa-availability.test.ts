import { AuthApiError } from "@supabase/supabase-js";
import { AdminAuthService } from "@/services/admin-auth-service";

it.each(["factors", "claims"])(
  "does not choose an MFA destination when %s lookup fails",
  async (stage) => {
    const error = new AuthApiError("Provider unavailable", 503, "unexpected_failure");
    const client = {
      auth: {
        mfa: {
          listFactors: () =>
            Promise.resolve(
              stage === "factors"
                ? { data: null, error }
                : { data: { totp: [{ id: "existing-factor" }] }, error: null },
            ),
        },
        getClaims: () => Promise.resolve({ data: null, error }),
      },
    };
    await expect(new AdminAuthService(client as never).getMfaRequirements()).rejects.toBe(
      error,
    );
  },
);
