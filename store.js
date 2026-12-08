/* ==========================================================================
   TapUG — store.js
   One data interface for the app, backed by either:
     • OnlineStore  — the Node API in server.js (real server-side balances)
     • LocalStore   — localStorage, used when the API is not reachable so the
                      demo still works when index.html is opened directly.

   Both stores expose the same promise-based methods, so app.js does not need
   to know which one is active.
   ========================================================================== */
(function () {
  "use strict";

  var USERS_KEY = "tapug_users";
  var TX_KEY = "tapug_transactions";
  var SESSION_KEY = "tapug_session";
  var DAY = 24 * 60 * 60 * 1000;
  var HOUR = 60 * 60 * 1000;

  var MERCHANTS = {
    "TUG-QSM-7731": "Quality Supermarket",
    "TUG-48213": "Campus Canteen",
    "TUG-CAFE-01": "Cafe Javas",
    "TUG-TAXI-01": "SafeBoda Ride",
    "TUG-KIKUUBO": "Kikuubo Market"
  };

  var BILL_TITLES = {
    electricity: "Electricity payment",
    water: "Water bill",
    internet: "Internet subscription",
    tv: "Television subscription",
    other: "Bill payment"
  };

  var DEMO_RECIPIENTS = {
    amina: "Amina Nakato (demo)",
    canteen: "Campus Canteen (demo)",
    rider: "SafeBoda rider (demo)"
  };

  var DEMO_AIRTIME = {
    mtn: { network: "MTN", phone: "0771 000 001" },
    airtel: { network: "Airtel", phone: "0701 000 002" },
    other: { network: "Other", phone: "0741 000 003" }
  };

  /* ------------------------------------------------------------------ *
   * Errors
   * ------------------------------------------------------------------ */
  class StoreError extends Error {
    constructor(message, status) {
      super(message);
      this.name = "StoreError";
      this.status = status || 0;
    }
  }

  /* ------------------------------------------------------------------ *
   * Helpers
   * ------------------------------------------------------------------ */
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

  function formatUGX(amount) {
    return new Intl.NumberFormat("en-UG").format(amount);
  }

  function makeId(prefix) {
    return (
      prefix +
      Date.now().toString(36) +
      Math.random().toString(36).slice(2, 8)
    );
  }

  function makeWalletId() {
    function block() {
      return String(Math.floor(1000 + Math.random() * 9000));
    }
    return "TUG-" + block() + "-" + block();
  }

  function makeReference(prefix) {
    function block() {
      return String(Math.floor(1000 + Math.random() * 9000));
    }
    return prefix + "-" + block() + "-" + block();
  }

  function monthYear() {
    try {
      return new Date().toLocaleString(undefined, {
        month: "short",
        year: "numeric"
      });
    } catch (error) {
      return String(new Date().getFullYear());
    }
  }

  function readJson(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      if (!raw) return fallback;
      return JSON.parse(raw);
    } catch (error) {
      return fallback;
    }
  }

  function writeJson(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (error) {
      /* Storage may be unavailable; the current page still works. */
    }
  }

  function csrfToken() {
    try {
      var match = document.cookie.match(/(?:^|;\s*)tapug_csrf=([^;]*)/);
      return match ? decodeURIComponent(match[1]) : "";
    } catch (error) {
      return "";
    }
  }

  function readSessionRaw() {
    try {
      return (
        localStorage.getItem(SESSION_KEY) ||
        sessionStorage.getItem(SESSION_KEY)
      );
    } catch (error) {
      return null;
    }
  }

  function writeSession(userId, remember) {
    var payload = JSON.stringify({ userId: userId, at: Date.now() });
    try {
      if (remember) {
        localStorage.setItem(SESSION_KEY, payload);
        sessionStorage.removeItem(SESSION_KEY);
      } else {
        sessionStorage.setItem(SESSION_KEY, payload);
        localStorage.removeItem(SESSION_KEY);
      }
    } catch (error) {
      /* Ignore. */
    }
  }

  function clearSession() {
    try {
      localStorage.removeItem(SESSION_KEY);
      sessionStorage.removeItem(SESSION_KEY);
    } catch (error) {
      /* Ignore. */
    }
  }

  /* ------------------------------------------------------------------ *
   * Password hashing (local mode only — the server uses scrypt)
   * ------------------------------------------------------------------ */
  function fallbackHash(text) {
    var h1 = 0xdeadbeef;
    var h2 = 0x41c6ce57;
    for (var i = 0; i < text.length; i++) {
      var ch = text.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 =
      Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^
      Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 =
      Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^
      Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (h2 >>> 0).toString(16) + (h1 >>> 0).toString(16);
  }

  async function hashPassword(password) {
    var salted = "tapug-demo::" + String(password);
    if (
      window.crypto &&
      window.crypto.subtle &&
      window.crypto.subtle.digest &&
      window.TextEncoder
    ) {
      try {
        var bytes = new TextEncoder().encode(salted);
        var digest = await window.crypto.subtle.digest("SHA-256", bytes);
        return (
          "sha256:" +
          Array.prototype.map
            .call(new Uint8Array(digest), function (byte) {
              return byte.toString(16).padStart(2, "0");
            })
            .join("")
        );
      } catch (error) {
        /* Fall through. */
      }
    }
    return "fallback:" + fallbackHash(salted);
  }

  /* ------------------------------------------------------------------ *
   * Local demo data
   * ------------------------------------------------------------------ */
  function makeTransaction(userId, data) {
    return {
      id: makeId("txn_"),
      userId: userId,
      dir: data.dir,
      status: data.status || "completed",
      title: data.title,
      amount: data.amount,
      date: data.date || new Date().toISOString(),
      method: data.method || "Wallet",
      reference: data.reference || makeReference("TP"),
      category: data.category || "payment",
      note: data.note || "",
      reason: data.reason || ""
    };
  }

  function sampleTransactions(userId, now) {
    return [
      makeTransaction(userId, {
        dir: "out",
        title: "Quality Supermarket",
        amount: 12000,
        date: new Date(now - 2 * HOUR).toISOString(),
        method: "MTN MoMo",
        reference: "TP-QSM-7731",
        category: "merchant"
      }),
      makeTransaction(userId, {
        dir: "out",
        title: "Mobile airtime",
        amount: 5000,
        date: new Date(now - 5 * HOUR).toISOString(),
        method: "Airtel Money",
        reference: "TP-AIR-2290",
        category: "airtime",
        note: "0771 000 001 (demo)"
      }),
      makeTransaction(userId, {
        dir: "in",
        title: "Received from Demo contact",
        amount: 50000,
        date: new Date(now - 20 * HOUR).toISOString(),
        method: "MTN MoMo",
        reference: "TP-RCV-1184",
        category: "transfer"
      }),
      makeTransaction(userId, {
        dir: "out",
        title: "Electricity payment",
        amount: 25000,
        date: new Date(now - 3 * DAY).toISOString(),
        method: "MTN MoMo",
        reference: "TP-BILL-6502",
        category: "bill",
        note: "DEMO-BILL-001"
      }),
      makeTransaction(userId, {
        dir: "in",
        title: "Top-up from MTN MoMo",
        amount: 100000,
        date: new Date(now - 20 * DAY).toISOString(),
        method: "MTN MoMo",
        reference: "TOP-8831",
        category: "topup"
      }),
      makeTransaction(userId, {
        dir: "in",
        title: "Opening demo balance",
        amount: 76500,
        date: new Date(now - 40 * DAY).toISOString(),
        method: "Wallet",
        reference: "TUG-OPENING",
        category: "opening"
      })
    ];
  }

  function publicUser(user) {
    return {
      id: user.id,
      name: user.name,
      phone: user.phone,
      email: user.email,
      walletId: user.walletId,
      since: user.since,
      balance: user.balance
    };
  }

  function accountFrom(user, transactions) {
    return {
      user: publicUser(user),
      transactions: transactions
        .filter(function (item) {
          return item.userId === user.id;
        })
        .sort(function (a, b) {
          return String(b.date).localeCompare(String(a.date));
        })
        .map(function (item) {
          var copy = Object.assign({}, item);
          delete copy.userId;
          return copy;
        })
    };
  }

  /* ------------------------------------------------------------------ *
   * OnlineStore — talks to server.js
   * ------------------------------------------------------------------ */
  class OnlineStore {
    constructor() {
      this.mode = "online";
    }

    async request(path, options) {
      options = options || {};
      var response;
      try {
        response = await fetch(path, {
          method: options.method || "GET",
          headers: Object.assign(
            {
              Accept: "application/json",
              "Content-Type": "application/json",
              "X-TapUG-CSRF": csrfToken()
            },
            options.headers || {}
          ),
          credentials: "same-origin",
          body:
            options.body === undefined
              ? undefined
              : JSON.stringify(options.body)
        });
      } catch (error) {
        throw new StoreError(
          "The TapUG server is not reachable. Start it with “node server.js”.",
          0
        );
      }

      var data = null;
      try {
        data = await response.json();
      } catch (error) {
        data = null;
      }

      if (!response.ok) {
        throw new StoreError(
          (data && data.error) || "Something went wrong. Please try again.",
          response.status
        );
      }

      return data || {};
    }

    async restore() {
      try {
        var data = await this.request("/api/me");
        return data.account || null;
      } catch (error) {
        if (error.status === 401) return null;
        throw error;
      }
    }

    async login(payload) {
      var data = await this.request("/api/auth/login", {
        method: "POST",
        body: {
          identity: payload.identity,
          password: payload.password,
          remember: Boolean(payload.remember)
        }
      });
      return data.account;
    }

    async register(payload) {
      var data = await this.request("/api/auth/register", {
        method: "POST",
        body: {
          phone: payload.phone,
          email: payload.email,
          password: payload.password
        }
      });
      return data.account;
    }

    async logout() {
      try {
        await this.request("/api/auth/logout", { method: "POST", body: {} });
      } catch (error) {
        /* Signing out locally should work even if the server is down. */
      }
    }

    async me() {
      var data = await this.request("/api/me");
      return data.account;
    }

    async topup(payload) {
      return this.request("/api/wallet/topup", {
        method: "POST",
        body: { amount: payload.amount, method: payload.method }
      });
    }

    async send(payload) {
      return this.request("/api/wallet/send", {
        method: "POST",
        body: {
          recipient: payload.recipient,
          amount: payload.amount,
          from: payload.from
        }
      });
    }

    async tap(payload) {
      return this.request("/api/payments/tap", {
        method: "POST",
        body: {
          merchant: payload.merchant,
          amount: payload.amount,
          method: payload.method
        }
      });
    }

    async withdraw(payload) {
      return this.request("/api/wallet/withdraw", {
        method: "POST",
        body: {
          method: payload.method,
          amount: payload.amount,
          destination: payload.destination
        }
      });
    }

    async bill(payload) {
      return this.request("/api/payments/bill", {
        method: "POST",
        body: {
          category: payload.category,
          amount: payload.amount,
          method: payload.method
        }
      });
    }

    async airtime(payload) {
      return this.request("/api/payments/airtime", {
        method: "POST",
        body: {
          network: payload.network,
          amount: payload.amount
        }
      });
    }

    async qr(payload) {
      return this.request("/api/payments/qr", {
        method: "POST",
        body: {
          code: payload.code,
          amount: payload.amount,
          merchant: payload.merchant || "",
          method: payload.method || "wallet"
        }
      });
    }

    async updateProfile(payload) {
      var data = await this.request("/api/me", {
        method: "PATCH",
        body: { phone: payload.phone, email: payload.email }
      });
      return data.account;
    }

    async changePassword(payload) {
      return this.request("/api/me/password", {
        method: "POST",
        body: { current: payload.current, next: payload.next }
      });
    }

    async users() {
      var data = await this.request("/api/users");
      return data.users || [];
    }

    async setPin(payload) {
      return this.request("/api/me/pin", {
        method: "POST",
        body: { pin: payload.pin }
      });
    }

    async transfer(payload) {
      var idempotencyKey =
        String(payload.idempotencyKey || "") ||
        "p2p-" +
          Date.now().toString(36) +
          "-" +
          Math.floor(Math.random() * 1000000).toString(36);
      return this.request("/api/transfers", {
        method: "POST",
        headers: { "Idempotency-Key": idempotencyKey },
        body: {
          recipient: payload.recipient,
          amount: payload.amount,
          pin: payload.pin,
          idempotencyKey: idempotencyKey
        }
      });
    }

    async wsToken() {
      var data = await this.request("/api/ws/token");
      return data.token;
    }

    async resolveMerchant(code) {
      try {
        var data = await this.request(
          "/api/merchants/" + encodeURIComponent(code)
        );
        return data.merchant || null;
      } catch (error) {
        return null;
      }
    }
  }

  /* ------------------------------------------------------------------ *
   * LocalStore — localStorage fallback
   * ------------------------------------------------------------------ */
  class LocalStore {
    constructor() {
      this.mode = "offline";
      this.ready = null;
    }

    async ensure() {
      if (this.ready) return this.ready;

      this.ready = (async () => {
        var users = readJson(USERS_KEY, []);
        var transactions = readJson(TX_KEY, []);
        var changed = false;

        var hasDemo = users.some(function (user) {
          return user.id === "demo-paul";
        });

        if (!hasDemo) {
          users.unshift({
            id: "demo-paul",
            name: "Demo user",
            phone: "0757 333 110",
            email: "demo@example.com",
            passwordHash: await hashPassword("tapug1234"),
            walletId: "TUG-0042-7781",
            since: "Jan 2026",
            balance: 184500,
            createdAt: new Date().toISOString()
          });
          changed = true;
        }

        users.forEach(function (user) {
          if (user.name === "Paul") {
            user.name = "Demo user";
            changed = true;
          }
          if (String(user.email).toLowerCase() === "paul@example.com") {
            user.email = "demo@example.com";
            changed = true;
          }
          if (typeof user.balance !== "number") {
            user.balance = 184500;
            changed = true;
          }
          if (!user.walletId) {
            user.walletId = makeWalletId();
            changed = true;
          }
          if (!user.since) {
            user.since = "Jan 2026";
            changed = true;
          }
          var hasHistory = transactions.some(function (item) {
            return item.userId === user.id;
          });
          if (!hasHistory) {
            transactions = transactions.concat(
              sampleTransactions(user.id, Date.now())
            );
            changed = true;
          }
        });

        if (changed) {
          writeJson(USERS_KEY, users);
          writeJson(TX_KEY, transactions);
        }

        return true;
      })();

      return this.ready;
    }

    readUsers() {
      return readJson(USERS_KEY, []);
    }

    readTransactions() {
      return readJson(TX_KEY, []);
    }

    sessionUser() {
      var raw = readSessionRaw();
      if (!raw) return null;
      var session;
      try {
        session = JSON.parse(raw);
      } catch (error) {
        return null;
      }
      if (!session || !session.userId) return null;
      return (
        this.readUsers().find(function (user) {
          return user.id === session.userId;
        }) || null
      );
    }

    requireUser() {
      var user = this.sessionUser();
      if (!user) {
        throw new StoreError(
          "Your session has expired. Please sign in again.",
          401
        );
      }
      return user;
    }

    account(user) {
      return accountFrom(user, this.readTransactions());
    }

    findByIdentity(identity) {
      var raw = String(identity || "").trim().toLowerCase();
      var phone = normalizePhone(raw);
      return this.readUsers().find(function (user) {
        return (
          String(user.email || "").toLowerCase() === raw ||
          (phone && normalizePhone(user.phone) === phone)
        );
      });
    }

    addTransaction(user, data) {
      var users = this.readUsers();
      var stored = users.find(function (item) {
        return item.id === user.id;
      });
      if (!stored) {
        throw new StoreError("Account not found. Please sign in again.", 401);
      }

      var entry = makeTransaction(stored.id, data);
      if (entry.status === "completed") {
        stored.balance += entry.dir === "in" ? entry.amount : -entry.amount;
      }

      var transactions = this.readTransactions();
      transactions.push(entry);
      writeJson(USERS_KEY, users);
      writeJson(TX_KEY, transactions);

      return { user: stored, entry: entry };
    }

    async restore() {
      await this.ensure();
      var user = this.sessionUser();
      if (!user) {
        clearSession();
        return null;
      }
      return this.account(user);
    }

    async login(payload) {
      await this.ensure();
      var user = this.findByIdentity(payload.identity);
      if (!user) {
        throw new StoreError(
          "We couldn't find an account with those details. Check your phone number, email and password, then try again.",
          401
        );
      }
      var hash = await hashPassword(payload.password);
      if (hash !== user.passwordHash) {
        throw new StoreError(
          "We couldn't find an account with those details. Check your phone number, email and password, then try again.",
          401
        );
      }
      writeSession(user.id, payload.remember !== false);
      return this.account(user);
    }

    async register(payload) {
      await this.ensure();

      var phone = normalizePhone(payload.phone);
      var email = String(payload.email || "").trim().toLowerCase();
      var password = String(payload.password || "");

      if (!/^07\d{8}$/.test(phone)) {
        throw new StoreError(
          "Use a Ugandan mobile number, for example 0771 234 567.",
          400
        );
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
        throw new StoreError("Enter a valid email address.", 400);
      }
      if (password.length < 8) {
        throw new StoreError("Use at least 8 characters for your password.", 400);
      }

      var users = this.readUsers();
      if (
        users.some(function (user) {
          return normalizePhone(user.phone) === phone;
        })
      ) {
        throw new StoreError(
          "An account with this phone number already exists.",
          409
        );
      }
      if (
        users.some(function (user) {
          return String(user.email).toLowerCase() === email;
        })
      ) {
        throw new StoreError("An account with this email already exists.", 409);
      }

      var walletId = makeWalletId();
      while (
        users.some(function (user) {
          return user.walletId === walletId;
        })
      ) {
        walletId = makeWalletId();
      }

      var user = {
        id: makeId("u_"),
        name: "Demo user",
        phone: formatPhone(phone),
        email: email,
        passwordHash: await hashPassword(password),
        walletId: walletId,
        since: monthYear(),
        balance: 0,
        createdAt: new Date().toISOString()
      };

      users.push(user);
      var transactions = this.readTransactions().concat(
        sampleTransactions(user.id, Date.now())
      );
      writeJson(USERS_KEY, users);
      writeJson(TX_KEY, transactions);
      writeSession(user.id, true);

      return this.account(user);
    }

    async logout() {
      clearSession();
    }

    async me() {
      await this.ensure();
      return this.account(this.requireUser());
    }

    async topup(payload) {
      await this.ensure();
      var user = this.requireUser();
      var amount = Math.round(Number(payload.amount));

      if (!Number.isFinite(amount) || amount < 1000 || amount > 5000000) {
        throw new StoreError(
          "Enter an amount between UGX 1,000 and UGX 5,000,000.",
          400
        );
      }

      var method =
        String(payload.method || "").toLowerCase() === "airtel"
          ? "Airtel Money"
          : String(payload.method || "").toLowerCase() === "bank"
            ? "Bank Card (demo)"
            : "MTN MoMo";

      var result = this.addTransaction(user, {
        dir: "in",
        title: "Top-up from " + method,
        amount: amount,
        method: method,
        category: "topup",
        reference: makeReference("TOP")
      });

      return {
        account: this.account(result.user),
        transaction: result.entry,
        message: "UGX " + formatUGX(amount) + " added to your wallet."
      };
    }

    async send(payload) {
      await this.ensure();
      var user = this.requireUser();
      var amount = Math.round(Number(payload.amount));
      var recipient = DEMO_RECIPIENTS[String(payload.recipient || "").toLowerCase()];

      if (!recipient) {
        throw new StoreError(
          "Choose a fictional demo recipient from the list.",
          400
        );
      }
      if (!Number.isFinite(amount) || amount < 500 || amount > 1000000) {
        throw new StoreError(
          "Enter an amount between UGX 500 and UGX 1,000,000.",
          400
        );
      }
      if (user.balance < amount) {
        throw new StoreError(
          "Insufficient balance. Add money before trying again.",
          402
        );
      }

      var method =
        String(payload.from || "").toLowerCase() === "airtel"
          ? "Airtel Money"
          : String(payload.from || "").toLowerCase() === "mtn"
            ? "MTN MoMo"
            : String(payload.from || "").toLowerCase() === "bank"
              ? "Bank Card (demo)"
              : "Wallet";

      var result = this.addTransaction(user, {
        dir: "out",
        title: "Sent to " + recipient,
        amount: amount,
        method: method,
        category: "transfer",
        reference: makeReference("SND"),
        note: "Simulated demo transfer"
      });

      return {
        account: this.account(result.user),
        transaction: result.entry,
        message: "UGX " + formatUGX(amount) + " sent to " + recipient + "."
      };
    }

    async tap(payload) {
      await this.ensure();
      var user = this.requireUser();
      var amount = Math.round(Number(payload.amount));
      var requestedMerchant = String(payload.merchant || "").trim().slice(0, 80);
      var merchantKey =
        Object.keys(MERCHANTS).find(
          function (key) {
            return MERCHANTS[key] === requestedMerchant;
          }
        ) || requestedMerchant;
      var merchant = MERCHANTS[merchantKey] || "Quality Supermarket (demo)";

      if (!Number.isFinite(amount) || amount < 500 || amount > 5000000) {
        throw new StoreError("The payment amount is not valid.", 400);
      }
      if (user.balance < amount) {
        throw new StoreError(
          "Insufficient balance. Add money before trying again.",
          402
        );
      }

      var result = this.addTransaction(user, {
        dir: "out",
        title: merchant,
        amount: amount,
        method: "Wallet",
        category: "merchant",
        reference: makeReference("TAP"),
        note: "Contactless payment"
      });

      return {
        account: this.account(result.user),
        transaction: result.entry,
        message: "UGX " + formatUGX(amount) + " paid to " + merchant + "."
      };
    }

    async bill(payload) {
      await this.ensure();
      var user = this.requireUser();
      var category = String(payload.category || "other").toLowerCase();
      var title = BILL_TITLES[category] || BILL_TITLES.other;
      var amount = Math.round(Number(payload.amount));

      if (!Number.isFinite(amount) || amount < 1000 || amount > 2000000) {
        throw new StoreError(
          "Enter an amount between UGX 1,000 and UGX 2,000,000.",
          400
        );
      }
      if (user.balance < amount) {
        throw new StoreError(
          "Insufficient balance. Add money before trying again.",
          402
        );
      }

      var method =
        String(payload.method || "").toLowerCase() === "airtel"
          ? "Airtel Money"
          : String(payload.method || "").toLowerCase() === "mtn"
            ? "MTN MoMo"
            : "Wallet";

      var result = this.addTransaction(user, {
        dir: "out",
        title: title,
        amount: amount,
        method: method,
        category: "bill",
        reference: makeReference("BILL"),
        note: "Simulated demo bill payment"
      });

      return {
        account: this.account(result.user),
        transaction: result.entry,
        message: title + " of UGX " + formatUGX(amount) + " completed."
      };
    }

    async airtime(payload) {
      await this.ensure();
      var user = this.requireUser();
      var demo = DEMO_AIRTIME[String(payload.network || "").toLowerCase()];
      var amount = Math.round(Number(payload.amount));

      if (!demo) {
        throw new StoreError(
          "Choose a fictional demo network from the list.",
          400
        );
      }
      if (!Number.isFinite(amount) || amount < 500 || amount > 500000) {
        throw new StoreError(
          "Enter an amount between UGX 500 and UGX 500,000.",
          400
        );
      }
      if (user.balance < amount) {
        throw new StoreError(
          "Insufficient balance. Add money before trying again.",
          402
        );
      }

      var result = this.addTransaction(user, {
        dir: "out",
        title: "Mobile airtime",
        amount: amount,
        method: demo.network + " airtime",
        category: "airtime",
        reference: makeReference("AIR"),
        note: demo.phone + " (demo)"
      });

      return {
        account: this.account(result.user),
        transaction: result.entry,
        message:
          "UGX " +
          formatUGX(amount) +
          " simulated airtime for " +
          demo.phone +
          " (" +
          demo.network +
          " demo)."
      };
    }

    async withdraw(payload) {
      await this.ensure();
      var user = this.requireUser();
      var amount = Math.round(Number(payload.amount));
      var methodKey = String(payload.method || "").toLowerCase();
      var method =
        methodKey === "airtel" ? "Airtel Money" : methodKey === "bank" ? "Bank" : "MTN MoMo";

      if (!["mtn", "airtel", "bank"].includes(methodKey)) {
        throw new StoreError(
          "Choose a demo withdrawal method: MTN MoMo, Airtel Money or bank.",
          400
        );
      }
      if (!Number.isFinite(amount) || amount < 500 || amount > 1000000) {
        throw new StoreError("Enter an amount between UGX 500 and UGX 1,000,000.", 400);
      }
      if (user.balance < amount) {
        throw new StoreError(
          "Insufficient balance. Add money before trying again.",
          402
        );
      }

      var result = this.addTransaction(user, {
        dir: "out",
        title: "Withdrawal to " + method,
        amount: amount,
        method: method,
        category: "withdraw",
        reference: makeReference("WDR"),
        note: "Simulated demo withdrawal"
      });

      return {
        account: this.account(result.user),
        transaction: result.entry,
        message:
          "UGX " + formatUGX(amount) + " simulated withdrawal via " + method + " completed."
      };
    }

    async qr(payload) {
      await this.ensure();
      var user = this.requireUser();
      var code = String(payload.code || "").trim().toUpperCase();
      var amount = Math.round(Number(payload.amount));
      var method = String(payload.method || "wallet").toLowerCase();

      if (!/^[A-Z0-9-]{4,32}$/.test(code) || !MERCHANTS[code]) {
        throw new StoreError(
          "This is not one of the fictional demo merchant codes. Choose one from the list.",
          400
        );
      }
      if (!Number.isFinite(amount) || amount < 500 || amount > 5000000) {
        throw new StoreError(
          "Enter an amount between UGX 500 and UGX 5,000,000.",
          400
        );
      }
      if (user.balance < amount) {
        throw new StoreError(
          "Insufficient balance. Add money before trying again.",
          402
        );
      }

      var merchantName = MERCHANTS[code];
      var methodLabel =
        method === "mtn"
          ? "MTN MoMo"
          : method === "airtel"
            ? "Airtel Money"
            : method === "bank"
              ? "Bank Card (demo)"
              : "Wallet";

      var result = this.addTransaction(user, {
        dir: "out",
        title: merchantName,
        amount: amount,
        method: methodLabel,
        category: "merchant",
        reference: code,
        note: "QR payment via " + methodLabel
      });

      return {
        account: this.account(result.user),
        transaction: result.entry,
        merchant: merchantName,
        message:
          "UGX " +
          formatUGX(amount) +
          " paid to " +
          merchantName +
          "."
      };
    }

    async updateProfile(payload) {
      await this.ensure();
      var user = this.requireUser();
      var phone = normalizePhone(payload.phone);
      var email = String(payload.email || "").trim().toLowerCase();

      if (!/^07\d{8}$/.test(phone)) {
        throw new StoreError(
          "Use a demo phone number like 0771 234 567.",
          400
        );
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
        throw new StoreError("Enter a valid email address.", 400);
      }

      var users = this.readUsers();
      var stored = users.find(function (item) {
        return item.id === user.id;
      });
      if (!stored) {
        throw new StoreError("Account not found. Please sign in again.", 401);
      }
      if (
        users.some(function (item) {
          return (
            item.id !== stored.id &&
            normalizePhone(item.phone) === phone
          );
        })
      ) {
        throw new StoreError(
          "That phone number is already used by another account.",
          409
        );
      }
      if (
        users.some(function (item) {
          return (
            item.id !== stored.id &&
            String(item.email).toLowerCase() === email
          );
        })
      ) {
        throw new StoreError(
          "That email is already used by another account.",
          409
        );
      }

      stored.name = "Demo user";
      stored.phone = formatPhone(phone);
      stored.email = email;
      writeJson(USERS_KEY, users);
      return this.account(stored);
    }

    async changePassword(payload) {
      await this.ensure();
      var user = this.requireUser();
      var currentHash = await hashPassword(payload.current || "");
      var next = String(payload.next || "");

      if (currentHash !== user.passwordHash) {
        throw new StoreError("That is not your current password.", 400);
      }
      if (next.length < 8) {
        throw new StoreError(
          "Use at least 8 characters for the new password.",
          400
        );
      }
      if (payload.current === next) {
        throw new StoreError(
          "Choose a password that is different from your old one.",
          400
        );
      }

      var users = this.readUsers();
      var stored = users.find(function (item) {
        return item.id === user.id;
      });
      if (!stored) {
        throw new StoreError("Account not found. Please sign in again.", 401);
      }
      stored.passwordHash = await hashPassword(next);
      writeJson(USERS_KEY, users);
      return { ok: true };
    }

    async resolveMerchant(code) {
      return MERCHANTS[String(code || "").toUpperCase()] || null;
    }
  }

  /* ------------------------------------------------------------------ *
   * Factory
   * ------------------------------------------------------------------ */
  async function create() {
    try {
      var controller =
        typeof AbortController !== "undefined" ? new AbortController() : null;
      var timer = controller
        ? setTimeout(function () {
            controller.abort();
          }, 1500)
        : null;

      var response = await fetch("/api/health", {
        method: "GET",
        headers: { Accept: "application/json" },
        credentials: "same-origin",
        signal: controller ? controller.signal : undefined
      });
      if (timer) clearTimeout(timer);

      if (response.ok) {
        var data = await response.json().catch(function () {
          return null;
        });
        if (data && data.ok) return new OnlineStore();
      }
    } catch (error) {
      /* Fall back to localStorage. */
    }
    return new LocalStore();
  }

  window.TapUGStore = {
    create: create,
    StoreError: StoreError,
    MERCHANTS: MERCHANTS,
    normalizePhone: normalizePhone,
    formatPhone: formatPhone,
    formatUGX: formatUGX
  };
})();
