// src/lib/supabase/server.ts
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/types/db/database.types";
import { env } from "@/config/env";
import { createAuthFetch } from "./auth-fetch";

export type TypedSupabaseClient = SupabaseClient<Database>;

export async function createSupabaseServerClient(
  signal?: AbortSignal,
  requestId?: string,
): Promise<TypedSupabaseClient> {
  const cookieStore = await cookies();

  return createServerClient<Database>(
    env.NEXT_PUBLIC_SUPABASE_URL!,
    env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    {
      global: { fetch: createAuthFetch(env.NEXT_PUBLIC_SUPABASE_URL, requestId) },
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          if (signal?.aborted) return;
          try {
            cookiesToSet.forEach(({ name, value, options }) => {
              cookieStore.set(name, value, {
                ...options,
                httpOnly: true,
                secure: env.NODE_ENV === "production",
                sameSite: "lax",
                path: "/",
              });
            });
          } catch {
            // Server Component case
          }
        },
      },
    },
  );
}
