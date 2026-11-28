import { createClient } from "npm:@supabase/supabase-js@2";

export async function fulfillPaidOrder(_admin: ReturnType<typeof createClient>, _opts: Record<string, unknown>) {
  return { status: "paid", redirect: "/dashboard" };
}
