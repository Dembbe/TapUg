#!/usr/bin/env node
/* Zero-dependency smoke tests for the TapUG backend and its security controls. */
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tapug-test-"));
process.env.TAPUG_DATA_DIR = tempDir;
delete process.env.TAPUG_REQUIRE_HTTPS;
delete process.env.TAPUG_SECURE_COOKIES;

const app = require("./server");
const TapUGValidate = require("./validation");
app.loadDatabase();

const server = http.createServer(app.createHandler());
const jar = Object.create(null);

function updateJar(response) {
  const cookies = response.headers.getSetCookie
    ? response.headers.getSetCookie()
    : [];
  for (const cookie of cookies) {
    const pair = cookie.split(";")[0];
    const index = pair.indexOf("=");
    if (index < 0) continue;
    const name = pair.slice(0, index);
    const value = pair.slice(index + 1);
    if (/Max-Age=0/i.test(cookie)) delete jar[name];
    else jar[name] = value;
  }
}

function cookieHeader() {
  return Object.keys(jar)
    .map((name) => name + "=" + jar[name])
    .join("; ");
}

function csrf() {
  return decodeURIComponent(jar.tapug_csrf || "");
}

async function request(url, options = {}) {
  const headers = Object.assign(
    {
      Accept: "application/json",
      "Content-Type": "application/json"
    },
    options.headers || {}
  );
  if (Object.keys(jar).length) headers.Cookie = cookieHeader();

  const response = await fetch(url, {
    method: options.method || "GET",
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    redirect: "manual"
  });
  updateJar(response);
  return response;
}

const checks = [];
function check(name, fn) {
  checks.push({ name, fn });
}

check("health endpoint returns security headers and a CSRF cookie", async (base) => {
  const response = await request(base + "/api/health");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("x-frame-options"), "DENY");
  assert.equal(response.headers.get("referrer-policy"), "same-origin");
  assert.match(response.headers.get("content-security-policy") || "", /default-src 'self'/);
  assert.match(
    response.headers.get("content-security-policy") || "",
    /img-src 'self' data: blob: https:\/\/api\.qrserver\.com/
  );
  assert.ok(csrf(), "expected tapug_csrf cookie");
});

check("login works with the demo account", async (base) => {
  const response = await request(base + "/api/auth/login", {
    method: "POST",
    body: {
      identity: "0757 333 110",
      password: "tapug1234",
      remember: true
    }
  });
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.account.user.name, "Demo user");
  assert.equal(typeof data.account.user.balance, "number");
  assert.ok(csrf(), "login should set a fresh CSRF cookie");
});

check("state-changing requests without CSRF token are blocked", async (base) => {
  const response = await request(base + "/api/wallet/topup", {
    method: "POST",
    body: { amount: 1000, method: "mtn" },
    headers: { "X-TapUG-CSRF": "" }
  });
  assert.equal(response.status, 403);
});

check("a mismatched origin is blocked", async (base) => {
  const response = await request(base + "/api/wallet/topup", {
    method: "POST",
    body: { amount: 1000, method: "mtn" },
    headers: { "X-TapUG-CSRF": csrf(), Origin: "https://evil.example" }
  });
  assert.equal(response.status, 403);
});

check("top-up increases the wallet balance", async (base) => {
  const before = await request(base + "/api/me");
  const beforeData = await before.json();
  const response = await request(base + "/api/wallet/topup", {
    method: "POST",
    body: { amount: 7000, method: "mtn" },
    headers: { "X-TapUG-CSRF": csrf() }
  });
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(
    data.account.user.balance,
    beforeData.account.user.balance + 7000
  );
  assert.match(data.message, /7,000 added/);
});

check("payments deduct from the wallet", async (base) => {
  const before = await request(base + "/api/me");
  const beforeData = await before.json();
  const response = await request(base + "/api/payments/qr", {
    method: "POST",
    body: { code: "TUG-QSM-7731", amount: 5000 },
    headers: { "X-TapUG-CSRF": csrf() }
  });
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(
    data.account.user.balance,
    beforeData.account.user.balance - 5000
  );
  assert.equal(data.merchant, "Quality Supermarket");
});

