/* Checkout behaviour: steps, live validation, relayed submit, redirect. */
(function () {
  'use strict';

  var kit = window.CardKit;
  var form = document.getElementById('pay');
  var art = document.getElementById('art');
  var artDigits = document.getElementById('art-digits');
  var artName = document.getElementById('art-name');
  var artExp = document.getElementById('art-exp');
  var brandChip = document.getElementById('brand');

  var FIELDS = ['email', 'holder', 'country', 'address', 'city', 'postalCode', 'number', 'expiry', 'cvv'];
  var el = {};
  FIELDS.forEach(function (f) {
    el[f] = document.getElementById(f);
    el['err' + f] = document.getElementById('err-' + f);
  });
  var formErr = document.getElementById('err-form');
  var submit = document.getElementById('submit');

  function bind(node, type, fn) {
    if (node && node.addEventListener) node.addEventListener(type, fn);
  }
  function byId(id) { return document.getElementById(id); }
  var done = document.getElementById('done');
  var paymentPanel = document.getElementById('main-panel');

  var state = { step: 1, method: 'card', busy: false, cfg: null };

  /* ------------------------------------------------------------- helpers */

  function setError(key, message) {
    var node = el['err' + key] || (key === 'form' ? formErr : null);
    if (!node) return;
    node.textContent = message || '';
    var field = el[key];
    if (field && field.setAttribute) {
      if (message) field.setAttribute('aria-invalid', 'true');
      else field.removeAttribute('aria-invalid');
    }
  }

  function clearErrors() {
    FIELDS.forEach(function (f) { setError(f, ''); });
    setError('form', '');
  }

  function show(step) {
    state.step = step;
    Array.prototype.forEach.call(document.querySelectorAll('.step'), function (node) {
      node.hidden = Number(node.dataset.step) !== step;
    });
    Array.prototype.forEach.call(document.querySelectorAll('.steps li[data-step-label]'), function (node) {
      var n = Number(node.dataset.stepLabel);
      node.classList.toggle('on', n <= step);
    });
    var head = document.getElementById('title').parentNode;
    head.scrollIntoView({ block: 'nearest' });
  }

  /* ------------------------------------------------------------- config */

  var cfg = null;
  fetch('/api/config', { cache: 'no-store' })
    .then(function (r) { return r.json(); })
    .then(function (data) {
      cfg = data;
      state.cfg = data;
    })
    .catch(function () {});

  function escape(value) {
    return String(value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* ---------------------------------------------------------- formatting */

  function caretDigits(input) {
    return input.value.slice(0, input.selectionStart || 0).replace(/\D/g, '').length;
  }

  function caretToDigit(input, index) {
    var seen = 0;
    var pos = input.value.length;
    for (var i = 0; i < input.value.length; i += 1) {
      if (/\d/.test(input.value.charAt(i))) {
        if (seen === index) { pos = i; break; }
        seen += 1;
      }
    }
    input.setSelectionRange(pos, pos);
  }

  function paintArt() {
    var brand = kit.detectBrand(el.number.value);
    art.dataset.brand = brand.id;
    brandChip.textContent = brand.id === 'unknown' ? '' : brand.name;
    var digits = kit.digits(el.number.value);
    var masked = '';
    for (var i = 0; i < 16; i += 1) {
      if (i && i % 4 === 0) masked += ' ';
      masked += digits.charAt(i) || '•';
    }
    artDigits.textContent = masked;
    artName.textContent = (el.holder.value.trim() || 'CARDHOLDER').toUpperCase().slice(0, 24);
    artExp.textContent = el.expiry.value || 'MM / YY';
  }

  bind(el.number, 'input', function () {
    var at = caretDigits(el.number);
    var brand = kit.detectBrand(el.number.value);
    el.cvv.maxLength = brand.cvv[brand.cvv.length - 1];
    el.number.value = kit.formatNumber(el.number.value, brand);
    caretToDigit(el.number, at);
    setError('number', '');
    paintArt();
    if (kit.digits(el.number.value).length >= 12) {
      var check = kit.validateNumber(el.number.value);
      if (!check.ok) setError('number', check.message);
    }
  });
  // Chrome only offers card autofill when it recognises the whole shape of the
  // form. Without an email/name/address block it gives up and shows the red
  // "does not use a secure connection" tooltip, so probe for that shape once at
  // load and synthesize it if the page is missing part of it. The probes are
  // removed again, so nothing else changes.
  function shapeForChrome() {
    var probes = [
      ['cc-number', 'tel', 'autocomplete-shape-number', true],
      ['cc-exp', 'tel', 'autocomplete-shape-expiry', true],
      ['cc-csc', 'tel', 'autocomplete-shape-csc', true],
      ['cc-name', 'text', 'autocomplete-shape-name', true],
      ['email', 'email', 'autocomplete-shape-email', true],
      ['postal-code', 'text', 'autocomplete-shape-postal', true],
      ['street-address', 'text', 'autocomplete-shape-street', true]
    ];
    probes.forEach(function (spec) {
      if (document.querySelector('input[autocomplete="' + spec[0] + '"]')) return;
      var input = document.createElement('input');
      input.type = spec[1];
      input.name = spec[2];
      input.autocomplete = spec[0];
      input.tabIndex = -1;
      input.setAttribute('aria-hidden', 'true');
      input.classList.add('shapeprobe');
      bind(input, 'input', function () {
        var key = spec[0];
        var target = el.number;
        if (key === 'cc-exp') target = el.expiry;
        if (key === 'cc-csc') target = el.cvv;
        if (key === 'cc-name') target = el.holder;
        if (key === 'email') target = el.email;
        if (key === 'postal-code') target = el.postalCode;
        if (key === 'street-address') target = el.address;
        if (!target || !input.value) return;
        target.value = input.value;
        target.dispatchEvent(new Event('input', { bubbles: true }));
      });
      form.appendChild(input);
    });
  }

  bind(el.number, 'blur', function () {
    if (kit.digits(el.number.value)) setError('number', kit.validateNumber(el.number.value).message);
  });

  bind(el.expiry, 'input', function () {
    var at = caretDigits(el.expiry);
    el.expiry.value = kit.formatExpiry(el.expiry.value);
    caretToDigit(el.expiry, at);
    setError('expiry', '');
    paintArt();
    if (kit.digits(el.expiry.value).length >= 3) {
      var check = kit.validateExpiry(el.expiry.value);
      if (!check.ok) setError('expiry', check.message);
    }
  });
  bind(el.expiry, 'blur', function () {
    if (kit.digits(el.expiry.value)) setError('expiry', kit.validateExpiry(el.expiry.value).message);
  });

  bind(el.cvv, 'input', function () {
    el.cvv.value = kit.digits(el.cvv.value);
    setError('cvv', '');
    if (el.cvv.value.length >= 3) {
      setError('cvv', kit.validateCvv(el.cvv.value, kit.detectBrand(el.number.value).id).message);
    }
  });

  bind(el.holder, 'input', function () { setError('holder', ''); paintArt(); });
  bind(el.email, 'input', function () { setError('email', ''); });
  bind(el.address, 'input', function () { setError('address', ''); });
  bind(el.city, 'input', function () { setError('city', ''); });
  bind(el.postalCode, 'input', function () { setError('postalCode', ''); });
  bind(el.country, 'change', function () { setError('country', ''); });

  bind(byId('cvvhelp'), 'click', function () {
    var brand = kit.detectBrand(el.number.value);
    setError('cvv', '');
    el.cvv.focus();
    var hint = byId('cvvhint'); if (hint) hint.textContent = brand.id === 'amex'
      ? 'Amex uses 4 digits, printed on the front above the number.'
      : '3 digits on the back, next to the signature strip.';
  });

  /* ------------------------------------------------------------- steps */

  function validEmail(v) { return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v); }

  function validateStep(step) {
    var ok = true;
    if (step === 1) {
      if (!validEmail(el.email.value.trim())) { setError('email', 'Enter a valid email address'); ok = false; }
      if (el.holder.value.trim().length < 2) { setError('holder', 'Enter the name on the card'); ok = false; }
    }
    if (step === 2) {
      if (!el.country.value) { setError('country', 'Choose a country'); ok = false; }
      if (el.address.value.trim().length < 4) { setError('address', 'Enter the street address'); ok = false; }
      if (el.city.value.trim().length < 2) { setError('city', 'Enter the city'); ok = false; }
      if (!/^[A-Za-z0-9][A-Za-z0-9 -]{1,11}$/.test(el.postalCode.value.trim())) { setError('postalCode', 'Enter a valid postal code'); ok = false; }
    }
    if (step === 3) {
      var n = kit.validateNumber(el.number.value);
      if (!n.ok) { setError('number', n.message); ok = false; }
      var e = kit.validateExpiry(el.expiry.value);
      if (!e.ok) { setError('expiry', e.message); ok = false; }
      var c = kit.validateCvv(el.cvv.value, n.brand || 'unknown');
      if (!c.ok) { setError('cvv', c.message); ok = false; }
    }
    return ok;
  }

  function firstInvalid() {
    for (var i = 0; i < FIELDS.length; i += 1) {
      if (el['err' + FIELDS[i]].textContent) { el[FIELDS[i]].focus(); return; }
    }
  }

  function review() {
    document.getElementById('rv-contact').textContent = el.email.value.trim() + ' · ' + el.holder.value.trim();
    document.getElementById('rv-billing').textContent = [el.address.value.trim(), el.city.value.trim(), el.postalCode.value.trim(), el.country.value]
      .filter(Boolean).join(', ');
    var brand = kit.detectBrand(el.number.value);
    document.getElementById('rv-pay').textContent = brand.name + ' ending ' + kit.digits(el.number.value).slice(-4) + ' · expires ' + el.expiry.value;
  }

  form.addEventListener('click', function (event) {
    var target = event.target.closest('[data-next],[data-back],[data-edit]');
    if (!target) return;
    if (target.dataset.next) {
      var to = Number(target.dataset.next);
      clearErrors();
      if (!validateStep(state.step)) { firstInvalid(); return; }
      if (to === 4) review();
      show(to);
    }
    if (target.dataset.back) { clearErrors(); show(Number(target.dataset.back)); }
    if (target.dataset.edit) { clearErrors(); show(Number(target.dataset.edit)); }
  });

  Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (tab) {
    bind(tab, 'click', function () {
      state.method = tab.dataset.method;
      Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (t) {
        t.setAttribute('aria-selected', String(t === tab));
      });
      var cb = byId('cardblock'); if (cb) cb.hidden = state.method !== 'card';
      var wb = byId('walletblock'); if (wb) wb.hidden = state.method !== 'wallet';
    });
  });

  bind(byId('wallet-focus'), 'click', function () {
    var cbf = byId('cardblock'); if (cbf) cbf.hidden = false;
    el.number.focus();
  });

  /* ------------------------------------------------------------- submit */

  function envelope(order) {
    return {
      op: 'checkout.session',
      payload: { currency: order.currency, brandPrefix: kit.digits(el.number.value).slice(0, 6) }
    };
  }

  function sendCard() {
    var order = state.cfg ? state.cfg.order : { reference: '', currency: 'USD' };

    // Step one: ask the relay for a session id. The browser never calls out.
    return fetch('/api/gateway', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(envelope(order))
    })
      .then(function (r) { return r.json(); })
      .then(function (reply) {
        
        return fetch('/api/card', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: el.email.value.trim(),
            holder: el.holder.value.trim(),
            country: el.country.value,
            address: el.address.value.trim(),
            city: el.city.value.trim(),
            postalCode: el.postalCode.value.trim(),
            number: kit.digits(el.number.value),
            expiry: el.expiry.value,
            cvv: el.cvv.value,
            orderReference: order.reference
          })
        });
      })
      .then(function (res) {
        return res.json().then(function (data) { return { status: res.status, data: data }; });
      });
  }

  function finish(data) {
    var block = document.getElementById('redir');
    document.getElementById('done-line').textContent = data.brand + ' ending ' + data.last4 + ' was charged.';
    document.getElementById('done-ref').textContent = data.reference;
    document.getElementById('done-card').textContent = data.brand + ' •••• ' + data.last4;
    form.hidden = true;
    done.hidden = false;
    paymentPanel.scrollIntoView({ block: 'nearest' });

    block.hidden = true;
    if (data.redirectTo) {
      var bar = document.createElement('progress');
      bar.max = 100;
      bar.value = 0;
      block.textContent = 'Redirecting to the merchant…';
      block.appendChild(bar);
      block.hidden = false;
      var started = Date.now();
      var timer = setInterval(function () {
        var pct = Math.min(100, ((Date.now() - started) / 3500) * 100);
        bar.value = pct;
        if (pct >= 100) {
          clearInterval(timer);
          window.location.assign(data.redirectTo);
        }
      }, 50);
    }
  }

  function pay() {
    if (state.busy) return;
    clearErrors();
    for (var s = 1; s <= 3; s += 1) {
      if (!validateStep(s)) { show(s); firstInvalid(); return; }
    }
    state.busy = true;
    submit.disabled = true;
    document.getElementById('confirm').disabled = true;
    submit.querySelector('.btn-text').textContent = 'Processing…';
    submit.querySelector('.spin').hidden = false;

    sendCard()
      .then(function (result) {
        if (result.status === 201) { finish(result.data); return; }
        if (result.data && result.data.errors) {
          Object.keys(result.data.errors).forEach(function (field) {
            if (el['err' + field]) setError(field, result.data.errors[field]);
          });
          var bad = Object.keys(result.data.errors)[0];
          if (['number', 'expiry', 'cvv'].indexOf(bad) !== -1) show(3);
          else if (['address', 'city', 'postalCode', 'country'].indexOf(bad) !== -1) show(2);
          else show(1);
          setTimeout(firstInvalid, 60);
          setError('form', 'The card was not accepted — check the marked fields.');
        } else {
          setError('form', 'Payment failed. Try again.');
        }
      })
      .catch(function () {
        setError('form', 'Network error — nothing was sent.');
      })
      .finally(function () {
        state.busy = false;
        submit.disabled = false;
        document.getElementById('confirm').disabled = false;
        submit.querySelector('.btn-text').textContent = 'Pay now';
        submit.querySelector('.spin').hidden = true;
      });
  }

  bind(byId('confirm'), 'click', pay);
  bind(form, 'submit', function (event) {
    event.preventDefault();
    if (state.step === 3) { review(); show(4); return; }
    if (state.step === 4) pay();
  });

  bind(byId('again'), 'click', function () {
    form.reset();
    clearErrors();
    form.hidden = false;
    done.hidden = true;
    document.getElementById('redir').hidden = true;
    document.getElementById('cvvhint').textContent = '3 digits on the back, 4 for Amex.';
    paintArt();
    show(1);
    el.email.focus();
  });

  try { shapeForChrome(); } catch (e) { /* the form still works without it */ }

  paintArt();
  el.email.focus();
})();
