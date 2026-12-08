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
  var lastResultTransaction = null;

  function buildProofPayload(tx) {
    var code = "TUG-QSM-7731";
    var merchant = "Quality Supermarket";
    var amount = 100;

    if (tx && tx.category === "merchant") {
      var candidate = String(tx.reference || "").toUpperCase();
      if (
        window.TapUGStore &&
        window.TapUGStore.MERCHANTS &&
        window.TapUGStore.MERCHANTS[candidate]
      ) {
        code = candidate;
        merchant = window.TapUGStore.MERCHANTS[candidate];
      }
      amount = Number(tx.amount) || amount;
    }

    var params = new URLSearchParams();
    params.set("code", code);
    params.set("amount", String(Math.round(amount)));
    if (tx && tx.id) params.set("txn", tx.id);
    return (
      location.origin + location.pathname + "#pay?" + params.toString()
    );
  }

  function renderProof(tx) {
    var proof = $("#proof");
    if (!proof || !tx) {
      if (proof) proof.hidden = true;
      return;
    }

    proof.hidden = false;

    var id = $("[data-proof-id]", proof);
    var amount = $("[data-proof-amount]", proof);
    var status = $("[data-proof-status]", proof);
    var reference = $("[data-proof-ref]", proof);
    var date = $("[data-proof-date]", proof);
    var qr = $("#proof-qr-img", proof);
    var link = $("#proof-qr-link", proof);
    var merchant = $("[data-proof-merchant]", proof);

    if (id) id.textContent = tx.id || "—";
    if (merchant) merchant.textContent = tx.title || "—";
    if (amount) amount.textContent = (tx.dir === "in" ? "+" : "-") + "UGX " + formatUGX(tx.amount);
    if (status) {
      status.textContent = statusText(tx.status);
      status.className = "status " + statusClass(tx.status);
    }
    if (reference) reference.textContent = tx.reference || "—";
    if (date) date.textContent = fullDateLabel(tx.date);

    var payload = buildProofPayload(tx);
    if (qr) qr.src = "https://api.qrserver.com/v1/create-qr-code/?size=300x300&data=" + encodeURIComponent(payload);
    if (link) link.textContent = payload;
  }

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

    lastResultTransaction = options.transaction || null;
    renderProof(lastResultTransaction && options.proof ? lastResultTransaction : null);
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

  /* ---------- linked cards & banks (demo) ---------- */
  var linkedCards = [];
  var linkedBanks = [];
  var defaultCardId = null;
  var defaultBankId = null;

  var linkedModal = document.querySelector("#m-linked");
  var linkedCount = document.querySelector("[data-linked-count]");
  var linkedCardsList = document.querySelector("#linked-cards-list");
  var linkedBanksList = document.querySelector("#linked-banks-list");
  var addCardForm = document.querySelector("#addcard-form");
  var addBankForm = document.querySelector("#addbank-form");
  var linkedAddCardBtn = document.querySelector("#linked-add-card-btn");
  var linkedAddBankBtn = document.querySelector("#linked-add-bank-btn");
  var linkedRow = document.querySelector('[data-linked-row="cards-banks"]');

  function openModalById(id) {
    var input = document.getElementById(id);
    if (input) input.checked = true;
  }

  function closeModalById(id) {
    var input = document.getElementById(id);
    if (input) input.checked = false;
  }

  function refreshLinkedStatus() {
    var total = linkedCards.length + linkedBanks.length;
    var label = total === 0 ? "None linked" : total + " linked";
    if (linkedCount) linkedCount.textContent = label;
    var statusEl = document.querySelector('[data-linked-status]');
    if (statusEl) statusEl.textContent = label;
    var summaryEl = document.querySelector('[data-linked-summary]');
    if (summaryEl) {
      summaryEl.textContent = total === 0 ? "No cards or banks linked." : total + " linked.";
    }
  }

  function renderLinkedLists() {
    if (linkedCardsList) {
      var cardsHtml = "";
      linkedCards.forEach(function (card) {
        cardsHtml +=
          '<div class="list-row">' +
          '<div class="row-ic"><span class="tile">' + (card.brand || "Card") + "</span>" +
          '<div><strong>' + (card.brand || "Card") + " •••• " + card.last4 + "</strong>" +
          '<p>Holder: ' + (card.holder || "—") + " · Expires " + (card.expiry || "—") + "</p>" +
          "</div></div>" +
          '<span class="status">' + (defaultCardId === card.id ? "Default" : "Linked") + "</span>" +
          '<div class="btn-row"><button type="button" class="btn btn-ghost btn-sm" data-linked-card-action="' + card.id + '" data-linked-action="default">Set default</button>' +
          '<button type="button" class="btn btn-ghost btn-sm" data-linked-card-action="' + card.id + '" data-linked-action="remove">Remove</button></div>' +
          "</div>";
      });
      linkedCardsList.innerHTML = cardsHtml;
    }

    if (linkedBanksList) {
      var banksHtml = "";
      linkedBanks.forEach(function (bank) {
        banksHtml +=
          '<div class="list-row">' +
          '<div class="row-ic"><span class="tile">' + (bank.bank || "Bank") + "</span>" +
          '<div><strong>' + (bank.bank || "Bank") + " •••• " + bank.last4 + "</strong>" +
          '<p>Holder: ' + (bank.holder || "—") + "</p>" +
          "</div></div>" +
          '<span class="status">' + (defaultBankId === bank.id ? "Default" : "Linked") + "</span>" +
          '<div class="btn-row"><button type="button" class="btn btn-ghost btn-sm" data-linked-bank-action="' + bank.id + '" data-linked-action="remove">Remove</button></div>' +
          "</div>";
      });
      linkedBanksList.innerHTML = banksHtml;
    }

    refreshLinkedStatus();
  }

  function openLinkedModal() {
    openModalById("m-linked");
  }

  function closeLinkedModal() {
    closeModalById("m-linked");
  }

  if (linkedCardsList) {
    linkedCardsList.addEventListener("click", function (event) {
      var target = event.target;
      if (!target || !target.getAttribute) return;
      var action = target.getAttribute("data-linked-action");
      var id = target.getAttribute("data-linked-card-action");
      if (!id) return;
      if (action === "remove") {
        linkedCards = linkedCards.filter(function (card) { return card.id !== id; });
        if (defaultCardId === id) defaultCardId = null;
        renderLinkedLists();
      } else if (action === "default") {
        defaultCardId = id;
        renderLinkedLists();
      }
    });
  }

  if (linkedBanksList) {
    linkedBanksList.addEventListener("click", function (event) {
      var target = event.target;
      if (!target || !target.getAttribute) return;
      var action = target.getAttribute("data-linked-action");
      var id = target.getAttribute("data-linked-bank-action");
      if (!id) return;
      if (action === "remove") {
        linkedBanks = linkedBanks.filter(function (bank) { return bank.id !== id; });
        if (defaultBankId === id) defaultBankId = null;
        renderLinkedLists();
      }
    });
  }

  function submitAddCard(event) {
    if (event) event.preventDefault();
    if (!addCardForm) return;
    var holderEl = addCardForm.querySelector("#ca-holder");
    var numberEl = addCardForm.querySelector("#ca-number");
    var expiryEl = addCardForm.querySelector("#ca-expiry");
    var cvvEl = addCardForm.querySelector("#ca-cvv");
    var holder = holderEl ? holderEl.value.trim() : "";
    var number = numberEl ? numberEl.value.trim() : "";
    var expiry = expiryEl ? expiryEl.value.trim() : "";
    var cvv = cvvEl ? cvvEl.value : "";

    if (!holder) {
      reportError(new Error("Enter the cardholder name."));
      return;
    }
    if (!TapUGValidate.luhnValid(number)) {
      reportError(new Error("Enter a valid demo card number."));
      return;
    }
    if (!TapUGValidate.expiryValid(expiry)) {
      reportError(new Error("Enter a valid future expiry date (MM/YY)."));
      return;
    }
    if (!/^\d{3,4}$/.test(String(cvv))) {
      reportError(new Error("Enter a valid demo CVV."));
      return;
    }

    var brand = TapUGValidate.detectBrand(number);
    var digitsOnly = TapUGValidate.digits(number);
    linkedCards.push({
      id: "card_" + Date.now().toString(36) + "_" + Math.floor(Math.random() * 1000000).toString(36),
      kind: "card",
      brand: brand,
      last4: digitsOnly.slice(-4),
      holder: holder,
      expiry: expiry
    });
    if (!defaultCardId) defaultCardId = linkedCards[linkedCards.length - 1].id;
    if (addCardForm) addCardForm.reset();
    closeModalById("m-addcard");
    closeModalById("m-linked");
    renderLinkedLists();
    showToast("Card linked (demo). Only the last digits are kept.");
  }

  function submitAddBank(event) {
    if (event) event.preventDefault();
    if (!addBankForm) return;
    var bankEl = addBankForm.querySelector("#ab-bank");
    var holderEl = addBankForm.querySelector("#ab-holder");
    var acctEl = addBankForm.querySelector("#ab-acct");
    var bank = bankEl ? bankEl.value : "";
    var holder = holderEl ? holderEl.value.trim() : "";
    var acct = acctEl ? acctEl.value.trim() : "";

    if (!bank) {
      reportError(new Error("Choose a demo bank."));
      return;
    }
    if (!holder) {
      reportError(new Error("Enter the account holder name."));
      return;
    }
    if (TapUGValidate.digits(acct).length < 8) {
      reportError(new Error("Enter a valid demo account number."));
      return;
    }

    var id = "bank_" + Date.now().toString(36) + "_" + Math.floor(Math.random() * 1000000).toString(36);
    linkedBanks.push({
      id: id,
      kind: "bank",
      bank: bank,
      holder: holder,
      last4: TapUGValidate.digits(acct).slice(-4)
    });
    if (!defaultBankId) defaultBankId = id;
    if (addBankForm) addBankForm.reset();
    closeModalById("m-addbank");
    closeModalById("m-linked");
    renderLinkedLists();
    showToast("Bank account linked (demo).");
  }

  if (addCardForm) addCardForm.addEventListener("submit", submitAddCard);
  if (addBankForm) addBankForm.addEventListener("submit", submitAddBank);
  if (linkedAddCardBtn) {
    linkedAddCardBtn.addEventListener("click", function () {
      closeModalById("m-linked");
      openModalById("m-addcard");
    });
  }
  if (linkedAddBankBtn) {
    linkedAddBankBtn.addEventListener("click", function () {
      closeModalById("m-linked");
      openModalById("m-addbank");
    });
  }
  if (linkedRow) {
    linkedRow.addEventListener("click", function () {
      openLinkedModal();
    });
  }

  renderLinkedLists();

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
    connectWebSocket();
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
    disconnectWebSocket();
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

  /* ---------- realtime (WebSocket to the TapUG demo server) ---------- */
  var socket = null;
  var wsToken = null;
  var wsRetryTimer = 0;

  function connectWebSocket() {
    if (!store || store.mode !== "online") return;
    if (!window.WebSocket) return;
    if (wsRetryTimer) {
      window.clearTimeout(wsRetryTimer);
      wsRetryTimer = 0;
    }
    store
      .wsToken()
      .then(function (token) {
        wsToken = token;
        var protocol = window.location.protocol === "https:" ? "wss" : "ws";
        var wsUrl =
          protocol +
          "://" +
          window.location.host +
          "/api/ws?token=" +
          encodeURIComponent(token);
        var ws = new WebSocket(wsUrl);
        socket = ws;
        ws.onmessage = function (event) {
          var data = null;
          try {
            data = JSON.parse(event.data);
          } catch (error) {
            return;
          }
          if (!data || data.type !== "transfer") return;
          if (data.direction === "in") {
            showToast(
              "You received UGX " +
                formatUGX(data.amount) +
                " from " +
                firstName(data.from && data.from.name)
            );
            if (store) {
              store
                .me()
                .then(function (next) {
                  if (next) renderAccount(next);
                })
                .catch(function () {
                  /* Realtime refresh is best effort. */
                });
            }
          }
        };
        ws.onclose = function () {
          socket = null;
          if (document.documentElement.getAttribute("data-auth") === "in") {
            wsRetryTimer = window.setTimeout(connectWebSocket, 3000);
          }
        };
        ws.onerror = function () {
          try {
            ws.close();
          } catch (error) {}
        };
      })
      .catch(function () {
        wsRetryTimer = window.setTimeout(connectWebSocket, 3000);
      });
  }

  function disconnectWebSocket() {
    if (wsRetryTimer) {
      window.clearTimeout(wsRetryTimer);
      wsRetryTimer = 0;
    }
    if (socket) {
      var old = socket;
      socket = null;
      try {
        old.onclose = null;
        old.close();
      } catch (error) {}
    }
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
    ["m-add", "m-send", "m-p2p", "m-bills", "m-airtime", "m-tap", "m-qr"].forEach(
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

        var pending = sessionStorage.getItem("tapug_pending_pay");
        if (pending) {
          try {
            var intent = JSON.parse(pending);
            sessionStorage.removeItem("tapug_pending_pay");
            openPayPage(intent);
          } catch (error) {
            /* Ignore malformed pending payment. */
            location.hash = "#dashboard";
          }
        } else {
          location.hash = "#dashboard";
        }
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

  /* ---------- money: withdraw ---------- */
  var withdrawForm = $("#withdraw-form");
  if (withdrawForm) {
    withdrawForm.addEventListener("submit", async function (event) {
      event.preventDefault();
      if (!currentUser) return;

      var methodEl = withdrawForm.querySelector(
        '[name="wd-method"]:checked'
      );
      var method = methodEl ? methodEl.value : "mtn";
      var amount = Number($("#wd-amt") ? $("#wd-amt").value : 0);
      var destination = String(
        (withdrawForm.querySelector('[name="destination"]') || {}).value || ""
      ).trim();

      setBusy(withdrawForm, true);
      try {
        var result = await store.withdraw({
          method: method,
          amount: amount,
          destination: destination
        });
        renderAccount(result.account);
        withdrawForm.reset();
        closeToggle("m-wd");
        openResult({
          title: "Withdrawal sent",
          message: result.message,
          transaction: result.transaction
        });
      } catch (error) {
        reportError(error);
      } finally {
        setBusy(withdrawForm, false);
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

  /* ---------- money: send to a person (P2P demo transfer) ---------- */
  var p2pForm = $("#p2p-form");
  if (p2pForm) {
    p2pForm.addEventListener("submit", async function (event) {
      event.preventDefault();
      if (!currentUser) return;

      var recipientEl = $("#p2p-recipient");
      var amountEl = $("#p2p-amt");
      var pinEl = $("#p2p-pin");
      var recipient = recipientEl ? String(recipientEl.value || "").trim() : "";
      var amount = Number(amountEl ? amountEl.value : 0);
      var pin = pinEl ? pinEl.value : "";

      if (!recipient) {
        reportError(new Error("Enter the phone number or username of the person."));
        return;
      }
      if (normalizePhone(recipient).length < 9) {
        reportError(new Error("Enter a valid phone number or username."));
        return;
      }
      if (!Number.isFinite(amount) || amount < 500 || amount > 5000000) {
        reportError(new Error("Enter an amount between UGX 500 and UGX 5,000,000."));
        return;
      }
      if (!/^\d{4,8}$/.test(pin)) {
        reportError(new Error("Enter your 4 to 8 digit payment PIN."));
        return;
      }

      setBusy(p2pForm, true);
      var idempotencyKey =
        "p2p-" + Date.now().toString(36) + "-" + Math.floor(Math.random() * 1000000).toString(36);
      try {
        if (!store || store.mode !== "online") {
          throw new Error("Start the TapUG server to send money to another person.");
        }
        var result = await store.transfer({
          recipient: recipient,
          amount: amount,
          pin: pin,
          idempotencyKey: idempotencyKey
        });
        renderAccount(result.account);
        p2pForm.reset();
        closeModalById("m-p2p");
        openResult({
          title: "Money sent",
          message: result.message
        });
      } catch (error) {
        reportError(error);
      } finally {
        setBusy(p2pForm, false);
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
  var tapAmountInput = document.querySelector("#tap-amount");
  var tapMerchantInput = document.querySelector("#tap-merchant");
  function syncTapSummary() {
    var amountDisplay = document.querySelector("#tap-amount-display");
    var merchantDisplay = document.querySelector("#tap-merchant-display");
    if (tapAmountInput) {
      var amountValue = Number(tapAmountInput.value);
      if (amountDisplay) amountDisplay.textContent = "UGX " + formatUGX(Number.isFinite(amountValue) ? amountValue : 0);
    }
    if (tapMerchantInput && merchantDisplay) merchantDisplay.textContent = tapMerchantInput.value;
  }
  if (tapAmountInput) tapAmountInput.addEventListener("input", syncTapSummary);
  if (tapMerchantInput) tapMerchantInput.addEventListener("change", syncTapSummary);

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
      var merchantInput = document.querySelector("#tap-merchant");
      var amountInput = document.querySelector("#tap-amount");
      var merchant = merchantInput ? merchantInput.value : "Quality Supermarket";
      var amount = Number(amountInput ? amountInput.value : 12000);

      try {
        var result = await store.tap({
          merchant: merchant,
          amount: amount
        });
        renderAccount(result.account);
        if (resultText) resultText.textContent = result.message;
        var tapTxnId = $("[data-tap-txn-id]");
        if (tapTxnId && result.transaction) tapTxnId.textContent = result.transaction.id || "—";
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
  var qrRestartTimer = 0;
  var payIntent = null;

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
      setQrMessage("Invalid QR code", parsed.error);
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

    stopCamera();
    closeToggle("m-qr");

    var intent = {
      code: parsed.code,
      merchant: merchant || parsed.code,
      amount: parsed.amount || null
    };

    if (!currentUser) {
      sessionStorage.setItem("tapug_pending_pay", JSON.stringify(intent));
      showAuth();
      showToast("Please sign in, then continue to pay.");
      return;
    }

    openPayPage(intent);
  }

  function openPayPage(intent) {
    payIntent = intent;
    sessionStorage.setItem("tapug_pay_intent", JSON.stringify(intent));

    var payAmt = $("#pay-amt");
    var payMerchant = $("#pay-merchant");
    var payBalanceHint = $("#pay-balance-hint");
    var payError = $("#pay-error");

    if (payMerchant) payMerchant.textContent = intent.merchant;
    if (payAmt) {
      payAmt.value = intent.amount ? intent.amount : "";
      payAmt.disabled = false;
    }
    if (payBalanceHint) {
      payBalanceHint.textContent = currentUser
        ? "Balance: " + formatUGX(currentUser.balance)
        : "";
    }
    if (payError) payError.style.display = "none";

    location.hash = "#pay";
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
      }, 0);
    });
  }

  if (qrManual) {
    qrManual.addEventListener("submit", async function (event) {
      event.preventDefault();
      var codeInput = $("#q-code");
      var amountInput = $("#q-amt");
      var code = codeInput ? codeInput.value.trim().toUpperCase() : "";
      var amount = Number(amountInput ? amountInput.value : 0);

      if (!/^[A-Z0-9-]{4,32}$/.test(code)) {
        setFieldError("q-code", "Choose a valid merchant code.");
        return;
      }
      if (!Number.isFinite(amount) || amount < 100) {
        setFieldError("q-amt", "Enter a valid amount.");
        return;
      }

      var merchant = qrManual.getAttribute("data-merchant") || code;
      var intent = { code: code, merchant: merchant, amount: amount };

      if (!currentUser) {
        sessionStorage.setItem("tapug_pending_pay", JSON.stringify(intent));
        qrManual.reset();
        closeToggle("m-qr");
        showAuth();
        showToast("Please sign in, then continue to pay.");
        return;
      }

      openPayPage(intent);
      qrManual.reset();
      qrManual.setAttribute("data-merchant", "");
      closeToggle("m-qr");
    });
  }

  /* ---------- QR pay page ---------- */

  var payButton = $("#pay-button");
  var payCancel = $("#pay-cancel");
  var payAmt = $("#pay-amt");
  var payError = $("#pay-error");

  if (payButton) {
    payButton.addEventListener("click", async function () {
      if (!currentUser) {
        location.hash = "#dashboard";
        return;
      }
      if (!payIntent) {
        location.hash = "#dashboard";
        return;
      }

      var amount = Number(payAmt ? payAmt.value : 0);
      if (!Number.isFinite(amount) || amount < 100) {
        if (payError) {
          payError.textContent = "Enter a valid amount.";
          payError.style.display = "block";
        }
        return;
      }

      var methodEl = document.querySelector('input[name="pay-method"]:checked');
      var method = methodEl ? methodEl.value : "wallet";

      payButton.disabled = true;
      if (payError) payError.style.display = "none";

      try {
        var result = await store.qr({
          code: payIntent.code,
          amount: amount,
          merchant: payIntent.merchant,
          method: method
        });
        renderAccount(result.account);
        payIntent = null;
        sessionStorage.removeItem("tapug_pay_intent");
        closeToggle("m-qr");
        openResult({
          title: "Payment successful",
          message: result.message,
          transaction: result.transaction,
          proof: true
        });
        location.hash = "#dashboard";
      } catch (error) {
        if (payError) {
          payError.textContent =
            (error && error.message) ||
            "The payment could not be completed. You have not been charged.";
          payError.style.display = "block";
        }
      } finally {
        payButton.disabled = false;
      }
    });
  }

  if (payCancel) {
    payCancel.addEventListener("click", function () {
      payIntent = null;
      sessionStorage.removeItem("tapug_pay_intent");
      location.hash = "#dashboard";
    });
  }

  /* ---------- QR test generator ---------- */

  var genMerchant = $("#gen-merchant");
  var genAmt = $("#gen-amt");
  var genButton = $("#gen-button");
  var genQr = $("#gen-qr");
  var genQrImg = $("#gen-qr-img");
  var genQrLink = $("#gen-qr-link");

  if (genButton) {
    genButton.addEventListener("click", function () {
      var code = genMerchant ? genMerchant.value : "";
      var amount = genAmt ? genAmt.value : "";
      var link =
        location.origin +
        location.pathname +
        "#pay?merchant=" +
        encodeURIComponent(code) +
        (amount ? "&amount=" + encodeURIComponent(amount) : "");
      if (genQrImg) {
        genQrImg.src =
          "https://api.qrserver.com/v1/create-qr-code/?size=300x300&data=" +
          encodeURIComponent(link);
      }
      if (genQrLink) genQrLink.textContent = link;
      if (genQr) genQr.style.display = "block";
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
    if (location.hash === "#pay") location.hash = "#dashboard";
  });

  /* ---------- start ---------- */
  async function init() {
    store = await window.TapUGStore.create();
    setModePills();

    try {
      var restored = await store.restore();
      if (restored) {
        enterApp(restored);
        var pending = sessionStorage.getItem("tapug_pay_intent");
        if (pending) {
          try {
            var intent = JSON.parse(pending);
            openPayPage(intent);
          } catch (error) {
            /* Ignore malformed pending payment intent. */
          }
        } else if (location.hash.indexOf("#pay") === 0) {
          location.hash = "#dashboard";
        }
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
