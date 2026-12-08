#!/usr/bin/env node
/* ==========================================================================
   TapUG — server.js
   Zero-dependency demo backend for the TapUG wallet UI.

   Run:   node server.js          (or npm start)
   Open:  http://localhost:3000

   Accounts, balances, sessions and transactions are stored in data/db.json.
   This is a demo: money is simulated and never leaves the machine.
   ========================================================================== */
"use strict";

const http = require("node:http");
const https = require("node:https");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const { WebSocketServer } = require("ws");

const ROOT = __dirname;
const DATA_DIR = process.env.TAPUG_DATA_DIR
  ? path.resolve(process.env.TAPUG_DATA_DIR)
  : path.join(ROOT, "data");
const DB_FILE = path.join(DATA_DIR, "db.json");
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "0.0.0.0";
const FORCE_SECURE =
  process.env.TAPUG_SECURE_COOKIES === "1" ||
  process.env.NODE_ENV === "production";
const REQUIRE_HTTPS = process.env.TAPUG_REQUIRE_HTTPS === "1" || FORCE_SECURE;
const CSRF_HEADER = "x-tapug-csrf";
const CSRF_COOKIE = "tapug_csrf";

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "same-origin",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Permissions-Policy": "camera=(self), microphone=(), geolocation=(), payment=(), usb=()",
  "Content-Security-Policy": [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https://api.qrserver.com",
    "media-src 'self' blob:",
    "connect-src 'self'"
  ].join("; ")
};

const RATE_LIMITS = {
  "POST /api/auth/login": { windowMs: 10 * 60 * 1000, max: 12 },
  "POST /api/auth/register": { windowMs: 60 * 60 * 1000, max: 8 },
  "POST /api/me/password": { windowMs: 60 * 60 * 1000, max: 8 },
  "POST /api/wallet/topup": { windowMs: 60 * 60 * 1000, max: 30 },
  "POST /api/wallet/send": { windowMs: 60 * 60 * 1000, max: 30 },
  "POST /api/transfers": { windowMs: 60 * 60 * 1000, max: 10 },
  "POST /api/payments/tap": { windowMs: 60 * 60 * 1000, max: 30 },
  "POST /api/payments/bill": { windowMs: 60 * 60 * 1000, max: 30 },
  "POST /api/payments/airtime": { windowMs: 60 * 60 * 1000, max: 30 },
  "POST /api/payments/qr": { windowMs: 60 * 60 * 1000, max: 30 }
};
const rateBuckets = new Map();

let wss = null;

function broadcastToUser(userId, event) {
  if (!wss) return;
  wss.clients.forEach((client) => {
    if (client.userId === userId) {
      try {
        client.send(JSON.stringify(event));
      } catch (error) {}
    }
  });
}

const SESSION_TTL_REMEMBER = 30 * 24 * 60 * 60 * 1000; // 30 days
const SESSION_TTL_DEFAULT = 12 * 60 * 60 * 1000; // 12 hours
const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;

const MERCHANTS = {
  "TUG-QSM-7731": "Quality Supermarket",
  "TUG-48213": "Campus Canteen",
  "TUG-CAFE-01": "Cafe Javas",
  "TUG-TAXI-01": "SafeBoda Ride",
  "TUG-KIKUUBO": "Kikuubo Market"
};

const BILL_TITLES = {
  electricity: "Electricity payment",
  water: "Water bill",
  internet: "Internet subscription",
  tv: "Television subscription",
  other: "Bill payment"
};

/* The demo never accepts free-text people or account numbers. These fictional
   presets are the only values that can appear in a transfer, bill or airtime. */
const DEMO_RECIPIENTS = {
  amina: "Amina Nakato (demo)",
  canteen: "Campus Canteen (demo)",
  rider: "SafeBoda rider (demo)"
};

const DEMO_AIRTIME = {
  mtn: { network: "MTN", phone: "0771 000 001" },
  airtel: { network: "Airtel", phone: "0701 000 002" },
  other: { network: "Other", phone: "0741 000 003" }
};

/* ------------------------------------------------------------------ *
 * Small utilities
 * ------------------------------------------------------------------ */
class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function badRequest(message) {
  return new HttpError(400, message);
}
function unauthorized(message) {
  return new HttpError(401, message);
}
function notFound(message) {
  return new HttpError(404, message);
}
function conflict(message) {
  return new HttpError(409, message);
}
function paymentRequired(message) {
  return new HttpError(402, message);
}

function randomId(prefix) {
  return prefix + crypto.randomBytes(9).toString("base64url");
}

function randomDigits(length) {
  let out = "";
  for (let i = 0; i < length; i++) out += crypto.randomInt(0, 10);
  return out;
}

function makeWalletId() {
  return "TUG-" + randomDigits(4) + "-" + randomDigits(4);
}

function generateUniqueMerchantCode() {
  let code;
  do {
    code = "TUG-" + randomDigits(6);
  } while (db.users.some((user) => user.merchantCode === code));
  return code;
}

function makeReference(prefix) {
  return prefix + "-" + randomDigits(4) + "-" + randomDigits(4);
}

function normalizePhone(value) {
  const digits = String(value || "").replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("256")) {
    return "0" + digits.slice(3);
  }
  return digits;
}

function formatPhone(value) {
  const digits = normalizePhone(value);
  if (digits.length === 10 && digits.startsWith("0")) {
    return digits.slice(0, 4) + " " + digits.slice(4, 7) + " " + digits.slice(7);
  }
  return String(value || "").trim();
}

function monthYear() {
  return new Date().toLocaleString("en-GB", {
    month: "short",
    year: "numeric"
  });
}

function parseAmount(value, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  const amount = Math.round(number);
  if (amount < min || amount > max) return null;
  return amount;
}