check("demo QR payments use the submitted amount and merchant", async (base) => {
  const before = await request(base + "/api/me");
  const beforeData = await before.json();
  const response = await request(base + "/api/payments/qr", {
    method: "POST",
    body: { code: "TUG-QSM-7731", amount: 1000 },
    headers: { "X-TapUG-CSRF": csrf() }
  });
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.account.user.balance, beforeData.account.user.balance - 1000);
  assert.equal(data.merchant, "Quality Supermarket");
  assert.match(data.message, /UGX 1,000 paid to Quality Supermarket\./);
});

check("demo QR payments can use a larger amount", async (base) => {
  const topup = await request(base + "/api/wallet/topup", {
    method: "POST",
    body: { amount: 1000000, method: "mtn" },
    headers: { "X-TapUG-CSRF": csrf() }
  });
  assert.equal(topup.status, 200);

  const before = await request(base + "/api/me");
  const beforeData = await before.json();
  const response = await request(base + "/api/payments/qr", {
    method: "POST",
    body: { code: "TUG-CAFE-01", amount: 1000000 },
    headers: { "X-TapUG-CSRF": csrf() }
  });
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.merchant, "Cafe Javas");
  assert.equal(data.account.user.balance, beforeData.account.user.balance - 1000000);
  assert.match(data.message, /UGX 1,000,000 paid to Cafe Javas\./);
});

check("insufficient balance is reported for demo payments", async (base) => {
  const response = await request(base + "/api/payments/qr", {
    method: "POST",
    body: { code: "TUG-QSM-7731", amount: 5000000 },
    headers: { "X-TapUG-CSRF": csrf() }
  });
  assert.equal(response.status, 402);
  const data = await response.json();
  assert.match(data.error, /Insufficient balance/);
});

check("demo withdrawals deduct from the wallet", async (base) => {
  const topup = await request(base + "/api/wallet/topup", {
    method: "POST",
    body: { amount: 2000000, method: "mtn" },
    headers: { "X-TapUG-CSRF": csrf() }
  });
  assert.equal(topup.status, 200);

  const before = await request(base + "/api/me");
  const beforeData = await before.json();
  const response = await request(base + "/api/wallet/withdraw", {
    method: "POST",
    body: { method: "mtn", amount: 1000, destination: "0777000000" },
    headers: { "X-TapUG-CSRF": csrf() }
  });
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(
    data.account.user.balance,
    beforeData.account.user.balance - 1000
  );
  assert.equal(data.transaction.dir, "out");
  assert.equal(data.transaction.category, "withdraw");
  assert.equal(data.transaction.method, "MTN MoMo");
  assert.equal(data.transaction.amount, 1000);
  assert.match(
    data.message,
    /UGX 1,000 simulated withdrawal via MTN MoMo completed\./
  );
});

check("demo withdrawals can go to airtel or bank destinations", async (base) => {
  const before = await request(base + "/api/me");
  const beforeData = await before.json();
  const response = await request(base + "/api/wallet/withdraw", {
    method: "POST",
    body: { method: "airtel", amount: 1000, destination: "0777000000" },
    headers: { "X-TapUG-CSRF": csrf() }
  });
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(
    data.account.user.balance,
    beforeData.account.user.balance - 1000
  );
  assert.equal(data.transaction.method, "Airtel Money");

  const bank = await request(base + "/api/wallet/withdraw", {
    method: "POST",
    body: { method: "bank", amount: 1000, destination: "DEM-BANK-001" },
    headers: { "X-TapUG-CSRF": csrf() }
  });
  assert.equal(bank.status, 200);
  const bankData = await bank.json();
  assert.equal(bankData.transaction.method, "Bank");
});

check("demo withdrawals reject invalid methods and amounts", async (base) => {
  const badMethod = await request(base + "/api/wallet/withdraw", {
    method: "POST",
    body: { method: "visa", amount: 1000 },
    headers: { "X-TapUG-CSRF": csrf() }
  });
  assert.equal(badMethod.status, 400);

  const badAmount = await request(base + "/api/wallet/withdraw", {
    method: "POST",
    body: { method: "mtn", amount: 100 },
    headers: { "X-TapUG-CSRF": csrf() }
  });
  assert.equal(badAmount.status, 400);
});

