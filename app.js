/* ==========================================================================
   TapUG — app.js
   Tap. Pay. Go.

   The UI layer. Accounts, balances and payments live in store.js:
     • online  → the Node API in server.js (server-side balances)
     • offline → localStorage, so opening index.html directly still works
   Camera QR scanning lives in qr.js.
   ========================================================================== */
(function () {
  "use strict";

  var DEMO = {
    phone: "0757 333 110",
    password: "tapug1234"
  };

  var store = null;
  var account = null;
  var currentUser = null;
  var toastTimer = 0;

  /* ---------- DOM shortcuts ---------- */
  function $(selector, root) {
    return (root || document).querySelector(selector);
  }
  function $all(selector, root) {
    return Array.prototype.slice.call(
      (root || document).querySelectorAll(selector)
    );
  }

  var authEl = $("#auth");
  var alertEl = $("#auth-alert");
  var loginForm = $("#login-form");
  var registerForm = $("#register-form");
  var toastEl = $(".toast");
  var toastText = $("[data-toast-text]");

  /* ---------- formatting ---------- */
  function formatUGX(amount) {
    var value = Number(amount);
    if (!Number.isFinite(value)) value = 0;
    return new Intl.NumberFormat("en-UG").format(Math.round(value));
  }

  function firstName(name) {
    var parts = String(name || "").trim().split(/\s+/);
    return parts[0] || "there";
  }

  function initial(name) {
    var trimmed = String(name || "").trim();
    return trimmed ? trimmed.charAt(0).toUpperCase() : "?";
  }

  function normalizePhone(value) {
    var digits = String(value || "").replace(/\D/g, "");
    if (digits.length === 12 && digits.indexOf("256") === 0) {
      return "0" + digits.slice(3);
    }
    return digits;
  }

  function formatPhone(value) {
    var digits = normalizePhone(value);
    if (digits.length === 10 && digits.charAt(0) === "0") {
      return (
        digits.slice(0, 4) + " " + digits.slice(4, 7) + " " + digits.slice(7)
      );
    }
    return String(value || "").trim();
  }

  function dateLabel(value) {
    var date = new Date(value);
    if (isNaN(date.getTime())) return String(value || "");
    var now = new Date();
    var dateDay = new Date(
      date.getFullYear(),
      date.getMonth(),
      date.getDate()
    );
    var today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    var diff = Math.round((today - dateDay) / (24 * 60 * 60 * 1000));
    var time = date.toLocaleTimeString(undefined, {
      hour: "numeric",
      minute: "2-digit"
    });

    if (diff === 0) return "Today, " + time;
    if (diff === 1) return "Yesterday, " + time;
    if (date.getFullYear() === now.getFullYear()) {
      return (
        date.toLocaleDateString(undefined, {
          day: "numeric",
          month: "short"
        }) +
        ", " +
        time
      );
    }
    return date.toLocaleDateString(undefined, {
      day: "numeric",
      month: "short",
      year: "numeric"
    });
  }

  function fullDateLabel(value) {
    var date = new Date(value);
    if (isNaN(date.getTime())) return String(value || "");
    return date.toLocaleString(undefined, {
      weekday: "short",
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit"
    });
  }

  function statusText(status) {
    if (status === "pending") return "Pending";
    if (status === "declined") return "Declined";
    if (status === "refunded") return "Refunded";
    return "Completed";
  }

  function statusClass(status) {
    if (status === "pending") return "status-pending";
    if (status === "declined") return "status-declined";
    return "status-ok";
  }

  /* ---------- tiny DOM builders ---------- */
  function svgIcon(id, className) {
    var svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", className || "ic");
    var use = document.createElementNS("http://www.w3.org/2000/svg", "use");
    use.setAttribute("href", "#" + id);
    svg.appendChild(use);
    return svg;
  }

  function transactionIcon(tx) {
    var category = String(tx.category || "").toLowerCase();
    if (category === "airtime") return "i-phone";
    if (category === "merchant") return "i-cart";
    if (category === "topup") return "i-in";
    if (category === "opening") return "i-wallet";
    if (category === "transfer") {
      return tx.dir === "in" ? "i-in" : "i-send";
    }
    if (category === "bill") {
      var title = String(tx.title || "").toLowerCase();
      if (title.indexOf("water") !== -1) return "i-drop";
      if (title.indexOf("internet") !== -1) return "i-wifi";
      if (title.indexOf("television") !== -1) return "i-tv";
      if (title.indexOf("electric") !== -1) return "i-zap";
      return "i-card";
    }
    return tx.dir === "in" ? "i-in" : "i-out";
  }

  function transactionTone(tx) {
    if (tx.status === "declined") return "crimson";
    if (tx.dir === "in") return "";
    return "slate";
  }

  function searchText(tx) {
    return (
      String(tx.title || "") +
      " " +
      String(tx.reference || "") +
      " " +
      String(tx.note || "") +
      " " +
      String(tx.method || "") +
      " " +
      String(tx.category || "")
    )
      .toLowerCase()
      .replace(/\s+/g, " ")
      .trim();
  }

  function buildTxRow(tx) {
    var button = document.createElement("button");
    button.type = "button";
    button.className = "tx";
    button.setAttribute("data-dir", tx.dir || "out");
    button.setAttribute("data-status", tx.status || "completed");
    button.setAttribute("data-search", searchText(tx));

    var icon = document.createElement("span");
    icon.className = "tx-ic " + transactionTone(tx);
    icon.appendChild(svgIcon(transactionIcon(tx)));

    var body = document.createElement("span");
    body.className = "tx-body";
    var title = document.createElement("strong");
    title.textContent = tx.title || "Transaction";
    var when = document.createElement("span");
    when.textContent = dateLabel(tx.date);
    body.appendChild(title);
    body.appendChild(when);

    var amount = document.createElement("span");
    amount.className = "tx-amt";
    amount.appendChild(
      document.createTextNode(
        (tx.dir === "in" ? "+" : "-") + formatUGX(tx.amount)
      )
    );
    var status = document.createElement("span");
    status.className = "status " + statusClass(tx.status);
    status.textContent = statusText(tx.status);
    amount.appendChild(status);

    button.appendChild(icon);
    button.appendChild(body);
    button.appendChild(amount);
    button.addEventListener("click", function () {
      openTransaction(tx);
    });
    return button;
  }

  function buildActivityRow(tx) {
    var row = document.createElement("div");
    row.className = "list-row";

    var iconWrap = document.createElement("div");
    iconWrap.className = "row-ic";
    var tile = document.createElement("span");
    tile.className = "tile " + transactionTone(tx);
    tile.appendChild(svgIcon(transactionIcon(tx)));

    var text = document.createElement("div");
    var title = document.createElement("strong");
    title.textContent = tx.title || "Transaction";
    var when = document.createElement("p");
    when.textContent = dateLabel(tx.date);
    text.appendChild(title);
    text.appendChild(when);

    iconWrap.appendChild(tile);
    iconWrap.appendChild(text);

    var amount = document.createElement("strong");
    amount.textContent =
      (tx.dir === "in" ? "+" : "-") + formatUGX(tx.amount);

    row.appendChild(iconWrap);
    row.appendChild(amount);
    row.addEventListener("click", function () {
      openTransaction(tx);
    });
    row.style.cursor = "pointer";
    return row;
  }

  /* ---------- hydrate the app with the signed-in account ---------- */
  function hydrate(user) {
    if (!user) return;
    $all("[data-user-first]").forEach(function (el) {
      el.textContent = firstName(user.name);
    });
    $all("[data-user-name]").forEach(function (el) {
      el.textContent = user.name;
    });
    $all("[data-user-initial]").forEach(function (el) {
      el.textContent = initial(user.name);
    });
    $all("[data-user-phone]").forEach(function (el) {
      el.textContent = user.phone;
    });
    $all("[data-user-email]").forEach(function (el) {
      el.textContent = user.email;
    });
    $all("[data-user-wallet]").forEach(function (el) {
      el.textContent = user.walletId;
    });
    $all("[data-user-since]").forEach(function (el) {
      el.textContent = user.since;
    });

    var phoneInput = $("#pf-phone");
    var emailInput = $("#pf-email");
    if (phoneInput) phoneInput.value = user.phone;
    if (emailInput) emailInput.value = user.email;
  }

  function updateBalance(balance) {
    var value = formatUGX(balance);
    $all("[data-balance], [data-balance-inline]").forEach(function (el) {
      el.textContent = value;
    });
  }

  function renderAccount(next) {
    if (!next || !next.user) return;
    account = next;
    currentUser = next.user;
    hydrate(next.user);
    updateBalance(next.user.balance);
    renderTransactions(next.transactions || []);
  }

  function renderTransactions(list) {
    var sorted = list.slice().sort(function (a, b) {
      return String(b.date).localeCompare(String(a.date));
    });

    var recent = $("[data-recent-transactions]");
    if (recent) {
      recent.innerHTML = "";
      sorted.slice(0, 4).forEach(function (tx) {
        recent.appendChild(buildTxRow(tx));
      });
    }

    var all = $("[data-all-transactions]");
    if (all) {
      all.innerHTML = "";
      sorted.forEach(function (tx) {
        all.appendChild(buildTxRow(tx));
      });
    }

    var activity = $("[data-wallet-activity]");
    if (activity) {
      $all(".list-row", activity).forEach(function (row) {
        row.parentNode.removeChild(row);
      });
      sorted.slice(0, 4).forEach(function (tx) {
        activity.appendChild(buildActivityRow(tx));
      });
    }

    applySearch();
  }

  function applySearch() {
    var input = $("#tx-search");
    var term = input ? String(input.value || "").trim().toLowerCase() : "";
    var rows = $all("[data-all-transactions] .tx");
    var matching = 0;

    rows.forEach(function (row) {
      var match =
        !term ||
        String(row.getAttribute("data-search") || "").indexOf(term) !== -1;
      row.classList.toggle("search-hidden", !match);
      if (match) matching++;
    });

    var empty = $("[data-tx-empty]");
    if (empty) empty.classList.toggle("show", Boolean(term) && matching === 0);
  }

  /* ---------- dialogs ---------- */
  function openResult(options) {
    var modal = $("#result");
    if (!modal) return;
    var ok = options.ok !== false;
    var icon = $("[data-result-icon]", modal);
    if (icon) {
      icon.className = "big-ic " + (ok ? "ok" : "bad");
      var use = icon.querySelector("use");
      if (use) use.setAttribute("href", ok ? "#i-check" : "#i-alert");
    }
    var title = $("[data-result-title]", modal);
    var message = $("[data-result-message]", modal);
    if (title) title.textContent = options.title || (ok ? "Done" : "That didn't go through");
    if (message) message.textContent = options.message || "";
    modal.setAttribute("data-open", "1");
    var button = $("[data-close-result]", modal);
    if (button) button.focus();
  }

  function closeResult() {
    var modal = $("#result");
    if (modal) modal.setAttribute("data-open", "0");
  }

  function openTransaction(tx) {
    var modal = $("#tx-detail");
    if (!modal || !tx) return;

    var amount = $("[data-tx-amount]", modal);
    if (amount) {
      amount.textContent =
        (tx.dir === "in" ? "+" : "-") + "UGX " + formatUGX(tx.amount);
    }

    var status = $("[data-tx-status]", modal);
    if (status) {
      status.className = "status " + statusClass(tx.status);
      status.textContent = statusText(tx.status);
    }

    var partyLabel = $("[data-tx-party-label]", modal);
    if (partyLabel) {
      partyLabel.textContent =
        tx.category === "transfer"
          ? tx.dir === "in"
            ? "Sender"
            : "Recipient"
          : tx.category === "topup"
            ? "Source"
            : tx.category === "bill"
              ? "Bill"
              : tx.category === "airtime"
                ? "Purchased for"
                : "Merchant";
    }

    setText(modal, "[data-tx-party]", tx.title || "—");
    setText(modal, "[data-tx-id]", tx.id || "—");
    setText(modal, "[data-tx-date]", fullDateLabel(tx.date));
    setText(modal, "[data-tx-method]", tx.method || "Wallet");
    setText(modal, "[data-tx-ref]", tx.reference || "—");
    setText(modal, "[data-tx-note]", tx.note || "");

    var noteRow = $("[data-tx-note-row]", modal);
    if (noteRow) noteRow.hidden = !tx.note;

    modal.setAttribute("data-open", "1");
    var close = $("[data-close-tx]", modal);
    if (close) close.focus();
  }

  function setText(root, selector, value) {
    var el = $(selector, root);
    if (el) el.textContent = value == null ? "" : String(value);
  }

  function closeTransaction() {
    var modal = $("#tx-detail");
    if (modal) modal.setAttribute("data-open", "0");
  }

  function closeToggle(id) {
    var input = document.getElementById(id);
    if (input) input.checked = false;
  }

  /* ---------- toast ---------- */
  function showToast(message) {
    if (!toastEl || !toastText) return;
    toastText.textContent = message;
    toastEl.classList.remove("show");
    void toastEl.offsetWidth; /* Restart the animation. */
    toastEl.classList.add("show");
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () {
      toastEl.classList.remove("show");
    }, 3600);
  }

  /* ---------- auth screen helpers ---------- */
  function showAlert(message, kind) {
    if (!alertEl) return;
    alertEl.textContent = message;
    alertEl.classList.toggle("is-info", kind === "info");
    alertEl.hidden = false;
  }

  function clearAlert() {
    if (!alertEl) return;
    alertEl.hidden = true;
    alertEl.textContent = "";
    alertEl.classList.remove("is-info");
  }

  function setFieldError(id, message) {
    var input = document.getElementById(id);
    var error = document.querySelector('[data-error-for="' + id + '"]');
    if (error) {
      error.textContent = message;
      error.classList.add("show");
    }
    if (input) input.classList.add("is-invalid");
  }

  function clearErrors(form) {
    if (!form) return;
    $all(".field-error", form).forEach(function (error) {
      error.textContent = "";
      error.classList.remove("show");
    });
    $all(".input, .check input", form).forEach(function (input) {
      input.classList.remove("is-invalid");
    });
  }

  function setBusy(form, busy) {
    var button = form && form.querySelector('button[type="submit"]');
    if (!button) return;
    if (busy) {
      if (!button.dataset.label) button.dataset.label = button.textContent;
      button.disabled = true;
      button.textContent = "Please wait…";
    } else {
      button.disabled = false;
      if (button.dataset.label) button.textContent = button.dataset.label;
    }
  }

  function setAuthTab(tab) {
    if (!loginForm || !registerForm) return;
    loginForm.hidden = tab !== "login";
    registerForm.hidden = tab !== "register";
    $all("[data-auth-tab]").forEach(function (button) {
      if (button.getAttribute("role") !== "tab") return;
      var active = button.getAttribute("data-auth-tab") === tab;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-selected", active ? "true" : "false");
    });
    clearAlert();
  }

  function clearHash() {
    if (!location.hash) return;
    try {
      history.replaceState(null, "", location.href.split("#")[0]);
    } catch (error) {
      location.hash = "";
    }
  }

  function finishBoot() {
    document.documentElement.removeAttribute("data-booting");
  }

  function enterApp(next, greeting) {
    renderAccount(next);
    document.documentElement.setAttribute("data-auth", "in");
    finishBoot();
    if (authEl) authEl.setAttribute("aria-hidden", "true");
    setAuthTab("login");
    if (greeting === "new") {
      showToast("Welcome to TapUG, " + firstName(next.user.name));
    } else if (greeting === "back") {
      showToast("Welcome back, " + firstName(next.user.name));
    }
  }

  function showAuth() {
    account = null;
    currentUser = null;
    document.documentElement.removeAttribute("data-auth");
    finishBoot();
    if (authEl) authEl.setAttribute("aria-hidden", "false");
    if (toastEl) toastEl.classList.remove("show");
    clearHash();
    if (loginForm) loginForm.reset();
    if (registerForm) registerForm.reset();
    clearErrors(loginForm);
    clearErrors(registerForm);
    setAuthTab("login");
    if (window.TapUGQR) window.TapUGQR.stop();
  }

  async function signOut() {
    try {
      if (store) await store.logout();
    } catch (error) {
      /* Signing out locally should always work. */
    }
    showAuth();
  }

  /* ---------- store / mode ---------- */
  function setModePills() {
    var label =
      store && store.mode === "online"
        ? "Server mode · balances saved on the server"
        : "Offline demo · saved only in this browser";
    $all("[data-mode-pill]").forEach(function (el) {
      el.textContent = label;
    });
    if (store) document.documentElement.setAttribute("data-mode", store.mode);
  }

  /* ---------- global error handling ---------- */
  function reportError(error) {
    var message =
      (error && error.message) ||
      "Something went wrong. Please try again in a moment.";
    if (error && error.status === 401) {
      showAuth();
      showAlert(message, "info");
      return;
    }
    openResult({
      ok: false,
      title: "That didn't go through",
      message: message
    });
  }

  function closeAllSheets() {
    ["m-add", "m-send", "m-bills", "m-airtime", "m-tap", "m-qr"].forEach(
      function (id) {
        closeToggle(id);
      }
    );
    if (window.TapUGQR) window.TapUGQR.stop();
  }

  /* ---------- auth form wiring ---------- */
  $all("[data-auth-tab]").forEach(function (button) {
    button.addEventListener("click", function () {
      setAuthTab(button.getAttribute("data-auth-tab"));
    });
  });

  $all("[data-pw-toggle]").forEach(function (button) {
    button.addEventListener("click", function () {
      var input = document.getElementById(button.getAttribute("data-pw-toggle"));
      if (!input) return;
      var show = input.type === "password";
      input.type = show ? "text" : "password";
      button.setAttribute(
        "aria-label",
        show ? "Hide password" : "Show password"
      );
      var icon = button.querySelector("use");
      if (icon) icon.setAttribute("href", show ? "#i-eye-off" : "#i-eye");
    });
  });

  $all(".auth-form .input").forEach(function (input) {
    input.addEventListener("input", function () {
      input.classList.remove("is-invalid");
      var error = document.querySelector(
        '[data-error-for="' + input.id + '"]'
      );
      if (error) {
        error.classList.remove("show");
        error.textContent = "";
      }
    });
  });

  var termsBox = $("#reg-terms");
  if (termsBox) {
    termsBox.addEventListener("change", function () {
      termsBox.classList.remove("is-invalid");
      var error = document.querySelector('[data-error-for="reg-terms"]');
      if (error) {
        error.classList.remove("show");
        error.textContent = "";
      }
    });
  }

  var demoButton = $("[data-demo-login]");
  if (demoButton) {
    demoButton.addEventListener("click", function () {
      setAuthTab("login");
      var identity = $("#login-id");
      var password = $("#login-pw");
      if (identity) {
        identity.value = DEMO.phone;
        identity.classList.remove("is-invalid");
      }
      if (password) {
        password.value = DEMO.password;
        password.classList.remove("is-invalid");
        password.focus();
      }
    });
  }

  var forgotButton = $("[data-forgot]");
  if (forgotButton) {
    forgotButton.addEventListener("click", function () {
      showAlert(
        "Password reset isn't available in this demo. Use the demo account or create a new account.",
        "info"
      );
    });
  }

  /* ---------- sign in ---------- */
  if (loginForm) {
    loginForm.addEventListener("submit", async function (event) {
      event.preventDefault();
      clearErrors(loginForm);
      clearAlert();

      var identityInput = $("#login-id");
      var passwordInput = $("#login-pw");
      var identity = identityInput ? identityInput.value.trim() : "";
      var password = passwordInput ? passwordInput.value : "";
      var valid = true;

      if (!identity) {
        setFieldError("login-id", "Enter your phone number or email.");
        valid = false;
      }
      if (!password) {
        setFieldError("login-pw", "Enter your password.");
        valid = false;
      }
      if (!valid) return;

      setBusy(loginForm, true);
      try {
        var remember = $("#login-remember");
        var next = await store.login({
          identity: identity,
          password: password,
          remember: remember ? remember.checked : true
        });
        loginForm.reset();
        enterApp(next, "back");
        location.hash = "#dashboard";
      } catch (error) {
        if (error && error.status === 401) {
          showAlert(error.message);
        } else {
          showAlert(
            (error && error.message) ||
              "We couldn't sign you in. Check your connection and try again."
          );
        }
      } finally {
        setBusy(loginForm, false);
      }
    });
  }

  /* ---------- register ---------- */
  if (registerForm) {
    registerForm.addEventListener("submit", async function (event) {
      event.preventDefault();
      clearErrors(registerForm);
      clearAlert();

      var phoneInput = $("#reg-phone");
      var emailInput = $("#reg-email");
      var passwordInput = $("#reg-pw");
      var confirmInput = $("#reg-pw2");

      var phone = normalizePhone(phoneInput ? phoneInput.value : "");
      var email = emailInput ? emailInput.value.trim().toLowerCase() : "";
      var password = passwordInput ? passwordInput.value : "";
      var confirm = confirmInput ? confirmInput.value : "";
      var terms = termsBox ? termsBox.checked : false;
      var valid = true;

      if (!/^07\d{8}$/.test(phone)) {
        setFieldError(
          "reg-phone",
          "Use a Ugandan mobile number, e.g. 0771 234 567."
        );
        valid = false;
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
        setFieldError("reg-email", "Enter a valid email address.");
        valid = false;
      }
      if (password.length < 8) {
        setFieldError("reg-pw", "Use at least 8 characters.");
        valid = false;
      }
      if (confirm !== password) {
        setFieldError("reg-pw2", "The two passwords do not match.");
        valid = false;
      }
      if (!terms) {
        setFieldError("reg-terms", "Please accept the demo terms to continue.");
        valid = false;
      }
      if (!valid) return;

      setBusy(registerForm, true);
      try {
        var next = await store.register({
          phone: phone,
          email: email,
          password: password
        });
        registerForm.reset();
        enterApp(next, "new");
        location.hash = "#dashboard";
      } catch (error) {
        var message =
          (error && error.message) ||
          "We couldn't create your account. Try again.";
        if (/phone/i.test(message)) {
          setFieldError("reg-phone", message);
        } else if (/email/i.test(message)) {
          setFieldError("reg-email", message);
        } else {
          showAlert(message);
        }
      } finally {
        setBusy(registerForm, false);
      }
    });
  }

  /* ---------- log out ---------- */
  $all('[data-action="logout"]').forEach(function (button) {
    button.addEventListener("click", function (event) {
      event.preventDefault();
      signOut();
    });
  });

  /* ---------- profile editing ---------- */
  var profileForm = $("#profile-form");
  if (profileForm) {
    profileForm.addEventListener("submit", async function (event) {
      event.preventDefault();
      if (!currentUser) return;

      var phoneInput = $("#pf-phone");
      var emailInput = $("#pf-email");
      var phone = normalizePhone(phoneInput.value);
      var email = emailInput.value.trim().toLowerCase();

      if (!/^07\d{8}$/.test(phone)) {
        phoneInput.setCustomValidity(
          "Use a demo phone number like 0771 234 567."
        );
        phoneInput.reportValidity();
        return;
      }
      phoneInput.setCustomValidity("");

      setBusy(profileForm, true);
      try {
        var next = await store.updateProfile({ phone: phone, email: email });
        renderAccount(next);
        showToast("Demo profile updated.");
        openResult({
          title: "Demo profile updated",
          message:
            "Your demo phone number and email were saved. No other personal details are collected."
        });
      } catch (error) {
        var message =
          (error && error.message) || "We couldn't save your profile.";
        if (/phone/i.test(message)) {
          phoneInput.setCustomValidity(message);
          phoneInput.reportValidity();
        } else if (/email/i.test(message)) {
          emailInput.setCustomValidity(message);
          emailInput.reportValidity();
        } else {
          reportError(error);
        }
      } finally {
        setBusy(profileForm, false);
      }
    });

    ["pf-phone", "pf-email"].forEach(function (id) {
      var input = document.getElementById(id);
      if (input) {
        input.addEventListener("input", function () {
          input.setCustomValidity("");
        });
      }
    });
  }

  /* ---------- change password ---------- */
  var passwordForm = $("#password-form");
  if (passwordForm) {
    passwordForm.addEventListener("submit", async function (event) {
      event.preventDefault();
      if (!currentUser) return;

      var oldInput = $("#pw-old");
      var newInput = $("#pw-new");
      var confirmInput = $("#pw-conf");
      if (!oldInput || !newInput || !confirmInput) return;

      if (newInput.value.length < 8) {
        newInput.setCustomValidity("Use at least 8 characters.");
        newInput.reportValidity();
        return;
      }
      newInput.setCustomValidity("");

      if (newInput.value !== confirmInput.value) {
        confirmInput.setCustomValidity("The two passwords do not match.");
        confirmInput.reportValidity();
        return;
      }
      confirmInput.setCustomValidity("");

      setBusy(passwordForm, true);
      try {
        await store.changePassword({
          current: oldInput.value,
          next: newInput.value
        });
        passwordForm.reset();
        showToast("Password changed.");
        openResult({
          title: "Password changed",
          message: "Use your new password next time you sign in."
        });
      } catch (error) {
        var message =
          (error && error.message) || "We couldn't change your password.";
        if (/current password/i.test(message)) {
          oldInput.setCustomValidity(message);
          oldInput.reportValidity();
        } else if (/8 characters/i.test(message)) {
          newInput.setCustomValidity(message);
          newInput.reportValidity();
        } else {
          reportError(error);
        }
      } finally {
        setBusy(passwordForm, false);
      }
    });

    ["pw-old", "pw-new", "pw-conf"].forEach(function (id) {
      var input = document.getElementById(id);
      if (input) {
        input.addEventListener("input", function () {
          input.setCustomValidity("");
        });
      }
    });
  }

  /* ---------- money: add money ---------- */
  var addForm = $("#add-form");
  if (addForm) {
    addForm.addEventListener("submit", async function (event) {
      event.preventDefault();
      if (!currentUser) return;

      var amountInput = $("#add-amt");
      var fund = addForm.querySelector('[name="fund"]:checked');
      var amount = Number(amountInput ? amountInput.value : 0);

      setBusy(addForm, true);
      try {
        var result = await store.topup({
          amount: amount,
          method: fund ? fund.value : "mtn"
        });
        renderAccount(result.account);
        addForm.reset();
        closeToggle("m-add");
        openResult({
          title: "Money added",
          message: result.message
        });
      } catch (error) {
        reportError(error);
      } finally {
        setBusy(addForm, false);
      }
    });
  }

  /* ---------- money: send ---------- */
  var sendForm = $("#send-form");
  if (sendForm) {
    sendForm.addEventListener("submit", async function (event) {
      event.preventDefault();
      if (!currentUser) return;

      var recipient = $("#s-recipient");
      var amountInput = $("#s-amt");
      var from = sendForm.querySelector('[name="from"]:checked');

      setBusy(sendForm, true);
      try {
        var result = await store.send({
          recipient: recipient ? recipient.value : "amina",
          amount: Number(amountInput ? amountInput.value : 0),
          from: from ? from.value : "wallet"
        });
        renderAccount(result.account);
        sendForm.reset();
        closeToggle("m-send");
        openResult({
          title: "Money sent",
          message: result.message
        });
      } catch (error) {
        reportError(error);
      } finally {
        setBusy(sendForm, false);
      }
    });
  }

  /* ---------- money: bills ---------- */
  var billsForm = $("#bills-form");
  if (billsForm) {
    billsForm.addEventListener("submit", async function (event) {
      event.preventDefault();
      if (!currentUser) return;

      var category = billsForm.querySelector('[name="cat"]:checked');
      var amountInput = $("#b-amt");
      var method = billsForm.querySelector('[name="pay"]:checked');

      setBusy(billsForm, true);
      try {
        var result = await store.bill({
          category: category ? category.value : "other",
          amount: Number(amountInput ? amountInput.value : 0),
          method: method ? method.value : "wallet"
        });
        renderAccount(result.account);
        billsForm.reset();
        closeToggle("m-bills");
        openResult({
          title: "Bill paid",
          message: result.message
        });
      } catch (error) {
        reportError(error);
      } finally {
        setBusy(billsForm, false);
      }
    });
  }

  /* ---------- money: airtime ---------- */
  var airtimeForm = $("#airtime-form");
  if (airtimeForm) {
    airtimeForm.addEventListener("submit", async function (event) {
      event.preventDefault();
      if (!currentUser) return;

      var demoNetwork = $("#a-phone");
      var amountInput = $("#a-amt");

      setBusy(airtimeForm, true);
      try {
        var result = await store.airtime({
          network: demoNetwork ? demoNetwork.value : "mtn",
          amount: Number(amountInput ? amountInput.value : 0)
        });
        renderAccount(result.account);
        airtimeForm.reset();
        closeToggle("m-airtime");
        openResult({
          title: "Airtime sent",
          message: result.message
        });
      } catch (error) {
        reportError(error);
      } finally {
        setBusy(airtimeForm, false);
      }
    });
  }

  /* ---------- tap to pay ---------- */
  var tapConfirm = $("[data-tap-confirm]");
  if (tapConfirm) {
    tapConfirm.addEventListener("click", async function () {
      if (!currentUser) return;
      tapConfirm.disabled = true;

      var processing = document.getElementById("ts-proc");
      if (processing) processing.checked = true;

      var resultText = $("[data-tap-result]");
      var errorText = $("[data-tap-error]");
      var failed = document.getElementById("ts-fail");
      var merchant = "Quality Supermarket";
      var amount = 12000;

      try {
        var result = await store.tap({
          merchant: merchant,
          amount: amount
        });
        renderAccount(result.account);
        if (resultText) resultText.textContent = result.message;
        showToast(result.message);
      } catch (error) {
        if (failed) failed.checked = true;
        if (errorText) {
          errorText.textContent =
            (error && error.message) ||
            "The payment could not be completed. You have not been charged.";
        }
        if (error && error.status === 401) reportError(error);
      } finally {
        window.setTimeout(function () {
          tapConfirm.disabled = false;
        }, 700);
      }
    });
  }

  /* ---------- QR scanning ---------- */
  var qrManual = $("#qr-manual-form");
  var qrVideo = $("#qr-video");
  var qrStatus = $("#qr-status");
  var qrHint = $("#qr-hint");
  var qrForm = $("#qr-form");
  var qrToggle = document.getElementById("m-qr");
  var qrScanRadio = document.getElementById("qs-scan");
  var qrManualRadio = document.getElementById("qs-manual");
  var qrPermRadio = document.getElementById("qs-perm");
  var qrConfirmRadio = document.getElementById("qs-confirm");
  var qrConfirmPanel = $("#qr-confirm-panel");
  var qrConfirmMerchant = $("#qr-confirm-merchant");
  var qrConfirmCode = $("#qr-confirm-code");
  var qrConfirmAmount = $("#qr-confirm-amount");
  var qrConfirmPay = $("#qr-confirm-pay");
  var qrConfirmRescan = $("#qr-confirm-rescan");
  var qrRestartTimer = 0;

  function setQrMessage(status, hint) {
    if (qrStatus) qrStatus.textContent = status;
    if (qrHint && hint !== undefined) qrHint.textContent = hint;
  }

  function startCamera() {
    if (!qrVideo || !window.TapUGQR) {
      setQrMessage(
        "Camera scanning isn't available",
        "The QR reader did not load. Enter the merchant code manually."
      );
      return;
    }

    window.clearTimeout(qrRestartTimer);
    setQrMessage("Starting the camera…", "Your browser may ask for permission.");

    window.TapUGQR.start(qrVideo, handleScan)
      .then(function (result) {
        if (!result || !result.ok) {
          setQrMessage(
            "Camera unavailable",
            (result && result.error) ||
              "Enter the merchant code manually instead."
          );
          return;
        }
        setQrMessage(
          "Point the camera at the merchant's QR code.",
          result.nativeDetector
            ? "Scanning on this device with the browser QR detector."
            : "Scanning on this device with the bundled QR decoder."
        );
      })
      .catch(function (error) {
        setQrMessage(
          "Camera unavailable",
          (error && error.message) ||
            "Enter the merchant code manually instead."
        );
      });
  }

  function stopCamera() {
    window.clearTimeout(qrRestartTimer);
    if (window.TapUGQR) window.TapUGQR.stop();
  }

  async function handleScan(raw) {
    var parsed = window.TapUGQR.parsePayload(raw);
    if (!parsed.ok) {
      setQrMessage("That code couldn't be used", parsed.error);
      qrRestartTimer = window.setTimeout(function () {
        if (qrScanRadio && qrScanRadio.checked) startCamera();
      }, 1400);
      return;
    }

    var merchant = "";
    try {
      merchant = (await store.resolveMerchant(parsed.code)) || "";
    } catch (error) {
      merchant = "";
    }
    if (!merchant) merchant = parsed.merchant || "";

    // Keep the manual form pre-filled as a fallback if the user cancels.
    var codeInput = $("#q-code");
    var amountInput = $("#q-amt");
    if (codeInput) codeInput.value = parsed.code;
    if (amountInput && parsed.amount) amountInput.value = parsed.amount;
    if (qrManual) qrManual.setAttribute("data-merchant", merchant);

    // Populate the payment-options (confirm) panel with the scanned result.
    if (qrConfirmPanel) {
      qrConfirmPanel.setAttribute("data-qr-code", parsed.code);
      qrConfirmPanel.setAttribute("data-qr-amount", parsed.amount || "");
    }
    if (qrConfirmMerchant) qrConfirmMerchant.textContent = merchant || parsed.code;
    if (qrConfirmCode) qrConfirmCode.textContent = parsed.code;
    if (qrConfirmAmount) {
      qrConfirmAmount.textContent = parsed.amount
        ? formatUGX(parsed.amount)
        : "—";
    }

    setQrMessage(
      merchant ? "QR read: " + merchant : "QR code read",
      "Review the payment options, then confirm."
    );

    // Stop the camera and show the payment-options panel.
    stopCamera();
    if (qrConfirmRadio) qrConfirmRadio.checked = true;

    if (parsed.amount) {
      showToast("QR code read. Review the payment options, then confirm.");
    } else {
      showToast("QR code read. Enter the amount manually, then confirm.");
    }
  }

  if (qrScanRadio) {
    qrScanRadio.addEventListener("change", function () {
      if (qrScanRadio.checked) startCamera();
    });
  }
  if (qrManualRadio) {
    qrManualRadio.addEventListener("change", function () {
      if (qrManualRadio.checked) stopCamera();
    });
  }
  if (qrPermRadio) {
    qrPermRadio.addEventListener("change", function () {
      if (qrPermRadio.checked) stopCamera();
    });
  }
  if (qrToggle) {
    qrToggle.addEventListener("change", function () {
      if (!qrToggle.checked) stopCamera();
    });
  }
  if (qrForm) {
    qrForm.addEventListener("reset", function () {
      stopCamera();
      window.setTimeout(function () {
        setQrMessage(
          "Point your camera at the merchant's QR code.",
          "The camera stays on this device — frames are not uploaded."
        );
        if (qrManual) {
          qrManual.reset();
          qrManual.setAttribute("data-merchant", "");
        }
        if (qrConfirmPanel) {
          qrConfirmPanel.setAttribute("data-qr-code", "");
          qrConfirmPanel.setAttribute("data-qr-amount", "");
        }
      }, 0);
    });
  }

  if (qrManual) {
    qrManual.addEventListener("submit", async function (event) {
      event.preventDefault();
      if (!currentUser) return;

      var codeInput = $("#q-code");
      var amountInput = $("#q-amt");
      var code = codeInput ? codeInput.value.trim().toUpperCase() : "";
      var amount = Number(amountInput ? amountInput.value : 0);

      setBusy(qrManual, true);
      try {
        var result = await store.qr({
          code: code,
          amount: amount,
          merchant: qrManual.getAttribute("data-merchant") || ""
        });
        renderAccount(result.account);
        stopCamera();
        qrManual.reset();
        qrManual.setAttribute("data-merchant", "");
        closeToggle("m-qr");
        openResult({
          title: "Payment successful",
          message: result.message
        });
      } catch (error) {
        reportError(error);
      } finally {
        setBusy(qrManual, false);
      }
    });
  }

  /* ---------- QR payment options (after a successful scan) ---------- */

  if (qrConfirmPay) {
    qrConfirmPay.addEventListener("click", async function () {
      if (!currentUser) return;
      if (!qrConfirmPanel) return;
      qrConfirmPay.disabled = true;
      try {
        var code = qrConfirmPanel.getAttribute("data-qr-code") || "";
        var amount = Number(qrConfirmPanel.getAttribute("data-qr-amount") || 0);
        var merchant = qrConfirmMerchant ? qrConfirmMerchant.textContent : "";

        var result = await store.qr({
          code: code,
          amount: amount,
          merchant: merchant
        });
        renderAccount(result.account);
        stopCamera();
        if (qrManual) {
          qrManual.reset();
          qrManual.setAttribute("data-merchant", "");
        }
        if (qrConfirmPanel) {
          qrConfirmPanel.setAttribute("data-qr-code", "");
          qrConfirmPanel.setAttribute("data-qr-amount", "");
        }
        closeToggle("m-qr");
        openResult({
          title: "Payment successful",
          message: result.message
        });
      } catch (error) {
        reportError(error);
      } finally {
        qrConfirmPay.disabled = false;
      }
    });
  }

  if (qrConfirmRescan) {
    qrConfirmRescan.addEventListener("click", function () {
      if (qrScanRadio) qrScanRadio.checked = true;
      startCamera();
    });
  }

  /* ---------- search filter ---------- */
  var searchInput = $("#tx-search");
  if (searchInput) {
    searchInput.addEventListener("input", applySearch);
  }

  /* ---------- dialog close wiring ---------- */
  $all("[data-close-result]").forEach(function (button) {
    button.addEventListener("click", closeResult);
  });
  $all("[data-close-tx]").forEach(function (button) {
    button.addEventListener("click", closeTransaction);
  });

  document.addEventListener("keydown", function (event) {
    if (event.key !== "Escape") return;
    closeResult();
    closeTransaction();
    stopCamera();
  });

  /* ---------- start ---------- */
  async function init() {
    store = await window.TapUGStore.create();
    setModePills();

    try {
      var restored = await store.restore();
      if (restored) {
        enterApp(restored);
        return;
      }
    } catch (error) {
      if (error && error.status !== 401) {
        console.warn("Could not restore the session:", error.message);
      }
    }

    showAuth();
  }

  init().catch(function (error) {
    console.error(error);
    finishBoot();
    showAuth();
    showAlert(
      "TapUG could not start. Reload the page to try again.",
      "info"
    );
  });
})();