function formatUGX(amount) {
  return new Intl.NumberFormat("en-UG").format(amount);
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(String(password), salt, 64).toString("hex");
  return "scrypt:" + salt + ":" + hash;
}

function verifyPassword(password, stored) {
  try {
    const parts = String(stored || "").split(":");
    if (parts.length !== 3 || parts[0] !== "scrypt") return false;
    const expected = Buffer.from(parts[2], "hex");
    const actual = crypto.scryptSync(String(password), parts[1], 64);
    return (
      actual.length === expected.length &&
      crypto.timingSafeEqual(actual, expected)
    );
  } catch (error) {
    return false;
  }
}

function verifyPin(user, pin) {
  if (!user.pinHash) {
    return {
      ok: false,
      error:
        "Set a payment PIN from Security first, then send money to another person."
    };
  }
  if (!verifyPassword(pin, user.pinHash)) {
    return { ok: false, error: "That is not your payment PIN." };
  }
  return { ok: true };
}

/* ------------------------------------------------------------------ *
 * Database
 * ------------------------------------------------------------------ */
let db = { users: [], transactions: [], sessions: {}, idempotency: {} };

function transaction(userId, data) {
  return {
    id: randomId("txn_"),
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
    transaction(userId, {
      dir: "out",
      title: "Quality Supermarket",
      amount: 12000,
      date: new Date(now - 2 * HOUR).toISOString(),
      method: "MTN MoMo",
      reference: "TP-QSM-7731",
      category: "merchant"
    }),
    transaction(userId, {
      dir: "out",
      title: "Mobile airtime",
      amount: 5000,
      date: new Date(now - 5 * HOUR).toISOString(),
      method: "Airtel Money",
      reference: "TP-AIR-2290",
      category: "airtime",
      note: "0771 000 001 (demo)"
    }),
    transaction(userId, {
      dir: "in",
      title: "Received from Demo contact",
      amount: 50000,
      date: new Date(now - 20 * HOUR).toISOString(),
      method: "MTN MoMo",
      reference: "TP-RCV-1184",
      category: "transfer"
    }),
    transaction(userId, {
      dir: "out",
      title: "Electricity payment",
      amount: 25000,
      date: new Date(now - 3 * DAY).toISOString(),
      method: "MTN MoMo",
      reference: "TP-BILL-6502",
      category: "bill",
      note: "DEMO-BILL-001"
    }),
    transaction(userId, {
      dir: "in",
      title: "Top-up from MTN MoMo",
      amount: 100000,
      date: new Date(now - 20 * DAY).toISOString(),
      method: "MTN MoMo",
      reference: "TOP-8831",
      category: "topup"
    }),
    transaction(userId, {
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

function seedDatabase() {
  const demo = {
    id: "demo-paul",
    name: "Demo user",
    phone: "0757 333 110",
    email: "demo@example.com",
    passwordHash: hashPassword("tapug1234"),
    walletId: "TUG-0042-7781",
    since: "Jan 2026",
    balance: 184500,
    pinHash: hashPassword("1234"),
    merchantCode: "TUG-004277",
    acceptPayments: true,
    createdAt: new Date().toISOString()
  };
  db = {
    users: [demo],
    transactions: sampleTransactions(demo.id, Date.now()),
    sessions: {},
    idempotency: {}
  };
}

function loadDatabase() {
  try {
    const raw = fs.readFileSync(DB_FILE, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && Array.isArray(parsed.users)) {
      db = {
        users: parsed.users,
        transactions: Array.isArray(parsed.transactions)
          ? parsed.transactions
          : [],
        sessions:
          parsed.sessions && typeof parsed.sessions === "object"
            ? parsed.sessions
            : {},
        idempotency:
          parsed.idempotency && typeof parsed.idempotency === "object"
            ? parsed.idempotency
            : {}
      };

      /* Remove the old hard-coded personal-looking demo identity. */
      db.users.forEach((user) => {
        if (user.name === "Paul") user.name = "Demo user";
        if (String(user.email).toLowerCase() === "paul@example.com") {
          user.email = "demo@example.com";
        }
        if (typeof user.acceptPayments !== "boolean") {
          user.acceptPayments = false;
        }
        if (!user.merchantCode && user.acceptPayments) {
          user.merchantCode = generateUniqueMerchantCode();
        }
        if (!user.pinHash) user.pinHash = hashPassword("1234");
      });
      return;
    }
  } catch (error) {
    if (error.code !== "ENOENT") {
      console.warn("Could not read the database:", error.message);
    }
  }
  seedDatabase();
  saveDatabase();
}

function saveDatabase() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const temp = DB_FILE + ".tmp";
    fs.writeFileSync(temp, JSON.stringify(db, null, 2));
    fs.renameSync(temp, DB_FILE);
  } catch (error) {
    console.error("Could not save the database:", error.message);
  }
}

function pruneSessions() {
  const now = Date.now();
  let changed = false;
  Object.keys(db.sessions).forEach((token) => {
    if (!db.sessions[token] || db.sessions[token].expiresAt < now) {
      delete db.sessions[token];
      changed = true;
    }
  });
  return changed;
}

function createSession(userId, remember) {
  const token = crypto.randomBytes(32).toString("hex");
  const ttl = remember ? SESSION_TTL_REMEMBER : SESSION_TTL_DEFAULT;
  db.sessions[token] = {
    userId: userId,
    expiresAt: Date.now() + ttl,
    createdAt: Date.now()
  };
  pruneSessions();
  saveDatabase();
  return token;
}

function parseCookies(header) {
  const cookies = {};
  String(header || "")
    .split(";")
    .forEach((part) => {
      const index = part.indexOf("=");
      if (index < 0) return;
      const key = part.slice(0, index).trim();
      const value = part.slice(index + 1).trim();
      if (!key) return;
      try {
        cookies[key] = decodeURIComponent(value);
      } catch (error) {
        cookies[key] = value;
      }
    });
  return cookies;
}

function sessionFromRequest(req) {
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies.tapug_sid;
  if (!token) return null;

  const session = db.sessions[token];
  if (!session) return null;

  if (session.expiresAt < Date.now()) {
    delete db.sessions[token];
    saveDatabase();
    return null;
  }

  const user = db.users.find((item) => item.id === session.userId);
  if (!user) {
    delete db.sessions[token];
    saveDatabase();
    return null;
  }

  return { token: token, session: session, user: user };
}

function requireUser(req) {
  const session = sessionFromRequest(req);
  if (!session) {
    throw unauthorized("Your session has expired. Please sign in again.");
  }
  return session;
}

function isSecureRequest(req) {
  return (
    FORCE_SECURE ||
    Boolean(req.socket && req.socket.encrypted) ||
    req.headers["x-forwarded-proto"] === "https"
  );
}

function cookieAttributes(req, remember) {
  let attributes = "Path=/; SameSite=Lax";
  if (remember) {
    attributes += "; Max-Age=" + Math.floor(SESSION_TTL_REMEMBER / 1000);
  }
  if (isSecureRequest(req)) attributes += "; Secure";
  return attributes;
}

function setSessionCookies(req, res, token, remember) {
  const attributes = cookieAttributes(req, remember);
  const csrfToken = crypto.randomBytes(24).toString("hex");
  res.setHeader("Set-Cookie", [
    "tapug_sid=" + token + "; HttpOnly; " + attributes,
    "tapug_hint=1; " + attributes,
    "tapug_wss=" + token + "; SameSite=Lax; Path=/" + (isSecureRequest(req) ? "; Secure" : ""),
    CSRF_COOKIE + "=" + csrfToken + "; " + attributes
  ]);
}

function clearSessionCookies(res) {
  const base = "Path=/; SameSite=Lax; Max-Age=0";
  res.setHeader("Set-Cookie", [
    "tapug_sid=; HttpOnly; " + base,
    "tapug_hint=; " + base,
    "tapug_wss=; SameSite=Lax; Path=/; Max-Age=0",
    CSRF_COOKIE + "=; " + base
  ]);
}

function csrfTokenFromRequest(req) {
  const header = String(req.headers[CSRF_HEADER] || "");
  const cookie = parseCookies(req.headers.cookie)[CSRF_COOKIE] || "";
  return header && cookie && header === cookie;
}

function requireCsrf(req) {
  if (req.method === "GET" || req.method === "HEAD") return;
  if (!csrfTokenFromRequest(req)) {
    throw new HttpError(403, "Your session expired. Reload the page and try again.");
  }
}

function clientKey(req) {
  const forwarded = String(req.headers["x-forwarded-for"] || "");
  const address = forwarded.split(",")[0].trim();
  return address || (req.socket && req.socket.remoteAddress) || "unknown";
}

function enforceRateLimit(req, route) {
  const rule = RATE_LIMITS[route];
  if (!rule) return;

  const key = route + "|" + clientKey(req);
  const now = Date.now();
  const entry = rateBuckets.get(key) || { start: now, count: 0 };
  if (now - entry.start >= rule.windowMs) {
    entry.start = now;
    entry.count = 0;
  }
  entry.count += 1;
  rateBuckets.set(key, entry);

  if (rateBuckets.size > 2000) {
    for (const [bucketKey, value] of rateBuckets) {
      if (now - value.start >= value.windowMs) rateBuckets.delete(bucketKey);
    }
  }

  if (entry.count > rule.max) {
    const error = new HttpError(
      429,
      "Too many attempts. Please wait a few minutes and try again."
    );
    error.retryAfter = Math.ceil((rule.windowMs - (now - entry.start)) / 1000);
    throw error;
  }
}

/* ------------------------------------------------------------------ *
 * Account helpers
 * ------------------------------------------------------------------ */
function publicUser(user) {
  return {
    id: user.id,
    name: user.name,
    phone: user.phone,
    email: user.email,
    walletId: user.walletId,
    merchantCode: user.merchantCode || null,
    acceptPayments: Boolean(user.acceptPayments),
    since: user.since,
    balance: user.balance
  };
}

function accountFor(user) {
  return {
    user: publicUser(user),
    transactions: db.transactions
      .filter((item) => item.userId === user.id)
      .sort((a, b) => String(b.date).localeCompare(String(a.date)))
      .map((item) => {
        const copy = Object.assign({}, item);
        delete copy.userId;
        return copy;
      })
  };
}

function addTransaction(user, data) {
  const entry = transaction(user.id, data);
  if (entry.status === "completed") {
    if (entry.dir === "in") user.balance += entry.amount;
    else user.balance -= entry.amount;
  }
  db.transactions.push(entry);
  saveDatabase();
  return entry;
}

function findUserByIdentity(identity) {
  const raw = String(identity || "").trim().toLowerCase();
  const phone = normalizePhone(raw);
  return db.users.find(
    (user) =>
      String(user.email).toLowerCase() === raw ||
      (phone && normalizePhone(user.phone) === phone)
  );
}

function findUserByPhoneOrName(identity) {
  const raw = String(identity || "").trim().toLowerCase();
  const phone = normalizePhone(raw);
  if (!raw) return null;
  const byPhone = db.users.find(
    (user) => normalizePhone(user.phone) === phone
  );
  if (byPhone) return byPhone;
  const byName = db.users.find(
    (user) =>
      String(user.name || "").trim().toLowerCase() === raw ||
      String(user.name || "")
        .trim()
        .toLowerCase()
        .startsWith(raw)
  );
  if (byName) return byName;
  return null;
}

function findIdempotentReplay(key, userId) {
  const record = db.idempotency ? db.idempotency[key] : null;
  if (!record || record.userId !== userId) return null;
  if (record.status !== "completed") return null;
  const entry = db.transactions.find((item) => item.id === record.transactionId);
  return entry || null;
}

function storeIdempotency(key, userId, transactionId, status) {
  if (!key) return;
  db.idempotency[key] = {
    userId: userId,
    status: status || "completed",
    transactionId: transactionId || null,
    createdAt: new Date().toISOString()
  };
}

function addDemoHistory(user) {
  db.transactions.push(...sampleTransactions(user.id, Date.now()));
}

/* ------------------------------------------------------------------ *
 * HTTP helpers
 * ------------------------------------------------------------------ */
function sendJson(res, status, data, extraHeaders) {
  const body = JSON.stringify(data);
  res.writeHead(
    status,
    Object.assign(
      {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Length": Buffer.byteLength(body),
        "Cache-Control": "no-store",
        "Pragma": "no-cache"
      },
      SECURITY_HEADERS,
      extraHeaders || {}
    )
  );
  res.end(body);
}

function sendText(res, status, text, contentType) {
  res.writeHead(
    status,
    Object.assign(
      {
        "Content-Type": contentType || "text/plain; charset=utf-8",
        "Content-Length": Buffer.byteLength(text),
        "Cache-Control": "no-store"
      },
      SECURITY_HEADERS
    )
  );
  res.end(text);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    let size = 0;

    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > 1_000_000) {
        reject(new HttpError(413, "Request body is too large."));
        req.destroy();
        return;
      }
      raw += chunk;
    });

    req.on("end", () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (error) {
        reject(badRequest("The request body must be valid JSON."));
      }
    });

    req.on("error", reject);
  });
}