check("demo bank card top-ups add simulated money", async (base) => {
  const response = await request(base + "/api/wallet/topup", {
    method: "POST",
    body: { amount: 5000, method: "bank" },
    headers: { "X-TapUG-CSRF": csrf() }
  });
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.match(data.transaction.title, /Top-up from Bank Card/);
});

check("demo card validation accepts valid cards and rejects bad input", async (base) => {
  assert.equal(TapUGValidate.luhnValid("4242 4242 4242 4242"), true);
  assert.equal(TapUGValidate.luhnValid("4242 4242 4242 4241"), false);
  assert.equal(TapUGValidate.luhnValid("1234567890123456"), false);
  assert.equal(TapUGValidate.luhnValid("1234"), false);
  assert.equal(TapUGValidate.detectBrand("4242 4242 4242 4242"), "Visa");
  assert.equal(TapUGValidate.detectBrand("5555 5555 5555 4444"), "Mastercard");
  assert.equal(TapUGValidate.expiryValid("12/28"), true);
  assert.equal(TapUGValidate.expiryValid("13/28"), false);
  assert.equal(TapUGValidate.expiryValid("12/20"), false);
});

check("demo QR payments can be paid with a bank card", async (base) => {
  const before = await request(base + "/api/me");
  const beforeData = await before.json();
  const response = await request(base + "/api/payments/qr", {
    method: "POST",
    body: { code: "TUG-QSM-7731", amount: 1000, method: "bank" },
    headers: { "X-TapUG-CSRF": csrf() }
  });
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(
    data.account.user.balance,
    beforeData.account.user.balance - 1000
  );
  assert.equal(data.transaction.method, "Bank Card (demo)");
  assert.equal(data.merchant, "Quality Supermarket");
  assert.match(data.message, /UGX 1,000 paid to Quality Supermarket\./);
});

check("transfers only accept fictional demo recipients", async (base) => {
  const response = await request(base + "/api/wallet/send", {
    method: "POST",
    body: {
      recipient: "amina",
      phone: "0771234567",
      note: "real personal note",
      amount: 1000,
      from: "wallet"
    },
    headers: { "X-TapUG-CSRF": csrf() }
  });
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.transaction.title, "Sent to Amina Nakato (demo)");
  assert.equal(data.transaction.note, "Simulated demo transfer");
  assert.doesNotMatch(JSON.stringify(data), /0771234567/);
  assert.doesNotMatch(JSON.stringify(data), /real personal note/);
});

check("unknown demo recipients and merchant codes are rejected", async (base) => {
  const send = await request(base + "/api/wallet/send", {
    method: "POST",
    body: { recipient: "My real friend", amount: 1000 },
    headers: { "X-TapUG-CSRF": csrf() }
  });
  assert.equal(send.status, 400);

  const qr = await request(base + "/api/payments/qr", {
    method: "POST",
    body: { code: "NOT-A-DEMO-CODE", merchant: "My real shop", amount: 1000 },
    headers: { "X-TapUG-CSRF": csrf() }
  });
  assert.equal(qr.status, 400);
});

check("a payment larger than the balance is rejected", async (base) => {
  const response = await request(base + "/api/payments/tap", {
    method: "POST",
    body: { merchant: "Quality Supermarket", amount: 5000000 },
    headers: { "X-TapUG-CSRF": csrf() }
  });
  assert.equal(response.status, 402);
  const data = await response.json();
  assert.match(data.error, /Insufficient balance/);
});

check("a payment PIN is required before sending money", async (base) => {
  const response = await request(base + "/api/transfers", {
    method: "POST",
    body: { recipient: "0757 333 110", amount: 1000, pin: "0000" },
    headers: { "X-TapUG-CSRF": csrf() }
  });
  assert.equal(response.status, 400);
  const data = await response.json();
  assert.match(data.error, /payment PIN/i);
});

