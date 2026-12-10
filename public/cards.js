/* Shared card helpers — mirrors lib/cards.js on the server. */
(function () {
  'use strict';

  var BRANDS = [
    { id: 'visa', name: 'Visa', test: /^4/, lengths: [13, 16, 19], gaps: [4, 8, 12], cvv: [3] },
    { id: 'mastercard', name: 'Mastercard', test: /^(5[1-5]|2[2-7])/, lengths: [16], gaps: [4, 8, 12], cvv: [3] },
    { id: 'amex', name: 'American Express', test: /^3[47]/, lengths: [15], gaps: [4, 10], cvv: [4] },
    { id: 'discover', name: 'Discover', test: /^(6011|64[4-9]|65)/, lengths: [16, 19], gaps: [4, 8, 12], cvv: [3] },
    { id: 'diners', name: 'Diners Club', test: /^(30[0-5]|36|38|39)/, lengths: [14, 16, 19], gaps: [4, 10], cvv: [3] },
    { id: 'jcb', name: 'JCB', test: /^35(2[89]|[3-8][0-9])/, lengths: [16, 19], gaps: [4, 8, 12], cvv: [3] },
    { id: 'maestro', name: 'Maestro', test: /^(50|5[6-8]|6[3-9])/, lengths: [12, 13, 14, 15, 16, 17, 18, 19], gaps: [4, 8, 12], cvv: [3] },
    { id: 'unionpay', name: 'UnionPay', test: /^62/, lengths: [16, 17, 18, 19], gaps: [4, 8, 12], cvv: [3] }
  ];
  var UNKNOWN = { id: 'unknown', name: 'Card', test: null, lengths: [12, 13, 14, 15, 16, 17, 18, 19], gaps: [4, 8, 12], cvv: [3, 4] };

  function digits(value) { return String(value == null ? '' : value).replace(/\D/g, ''); }

  function detectBrand(number) {
    var d = digits(number);
    if (!d) return UNKNOWN;
    for (var i = 0; i < BRANDS.length; i += 1) {
      if (BRANDS[i].test.test(d)) return BRANDS[i];
    }
    return UNKNOWN;
  }

  function brandById(id) {
    for (var i = 0; i < BRANDS.length; i += 1) if (BRANDS[i].id === id) return BRANDS[i];
    return UNKNOWN;
  }

  function luhn(number) {
    var d = digits(number);
    if (d.length < 12) return false;
    var sum = 0;
    var double = false;
    for (var i = d.length - 1; i >= 0; i -= 1) {
      var n = Number(d.charAt(i));
      if (double) { n *= 2; if (n > 9) n -= 9; }
      sum += n;
      double = !double;
    }
    return sum % 10 === 0;
  }

  function formatNumber(number, brand) {
    var b = brand || detectBrand(number);
    var d = digits(number).slice(0, Math.max.apply(null, b.lengths));
    var out = '';
    for (var i = 0; i < d.length; i += 1) {
      if (i !== 0 && b.gaps.indexOf(i) !== -1) out += ' ';
      out += d.charAt(i);
    }
    return out;
  }

  function validateNumber(number) {
    var d = digits(number);
    var b = detectBrand(d);
    if (!d) return { ok: false, message: 'Enter the card number' };
    if (b.lengths.indexOf(d.length) === -1) {
      return { ok: false, message: 'Card number must be ' + b.lengths.join(' or ') + ' digits' };
    }
    if (!luhn(d)) return { ok: false, message: 'Card number looks wrong — check it' };
    return { ok: true, brand: b.id };
  }

  function parseExpiry(raw) {
    var d = digits(raw);
    if (!d) return { ok: false, message: 'Enter the expiry date' };
    var month; var year;
    if (d.length === 3) { month = Number(d.slice(0, 1)); year = d.slice(1); }
    else if (d.length === 4) { month = Number(d.slice(0, 2)); year = d.slice(2); }
    else return { ok: false, message: 'Use MM / YY' };
    if (!(month >= 1 && month <= 12)) return { ok: false, message: 'Month must be 01 to 12' };
    return { ok: true, month: month, year: 2000 + Number(year) };
  }

  function validateExpiry(raw, now) {
    var p = parseExpiry(raw);
    if (!p.ok) return p;
    var ref = now || new Date();
    var refYear = ref.getFullYear();
    var refMonth = ref.getMonth() + 1;
    if (p.year < refYear || (p.year === refYear && p.month < refMonth)) {
      return { ok: false, message: 'That card has expired' };
    }
    if (p.year > refYear + 20) return { ok: false, message: 'Check the expiry year' };
    return p;
  }

  function formatExpiry(raw) {
    var d = digits(raw);
    if (!d) return '';
    if (d.length === 1) return /[2-9]/.test(d) ? '0' + d + ' / ' : d;
    var month = d.slice(0, 2);
    var year = d.slice(2, 4);
    return year ? month + ' / ' + year : month + ' / ';
  }

  function validateCvv(cvv, brand) {
    var b = brandById(brand);
    var d = digits(cvv);
    if (!d) return { ok: false, message: 'Enter the security code' };
    if (b.cvv.indexOf(d.length) === -1) {
      return { ok: false, message: b.name + ' codes are ' + b.cvv.join(' or ') + ' digits' };
    }
    return { ok: true };
  }

  window.CardKit = {
    detectBrand: detectBrand,
    brandById: brandById,
    luhn: luhn,
    digits: digits,
    formatNumber: formatNumber,
    validateNumber: validateNumber,
    validateExpiry: validateExpiry,
    formatExpiry: formatExpiry,
    validateCvv: validateCvv
  };
})();
