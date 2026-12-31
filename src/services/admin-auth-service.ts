// src/services/admin-auth-service.ts
import type { Factor } from "@supabase/supabase-js";

import type { TypedSupabaseClient } from "@/lib/supabase/server";
import { ProfileRepository } from "@/repositories/profile-repo";
import { isAdminRole, isProfileRole } from "@/config/constants/roles";
import { BRAND_NAME } from "@/config/constants/brand";
import { isDefinitiveAuthRejection } from "@/lib/auth/lookup-availability";

interface AuthError extends Error {
  code?: string;
}

export function adminAuthFailure(error: unknown): {
  status: number;
  responseError: string;
} {
  const code = error instanceof Error ? error.message : "";
  if (code === "UNAUTHORIZED")
    return {
      status: 401,
      responseError: "Your sign-in session expired. Sign in again to continue.",
    };
  if (code === "FORBIDDEN") return { status: 403, responseError: "Forbidden" };
  if (code === "AUTH_UNAVAILABLE")
    return {
      status: 503,
      responseError: "Authentication is temporarily unavailable. Please try again.",
    };
  return { status: 500, responseError: "Auth error" };
}

export class AdminAuthService {
  private profileRepo: ProfileRepository;

  constructor(private readonly supabase: TypedSupabaseClient) {
    this.profileRepo = new ProfileRepository(supabase);
  }

  async requireAdminUser(): Promise<{ userId: string }> {
    const {
      data: { user },
      error,
    } = await this.supabase.auth.getUser();

    if (error) {
      const code = isDefinitiveAuthRejection(error) ? "UNAUTHORIZED" : "AUTH_UNAVAILABLE";
      const err: AuthError = new Error(code);
      err.code = code;
      throw err;
    }

    if (!user) {
      const err: AuthError = new Error("UNAUTHORIZED");
      err.code = "UNAUTHORIZED";
      throw err;
    }

    const profile = await this.profileRepo.getByUserId(user.id);
    const role = isProfileRole(profile?.role) ? profile.role : "customer";
    if (!profile || !isAdminRole(role)) {
      const err: AuthError = new Error("FORBIDDEN");
      err.code = "FORBIDDEN";
      throw err;
    }

    return { userId: user.id };
  }

  async getMfaRequirements(): Promise<{
    requiresTwoFASetup: boolean;
    requiresTwoFAChallenge: boolean;
  }> {
    const { data: factorData, error: factorError } =
      await this.supabase.auth.mfa.listFactors();
    if (factorError) throw factorError;
    const totpFactors: Factor[] = factorData?.totp ?? [];

    if (totpFactors.length === 0) {
      return { requiresTwoFASetup: true, requiresTwoFAChallenge: false };
    }

    const { data: assurance, error: claimsError } = await this.supabase.auth.getClaims();
    if (claimsError) throw claimsError;

    return {
      requiresTwoFASetup: false,
      requiresTwoFAChallenge: assurance?.claims.aal !== "aal2",
    };
  }

  async listTotpFactors(): Promise<Factor[]> {
    const { data: factorsData, error } = await this.supabase.auth.mfa.listFactors();
    if (error) {
      throw error;
    }
    return factorsData?.totp ?? [];
  }

  async enrollTotp() {
    return this.supabase.auth.mfa.enroll({
      factorType: "totp",
      friendlyName: "Admin TOTP",
      issuer: BRAND_NAME,
    });
  }

  async startChallenge(factorId: string) {
    return this.supabase.auth.mfa.challenge({ factorId });
  }

  async verifyChallenge(factorId: string, challengeId: string, code: string) {
    return this.supabase.auth.mfa.verify({ factorId, challengeId, code });
  }
}
