/** Open official Instagram @funded_note in the app when possible */
(function () {
  const USER = "funded_note";
  const WEB = "https://www.instagram.com/funded_note/";

  function openInstagram(e) {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    const ua = navigator.userAgent || "";
    const isAndroid = /Android/i.test(ua);
    const isIOS = /iPhone|iPad|iPod/i.test(ua);

    if (isAndroid) {
      // Android Intent → Instagram app; browser_fallback if app missing
      location.href =
        "intent://www.instagram.com/" + USER +
        "/#Intent;package=com.instagram.android;scheme=https;S.browser_fallback_url=" +
        encodeURIComponent(WEB) + ";end";
      return false;
    }

    if (isIOS) {
      const started = Date.now();
      location.href = "instagram://user?username=" + encodeURIComponent(USER);
      setTimeout(function () {
        // App didn't take over → open profile in Safari
        if (document.visibilityState === "visible" && Date.now() - started < 1800) {
          location.href = WEB;
        }
      }, 900);
      return false;
    }

    // Desktop / other
    window.open(WEB, "_blank", "noopener,noreferrer");
    return false;
  }

  window.FN_openInstagram = openInstagram;

  document.addEventListener(
    "click",
    function (e) {
      const a = e.target.closest("a[data-fn-ig]");
      if (!a) return;
      openInstagram(e);
    },
    true
  );
})();
