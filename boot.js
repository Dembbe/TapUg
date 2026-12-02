/* Runs before the body paints. If this browser already has a local session
   or a server session hint cookie, show a small splash while app.js restores
   the account instead of flashing the login screen. */
(function () {
  "use strict";
  try {
    var localSession =
      localStorage.getItem("tapug_session") ||
      sessionStorage.getItem("tapug_session");
    var serverHint = document.cookie.indexOf("tapug_hint=1") !== -1;
    if (localSession || serverHint) {
      document.documentElement.setAttribute("data-booting", "1");
    }
  } catch (error) {
    /* Storage unavailable — show the login screen. */
  }
})();