/* ------------------------------------------------------------------ *
 * Auth endpoints
 * ------------------------------------------------------------------ */
async function handleRegister(req, res) {
  const body = await readJson(req);

  const phone = normalizePhone(body.phone);
  const email = String(body.email || "").trim().toLowerCase();
  const password = String(body.password || "");

  if (!/^07\d{8}$/.test(phone)) {
    throw badRequest("Use a Ugandan mobile number, for example 0771 234 567.");
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    throw badRequest("Enter a valid email address.");
  }
  if (password.length < 8) {
    throw badRequest("Use at least 8 characters for your password.");
  }
  if (db.users.some((user) => normalizePhone(user.phone) === phone)) {
    throw conflict("An account with this phone number already exists.");
  }
  if (
    db.users.some(
      (user) => String(user.email).toLowerCase() === email
    )
  ) {
    throw conflict("An account with this email already exists.");
  }

  let walletId = makeWalletId();
  while (db.users.some((user) => user.walletId === walletId)) {
    walletId = makeWalletId();
  }

  const acceptPayments = Boolean(body.acceptPayments);
  const user = {
    id: randomId("u_"),
    name: "Demo user",
    phone: formatPhone(phone),
    email: email,
    passwordHash: hashPassword(password),
    walletId: walletId,
    merchantCode: acceptPayments ? generateUniqueMerchantCode() : null,
    acceptPayments: acceptPayments,
    since: monthYear(),
    balance: 0,
    createdAt: new Date().toISOString()
  };

  db.users.push(user);
  addDemoHistory(user);

  const token = createSession(user.id, true);
  saveDatabase();
  setSessionCookies(req, res, token, true);
  sendJson(res, 201, { account: accountFor(user) });
}

