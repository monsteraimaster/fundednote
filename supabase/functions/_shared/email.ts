/** Funded Note — Resend transactional email helper */

export type SendEmailInput = {
  to: string;
  subject: string;
  html: string;
};

const DEFAULT_FROM = "Funded Note <noreply@fundednote.in>";

export async function sendEmail(input: SendEmailInput): Promise<{ ok: boolean; id?: string; error?: string }> {
  const key = Deno.env.get("RESEND_API_KEY");
  if (!key) {
    console.error("RESEND_API_KEY missing");
    return { ok: false, error: "email not configured" };
  }

  const to = String(input.to || "").trim().toLowerCase();
  if (!to || !to.includes("@")) {
    return { ok: false, error: "invalid to" };
  }

  const from = Deno.env.get("EMAIL_FROM") || DEFAULT_FROM;

  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: [to],
        subject: input.subject,
        html: input.html,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      console.error("Resend error", res.status, data);
      return { ok: false, error: String(data?.message || res.status) };
    }
    return { ok: true, id: data?.id };
  } catch (e) {
    console.error("Resend fetch failed", e);
    return { ok: false, error: (e as Error).message };
  }
}

function shell(title: string, bodyHtml: string): string {
  return `<div style="font-family:Arial,sans-serif;max-width:520px;margin:0 auto;padding:24px;color:#1A3A6B;background:#F8F2E8;">
  <h2 style="margin:0 0 8px;font-size:22px;">Funded Note</h2>
  <p style="margin:0 0 16px;color:#5C6578;font-size:14px;">Nifty prop evaluation · India</p>
  ${bodyHtml}
  <p style="margin:24px 0 0;font-size:12px;color:#8B93A7;">Need help? support@fundednote.in<br>fundednote.in</p>
</div>`;
}

export function orderCreatedEmail(opts: {
  name?: string;
  amount: number | string;
  level: number | string;
}): { subject: string; html: string } {
  const name = opts.name || "Trader";
  const amt = Number(opts.amount);
  const amtStr = Number.isFinite(amt)
    ? "₹" + amt.toLocaleString("en-IN", { maximumFractionDigits: 0 })
    : String(opts.amount);
  return {
    subject: "Complete your Funded Note payment",
    html: shell(
      "Order created",
      `<p style="margin:0 0 12px;font-size:15px;line-height:1.5;">Hi ${escapeHtml(name)},</p>
      <p style="margin:0 0 12px;font-size:15px;line-height:1.5;">Your <b>Level ${escapeHtml(String(opts.level))}</b> challenge order (${escapeHtml(amtStr)}) is ready.</p>
      <p style="margin:0 0 12px;font-size:15px;line-height:1.5;">Pay via the UPI QR on the checkout page, then submit your UTR.</p>
      <p style="margin:0 0 20px;font-size:15px;line-height:1.5;">After admin approval you'll get another email to open Dashboard with Google.</p>
      <p style="margin:0 0 24px;">
        <a href="https://fundednote.in/#levels" style="display:inline-block;background:#E8892E;color:#fff;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:700;">Back to Funded Note</a>
      </p>`,
    ),
  };
}

export function paymentReceivedEmail(opts: {
  name?: string;
  amount: number | string;
  level: number | string;
  utr?: string;
}): { subject: string; html: string } {
  const name = opts.name || "Trader";
  const amt = Number(opts.amount);
  const amtStr = Number.isFinite(amt)
    ? "₹" + amt.toLocaleString("en-IN", { maximumFractionDigits: 0 })
    : String(opts.amount);
  return {
    subject: "Payment received — under review · Funded Note",
    html: shell(
      "Payment received",
      `<p style="margin:0 0 12px;font-size:15px;line-height:1.5;">Hi ${escapeHtml(name)},</p>
      <p style="margin:0 0 12px;font-size:15px;line-height:1.5;">We received your UPI payment for <b>Level ${escapeHtml(String(opts.level))}</b> (${escapeHtml(amtStr)}).</p>
      <p style="margin:0 0 12px;font-size:15px;line-height:1.5;">Status: <b>Under review</b>${opts.utr ? ` · UTR <code>${escapeHtml(opts.utr)}</code>` : ""}.</p>
      <p style="margin:0;font-size:15px;line-height:1.5;">You'll get another email when your challenge account is approved.</p>`,
    ),
  };
}

export function challengeApprovedEmail(opts: {
  name?: string;
  level: number | string;
  amount?: number | string;
}): { subject: string; html: string } {
  const name = opts.name || "Trader";
  return {
    subject: "Challenge approved — start trading · Funded Note",
    html: shell(
      "Challenge approved",
      `<p style="margin:0 0 12px;font-size:15px;line-height:1.5;">Hi ${escapeHtml(name)},</p>
      <p style="margin:0 0 12px;font-size:15px;line-height:1.5;">Your <b>Level ${escapeHtml(String(opts.level))}</b> challenge is ready.</p>
      <p style="margin:0 0 20px;font-size:15px;line-height:1.5;">Open Dashboard with the <b>same Google email</b> you used at checkout.</p>
      <p style="margin:0 0 24px;">
        <a href="https://fundednote.in/dashboard" style="display:inline-block;background:#0C8F4A;color:#fff;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:700;">Open Dashboard</a>
      </p>
      <p style="margin:0;font-size:14px;color:#5C6578;">New traders: first Google login creates your account. Returning traders: the new challenge appears on Home.</p>`,
    ),
  };
}

function escapeHtml(s: string): string {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
