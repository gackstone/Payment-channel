'use strict';

/**
 * Card helpers: brand detection, Luhn check, formatting, per-brand lengths.
 * Mirrored on the client (public/cards.js) so the form can validate live.
 */

const BRANDS = [
  { id: 'visa', name: 'Visa', test: /^4/, lengths: [13, 16, 19], gaps: [4, 8, 12], cvv: [3] },
  { id: 'mastercard', name: 'Mastercard', test: /^(5[1-5]|2[2-7])/, lengths: [16], gaps: [4, 8, 12], cvv: [3] },
  { id: 'amex', name: 'American Express', test: /^3[47]/, lengths: [15], gaps: [4, 10], cvv: [4] },
  { id: 'discover', name: 'Discover', test: /^(6011|64[4-9]|65)/, lengths: [16, 19], gaps: [4, 8, 12], cvv: [3] },
  { id: 'diners', name: 'Diners Club', test: /^(30[0-5]|36|38|39)/, lengths: [14, 16, 19], gaps: [4, 10], cvv: [3] },
  { id: 'jcb', name: 'JCB', test: /^35(2[89]|[3-8][0-9])/, lengths: [16, 19], gaps: [4, 8, 12], cvv: [3] },
  { id: 'maestro', name: 'Maestro', test: /^(50|5[6-8]|6[3-9])/, lengths: [12, 13, 14, 15, 16, 17, 18, 19], gaps: [4, 8, 12], cvv: [3] },
  { id: 'unionpay', name: 'UnionPay', test: /^62/, lengths: [16, 17, 18, 19], gaps: [4, 8, 12], cvv: [3] }
];

const UNKNOWN = { id: 'unknown', name: 'Card', test: null, lengths: [12, 13, 14, 15, 16, 17, 18, 19], gaps: [4, 8, 12], cvv: [3, 4] };

function digitsOnly(value) {
  return String(value == null ? '' : value).replace(/\D/g, '');
}

function detectBrand(number) {
  const digits = digitsOnly(number);
  if (!digits) return UNKNOWN;
  for (const brand of BRANDS) {
    if (brand.test.test(digits)) return brand;
  }
  return UNKNOWN;
}

function brandById(id) {
  return BRANDS.find((b) => b.id === id) || UNKNOWN;
}

/** Luhn checksum. Returns true for a valid number. */
function luhn(number) {
  const digits = digitsOnly(number);
  if (digits.length < 12) return false;
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let d = Number(digits[i]);
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

/** Group digits per brand gap positions: '4242 4242 4242 4242'. */
function formatNumber(number, brand) {
  const b = brand || detectBrand(number);
  const digits = digitsOnly(number).slice(0, Math.max(...b.lengths));
  let out = '';
  for (let i = 0; i < digits.length; i += 1) {
    if (b.gaps.includes(i) && i !== 0) out += ' ';
    out += digits[i];
  }
  return out;
}

function validateNumber(number) {
  const digits = digitsOnly(number);
  const brand = detectBrand(digits);
  if (!digits) return { ok: false, message: 'Enter the card number' };
  if (!brand.lengths.includes(digits.length)) {
    return { ok: false, message: `Card number must be ${brand.lengths.join(' or ')} digits` };
  }
  if (!luhn(digits)) return { ok: false, message: 'Card number failed the checksum' };
  return { ok: true, brand: brand.id };
}

/** Accepts 'MM/YY', 'MM / YY', 'MMYY', 'M/YY'. Returns { ok, month, year }. */
function parseExpiry(raw) {
  const digits = digitsOnly(raw);
  if (!digits) return { ok: false, message: 'Enter the expiry date' };
  let month;
  let year;
  if (digits.length === 3) {
    month = Number(digits.slice(0, 1));
    year = digits.slice(1);
  } else if (digits.length === 4) {
    month = Number(digits.slice(0, 2));
    year = digits.slice(2);
  } else {
    return { ok: false, message: 'Use MM/YY' };
  }
  if (!(month >= 1 && month <= 12)) return { ok: false, message: 'Month must be 01 to 12' };
  return { ok: true, month, year: 2000 + Number(year) };
}

/** Expiry must be this month or later. */
function validateExpiry(raw, now) {
  const parsed = parseExpiry(raw);
  if (!parsed.ok) return { ok: false, message: parsed.message };
  const ref = now || new Date();
  const refYear = ref.getFullYear();
  const refMonth = ref.getMonth() + 1;
  if (parsed.year < refYear || (parsed.year === refYear && parsed.month < refMonth)) {
    return { ok: false, message: 'Card has expired' };
  }
  if (parsed.year > refYear + 20) return { ok: false, message: 'Expiry year looks wrong' };
  return { ok: true, month: parsed.month, year: parsed.year };
}

function formatExpiry(raw) {
  const digits = digitsOnly(raw);
  if (!digits) return '';
  if (digits.length === 1) return /[2-9]/.test(digits) ? `0${digits} / ` : digits;
  const month = digits.slice(0, 2);
  const year = digits.slice(2, 4);
  return year ? `${month} / ${year}` : `${month} / `;
}

function validateCvv(cvv, brand) {
  const b = brandById(brand);
  const digits = digitsOnly(cvv);
  if (!digits) return { ok: false, message: 'Enter the security code' };
  if (!b.cvv.includes(digits.length)) {
    return { ok: false, message: `${b.name} security codes are ${b.cvv.join(' or ')} digits` };
  }
  return { ok: true };
}

module.exports = {
  BRANDS,
  UNKNOWN,
  detectBrand,
  brandById,
  luhn,
  digitsOnly,
  formatNumber,
  validateNumber,
  parseExpiry,
  validateExpiry,
  formatExpiry,
  validateCvv
};
