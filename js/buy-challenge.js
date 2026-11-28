
const FUNCTIONS_URL = FN.SUPABASE_URL + "/functions/v1";
const PENDING_BUY_KEY = "fn_pending_buy_level";
let landingSession = null;

function applyLandingAuth(session){
  landingSession = session || null;
  const login = document.getElementById('navLogin');
  const primary = document.getElementById('navPrimary');
  const mobDash = document.getElementById('mobDash');
  const footLogin = document.getElementById('footLogin');
  const heroCta = document.getElementById('heroCta');
  const authBox = document.getElementById('navAuth');
  if (!login || !primary) return;

  let emailEl = document.getElementById('navEmail');
  if (session?.user) {
    const email = session.user.email || '';
    login.style.display = 'none';
    primary.textContent = 'Dashboard';
    primary.href = '/dashboard';
    primary.className = 'btn btn-dark';
    primary.style.display = '';
    if (mobDash) mobDash.style.display = '';
    if (footLogin) footLogin.textContent = 'Dashboard';
    if (heroCta) { heroCta.textContent = 'New Challenge →'; heroCta.href = '#levels'; }
    if (!emailEl && authBox) {
      emailEl = document.createElement('span');
      emailEl.id = 'navEmail';
      emailEl.className = 'nav-email';
      authBox.insertBefore(emailEl, login);
    }
    if (emailEl) emailEl.textContent = email;
  } else {
    login.style.display = '';
    login.textContent = 'Login';
    login.href = '/dashboard';
    login.className = 'btn btn-outline';
    login.style.padding = '11px 20px';
    primary.textContent = 'Get Funded';
    primary.href = '#levels';
    primary.className = 'btn btn-dark';
    primary.style.display = '';
    if (mobDash) mobDash.style.display = 'none';
    if (footLogin) footLogin.textContent = 'Trader Login';
    if (heroCta) { heroCta.textContent = 'Start Challenge →'; heroCta.href = '#levels'; }
    if (emailEl) emailEl.remove();
  }
}

function userDisplayName(user){
  const m = user?.user_metadata || {};
  return String(m.full_name || m.name || '').trim();
}

function prefillCheckoutFromSession(session){
  const user = session?.user;
  if (!user) return;
  const nameEl = document.getElementById('fName');
  const emailEl = document.getElementById('fEmail');
  if (emailEl) {
    emailEl.value = user.email || '';
    emailEl.readOnly = true;
  }
  if (nameEl && !nameEl.value) nameEl.value = userDisplayName(user);
}

function showLoginGateStep(){
  const loginStep = document.getElementById('mLoginStep');
  formStep.style.display = 'none';
  upiStep.classList.remove('on');
  doneStep.classList.remove('on');
  if (loginStep) loginStep.classList.add('on');
  const loginErr = document.getElementById('mLoginErr');
  if (loginErr) loginErr.style.display = 'none';
}

function showCheckoutFormStep(){
  const loginStep = document.getElementById('mLoginStep');
  if (loginStep) loginStep.classList.remove('on');
  formStep.style.display = '';
  upiStep.classList.remove('on');
  doneStep.classList.remove('on');
  prefillCheckoutFromSession(landingSession);
}

function openBuyForLevel(level){
  if (!FN.flag('landing_buy_enabled', true) || !FN.flag('new_signups_enabled', true)) {
    err.textContent = 'Checkout temporarily disabled by admin.';
    err.style.display = 'block';
    showCheckoutFormStep();
    bg.classList.add('open');
    return;
  }
  selLevel = Number(level);
  const L = LEVELS[selLevel] || FN.LEVELS[selLevel];
  const isPro = Number(L?.account_size || 0) >= 100000;
  document.getElementById('mLevel').textContent = L ? levelDisplayTitle(L, isPro) : selLevel;
  document.getElementById('mSize').textContent = L?.size || '—';
  document.getElementById('mFee').textContent = L?.fee || '—';
  err.style.display = 'none';
  resetCheckoutModal(false);

  if (!landingSession?.user) {
    const loginMsg = document.getElementById('mLoginMsg');
    if (loginMsg) {
      loginMsg.textContent = 'Continue with Google to create your trader account, then buy Level ' +
        (L ? levelDisplayTitle(L, isPro) : selLevel) + '.';
    }
    showLoginGateStep();
  } else {
    showCheckoutFormStep();
  }
  bg.classList.add('open');
}