async function handleLogin(req, res) {
  const body = await readJson(req);
  const identity = String(body.identity || "").trim();
  const password = String(body.password || "");
  const remember = Boolean(body.remember);

  if (!identity || !password) {
    throw badRequest("Enter your phone number or email and your password.");
  }

  const user = findUserByIdentity(identity);
  if (!user || !verifyPassword(password, user.passwordHash)) {
    throw unauthorized(
      "We couldn't find an account with those details. Check your phone number, email and password, then try again."
    );
  }

  const token = createSession(user.id, remember);
  setSessionCookies(req, res, token, remember);
  sendJson(res, 200, { account: accountFor(user) });
}

function handleLogout(req, res) {
  const session = sessionFromRequest(req);
  if (session) {
    delete db.sessions[session.token];
    saveDatabase();
  }
  clearSessionCookies(res);
  sendJson(res, 200, { ok: true });
}

function handleMe(req, res) {
  const session = requireUser(req);
  sendJson(res, 200, { account: accountFor(session.user) });
}

async function handleUsers(req, res) {
  const session = requireUser(req);
  const users = db.users
    .filter((user) => user.id !== session.user.id)
    .map((user) => ({
      id: user.id,
      name: user.name,
      phone: user.phone,
      walletId: user.walletId
    }));
  sendJson(res, 200, { users: users });
}

async function handleProfileUpdate(req, res) {
  const session = requireUser(req);
  const body = await readJson(req);

  const phone = normalizePhone(body.phone);
  const email = String(body.email || "").trim().toLowerCase();

  if (!/^07\d{8}$/.test(phone)) {
    throw badRequest("Use a demo phone number like 0771 234 567.");
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    throw badRequest("Enter a valid email address.");
  }
  if (
    db.users.some(
      (user) =>
        user.id !== session.user.id &&
        normalizePhone(user.phone) === phone
    )
  ) {
    throw conflict("That phone number is already used by another account.");
  }
  if (
    db.users.some(
      (user) =>
        user.id !== session.user.id &&
        String(user.email).toLowerCase() === email
    )
  ) {
    throw conflict("That email is already used by another account.");
  }

  session.user.name = "Demo user";
  session.user.phone = formatPhone(phone);
  session.user.email = email;
  saveDatabase();
  sendJson(res, 200, { account: accountFor(session.user) });
}