check("P2P transfers debit the sender once and replay safely", async (base) => {
  const pin = await request(base + "/api/me/pin", {
    method: "POST",
    body: { pin: "1234" },
    headers: { "X-TapUG-CSRF": csrf() }
  });
  assert.equal(pin.status, 200);

  const before = await request(base + "/api/me");
  const beforeData = await before.json();

  const freshJar = Object.assign({}, jar);
  const peer = await request(base + "/api/auth/register", {
    method: "POST",
    body: { phone: "0778887766", email: "peer@example.com", password: "password123" }
  });
  assert.equal(peer.status, 201);
  Object.assign(jar, freshJar);

  const send = await request(base + "/api/transfers", {
    method: "POST",
    body: {
      recipient: "0778887766",
      amount: 1000,
      pin: "1234",
      idempotencyKey: "p2p-smoke-1"
    },
    headers: {
      "X-TapUG-CSRF": csrf(),
      "Idempotency-Key": "p2p-smoke-1"
    }
  });
  assert.equal(send.status, 200);
  const data = await send.json();
  assert.equal(data.transfer.type, "transfer");
  assert.equal(data.transfer.amount, 1000);
  assert.equal(data.transfer.transferId, data.transaction.id);
  assert.equal(data.account.user.balance, beforeData.account.user.balance - 1000);
  assert.equal(data.transaction.dir, "out");
  assert.equal(data.transaction.category, "transfer");

  const replay = await request(base + "/api/transfers", {
    method: "POST",
    body: {
      recipient: "0778887766",
      amount: 1000,
      pin: "1234",
      idempotencyKey: "p2p-smoke-1"
    },
    headers: {
      "X-TapUG-CSRF": csrf(),
      "Idempotency-Key": "p2p-smoke-1"
    }
  });
  assert.equal(replay.status, 200);
  const replayData = await replay.json();
  assert.equal(replayData.idempotent, true);
  assert.equal(replayData.account.user.balance, beforeData.account.user.balance - 1000);
});

check("P2P transfers reject unknown recipients and self sends", async (base) => {
  const unknown = await request(base + "/api/transfers", {
    method: "POST",
    body: { recipient: "9999999999", amount: 1000, pin: "1234" },
    headers: { "X-TapUG-CSRF": csrf() }
  });
  assert.equal(unknown.status, 400);

  const selfSend = await request(base + "/api/transfers", {
    method: "POST",
    body: { recipient: "0757 333 110", amount: 1000, pin: "1234" },
    headers: { "X-TapUG-CSRF": csrf() }
  });
  assert.equal(selfSend.status, 400);
});

check("registration creates a separate account", async (base) => {
  const freshJar = Object.assign({}, jar);
  const response = await request(base + "/api/auth/register", {
    method: "POST",
    body: {
      phone: "0779998888",
      email: "test@example.com",
      password: "password123"
    }
  });
  assert.equal(response.status, 201);
  const data = await response.json();
  assert.equal(data.account.user.name, "Demo user");
  assert.match(data.account.user.walletId, /^TUG-\d{4}-\d{4}$/);
  assert.ok(data.account.transactions.length > 0);
  Object.assign(jar, freshJar);
});

check("private data and source files are not served", async (base) => {
  for (const file of ["/data/db.json", "/server.js", "/package.json"]) {
    const response = await request(base + file);
    assert.equal(response.status, 404, file + " should not be served");
  }
});

check("index.html is served with security headers", async (base) => {
  const response = await request(base + "/");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("x-frame-options"), "DENY");
  assert.match(
    response.headers.get("content-security-policy") || "",
    /frame-ancestors 'none'/
  );
});

check("logout ends the session", async (base) => {
  const response = await request(base + "/api/auth/logout", {
    method: "POST",
    body: {},
    headers: { "X-TapUG-CSRF": csrf() }
  });
  assert.equal(response.status, 200);
  const me = await request(base + "/api/me");
  assert.equal(me.status, 401);
});

async function main() {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = "http://127.0.0.1:" + server.address().port;

  let failures = 0;
  for (const item of checks) {
    try {
      await item.fn(base);
      console.log("PASS  " + item.name);
    } catch (error) {
      failures++;
      console.error("FAIL  " + item.name + "\n      " + error.message);
    }
  }

  server.close();
  fs.rmSync(tempDir, { recursive: true, force: true });

  if (failures) {
    console.error("\n" + failures + " check(s) failed.");
    process.exit(1);
  }
  console.log("\nAll " + checks.length + " checks passed.");
}

main().catch((error) => {
  console.error(error);
  server.close();
  fs.rmSync(tempDir, { recursive: true, force: true });
  process.exit(1);
});