(async () => {
  try {
    const db = FN.client();
    const { data: { session } } = await db.auth.getSession();
    applyLandingAuth(session);
    db.auth.onAuthStateChange((_event, next) => applyLandingAuth(next));

    const pending = Number(sessionStorage.getItem(PENDING_BUY_KEY) || 0);
    if (session?.user && pending > 0) {
      sessionStorage.removeItem(PENDING_BUY_KEY);
      await FN.loadSiteConfig();
      renderLevelsFromCMS();
      openBuyForLevel(pending);
      try { location.hash = 'levels'; } catch (_) {}
    }
  } catch (e) {
    console.warn('Landing auth check skipped:', e);
  }
})();

let LEVELS = {1:{size:"₹20,000",fee:"₹200"},2:{size:"₹35,000",fee:"₹350"},3:{size:"₹50,000",fee:"₹500"}};
let selLevel = 1;
let pendingUpi = null;
const bg=document.getElementById('modalBg'), err=document.getElementById('mErr'), payBtn=document.getElementById('mPay');
const formStep=document.getElementById('mFormStep'), upiStep=document.getElementById('mUpiStep');
const doneStep=document.getElementById('mDoneStep');
const utrErr=document.getElementById('mUtrErr'), utrOk=document.getElementById('mUtrOk'), utrBtn=document.getElementById('mUtrSubmit');
const payToast=document.getElementById('payToast');
const doneIco=document.getElementById('mDoneIco');
const doneTitle=document.getElementById('mDoneTitle');
const doneTimer=document.getElementById('mDoneTimer');
const doneDash=document.getElementById('mDoneDash');
const doneClose=document.getElementById('mDoneClose');
let toastTimer = null;
let pollTimer = null;
let pollStartedAt = 0;

function showPayToast(html){
  if (!payToast) return;
  payToast.innerHTML = html;
  payToast.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => payToast.classList.remove('on'), 14000);
}

function stopPaymentPoll(){
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
}

function resetCheckoutModal(keepOpen){
  stopPaymentPoll();
  pendingUpi = null;
  const loginStep = document.getElementById('mLoginStep');
  if (loginStep) loginStep.classList.remove('on');
  formStep.style.display = 'none';
  upiStep.classList.remove('on');
  doneStep.classList.remove('on');
  err.style.display = 'none';
  utrErr.style.display = 'none';
  utrOk.style.display = 'none';
  const loginErr = document.getElementById('mLoginErr');
  if (loginErr) loginErr.style.display = 'none';
  document.getElementById('fUtr').value = '';
  if (!landingSession?.user) {
    document.getElementById('fName').value = '';
    document.getElementById('fEmail').value = '';
  }
  document.getElementById('fPhone').value = '';
  payBtn.disabled = false;
  payBtn.textContent = 'Pay with UPI →';
  utrBtn.disabled = false;
  utrBtn.textContent = 'I paid — submit UTR →';
  const gBtn = document.getElementById('mGoogleLogin');
  if (gBtn) { gBtn.disabled = false; gBtn.textContent = 'Continue with Google'; }
  if (doneIco) {
    doneIco.className = 'done-ico wait';
    doneIco.textContent = '';
    doneIco.style.background = '';
    doneIco.style.color = '';
  }
  if (doneTitle) doneTitle.textContent = 'Confirming payment…';
  if (doneTimer) doneTimer.textContent = 'Checking status…';
  if (doneDash) { doneDash.style.display = 'none'; doneDash.href = '/dashboard'; }
  if (doneClose) doneClose.style.display = 'none';
  if (keepOpen === false) { /* caller will choose step */ }
}