async function handlePasswordChange(req, res) {
  const session = requireUser(req);
  const body = await readJson(req);
  const current = String(body.current || "");
  const next = String(body.next || "");

  if (!verifyPassword(current, session.user.passwordHash)) {
    throw badRequest("That is not your current password.");
  }
  if (next.length < 8) {
    throw badRequest("Use at least 8 characters for the new password.");
  }
  if (current === next) {
    throw badRequest("Choose a password that is different from your old one.");
  }

  session.user.passwordHash = hashPassword(next);
  saveDatabase();
  sendJson(res, 200, { ok: true });
}

async function handlePin(req, res) {
  const session = requireUser(req);
  const body = await readJson(req);
  const pin = String(body.pin || "");
  if (!/^\d{4,8}$/.test(pin)) {
    throw badRequest("Enter a valid 4 to 8 digit payment PIN.");
  }
  session.user.pinHash = hashPassword(pin);
  saveDatabase();
  sendJson(res, 200, { ok: true });
}

/* ------------------------------------------------------------------ *
 * Money endpoints
 * ------------------------------------------------------------------ */
async function handleTopUp(req, res) {
  const session = requireUser(req);
  const body = await readJson(req);
  const amount = parseAmount(body.amount, 1000, 5000000);
  if (amount === null) {
    throw badRequest(
      "Enter an amount between UGX 1,000 and UGX 5,000,000."
    );
  }

  const methodKey = String(body.method || "").toLowerCase();
  const method =
    methodKey === "airtel"
      ? "Airtel Money"
      : methodKey === "bank"
        ? "Bank Card (demo)"
        : "MTN MoMo";

  const entry = addTransaction(session.user, {
    dir: "in",
    title: "Top-up from " + method,
    amount: amount,
    method: method,
    category: "topup",
    reference: makeReference("TOP")
  });

  sendJson(res, 200, {
    account: accountFor(session.user),
    transaction: entry,
    message: "UGX " + formatUGX(amount) + " added to your wallet."
  });
}

async function handleWithdraw(req, res) {
  const session = requireUser(req);
  const body = await readJson(req);

  const methodKey = String(body.method || "").toLowerCase();
  const method =
    methodKey === "airtel"
      ? "Airtel Money"
      : methodKey === "bank"
        ? "Bank"
        : "MTN MoMo";

  const amount = parseAmount(body.amount, 500, 1000000);

  if (!["mtn", "airtel", "bank"].includes(methodKey)) {
    throw badRequest(
      "Choose a demo withdrawal method: MTN MoMo, Airtel Money or bank."
    );
  }
  if (amount === null) {
    throw badRequest("Enter an amount between UGX 500 and UGX 1,000,000.");
  }
  if (session.user.balance < amount) {
    throw paymentRequired(
      "Insufficient balance. Add money before trying again."
    );
  }

  const entry = addTransaction(session.user, {
    dir: "out",
    title: "Withdrawal to " + method,
    amount: amount,
    method: method,
    category: "withdraw",
    reference: makeReference("WDR"),
    note: "Simulated demo withdrawal"
  });

  sendJson(res, 200, {
    account: accountFor(session.user),
    transaction: entry,
    message:
      "UGX " + formatUGX(amount) + " simulated withdrawal via " + method + " completed."
  });
}

async function handleSend(req, res) {
  const session = requireUser(req);
  const body = await readJson(req);

  const recipientKey = String(body.recipient || "").toLowerCase();
  const recipient = DEMO_RECIPIENTS[recipientKey];
  const amount = parseAmount(body.amount, 500, 1000000);

  if (!recipient) {
    throw badRequest("Choose a fictional demo recipient from the list.");
  }
  if (amount === null) {
    throw badRequest("Enter an amount between UGX 500 and UGX 1,000,000.");
  }
  if (session.user.balance < amount) {
    throw paymentRequired(
      "Insufficient balance. Add money before trying again."
    );
  }

  const methodKey = String(body.from || "").toLowerCase();
  const method =
    methodKey === "airtel"
      ? "Airtel Money"
      : methodKey === "mtn"
        ? "MTN MoMo"
        : methodKey === "bank"
          ? "Bank Card (demo)"
          : "Wallet";

  const entry = addTransaction(session.user, {
    dir: "out",
    title: "Sent to " + recipient,
    amount: amount,
    method: method,
    category: "transfer",
    reference: makeReference("SND"),
    note: "Simulated demo transfer",
    reason: ""
  });

  sendJson(res, 200, {
    account: accountFor(session.user),
    transaction: entry,
    message:
      "UGX " + formatUGX(amount) + " sent to " + recipient + "."
  });
}

