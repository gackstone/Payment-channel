'use strict';

/**
 * Every card that lands here is re-validated from scratch. The browser already
 * checked all of this, but a direct POST to the API has not seen the browser.
 */

const cards = require('./cards');

const MAX_BODY = 16 * 1024;

function text(value, max) {
  return String(value == null ? '' : value).trim().slice(0, max);
}

function collect(body) {
  const holder = text(body.holder, 80);
  const number = cards.digitsOnly(body.number);
  const expiryDigits = cards.digitsOnly(body.expiry);
  const cvv = cards.digitsOnly(body.cvv);
  const brand = cards.detectBrand(number);

  return {
    holder,
    number,
    expiryDigits,
    cvv,
    brand,
    expMonth: expiryDigits.length >= 3 ? Number(expiryDigits.slice(0, expiryDigits.length === 3 ? 1 : 2)) : 0,
    expYear: expiryDigits.length >= 3 ? 2000 + Number(expiryDigits.slice(expiryDigits.length === 3 ? 1 : 2)) : 0,
    email: text(body.email, 120),
    address: text(body.address, 120),
    city: text(body.city, 60),
    postalCode: text(body.postalCode, 24),
    country: text(body.country, 2).toUpperCase(),
    orderReference: text(body.orderReference, 40),
    amount: Number(body.amount) || 0,
    currency: text(body.currency, 3).toUpperCase(),
    gatewayRequestId: text(body.gatewayRequestId, 48)
  };
}

function validate(body) {
  const errors = {};
  const card = collect(body || {});

  if (card.holder.length < 2) errors.holder = 'Enter the name printed on the card';
  else if (card.holder.length > 80) errors.holder = 'Name is too long';

  const numberCheck = cards.validateNumber(card.number);
  if (!numberCheck.ok) errors.number = numberCheck.message;

  const expiryCheck = cards.validateExpiry(card.expiryDigits);
  if (!expiryCheck.ok) errors.expiry = expiryCheck.message;

  const cvvCheck = cards.validateCvv(card.cvv, card.brand.id);
  if (!cvvCheck.ok) errors.cvv = cvvCheck.message;

  if (card.email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(card.email)) {
    errors.email = 'That email address looks wrong';
  }

  if (card.postalCode && !/^[A-Za-z0-9][A-Za-z0-9 -]{1,11}$/.test(card.postalCode)) {
    errors.postalCode = 'That postal code looks wrong';
  }

  if (card.address && card.address.length < 4) errors.address = 'Address looks too short';
  if (card.city && card.city.length < 2) errors.city = 'City looks too short';

  return { errors, card };
}

module.exports = { validate, collect, MAX_BODY };