function showUpiStep(data){
  stopPaymentPoll();
  pendingUpi = data;
  const loginStep = document.getElementById('mLoginStep');
  if (loginStep) loginStep.classList.remove('on');
  formStep.style.display = 'none';
  doneStep.classList.remove('on');
  upiStep.classList.add('on');
  document.getElementById('mUpiAmt').textContent = '₹' + Number(data.amount).toLocaleString('en-IN');
  document.getElementById('mUpiQr').src = data.qr_url;
  document.getElementById('mUpiReceipt').textContent = data.receipt;
}

function showWaitingStep(message){
  const loginStep = document.getElementById('mLoginStep');
  if (loginStep) loginStep.classList.remove('on');
  formStep.style.display = 'none';
  upiStep.classList.remove('on');
  doneStep.classList.add('on');
  if (doneIco) { doneIco.className = 'done-ico wait'; doneIco.textContent = ''; }
  if (doneTitle) doneTitle.textContent = 'Confirming payment…';
  document.getElementById('mDoneMsg').innerHTML = message ||
    'Please wait for confirmation — usually <b>10 seconds to 1 minute</b>. Keep this window open.';
  if (doneDash) doneDash.style.display = 'none';
  if (doneClose) doneClose.style.display = 'none';
  if (doneTimer) doneTimer.textContent = 'Waiting for admin confirmation…';
}

function showFinalStep({ ok, title, message, redirect }){
  stopPaymentPoll();
  if (doneIco) {
    doneIco.className = ok ? 'done-ico' : 'done-ico';
    doneIco.style.background = ok ? 'rgba(12,143,74,.12)' : 'rgba(214,69,69,.12)';
    doneIco.style.color = ok ? '#0C8F4A' : '#D64545';
    doneIco.textContent = ok ? '✓' : '!';
  }
  if (doneTitle) doneTitle.textContent = title;
  document.getElementById('mDoneMsg').textContent = message;
  if (doneTimer) doneTimer.textContent = '';
  if (doneDash) {
    doneDash.style.display = 'inline-flex';
    if (redirect) doneDash.href = redirect;
  }
  if (doneClose) doneClose.style.display = 'block';
}

function showLineBusyPopup(){
  stopPaymentPoll();
  bg.classList.remove('open');
  resetCheckoutModal();
  const busy = document.getElementById('busyBg');
  if (busy) busy.classList.add('open');
  showPayToast('Line busy — account appears on Dashboard after approval');
}

async function pollPaymentOnce(){
  if (!pendingUpi?.payment_id) return;
  const email = pendingUpi.prefill?.email || document.getElementById('fEmail').value.trim();
  const elapsed = Math.floor((Date.now() - pollStartedAt) / 1000);
  const left = Math.max(0, 60 - elapsed);
  if (doneTimer) {
    doneTimer.textContent = left > 0
      ? `Checking… ${elapsed}s · ~${left}s left`
      : 'Wrapping up…';
  }
  try {
    const res = await fetch(FUNCTIONS_URL + '/check-payment-status', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ payment_id: pendingUpi.payment_id, email }),
    });
    const data = await res.json();
    if (!res.ok) return;

    if (data.status === 'paid' || data.status === 'limit') {
      showFinalStep({
        ok: true,
        title: data.status === 'limit' ? 'Payment received' : 'Payment confirmed!',
        message: data.message || 'Your challenge is ready. Open Dashboard to continue.',
        redirect: data.redirect || '/dashboard?paid=1',
      });
      showPayToast('Payment confirmed ✓ — <a href="' + (data.redirect || '/dashboard?paid=1') + '">Open Dashboard</a>');
      setTimeout(() => { location.href = data.redirect || '/dashboard?paid=1'; }, 1200);
      return;
    }
    if (data.status === 'rejected') {
      showFinalStep({
        ok: false,
        title: 'Payment not verified',
        message: data.message || 'UTR could not be confirmed. Contact support if money was deducted.',
        redirect: '/dashboard',
      });
      return;
    }
    // 1 minute wait over → close confirm window, show line-busy popup
    if (elapsed >= 60) {
      showLineBusyPopup();
    }
  } catch (_) { /* keep polling */ }
}

