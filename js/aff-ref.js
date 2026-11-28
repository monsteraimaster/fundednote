/** Capture ?ref=CODE for 30 days — cookie + localStorage, used at challenge checkout */

(function () {

  const KEY = "fn_ref";

  const COOKIE = "fn_ref_code";

  const DAYS = 30;

  const MAX_MS = DAYS * 86400000;



  function readRefFromUrl() {

    try {

      const q = new URLSearchParams(location.search);

      const ref = String(q.get("ref") || "").trim();

      if (!/^[A-Za-z0-9_-]{3,32}$/.test(ref)) return null;

      return ref.toUpperCase();

    } catch (_) {

      return null;

    }

  }



  function setCookie(code) {

    try {

      document.cookie = COOKIE + "=" + encodeURIComponent(code) +

        ";max-age=" + (DAYS * 86400) + ";path=/;SameSite=Lax";

    } catch (_) {}

  }



  function getCookie() {

    try {

      const m = document.cookie.match(new RegExp("(?:^|; )" + COOKIE + "=([^;]*)"));

      return m ? decodeURIComponent(m[1]).toUpperCase() : null;

    } catch (_) {

      return null;

    }

  }



  function saveRef(code) {

    if (!code) return;

    const payload = JSON.stringify({ code, at: Date.now() });

    try { localStorage.setItem(KEY, payload); } catch (_) {}

    setCookie(code);

  }



  function getRef() {

    try {

      const raw = localStorage.getItem(KEY);

      if (raw) {

        const o = JSON.parse(raw);

        if (o?.code && Date.now() - Number(o.at || 0) <= MAX_MS) {

          return String(o.code).toUpperCase();

        }

        localStorage.removeItem(KEY);

      }

    } catch (_) {}

    const fromCookie = getCookie();

    if (fromCookie) {

      saveRef(fromCookie);

      return fromCookie;

    }

    return null;

  }



  function clearRef() {

    try { localStorage.removeItem(KEY); } catch (_) {}

    try {

      document.cookie = COOKIE + "=;max-age=0;path=/;SameSite=Lax";

    } catch (_) {}

  }



  const fromUrl = readRefFromUrl();

  if (fromUrl) saveRef(fromUrl);



  window.FN_REF = {

    get: getRef,

    clear: clearRef,

    link: function (base) {

      const code = getRef();

      const url = base || (location.origin + "/");

      if (!code) return url;

      const u = new URL(url, location.origin);

      u.searchParams.set("ref", code);

      return u.pathname + u.search + u.hash;

    },

  };

})();