async function handleTransfer(req, res) {
  const session = requireUser(req);
  const body = await readJson(req);
  const idempotencyKey = String(
    req.headers["idempotency-key"] || body.idempotencyKey || ""
  ).trim();

  if (idempotencyKey) {
    const replay = findIdempotentReplay(idempotencyKey, session.user.id);
    if (replay) {
      sendJson(res, 200, {
        account: accountFor(session.user),
        transaction: replay,
        transfer: replay,
        idempotent: true,
        message:
          "UGX " +
          formatUGX(replay.amount) +
          " transfer was already completed. No money was sent twice."
      });
      return;
    }
  }

  const pinCheck = verifyPin(session.user, body.pin);
  if (!pinCheck.ok) {
    throw badRequest(pinCheck.error);
  }

  const recipient = findUserByPhoneOrName(body.recipient);
  if (!recipient) {
    throw badRequest(
      "We could not find that phone number or username. Ask the person to sign in on their own device first."
    );
  }
  if (recipient.id === session.user.id) {
    throw badRequest("You cannot send money to your own account.");
  }

  const amount = parseAmount(body.amount, 500, 5000000);
  if (amount === null) {
    throw badRequest("Enter an amount between UGX 500 and UGX 5,000,000.");
  }
  if (session.user.balance < amount) {
    throw paymentRequired("Insufficient balance. Add money before trying again.");
  }

  const debitEntry = transaction(session.user.id, {
    dir: "out",
    title: "Sent to " + recipient.name,
    amount: amount,
    method: "Wallet",
    category: "transfer",
    reference: makeReference("P2P"),
    note: "P2P transfer to " + recipient.phone
  });
  const creditEntry = transaction(recipient.id, {
    dir: "in",
    title: "Received from " + session.user.name,
    amount: amount,
    method: "Wallet",
    category: "transfer",
    reference: makeReference("P2P"),
    note: "P2P transfer from " + session.user.phone
  });

  /* Both sides are updated synchronously in one pass so the debit and the
   * credit are applied together and cannot be observed half-applied. */
  session.user.balance -= amount;
  recipient.balance += amount;
  db.transactions.push(debitEntry, creditEntry);
  saveDatabase();

  storeIdempotency(idempotencyKey, session.user.id, debitEntry.id);

  const event = {
    type: "transfer",
    transferId: debitEntry.id,
    direction: "out",
    from: {
      id: session.user.id,
      name: session.user.name,
      phone: session.user.phone
    },
    to: {
      id: recipient.id,
      name: recipient.name,
      phone: recipient.phone
    },
    amount: amount,
    reference: debitEntry.reference,
    note: "P2P transfer to " + recipient.phone,
    createdAt: debitEntry.date
  };
  broadcastToUser(recipient.id, event);

  sendJson(res, 200, {
    account: accountFor(session.user),
    transaction: debitEntry,
    transfer: event,
    recipient: publicUser(recipient),
    message:
      "UGX " + formatUGX(amount) + " sent to " + recipient.name + "."
  });
}

async function handleTapPayment(req, res) {
  const session = requireUser(req);
  const body = await readJson(req);

  const requestedMerchant = String(body.merchant || "").trim().slice(0, 80);
  const merchantKey =
    Object.keys(MERCHANTS).find(
      (key) => MERCHANTS[key] === requestedMerchant
    ) || requestedMerchant;
  const merchant = MERCHANTS[merchantKey] || "Quality Supermarket (demo)";
  const amount = parseAmount(body.amount, 500, 5000000);

  if (amount === null) {
    throw badRequest("The payment amount is not valid.");
  }
  if (session.user.balance < amount) {
    throw paymentRequired(
      "Insufficient balance. Add money before trying again."
    );
  }

  const entry = addTransaction(session.user, {
    dir: "out",
    title: merchant,
    amount: amount,
    method: "Wallet",
    category: "merchant",
    reference: makeReference("TAP"),
    note: "Contactless payment"
  });

  sendJson(res, 200, {
    account: accountFor(session.user),
    transaction: entry,
    message:
      "UGX " + formatUGX(amount) + " paid to " + merchant + "."
  });
}

async function handleBillPayment(req, res) {
  const session = requireUser(req);
  const body = await readJson(req);

  const category = String(body.category || "other").toLowerCase();
  const title = BILL_TITLES[category] || BILL_TITLES.other;
  const amount = parseAmount(body.amount, 1000, 2000000);

  if (amount === null) {
    throw badRequest("Enter an amount between UGX 1,000 and UGX 2,000,000.");
  }
  if (session.user.balance < amount) {
    throw paymentRequired(
      "Insufficient balance. Add money before trying again."
    );
  }

  const method =
    String(body.method || "").toLowerCase() === "airtel"
      ? "Airtel Money"
      : String(body.method || "").toLowerCase() === "mtn"
        ? "MTN MoMo"
        : "Wallet";

  const entry = addTransaction(session.user, {
    dir: "out",
    title: title,
    amount: amount,
    method: method,
    category: "bill",
    reference: makeReference("BILL"),
    note: "Simulated demo bill payment"
  });

  sendJson(res, 200, {
    account: accountFor(session.user),
    transaction: entry,
    message: title + " of UGX " + formatUGX(amount) + " completed."
  });
}

async function handleAirtime(req, res) {
  const session = requireUser(req);
  const body = await readJson(req);

  const networkKey = String(body.network || "").toLowerCase();
  const demo = DEMO_AIRTIME[networkKey];
  const amount = parseAmount(body.amount, 500, 500000);

  if (!demo) {
    throw badRequest("Choose a fictional demo network from the list.");
  }
  if (amount === null) {
    throw badRequest("Enter an amount between UGX 500 and UGX 500,000.");
  }
  if (session.user.balance < amount) {
    throw paymentRequired(
      "Insufficient balance. Add money before trying again."
    );
  }

  const entry = addTransaction(session.user, {
    dir: "out",
    title: "Mobile airtime",
    amount: amount,
    method: demo.network + " airtime",
    category: "airtime",
    reference: makeReference("AIR"),
    note: demo.phone + " (demo)"
  });

  sendJson(res, 200, {
    account: accountFor(session.user),
    transaction: entry,
    message:
      "UGX " +
      formatUGX(amount) +
      " simulated airtime for " +
      demo.phone +
      " (" +
      demo.network +
      " demo)."
  });
}

