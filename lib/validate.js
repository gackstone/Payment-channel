'use strict';

/**
 * Server-side validation for checkout contact, international billing,
 * payment method selection, and idempotency keys.
 * Raw card numbers and CVVs are strictly rejected.
 */

const MAX_BODY = 16 * 1024;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const COUNTRY_RE = /^[A-Z]{2}$/;
const POSTAL_OPTIONAL_COUNTRIES = new Set(['AE', 'AG', 'AW', 'BS', 'BZ', 'GD', 'HK', 'MO', 'QA', 'SC']);

function text(value, max) {
  return String(value == null ? '' : value).trim().slice(0, max);
}

function validateCheckout(body, config) {
  const input = body && typeof body === 'object' ? body : {};
  const errors = {};

  // Reject any attempt to send raw card PAN or CVV to this server.
  if (input.number || input.cvv || input.cardNumber || input.securityCode) {
    errors.form = 'Raw card details are not accepted by this endpoint. Use the hosted payment provider.';
    return { errors, data: null };
  }

  const email = text(input.email, 120).toLowerCase();
  const fullName = text(input.fullName || input.holder, 100);
  const country = text(input.country, 2).toUpperCase();
  const address = text(input.address, 140);
  const address2 = text(input.address2, 100);
  const city = text(input.city, 80);
  const region = text(input.region, 80);
  const postalCode = text(input.postalCode, 20);
  const paymentMethod = text(input.paymentMethod, 20).toLowerCase();
  const idempotencyKey = text(input.idempotencyKey, 80);

  if (!EMAIL_RE.test(email)) {
    errors.email = 'Enter a valid email address';
  }
  if (fullName.length < 2) {
    errors.fullName = 'Enter your full name (at least 2 characters)';
  }

  if (!COUNTRY_RE.test(country)) {
    errors.country = 'Select a valid country';
  }
  if (address.length < 4) {
    errors.address = 'Enter your street address';
  }
  if (city.length < 2) {
    errors.city = 'Enter your city';
  }
  if ((country === 'US' || country === 'CA' || country === 'AU') && region.length < 2) {
    errors.region = 'Enter your state, province, or region';
  }

  if (POSTAL_OPTIONAL_COUNTRIES.has(country)) {
    if (postalCode && !/^[A-Za-z0-9][A-Za-z0-9\s-]{1,11}$/.test(postalCode)) {
      errors.postalCode = 'Enter a valid postal code';
    }
  } else if (!/^[A-Za-z0-9][A-Za-z0-9\s-]{1,11}$/.test(postalCode)) {
    errors.postalCode = 'Enter a valid postal / ZIP code';
  }

  if (paymentMethod !== 'card' && paymentMethod !== 'paypal') {
    errors.paymentMethod = 'Select a supported payment method';
  } else if (paymentMethod === 'card' && !(config && config.stripe && config.stripe.enabled)) {
    errors.paymentMethod = 'Card payments are not currently configured';
  } else if (paymentMethod === 'paypal' && !(config && config.paypal && config.paypal.enabled)) {
    errors.paymentMethod = 'PayPal is not currently configured';
  }

  if (!idempotencyKey || !/^[A-Za-z0-9_-]{8,80}$/.test(idempotencyKey)) {
    errors.form = 'Missing or invalid request idempotency key. Refresh and try again.';
  }

  return {
    errors,
    data: Object.keys(errors).length ? null : {
      email,
      fullName,
      country,
      address,
      address2,
      city,
      region,
      postalCode,
      paymentMethod,
      provider: paymentMethod === 'paypal' ? 'paypal' : 'stripe',
      idempotencyKey
    }
  };
}

module.exports = { validateCheckout, MAX_BODY, POSTAL_OPTIONAL_COUNTRIES };
