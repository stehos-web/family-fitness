// Makes a one-time sign-in code for a family member, so nobody needs a sign-in email.
// Only the admin can ask, and only for an active member who has an email saved.
// The code is returned to the admin's screen once. It is never logged or stored by this function.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: { ...cors, "Cache-Control": "no-store" } });
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export async function handler(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply({ error: "Not allowed." }, 405);
  try {
    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
    const who = token ? await admin.auth.getUser(token) : null;
    if (!who?.data.user) return reply({ error: "Sign in again, then retry." }, 401);
    const me = await admin.from("members").select("is_admin, active").eq("user_id", who.data.user.id).maybeSingle();
    if (me.error) throw me.error;
    if (!me.data?.is_admin || !me.data.active) return reply({ error: "Only the admin can make sign-in codes." }, 403);

    const id = String((await req.json().catch(() => null))?.member_id ?? "");
    if (!UUID.test(id)) return reply({ error: "Pick a family member." }, 400);
    const m = await admin.from("members").select("name, email, active, user_id").eq("id", id).maybeSingle();
    if (m.error) throw m.error;
    if (!m.data) return reply({ error: "Pick a family member." }, 404);
    if (!m.data.active) return reply({ error: `Turn on Active for ${m.data.name} first.` }, 409);
    const email = (m.data.email ?? "").trim().toLowerCase();
    if (!email) return reply({ error: `Save an email for ${m.data.name} first.` }, 409);

    // Signed in before, and the email on the list was changed since: move their sign-in to the new email,
    // otherwise the code would open a second, empty account.
    if (m.data.user_id) {
      const u = await admin.auth.admin.getUserById(m.data.user_id);
      if (u.error) throw u.error;
      if (u.data.user.email?.toLowerCase() !== email) {
        const c = await admin.auth.admin.updateUserById(m.data.user_id, { email, email_confirm: true });
        if (c.error) throw c.error;
      }
    }

    // Creates their sign-in the first time. Sends no email. A new code replaces the last one.
    const link = await admin.auth.admin.generateLink({ type: "magiclink", email });
    if (link.error) throw link.error;
    return reply({ code: link.data.properties.email_otp, email });
  } catch (e) {
    const x = e as { code?: string; message?: string };
    console.error("sign-in-code:", x.code ?? "", x.message ?? "unknown error");
    return reply({ error: "Couldn't make a code. Try again." }, 500);
  }
}

if (import.meta.main) Deno.serve(handler);