async function handleQrPayment(req, res) {
  const session = requireUser(req);
  const body = await readJson(req);

  const code = String(body.code || "").trim().toUpperCase();
  const amount = parseAmount(body.amount, 500, 5000000);
  const method = String(body.method || "wallet").toLowerCase();

  if (!/^[A-Z0-9-]{4,32}$/.test(code) || !MERCHANTS[code]) {
    throw badRequest(
      "This is not one of the fictional demo merchant codes. Choose one from the list."
    );
  }
  if (amount === null) {
    throw badRequest("Enter an amount between UGX 500 and UGX 5,000,000.");
  }
  if (session.user.balance < amount) {
    throw paymentRequired(
      "Insufficient balance. Add money before trying again."
    );
  }

  const merchant = MERCHANTS[code];
  const methodLabel =
    method === "mtn"
      ? "MTN MoMo"
      : method === "airtel"
        ? "Airtel Money"
        : method === "bank"
          ? "Bank Card (demo)"
          : "Wallet";

  const entry = addTransaction(session.user, {
    dir: "out",
    title: merchant,
    amount: amount,
    method: methodLabel,
    category: "merchant",
    reference: code,
    note: "QR payment via " + methodLabel
  });

  sendJson(res, 200, {
    account: accountFor(session.user),
    transaction: entry,
    merchant: merchant,
    message:
      "UGX " + formatUGX(amount) + " paid to " + merchant + "."
  });
}

function handleMerchantLookup(req, res, code) {
  const normalized = String(code || "").toUpperCase();
  const merchant = MERCHANTS[normalized];
  if (!merchant) {
    sendJson(res, 404, { error: "Merchant not found." });
    return;
  }
  sendJson(res, 200, { code: normalized, merchant: merchant });
}

function ensureCsrfCookie(req, res) {
  const cookies = parseCookies(req.headers.cookie);
  if (cookies[CSRF_COOKIE]) return;
  const token = crypto.randomBytes(24).toString("hex");
  res.setHeader(
    "Set-Cookie",
    CSRF_COOKIE + "=" + token + "; " + cookieAttributes(req, false)
  );
}

function requireSameOrigin(req) {
  const origin = String(req.headers.origin || "");
  if (!origin) return;
  let originHost = "";
  try {
    originHost = new URL(origin).host;
  } catch (error) {
    throw new HttpError(403, "The request origin is not valid.");
  }
  if (originHost !== String(req.headers.host || "")) {
    throw new HttpError(403, "The request came from another site.");
  }
}

/* ------------------------------------------------------------------ *
 * Router
 * ------------------------------------------------------------------ */
async function handleApi(req, res, url) {
  const route = req.method + " " + url.pathname;
  enforceRateLimit(req, route);

  if (route === "GET /api/health") {
    ensureCsrfCookie(req, res);
    sendJson(res, 200, {
      ok: true,
      name: "TapUG demo API",
      secure: isSecureRequest(req)
    });
    return;
  }

  if (req.method !== "GET" && req.method !== "HEAD") {
    requireSameOrigin(req);
  }

  if (route === "POST /api/auth/register") {
    await handleRegister(req, res);
    return;
  }
  if (route === "POST /api/auth/login") {
    await handleLogin(req, res);
    return;
  }

  /* Everything below changes an existing signed-in session. */
  requireCsrf(req);

  if (route === "POST /api/auth/logout") {
    handleLogout(req, res);
    return;
  }
  if (route === "GET /api/me") {
    handleMe(req, res);
    return;
  }
  if (req.method === "GET" && url.pathname === "/api/users") {
    await handleUsers(req, res);
    return;
  }
  if (req.method === "GET" && url.pathname === "/api/ws/token") {
    const session = requireUser(req);
    sendJson(res, 200, { token: session.token });
    return;
  }
  if (route === "PATCH /api/me") {
    await handleProfileUpdate(req, res);
    return;
  }
  if (route === "POST /api/me/password") {
    await handlePasswordChange(req, res);
    return;
  }
  if (route === "POST /api/me/pin") {
    await handlePin(req, res);
    return;
  }
  if (route === "POST /api/wallet/topup") {
    await handleTopUp(req, res);
    return;
  }
  if (route === "POST /api/wallet/withdraw") {
    await handleWithdraw(req, res);
    return;
  }
  if (route === "POST /api/wallet/send") {
    await handleSend(req, res);
    return;
  }
  if (route === "POST /api/transfers") {
    await handleTransfer(req, res);
    return;
  }
  if (route === "POST /api/payments/tap") {
    await handleTapPayment(req, res);
    return;
  }
  if (route === "POST /api/payments/bill") {
    await handleBillPayment(req, res);
    return;
  }
  if (route === "POST /api/payments/airtime") {
    await handleAirtime(req, res);
    return;
  }
  if (route === "POST /api/payments/qr") {
    await handleQrPayment(req, res);
    return;
  }
  if (req.method === "GET" && url.pathname.startsWith("/api/merchants/")) {
    handleMerchantLookup(
      req,
      res,
      decodeURIComponent(url.pathname.slice("/api/merchants/".length))
    );
    return;
  }

  throw notFound("That API endpoint does not exist.");
}

/* ------------------------------------------------------------------ *
 * Static files
 * ------------------------------------------------------------------ */
const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8"
};

const BLOCKED_PATHS = [
  "/data",
  "/server.js",
  "/test.js",
  "/package.json",
  "/package-lock.json",
  "/.git",
  "/.env"
];

