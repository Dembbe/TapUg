/* ==========================================================================
   TapUG — qr.js
   Camera QR scanning with a native-first, vendor-fallback strategy:
     • BarcodeDetector API when the browser supports qr_code (Chrome, Edge,
       Android Chrome, some desktop builds).
     • jsQR (vendor/jsQR.js) everywhere else — Safari/iOS, Firefox, older
       Chromium.

   The camera itself is requested with getUserMedia. Browsers only allow that
   on HTTPS or localhost, so the UI shows a clear message when that rule is
   hit and keeps manual code entry available.
   ========================================================================== */
(function () {
  "use strict";

  var stream = null;
  var videoElement = null;
  var canvas = null;
  var context = null;
  var detector = null;
  var scanning = false;
  var rafId = 0;
  var lastScan = 0;
  var callback = null;

  function parsePayload(raw) {
    var text = String(raw == null ? "" : raw).trim();
    if (!text) {
      return { ok: false, error: "That QR code is empty." };
    }
    if (text.length > 1024) text = text.slice(0, 1024);

    var code = "";
    var merchant = "";
    var amount = null;

    if (text.charAt(0) === "{") {
      var object;
      try {
        object = JSON.parse(text);
      } catch (error) {
        return { ok: false, error: "That QR code isn't a TapUG payment code." };
      }
      if (!object || typeof object !== "object") {
        return { ok: false, error: "That QR code isn't a TapUG payment code." };
      }
      code =
        object.code ||
        object.merchantCode ||
        object.merchantId ||
        object.id ||
        "";
      merchant = object.merchant || object.name || object.title || "";
      amount =
        object.amount !== undefined && object.amount !== null
          ? object.amount
          : object.value;
    } else {
      var params = null;
      var url = null;

      if (/^[a-z][a-z0-9+.-]*:/i.test(text)) {
        try {
          url = new URL(text);
          params = url.searchParams;
          if (!params.toString() && url.hash.indexOf("?") !== -1) {
            params = new URLSearchParams(url.hash.slice(url.hash.indexOf("?")));
          }
        } catch (error) {
          params = null;
        }
      } else if (text.indexOf("=") !== -1) {
        try {
          params = new URLSearchParams(text.replace(/^[?&]+/, ""));
        } catch (error) {
          params = null;
        }
      }

      if (params) {
        code =
          params.get("code") ||
          params.get("merchantCode") ||
          params.get("merchantId") ||
          params.get("id") ||
          "";
        merchant =
          params.get("merchant") ||
          params.get("name") ||
          params.get("title") ||
          "";
        amount =
          params.get("amount") !== null
            ? params.get("amount")
            : params.get("value");

        if (!code && url) {
          var pathCode = url.pathname.split("/").filter(Boolean).pop();
          if (pathCode && /^[A-Za-z0-9-]{4,32}$/.test(pathCode)) {
            code = pathCode;
          }
          if (
            !code &&
            url.protocol === "tapug:" &&
            url.host &&
            url.host !== "pay" &&
            /^[A-Za-z0-9-]{4,32}$/.test(url.host)
          ) {
            code = url.host;
          }
        }
      } else if (/^[A-Za-z0-9-]{4,32}$/.test(text)) {
        code = text;
      } else {
        return {
          ok: false,
          error: "That doesn't look like a TapUG payment QR code."
        };
      }
    }

    if (!code && /^[A-Za-z0-9-]{4,32}$/.test(String(merchant || "").trim())) {
      code = String(merchant).trim().toUpperCase();
      merchant = "";
    }
    code = String(code || "").trim().toUpperCase();
    merchant = String(merchant || "").trim().slice(0, 80);

    if (!/^[A-Z0-9-]{4,32}$/.test(code)) {
      return {
        ok: false,
        error: "The merchant code inside this QR code isn't valid."
      };
    }

    if (amount !== null && amount !== "" && amount !== undefined) {
      amount = Number(amount);
      if (!Number.isFinite(amount) || amount <= 0) {
        return {
          ok: false,
          error: "The amount inside this QR code isn't valid."
        };
      }
      amount = Math.round(amount);
    } else {
      amount = null;
    }

    return {
      ok: true,
      code: code,
      merchant: merchant,
      amount: amount
    };
  }

  function cameraErrorMessage(error) {
    var name = error && error.name ? error.name : "";
    if (name === "NotAllowedError" || name === "PermissionDeniedError") {
      return (
        "Camera permission was denied. Allow camera access in your browser settings, then try again — or enter the merchant code manually."
      );
    }
    if (name === "NotFoundError" || name === "DevicesNotFoundError") {
      return "No camera was found on this device. You can still enter the merchant code manually.";
    }
    if (name === "NotReadableError" || name === "TrackStartError") {
      return "The camera is already being used by another app. Close that app and try again.";
    }
    if (name === "OverconstrainedError") {
      return "This camera does not support the requested video mode. Try again on a different device.";
    }
    if (name === "TimeoutError") {
      return "The camera did not start in time. You can enter the merchant code manually.";
    }
    if (name === "SecurityError") {
      return "Camera access needs a secure page (HTTPS or localhost).";
    }
    return (
      (error && error.message) ||
      "The camera could not be started. You can enter the merchant code manually."
    );
  }

  function supportsCamera() {
    return Boolean(
      navigator.mediaDevices &&
        typeof navigator.mediaDevices.getUserMedia === "function"
    );
  }

  async function prepareDetector() {
    detector = null;
    if (!("BarcodeDetector" in window)) return;
    try {
      if (
        typeof window.BarcodeDetector.getSupportedFormats === "function"
      ) {
        var formats = await window.BarcodeDetector.getSupportedFormats();
        if (!formats || formats.indexOf("qr_code") === -1) return;
      }
      detector = new window.BarcodeDetector({ formats: ["qr_code"] });
    } catch (error) {
      detector = null;
    }
  }

  function stop() {
    scanning = false;
    callback = null;

    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    if (stream) {
      stream.getTracks().forEach(function (track) {
        try {
          track.stop();
        } catch (error) {
          /* Ignore. */
        }
      });
      stream = null;
    }
    if (videoElement) {
      try {
        videoElement.pause();
      } catch (error) {
        /* Ignore. */
      }
      videoElement.srcObject = null;
    }
  }

  function withTimeout(promise, ms) {
    return new Promise(function (resolve, reject) {
      var settled = false;
      var timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        var error = new Error(
          "The camera did not start in time. You can enter the merchant code manually."
        );
        error.name = "TimeoutError";
        reject(error);
      }, ms);

      promise.then(
        function (value) {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(value);
        },
        function (error) {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          reject(error);
        }
      );
    });
  }

  async function requestStream() {
    var constraints = {
      audio: false,
      video: {
        facingMode: { ideal: "environment" },
        width: { ideal: 1280 },
        height: { ideal: 720 }
      }
    };

    try {
      return await withTimeout(
        navigator.mediaDevices.getUserMedia(constraints),
        12000
      );
    } catch (error) {
      if (error && error.name === "OverconstrainedError") {
        return withTimeout(
          navigator.mediaDevices.getUserMedia({ audio: false, video: true }),
          12000
        );
      }
      throw error;
    }
  }

  async function start(video, onResult) {
    stop();

    if (!supportsCamera()) {
      return {
        ok: false,
        error:
          "This browser cannot access a camera. Enter the merchant code manually instead."
      };
    }

    if (window.isSecureContext === false) {
      return {
        ok: false,
        error:
          "Camera access needs HTTPS or localhost. Open TapUG over HTTPS (or on the computer itself), or enter the merchant code manually."
      };
    }

    videoElement = video;
    callback = onResult;

    try {
      stream = await requestStream();
    } catch (error) {
      return { ok: false, error: cameraErrorMessage(error) };
    }

    if (!videoElement) {
      stop();
      return { ok: false, error: "The camera preview is not available." };
    }

    videoElement.muted = true;
    videoElement.setAttribute("muted", "");
    videoElement.setAttribute("playsinline", "");
    videoElement.setAttribute("autoplay", "");
    videoElement.srcObject = stream;

    try {
      await videoElement.play();
    } catch (error) {
      stop();
      return {
        ok: false,
        error:
          "The browser blocked the camera preview. Tap the camera button again to start it."
      };
    }

    if (!canvas) {
      canvas = document.createElement("canvas");
      context = canvas.getContext("2d", { willReadFrequently: true });
    }

    await prepareDetector();

    scanning = true;
    lastScan = 0;
    rafId = requestAnimationFrame(tick);

    return { ok: true, nativeDetector: Boolean(detector) };
  }

  async function tick(timestamp) {
    if (!scanning || !videoElement) return;

    if (timestamp - lastScan >= 180) {
      lastScan = timestamp;

      if (videoElement.readyState >= 2 && videoElement.videoWidth) {
        var raw = null;

        try {
          if (detector) {
            var codes = await detector.detect(videoElement);
            if (codes && codes.length) raw = codes[0].rawValue;
          }
        } catch (error) {
          raw = null;
        }

        if (!raw && window.jsQR && context) {
          try {
            var maxWidth = 640;
            var scale = Math.min(
              1,
              maxWidth / Math.max(1, videoElement.videoWidth)
            );
            canvas.width = Math.max(
              1,
              Math.round(videoElement.videoWidth * scale)
            );
            canvas.height = Math.max(
              1,
              Math.round(videoElement.videoHeight * scale)
            );
            context.drawImage(
              videoElement,
              0,
              0,
              canvas.width,
              canvas.height
            );
            var pixels = context.getImageData(
              0,
              0,
              canvas.width,
              canvas.height
            );
            var result = window.jsQR(
              pixels.data,
              pixels.width,
              pixels.height,
              { inversionAttempts: "attemptBoth" }
            );
            if (result && result.data) raw = result.data;
          } catch (error) {
            raw = null;
          }
        }

        if (raw) {
          var handler = callback;
          stop();
          if (handler) handler(raw);
          return;
        }
      }
    }

    if (scanning) rafId = requestAnimationFrame(tick);
  }

  window.TapUGQR = {
    parsePayload: parsePayload,
    start: start,
    stop: stop,
    supportsCamera: supportsCamera
  };
})();