function startPaymentPoll(){
  stopPaymentPoll();
  pollStartedAt = Date.now();
  pollPaymentOnce();
  pollTimer = setInterval(pollPaymentOnce, 3000);
}

function bindBuyButtons(){
  document.querySelectorAll('[data-buy]').forEach(b=>{
    b.onclick = (e)=>{
      e.preventDefault();
      openBuyForLevel(b.dataset.buy);
    };
  });
}

function levelDisplayTitle(L, isPro){
  const t = String(L.title || '').trim();
  if (/^level\s*\d+/i.test(t)) return t;
  if (t && !/fee|one-?time|₹|rs\.?/i.test(t)) return t;
  return isPro ? (`Pro · ${L.size}`) : (`Level ${L.level}`);
}

function pickMostPopular(list, preferredSize){
  if (!list.length) return null;
  if (preferredSize != null) {
    const hit = list.find(L => Number(L.account_size) === preferredSize);
    if (hit) return hit.level;
  }
  if (list.length === 1) return list[0].level;
  return list[Math.floor((list.length - 1) / 2)].level;
}

function renderLevelCard(L, { hot, isPro, buyOk }){
  const targetAmt = Math.round(L.account_size * (L.profit_target_pct/100));
  const title = levelDisplayTitle(L, isPro);
  const btnClass = hot ? 'btn btn-primary' : 'btn btn-outline';
  const label = hot ? `Start ${title}` : `Start Challenge`;
  const feeNum = Number(L.fee_num);
  const resetNum = Number(L.reset_fee_num);
  const resetLabel = Number.isFinite(resetNum)
    ? (L.reset_fee || FN.inr(resetNum))
    : (L.fee || '—');
  const sameAsFee = Number.isFinite(feeNum) && Number.isFinite(resetNum) && feeNum === resetNum;
  const retryText = sameAsFee ? `${resetLabel} — same` : resetLabel;
  return `<div class="lvl ${hot?'hot':''}">
    ${hot ? '<span class="tag">MOST POPULAR</span>' : ''}
    <h3>${title}</h3>
    <div class="size">${L.size}</div>
    <p class="fee">One-time fee <b>${L.fee}</b>${L.blurb ? ' · ' + L.blurb : ''}</p>
    <ul>
      <li>Profit Target <b>${FN.inr(targetAmt)} · ${L.profit_target_pct}%</b></li>
      <li>Max Lots / Trade <b>${L.max_lots} · free size</b></li>
      <li>Daily Loss / DD <b>${L.daily_loss_pct}% / ${L.max_drawdown_pct}% FAIL</b></li>
      <li>Profit Split <b>${L.profit_split_pct}%</b></li>
      <li>Retry Fee <b>${retryText}</b></li>
    </ul>
    ${buyOk
      ? `<a class="${btnClass}" href="#" data-buy="${L.level}">${label}</a>`
      : `<span class="btn btn-outline" style="opacity:.5;pointer-events:none">Checkout paused</span>`}
  </div>`;
}

