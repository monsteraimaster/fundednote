/** Affiliate apply — become-affiliate.html */
(function () {
  const AFF_URL = FN.SUPABASE_URL + "/functions/v1";
  let affSession = null;
  let affTiers = [];
  let affSelTier = null;
  let affPendingUpi = null;
  let affPollTimer = null;
  let affPollStartedAt = 0;

  function $(id) { return document.getElementById(id); }

  function showOnly(which) {
    const gate = $("affGate");
    const form = $("affForm");
    const upi = $("affUpi");
    const done = $("affDone");
    if (gate) {
      gate.hidden = which !== "gate";
      gate.style.display = which === "gate" ? "" : "none";
    }
    if (form) {
      form.hidden = which !== "form";
      form.style.display = which === "form" ? "block" : "none";
    }
    if (upi) {
      upi.hidden = which !== "upi";
      upi.style.display = which === "upi" ? "block" : "none";
    }
    if (done) {
      done.hidden = which !== "done";
      done.style.display = which === "done" ? "block" : "none";
    }
  }

  function stopAffPoll() {
    if (affPollTimer) { clearInterval(affPollTimer); affPollTimer = null; }
  }

  function applyAffAuth(session) {
    affSession = session || null;
    if (affPendingUpi) return; // stay on UPI / done screen
    if (session?.user) {
      showOnly("form");
      const em = $("affEmail");
      if (em) { em.value = session.user.email || ""; em.readOnly = true; }
      const nm = $("affName");
      if (nm && !nm.value) {
        nm.value = String(session.user.user_metadata?.full_name || session.user.user_metadata?.name || "").trim();
      }
    } else {
      showOnly("gate");
    }
  }

  async function loadAffTiers() {
    try {
      const db = FN.client();
      const { data } = await db.from("affiliate_tiers").select("*").eq("is_active", true).order("sort_order");
      affTiers = data || [];
    } catch (_) {
      affTiers = [
        { id: 1, label: "Starter Partner · 10%", commission_pct: 10, signup_fee: 999 },
        { id: 2, label: "Growth Partner · 15%", commission_pct: 15, signup_fee: 1549 },
        { id: 3, label: "Pro Partner · 20%", commission_pct: 20, signup_fee: 2099 },
      ];
    }
    renderAffTiers();
  }

  function renderAffTiers() {
    const grid = $("affTierGrid");
    if (!grid) return;
    if (!affTiers.length) {
      grid.innerHTML = '<p class="hint">Affiliate tiers loading…</p>';
      return;
    }
    grid.innerHTML = affTiers.map((t) => {
      const hot = Number(t.commission_pct) === 15;
      const fee = Number(t.signup_fee).toLocaleString("en-IN");
      return `<button type="button" class="tier-btn${hot ? " hot" : ""}" data-tier="${t.id}">
        ${hot ? '<span class="tier-tag">POPULAR</span>' : ""}
        <span class="tier-radio" aria-hidden="true"></span>
        <span class="tier-body">
          <b>${t.commission_pct}% commission</b>
          <span>On every referred challenge fee · paid to your UPI</span>
        </span>
        <span class="tier-price">₹${fee}<small>one-time fee</small></span>
      </button>`;
    }).join("");

    grid.querySelectorAll("[data-tier]").forEach((btn) => {
      btn.onclick = () => {
        affSelTier = affTiers.find((x) => String(x.id) === btn.dataset.tier);
        grid.querySelectorAll(".tier-btn").forEach((b) => b.classList.remove("on"));
        btn.classList.add("on");
        const sub = $("affTierHint");
        if (sub && affSelTier) {
          sub.textContent = `Selected · ${affSelTier.commission_pct}% partner · ₹${Number(affSelTier.signup_fee).toLocaleString("en-IN")} one-time fee`;
        }
      };
    });
    const mid = affTiers.find((t) => Number(t.commission_pct) === 15) || affTiers[1] || affTiers[0];
    if (mid) grid.querySelector(`[data-tier="${mid.id}"]`)?.click();
  }

  function showAffUpi(data) {
    affPendingUpi = data;
    try { sessionStorage.setItem("fn_aff_pending_upi", JSON.stringify(data)); } catch (_) {}
    showOnly("upi");
    $("affUpiAmt").textContent = "₹" + Number(data.amount).toLocaleString("en-IN");
    $("affUpiQr").src = data.qr_url;
    $("affUpiReceipt").textContent = data.receipt;
  }

  function showAffDone(msg) {
    stopAffPoll();
    affPendingUpi = null;
    try { sessionStorage.removeItem("fn_aff_pending_upi"); } catch (_) {}
    showOnly("done");
    $("affDoneMsg").textContent = msg;
  }

  async function pollAffPaymentOnce() {
    if (!affPendingUpi?.payment_id) return;
    const email = (affPendingUpi.prefill?.email || $("affEmail")?.value?.trim() || "").toLowerCase();
    const hint = $("affUtrHint");
    const elapsed = Math.floor((Date.now() - affPollStartedAt) / 1000);
    if (hint && elapsed > 0) {
      hint.textContent = elapsed < 60
        ? `Checking approval… ${elapsed}s (usually 10s–1 min after UTR)`
        : "Still waiting — admin may take a few minutes. You can leave and check Affiliate panel later.";
    }
    try {
      const res = await fetch(AFF_URL + "/check-payment-status", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ payment_id: affPendingUpi.payment_id, email }),
      });
      const data = await res.json();
      if (!res.ok) return;
      if (data.status === "paid") {
        showAffDone(data.message || "Payment confirmed! Admin will review your application within 24h.");
        return;
      }
      if (data.status === "rejected") {
        stopAffPoll();
        const utrErr = $("affUtrErr");
        if (utrErr) {
          utrErr.textContent = data.message || "Payment could not be verified.";
          utrErr.style.display = "block";
        }
        return;
      }
      if (elapsed >= 120) stopAffPoll();
    } catch (_) {}
  }

  function startAffPoll() {
    stopAffPoll();
    affPollStartedAt = Date.now();
    pollAffPaymentOnce();
    affPollTimer = setInterval(pollAffPaymentOnce, 3000);
  }

  $("affGoogle")?.addEventListener("click", async () => {
    try {
      sessionStorage.setItem("fn_pending_affiliate", "1");
      await FN.signInWithGoogle(window.location.origin + "/become-affiliate");
    } catch (e) {
      alert(e.message || "Google login failed");
    }
  });

  $("affPayBtn")?.addEventListener("click", async () => {
    const err = $("affErr");
    if (err) err.style.display = "none";
    if (!affSession?.user) { alert("Login with Google first"); return; }
    if (!affSelTier) {
      if (err) { err.textContent = "Pick a commission tier"; err.style.display = "block"; }
      return;
    }

    const name = $("affName")?.value?.trim();
    const email = ($("affEmail")?.value?.trim() || affSession.user.email || "").toLowerCase();
    const phone = $("affPhone")?.value?.trim();
    const payout_upi = $("affUpiId")?.value?.trim();
    const social_handle = $("affSocial")?.value?.trim();
    const application_note = $("affNote")?.value?.trim();

    if (!name || !email || !phone || !payout_upi) {
      if (err) { err.textContent = "Name, phone and payout UPI are required"; err.style.display = "block"; }
      return;
    }
    if (!/^[6-9]\d{9}$/.test(phone)) {
      if (err) { err.textContent = "Enter valid 10-digit mobile"; err.style.display = "block"; }
      return;
    }

    const btn = $("affPayBtn");
    btn.disabled = true;
    btn.textContent = "Creating order…";
    try {
      const res = await fetch(AFF_URL + "/create-affiliate-order", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name, email, phone, tier_id: affSelTier.id,
          payout_upi, social_handle, application_note,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Order failed");
      showAffUpi(data);
    } catch (ex) {
      if (err) { err.textContent = ex.message; err.style.display = "block"; }
      btn.disabled = false;
      btn.textContent = "Pay & apply →";
    }
  });

  $("affUtrBtn")?.addEventListener("click", async () => {
    const utrErr = $("affUtrErr");
    if (utrErr) utrErr.style.display = "none";
    const utr = $("affUtr")?.value?.trim().toUpperCase();
    if (!/^[A-Z0-9]{8,30}$/.test(utr)) {
      if (utrErr) { utrErr.textContent = "Valid UTR required"; utrErr.style.display = "block"; }
      return;
    }
    if (!affPendingUpi?.payment_id) {
      if (utrErr) { utrErr.textContent = "Payment session expired — create order again"; utrErr.style.display = "block"; }
      return;
    }
    const btn = $("affUtrBtn");
    btn.disabled = true;
    btn.textContent = "Submitting…";
    try {
      const res = await fetch(AFF_URL + "/submit-utr", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          payment_id: affPendingUpi.payment_id,
          receipt: affPendingUpi.receipt,
          utr,
          email: affPendingUpi.prefill?.email || $("affEmail")?.value?.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Submit failed");
      $("affUtrHint").textContent = "UTR submitted — waiting for admin confirmation.";
      startAffPoll();
    } catch (ex) {
      if (utrErr) { utrErr.textContent = ex.message; utrErr.style.display = "block"; }
    } finally {
      btn.disabled = false;
      btn.textContent = "Submit UTR →";
    }
  });

  (async () => {
    showOnly("gate"); // safe default until auth resolves
    await loadAffTiers();
    try {
      const raw = sessionStorage.getItem("fn_aff_pending_upi");
      if (raw) {
        const saved = JSON.parse(raw);
        if (saved?.payment_id && saved?.qr_url) showAffUpi(saved);
      }
    } catch (_) {}

    try {
      const db = FN.client();
      const { data: { session } } = await db.auth.getSession();
      applyAffAuth(session);
      db.auth.onAuthStateChange((event, s) => {
        if (event === "SIGNED_OUT") applyAffAuth(null);
        else if (s?.user) applyAffAuth(s);
      });
      sessionStorage.removeItem("fn_pending_affiliate");
    } catch (e) {
      console.error("affiliate auth", e);
      showOnly("gate");
    }
  })();
})();
