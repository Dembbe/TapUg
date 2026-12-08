/* ==========================================================================
   TapUG — validation.js
   Shared demo validators: card numbers (Luhn + brand), expiry dates, digits.
   Works in the browser (window.TapUGValidate) and in Node (module.exports).
   ========================================================================== */
(function () {
  "use strict";

  function digits(value) {
    return String(value || "").replace(/\D/g, "");
  }

  function luhnValid(value) {
    var num = digits(value);
    if (num.length < 13 || num.length > 19) return false;
    var sum = 0;
    var double = false;
    for (var i = num.length - 1; i >= 0; i--) {
      var d = Number(num.charAt(i));
      if (double) {
        d *= 2;
        if (d > 9) d -= 9;
      }
      sum += d;
      double = !double;
    }
    return sum % 10 === 0;
  }

  function detectBrand(value) {
    var num = digits(value);
    if (/^4/.test(num)) return "Visa";
    if (/^(5[1-5]|2[2-7])/.test(num)) return "Mastercard";
    if (/^3[47]/.test(num)) return "American Express";
    return "Card";
  }

  function expiryValid(value) {
    var match = String(value || "").match(/^(0[1-9]|1[0-2])\/(\d{2})$/);
    if (!match) return false;
    var month = Number(match[1]);
    var year = 2000 + Number(match[2]);
    if (month < 1 || month > 12) return false;
    var now = new Date();
    var endOfMonth = new Date(year, month, 0, 23, 59, 59);
    return endOfMonth >= now;
  }

  var TapUGValidate = {
    digits: digits,
    luhnValid: luhnValid,
    detectBrand: detectBrand,
    expiryValid: expiryValid
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = TapUGValidate;
  } else if (typeof window !== "undefined") {
    window.TapUGValidate = TapUGValidate;
  }
})();