function renderLevelsFromCMS(){
  const basicGrid = document.getElementById('basicLevels');
  const proGrid = document.getElementById('proLevels');
  const proTier = document.getElementById('proTier');
  if (!basicGrid) return;

  const entries = Object.values(FN.LEVELS || {}).sort((a,b)=> (a.sort_order||a.level)-(b.sort_order||b.level));
  if (!entries.length) {
    basicGrid.innerHTML = '<div class="lvl"><h3>No active challenges</h3><p class="fee">No levels are live yet</p></div>';
    if (proTier) proTier.hidden = true;
    return;
  }

  LEVELS = {};
  entries.forEach(L => { LEVELS[L.level] = L; });

  const PRO_MIN = 100000;
  const basic = entries.filter(L => Number(L.account_size) < PRO_MIN);
  const pro = entries.filter(L => Number(L.account_size) >= PRO_MIN);
  const buyOk = FN.flag('landing_buy_enabled', true) && FN.flag('new_signups_enabled', true);

  const basicHot = pickMostPopular(basic, 50000);
  const proHot = pickMostPopular(pro, 500000);

  basicGrid.innerHTML = basic.length
    ? basic.map(L => renderLevelCard(L, { hot: L.level === basicHot && basic.length > 1, isPro: false, buyOk })).join('')
    : '<div class="lvl"><h3>No basic challenges</h3><p class="fee">No Basic levels are live right now</p></div>';

  if (proGrid && proTier) {
    if (pro.length) {
      proTier.hidden = false;
      proGrid.innerHTML = pro.map(L => renderLevelCard(L, { hot: L.level === proHot && pro.length > 1, isPro: true, buyOk })).join('');
    } else {
      proTier.hidden = true;
      proGrid.innerHTML = '';
    }
  }

  bindBuyButtons();
  document.querySelectorAll('#levels .lvl').forEach(el => {
    el.classList.add('reveal','in');
  });
}

document.getElementById('mClose').addEventListener('click',()=>{ bg.classList.remove('open'); resetCheckoutModal(); });
bg.addEventListener('click',e=>{ if(e.target===bg){ bg.classList.remove('open'); resetCheckoutModal(); }});
document.getElementById('mDoneClose').addEventListener('click',()=>{ bg.classList.remove('open'); resetCheckoutModal(); });

const busyBg = document.getElementById('busyBg');
document.getElementById('busyClose')?.addEventListener('click', () => busyBg?.classList.remove('open'));
busyBg?.addEventListener('click', (e) => { if (e.target === busyBg) busyBg.classList.remove('open'); });

document.getElementById('mGoogleLogin').addEventListener('click', async ()=>{
  const loginErr = document.getElementById('mLoginErr');
  const gBtn = document.getElementById('mGoogleLogin');
  if (loginErr) loginErr.style.display = 'none';
  if (!Number.isFinite(selLevel) || selLevel < 1) {
    if (loginErr) { loginErr.textContent = 'Pick a challenge first.'; loginErr.style.display = 'block'; }
    return;
  }
  try {
    sessionStorage.setItem(PENDING_BUY_KEY, String(selLevel));
    gBtn.disabled = true;
    gBtn.textContent = 'Opening Google…';
    // Return to landing so we can open checkout for the selected level
    await FN.signInWithGoogle(window.location.origin + '/');
  } catch (e) {
    sessionStorage.removeItem(PENDING_BUY_KEY);
    gBtn.disabled = false;
    gBtn.textContent = 'Continue with Google';
    if (loginErr) {
      loginErr.textContent = e.message || 'Google login failed';
      loginErr.style.display = 'block';
    }
  }
});

function openRazorpayCheckout(data, { name, email, phone, level }){
  if (typeof Razorpay === 'undefined') {
    throw new Error('Razorpay checkout failed to load. Refresh and try again.');
  }
  return new Promise((resolve, reject) => {
    const rzp = new Razorpay({
      key: data.key_id,
      amount: data.amount,
      currency: data.currency || 'INR',
      name: data.name || 'Funded Note',
      description: data.description || 'Challenge fee',
      order_id: data.order_id,
      prefill: data.prefill || { name, email, contact: phone },
      notes: data.notes || { level: String(level) },
      method: data.method || { card: true, netbanking: false, upi: false, wallet: false, emi: false },
      theme: data.theme || { color: '#E8892E' },
      handler: async function (response) {
        try {
          const verifyRes = await fetch(FUNCTIONS_URL + '/verify-payment', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              ...response,
              name,
              email,
              phone,
              level,
            }),
          });
          const verify = await verifyRes.json();
          if (!verifyRes.ok) throw new Error(verify.error || 'Payment verification failed');
          location.href = verify.redirect || '/dashboard?paid=1';
          resolve(verify);
        } catch (e) {
          reject(e);
        }
      },
      modal: {
        ondismiss: function () {
          reject(new Error('Payment cancelled'));
        },
      },
    });
    rzp.on('payment.failed', function (resp) {
      reject(new Error(resp?.error?.description || 'Card payment failed'));
    });
    rzp.open();
  });
}

