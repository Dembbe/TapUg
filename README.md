# TapUG — Demo Wallet Prototype

TapUG is a **student demo/prototype** of a mobile wallet interface. It is **not** a bank, mobile-money service, payment processor or real wallet.

- **No real money moves.** All balances, top-ups, merchants, bills and payments are simulated.
- **No sensitive information is collected.** The app does not ask for a PIN, card number, bank account, ID document, biometric data or real payment credentials.
- **Only two personal fields are stored:** a phone number and email for the demo account. A demo password is stored as a one-way hash.
- **Not affiliated with MTN, Airtel, any bank, or any real wallet provider.** Brand names appear only as fictional interface labels.
- Demo data stays local in `data/db.json` (or browser local storage when the backend is not running).

## Demo data policy

| Data | Stored? | Notes |
| --- | --- | --- |
| Phone number | Yes | Used to sign in to the local demo. |
| Email | Yes | Used to sign in to the local demo. |
| Demo password | Hash only | Never stored or displayed in plain text. Use a throwaway password. |
| Real name / ID | No | Not requested. The app uses “Demo user” internally. |
| PIN / card / bank details | No | Those fields do not exist in this prototype. |
| Recipient phone / bill account | No | Only fictional preset demo values are accepted. |
| Payment credentials | No | No real payment provider is connected. |

## What is included

- Registration and login for multiple local demo users.
- Simulated wallet balance updates: top-ups add demo money, withdrawals deduct demo money, payments deduct demo money.
- QR camera scanning on supported devices using `getUserMedia` + `BarcodeDetector`, with a `jsQR` fallback.
- Manual selection of fictional demo merchant codes when camera access is unavailable.
- Demo QR generation for a chosen merchant and amount, plus a proof QR shown after a completed demo payment.
- The proof QR encodes a demo payment link with the merchant code, amount and transaction ID; scanning it with the built-in scanner opens the payment page.
- Clear “Demo prototype — no real money” notices on the auth screen and inside the app.
- Security hardening:
  - HTTPS support (required for camera access on phones).
  - CSP, HSTS (on HTTPS), `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, COOP/CORP and `Permissions-Policy`.
  - HttpOnly session cookies + CSRF cookie/header checks for state-changing requests.
  - Same-origin checks for state-changing API requests.
  - Basic rate limiting for auth and demo-money endpoints.
  - Private files blocked from static serving (`data/`, `server.js`, `test.js`, etc.).
  - `robots.txt` and `.well-known/security.txt`.
- `robots.txt` asks search engines not to crawl the API, data and server files.

## QR codes and proof

- The demo QR generator creates a QR code for a chosen fictional merchant and optional amount. Scanning it with the built-in scanner opens the payment page pre-filled with that demo merchant and amount.
- After a successful demo payment, the result screen shows a transaction proof and generates a proof QR. The proof includes the transaction ID, amount, status, merchant, reference and timestamp.
- The proof QR points back to the demo payment link with the merchant code, amount and transaction ID, so the same scanner can read it.
- Demo payments use the submitted amount and selected fictional merchant; the success screen and transaction history show the real amount, merchant and transaction ID.
- Payments larger than the demo wallet balance are rejected with an “Insufficient balance” message.

## Withdrawals, top-ups and transfers

- The wallet supports simulated **top-ups** (demo MTN MoMo, Airtel Money or bank card labels), **withdrawals** (demo MTN MoMo, Airtel Money or bank destination) and **transfers** to fictional demo recipients.
- Bank cards can be used as a demo funding source and for demo QR payments via the **Bank Card (demo)** option; the amount is simulated and no real card is collected or charged.
- Withdrawals deduct demo money from the wallet balance; the amount is validated and a simulated transaction record is kept.
- Withdraw destinations are demo-only (fictional numbers/bank labels). No real mobile-money or bank account is linked or collected.

## Native mobile app (Android & iOS via Capacitor)

The TapUG web app is wrapped with [Capacitor](https://capacitorjs.com/) so it can be installed as a native app on both Android and iOS.

- Android: `npm run cap:add:android`, then open the `android/` folder in Android Studio and run the app.
- iOS: `npm run cap:add:ios`, then open the `ios/` folder in Xcode and run the app (requires macOS).

The native shell loads the local demo server (see `capacitor.config.json` → `server.url`, override with the `CAP_SERVER_URL` env var). Start the demo server first, then build and run the native app on a device/emulator.

- Camera permissions for QR scanning are declared in `android/app/src/main/AndroidManifest.xml` and `ios/App/App/Info.plist`.
- Final native builds (APK / IPA) require Android Studio and Xcode respectively; those tools are not available in this environment.

## Run locally

```bash
node server.js
```

Open: `http://localhost:3000`

Sample demo account:
- Phone: `0757 333 110`
- Password: `tapug1234`

## Run on your phone

Phone browsers require **HTTPS** (or `localhost`) for camera access. Chrome may also warn about a site when it is served over plain HTTP, uses an untrusted/self-signed certificate, or is on a domain with poor reputation.

### Option A: trusted HTTPS on your LAN

1. Install [mkcert](https://github.com/FiloSottile/mkcert).
2. Generate a certificate that includes your computer's LAN IP:

   **Windows PowerShell**
   ```powershell
   .\scripts\make-cert.ps1
   ```

   **macOS / Linux**
   ```bash
   bash ./scripts/make-cert.sh
   ```

3. Trust the mkcert root CA on your phone (on Android, install it as a CA certificate).
4. Start TapUG with HTTPS:

   **Windows PowerShell**
   ```powershell
   $env:TAPUG_TLS_CERT=".cert/dev.crt"
   $env:TAPUG_TLS_KEY=".cert/dev.key"
   $env:TAPUG_REQUIRE_HTTPS="1"
   node server.js
   ```

   **macOS / Linux**
   ```bash
   TAPUG_TLS_CERT=.cert/dev.crt TAPUG_TLS_KEY=.cert/dev.key TAPUG_REQUIRE_HTTPS=1 node server.js
   ```

5. Open `https://YOUR-COMPUTER-IP:3000` on your phone.

### Option B: deploy with a real trusted certificate

For a public URL, use a proper HTTPS certificate (Let's Encrypt, Cloudflare, or a reverse proxy). Set:

- `TAPUG_TLS_CERT` / `TAPUG_TLS_KEY` if Node terminates TLS directly, or
- run behind a reverse proxy that sets `X-Forwarded-Proto: https`.
- `NODE_ENV=production` and `TAPUG_REQUIRE_HTTPS=1` for production-like cookie/redirect behavior.

## About Google Safe Browsing warnings

The project now makes its demo nature explicit in the page title, metadata, auth screen, app banner, help page and README. It also avoids collecting sensitive data and removes free-text recipient names/phone numbers and real bill-account fields.

However, **no code change can guarantee** that Google Safe Browsing or Chrome will never show a warning. Some checks depend on external factors:

- Domain reputation and hosting reputation.
- Whether the TLS certificate is publicly trusted.
- Whether the site is new, unknown or previously abused.
- Manual/content review heuristics.

To reduce risk:
- Use a publicly trusted HTTPS certificate.
- Keep the visible “Demo prototype — no real money” notices.
- Keep collecting only the demo phone number and email.
- Never ask for PINs, cards, bank accounts or ID documents.
- Host on a reputable domain you control.
- If flagged, check [Google Safe Browsing Status](https://transparencyreport.google.com/safe-browsing/search) and request a review in Search Console.

## Tests

```bash
node --check server.js
node test.js
```

The smoke tests cover security headers, CSRF/origin checks, balance changes, demo-only recipients/merchant codes, registration and private-file blocking.