async function serveStatic(req, res, pathname) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    sendText(res, 405, "Method not allowed.");
    return;
  }

  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch (error) {
    sendText(res, 400, "Bad request.");
    return;
  }

  if (decoded === "/") decoded = "/index.html";
  const normalized = path.posix.normalize(decoded);

  if (
    normalized.includes("..") ||
    BLOCKED_PATHS.some(
      (blocked) =>
        normalized === blocked || normalized.startsWith(blocked + "/")
    )
  ) {
    sendText(res, 404, "Not found.");
    return;
  }

  const filePath = path.join(ROOT, normalized);
  if (!filePath.startsWith(ROOT + path.sep) && filePath !== ROOT) {
    sendText(res, 404, "Not found.");
    return;
  }

  const extension = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[extension];
  if (!contentType) {
    sendText(res, 404, "Not found.");
    return;
  }

  try {
    const stat = await fsp.stat(filePath);
    if (!stat.isFile()) throw new Error("Not a file");

    const data = await fsp.readFile(filePath);
    res.writeHead(
      200,
      Object.assign(
        {
          "Content-Type": contentType,
          "Content-Length": data.length,
          "Cache-Control": "no-store"
        },
        SECURITY_HEADERS,
        contentType.startsWith("text/html")
          ? { "Content-Security-Policy": SECURITY_HEADERS["Content-Security-Policy"] + "; upgrade-insecure-requests" }
          : {}
      )
    );
    res.end(req.method === "HEAD" ? undefined : data);
  } catch (error) {
    sendText(res, 404, "Not found.");
  }
}

/* ------------------------------------------------------------------ *
 * Server startup
 * ------------------------------------------------------------------ */
function createHandler() {
  return async function handler(req, res) {
    try {
      res.removeHeader("X-Powered-By");

      if (isSecureRequest(req)) {
        res.setHeader(
          "Strict-Transport-Security",
          "max-age=31536000; includeSubDomains"
        );
      } else if (REQUIRE_HTTPS) {
        const host = String(req.headers.host || "localhost");
        const location = "https://" + host + (req.url || "/");
        res.setHeader("Location", location);
        sendText(res, 301, "Redirecting to HTTPS...");
        return;
      }

      const url = new URL(
        req.url || "/",
        (isSecureRequest(req) ? "https://" : "http://") +
          (req.headers.host || "localhost")
      );

      if (url.pathname.startsWith("/api/")) {
        await handleApi(req, res, url);
        return;
      }

      await serveStatic(req, res, url.pathname);
    } catch (error) {
      if (res.headersSent) {
        res.end();
        return;
      }
      if (error instanceof HttpError) {
        const headers = error.retryAfter
          ? { "Retry-After": String(error.retryAfter) }
          : undefined;
        sendJson(res, error.status, { error: error.message }, headers);
        return;
      }
      console.error(error);
      sendJson(res, 500, {
        error: "Something went wrong on the server. Please try again."
      });
    }
  };
}

function networkAddresses() {
  const addresses = [];
  const interfaces = os.networkInterfaces();
  Object.keys(interfaces).forEach((name) => {
    (interfaces[name] || []).forEach((info) => {
      if (
        info.family === "IPv4" &&
        !info.internal &&
        info.address !== "0.0.0.0"
      ) {
        addresses.push(info.address);
      }
    });
  });
  return addresses;
}

function startServer() {
  loadDatabase();
  const handler = createHandler();

  let server;
  const keyPath = process.env.TAPUG_TLS_KEY;
  const certPath = process.env.TAPUG_TLS_CERT;

  if (keyPath && certPath) {
    try {
      server = https.createServer(
        {
          key: fs.readFileSync(path.resolve(keyPath)),
          cert: fs.readFileSync(path.resolve(certPath))
        },
        handler
      );
    } catch (error) {
      console.error("Could not start HTTPS:", error.message);
      process.exit(1);
    }
  } else {
    server = http.createServer(handler);
  }

  wss = new WebSocketServer({ noServer: true });

  server.on("upgrade", (req, socket, head) => {
    let pathname = "/api/ws";
    try {
      pathname = new URL(req.url || "/", "http://localhost").pathname;
    } catch (error) {
      pathname = "/api/ws";
    }
    if (pathname !== "/api/ws") {
      socket.destroy();
      return;
    }
    const parsed = new URL(req.url || "/", "http://localhost");
    const token =
      parsed.searchParams.get("token") ||
      parseCookies(req.headers.cookie)["tapug_wss"] ||
      "";
    const session = token ? db.sessions[token] : null;
    const userId = session && session.userId ? session.userId : null;
    if (!userId) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (client) => {
      client.userId = userId;
      wss.emit("connection", client, req);
    });
  });

  wss.on("connection", (socket, req) => {
    var userId = socket.userId;
    socket.join("user:" + userId);
    socket.on("close", () => {
      try {
        socket.leave("user:" + userId);
      } catch (error) {}
    });
  });

  const protocol = keyPath && certPath ? "https" : "http";
  const displayHost = HOST === "0.0.0.0" ? "localhost" : HOST;

  server.listen(PORT, HOST, () => {
    console.log("");
    console.log("  TapUG demo server is running");
    console.log("  ---------------------------------------------");
    console.log("  Local:    " + protocol + "://" + displayHost + ":" + PORT);
    networkAddresses().forEach((address) => {
      console.log(
        "  Network:  " + protocol + "://" + address + ":" + PORT
      );
    });
    console.log("");
    console.log("  Demo login: 0757 333 110 / tapug1234");
    if (protocol === "http" && HOST === "0.0.0.0") {
      console.log("");
      console.log(
        "  Camera note: phones need HTTPS (or localhost) before they will"
      );
      console.log(
        "  allow camera access. See README.md for the HTTPS options."
      );
    }
    console.log("");
  });

  server.on("error", (error) => {
    if (error.code === "EADDRINUSE") {
      console.error(
        "Port " + PORT + " is already in use. Try: PORT=3001 node server.js"
      );
    } else {
      console.error(error);
    }
    process.exit(1);
  });

  function shutdown() {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  }
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

if (require.main === module) {
  startServer();
}

module.exports = {
  createHandler,
  loadDatabase,
  seedDatabase
};