payBtn.addEventListener('click', async ()=>{
  if (!landingSession?.user) {
    showLoginGateStep();
    return;
  }
  const name=document.getElementById('fName').value.trim();
  const email=(document.getElementById('fEmail').value.trim() || landingSession.user.email || '').toLowerCase();
  const phone=document.getElementById('fPhone').value.trim();
  err.style.display='none';
  if(!name||!email||!phone){err.textContent='All fields are required.';err.style.display='block';return}
  if(email !== String(landingSession.user.email || '').toLowerCase()){
    err.textContent='Use the same Google email you signed in with.';
    err.style.display='block';
    return;
  }
  if(!/^[6-9]\d{9}$/.test(phone)){err.textContent='Enter a valid 10-digit mobile number.';err.style.display='block';return}

  payBtn.disabled=true; payBtn.textContent='Creating order…';
  try{
    const res=await fetch(FUNCTIONS_URL+'/create-order',{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({name,email,phone,level:selLevel,referral_code:(window.FN_REF&&FN_REF.get())||null})
    });
    const data=await res.json();
    if(!res.ok) throw new Error(data.error||'Order failed');

    if (data.provider === 'manual_upi') {
      if (!data.qr_url || !data.payment_id) {
        throw new Error(data.error || 'UPI checkout incomplete — set MANUAL_UPI_VPA');
      }
      showUpiStep(data);
      return;
    }

    if(data.provider !== 'razorpay' || !data.order_id || !data.key_id){
      throw new Error(data.error||'Payment setup incomplete');
    }
    await openRazorpayCheckout(data, { name, email, phone, level: selLevel });
  }catch(ex){
    const msg = ex.message || 'Something went wrong. Please try again.';
    if (msg !== 'Payment cancelled') {
      err.textContent = msg;
      err.style.display = 'block';
    }
    payBtn.disabled=false; payBtn.textContent='Pay with UPI →';
  }
});

utrBtn.addEventListener('click', async ()=>{
  utrErr.style.display='none'; utrOk.style.display='none';
  if (!pendingUpi?.payment_id) {
    utrErr.textContent = 'Order expired — close and start again.';
    utrErr.style.display = 'block';
    return;
  }
  const utr = document.getElementById('fUtr').value.trim().toUpperCase();
  if (!/^[A-Z0-9]{8,30}$/.test(utr)) {
    utrErr.textContent = 'Enter a valid UTR / UPI ref (8–30 letters or numbers).';
    utrErr.style.display = 'block';
    return;
  }
  utrBtn.disabled = true; utrBtn.textContent = 'Submitting…';
  try {
    const res = await fetch(FUNCTIONS_URL + '/submit-utr', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        payment_id: pendingUpi.payment_id,
        receipt: pendingUpi.receipt,
        utr,
        email: pendingUpi.prefill?.email || document.getElementById('fEmail').value.trim(),
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Submit failed');
    if (data.payment_id) pendingUpi.payment_id = data.payment_id;

    if (data.status === 'already' || data.status === 'paid') {
      showFinalStep({
        ok: true,
        title: 'Already confirmed',
        message: data.message || 'Payment already approved — continue on Dashboard.',
        redirect: '/dashboard?paid=1',
      });
      showPayToast('Already approved ✓ — <a href="/dashboard?paid=1">Open Dashboard</a>');
      setTimeout(() => { location.href = '/dashboard?paid=1'; }, 1000);
      return;
    }

    showWaitingStep(data.message ||
      'Please wait for confirmation — usually <b>10 seconds to 1 minute</b>. Keep this window open.');
    showPayToast('UTR received ✓ — wait for confirmation (10s–1 min)');
    startPaymentPoll();
  } catch (ex) {
    utrErr.textContent = ex.message || 'Could not submit UTR';
    utrErr.style.display = 'block';
    utrBtn.disabled = false;
    utrBtn.textContent = 'I paid — submit UTR →';
  }
});

(async () => {
  await FN.loadSiteConfig();
  renderLevelsFromCMS();
  const compare = document.querySelector('section.compare, #compare, .compare')?.closest('section') || document.querySelector('.compare');
  if (compare && !FN.flag('landing_compare_enabled', true)) {
    const sec = compare.closest('section') || compare;
    sec.style.display = 'none';
  }
  const faq = document.getElementById('faq');
  if (faq && !FN.flag('landing_faq_enabled', true)) faq.style.display = 'none';
  if (FN.flag('maintenance_mode', false)) {
    const bar = document.createElement('div');
    bar.style.cssText = 'background:#3D1A1A;color:#FFB4B4;text-align:center;padding:10px 14px;font-size:.85rem;font-weight:600';
    bar.textContent = 'Maintenance mode — trading / checkout temporarily limited by admin.';
    document.body.prepend(bar);
  }
})();

bindBuyButtons();
// Mobile menu
const mb=document.getElementById('menuBtn'),mm=document.getElementById('mobileMenu');
mb.addEventListener('click',()=>{const o=mm.classList.toggle('open');mb.setAttribute('aria-expanded',o)});
mm.querySelectorAll('a').forEach(a=>a.addEventListener('click',()=>{mm.classList.remove('open');mb.setAttribute('aria-expanded','false')}));
// Scroll reveal + stagger
document.querySelectorAll('.lvl,.step,.rule,.t-card,.compare,.stat,details').forEach(el=>el.classList.add('reveal'));
document.querySelectorAll('.sec-head').forEach(el=>el.classList.add('reveal-head'));
['#basicLevels .lvl','#proLevels .lvl','.steps .step','.rules-grid .rule','.trust-grid .t-card','.stats-in .stat'].forEach(sel=>{
  document.querySelectorAll(sel).forEach((el,i)=>{ el.style.setProperty('--d', String(i)); });
});
const io=new IntersectionObserver(es=>es.forEach(e=>{
  if(!e.isIntersecting) return;
  e.target.classList.add('in');
  if (e.target.classList.contains('stat')) e.target.classList.add('in');
  io.unobserve(e.target);
}),{threshold:.12});
document.querySelectorAll('.reveal,.reveal-head').forEach(el=>io.observe(el));

// Re-stagger after CMS levels render
const _renderLevels = renderLevelsFromCMS;
renderLevelsFromCMS = function(){
  _renderLevels();
  document.querySelectorAll('#basicLevels .lvl, #proLevels .lvl').forEach((el,i)=>{
    el.classList.add('reveal','in');
    el.style.setProperty('--d', String(i));
  });
};

// Stats count-up
(function(){
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const stats = document.querySelectorAll('.stats-in .stat .v');
  const io2 = new IntersectionObserver(entries => {
    entries.forEach(en => {
      if (!en.isIntersecting) return;
      const el = en.target;
      const raw = el.textContent.trim();
      const m = raw.match(/^([^0-9]*)([\d.]+)(.*)$/);
      if (!m) { io2.unobserve(el); return; }
      const prefix = m[1], num = parseFloat(m[2]), suffix = m[3];
      if (!Number.isFinite(num)) { io2.unobserve(el); return; }
      const start = performance.now();
      const dur = 900;
      const tick = (t) => {
        const p = Math.min(1, (t - start) / dur);
        const eased = 1 - Math.pow(1 - p, 3);
        const cur = num % 1 ? (num * eased).toFixed(0) : Math.round(num * eased);
        el.textContent = prefix + cur + suffix;
        if (p < 1) requestAnimationFrame(tick);
        else el.textContent = raw;
      };
      requestAnimationFrame(tick);
      io2.unobserve(el);
    });
  }, { threshold: .4 });
  stats.forEach(s => io2.observe(s));
})();
