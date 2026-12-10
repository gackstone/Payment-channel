/* 4-stage hosted checkout behaviour: validation, navigation, session creation, webhook verification & receipts. */
(function () {
  'use strict';

  var DRAFT_KEY = 'ccp_checkout_draft_v1';
  var POSTAL_OPTIONAL = { AE: 1, AG: 1, AW: 1, BS: 1, BZ: 1, GD: 1, HK: 1, MO: 1, QA: 1, SC: 1 };
  var STATE_REQUIRED = { US: 1, CA: 1, AU: 1 };

  var form = document.getElementById('pay');
  var paymentPanel = document.getElementById('main-panel');
  var progressSteps = document.getElementById('progress-steps');
  var connBadge = document.getElementById('conn-badge');

  var FIELDS = ['email', 'fullName', 'country', 'address', 'address2', 'city', 'region', 'postalCode'];
  var el = {};
  FIELDS.forEach(function (f) {
    el[f] = document.getElementById(f);
    el['err' + f] = document.getElementById('err-' + f);
  });
  var errPaymentMethod = document.getElementById('err-paymentMethod');
  var formErr = document.getElementById('err-form');

  var confirmBtn = document.getElementById('confirm');
  var retryReviewBtn = document.getElementById('retry-review');
  var btnToReview = document.getElementById('btn-to-review');

  var optCard = document.getElementById('opt-card');
  var optPaypal = document.getElementById('opt-paypal');
  var noProviderNotice = document.getElementById('no-provider-notice');

  var verifyingView = document.getElementById('verifying');
  var doneView = document.getElementById('done');
  var failedView = document.getElementById('failed');

  var state = {
    step: 1,
    paymentMethod: '',
    busy: false,
    cfg: null,
    idempotencyKey: generateIdempotencyKey(),
    pollTimer: null
  };

  /* ------------------------------------------------------------- helpers */

  function generateIdempotencyKey() {
    if (window.crypto && window.crypto.getRandomValues) {
      var arr = new Uint8Array(12);
      window.crypto.getRandomValues(arr);
      return 'idem_' + Array.prototype.map.call(arr, function (b) {
        return ('0' + b.toString(16)).slice(-2);
      }).join('');
    }
    return 'idem_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);
  }

  function money(value, currency) {
    var num = Number(value || 0);
    var cur = currency || 'USD';
    try {
      return new Intl.NumberFormat(undefined, { style: 'currency', currency: cur }).format(num);
    } catch (e) {
      return num.toFixed(2) + ' ' + cur;
    }
  }

  function setError(key, message) {
    var node = key === 'paymentMethod' ? errPaymentMethod : (key === 'form' ? formErr : el['err' + key]);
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
    setError('paymentMethod', '');
    setError('form', '');
  }

  function saveDraft() {
    try {
      var payload = {};
      FIELDS.forEach(function (f) { payload[f] = el[f] ? el[f].value : ''; });
      payload.paymentMethod = state.paymentMethod;
      sessionStorage.setItem(DRAFT_KEY, JSON.stringify(payload));
    } catch (e) {}
  }

  function restoreDraft() {
    try {
      var raw = sessionStorage.getItem(DRAFT_KEY);
      if (!raw) return;
      var data = JSON.parse(raw);
      FIELDS.forEach(function (f) {
        if (el[f] && typeof data[f] === 'string') el[f].value = data[f];
      });
      if (data.paymentMethod) selectMethod(data.paymentMethod);
    } catch (e) {}
  }

  function clearDraft() {
    try { sessionStorage.removeItem(DRAFT_KEY); } catch (e) {}
  }

  function showStep(step) {
    state.step = step;
    form.hidden = false;
    progressSteps.hidden = false;
    verifyingView.hidden = true;
    doneView.hidden = true;
    failedView.hidden = true;

    Array.prototype.forEach.call(document.querySelectorAll('.step'), function (node) {
      node.hidden = Number(node.dataset.step) !== step;
    });
    Array.prototype.forEach.call(document.querySelectorAll('.steps li[data-step-label]'), function (node) {
      var n = Number(node.dataset.stepLabel);
      node.classList.toggle('on', n <= step);
    });
    paymentPanel.scrollIntoView({ block: 'nearest' });
  }

  function showView(name) {
    form.hidden = true;
    progressSteps.hidden = true;
    verifyingView.hidden = name !== 'verifying';
    doneView.hidden = name !== 'done';
    failedView.hidden = name !== 'failed';
    paymentPanel.scrollIntoView({ block: 'nearest' });
  }

  /* ---------------------------------------------------- connection & cfg */

  function updateConnectionBadge(cfg) {
    var isHttps = window.location.protocol === 'https:' || (cfg && cfg.transport === 'tls');
    if (isHttps) {
      connBadge.textContent = 'HTTPS encrypted';
      connBadge.className = 'conn-badge tls';
    } else {
      connBadge.textContent = 'Local HTTP (use HTTPS in production)';
      connBadge.className = 'conn-badge local';
    }
  }

  function selectMethod(method) {
    state.paymentMethod = method;
    var inputs = document.querySelectorAll('input[name="paymentMethod"]');
    Array.prototype.forEach.call(inputs, function (inp) {
      var match = inp.value === method;
      inp.checked = match;
      var card = inp.closest('.method-card');
      if (card) card.classList.toggle('selected', match);
    });
    setError('paymentMethod', '');
  }

  function applyConfig(cfg) {
    state.cfg = cfg;
    updateConnectionBadge(cfg);
    if (window.PaymentBrands && cfg) {
      window.PaymentBrands.apply(cfg.enabledBrands);
    }

    var stripeOn = Boolean(cfg && cfg.providers && cfg.providers.stripe && cfg.providers.stripe.enabled);
    var paypalOn = Boolean(cfg && cfg.providers && cfg.providers.paypal && cfg.providers.paypal.enabled);

    optCard.hidden = !stripeOn;
    optPaypal.hidden = !paypalOn;
    noProviderNotice.hidden = stripeOn || paypalOn;
    btnToReview.disabled = !(stripeOn || paypalOn);

    if (state.paymentMethod === 'card' && !stripeOn) state.paymentMethod = '';
    if (state.paymentMethod === 'paypal' && !paypalOn) state.paymentMethod = '';

    if (!state.paymentMethod) {
      if (stripeOn) selectMethod('card');
      else if (paypalOn) selectMethod('paypal');
    } else {
      selectMethod(state.paymentMethod);
    }

    if (state.step === 4) paintReview();
  }

  function loadConfig() {
    updateConnectionBadge(null);
    return fetch('/api/config', { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (data) {
        applyConfig(data);
        return data;
      })
      .catch(function () {
        noProviderNotice.hidden = false;
        btnToReview.disabled = true;
      });
  }

  /* --------------------------------------------------- dynamic fields */

  function syncCountryLabels() {
    var c = el.country.value;
    var reqPostal = !POSTAL_OPTIONAL[c];
    var reqRegion = Boolean(STATE_REQUIRED[c]);
    document.getElementById('lbl-postal').textContent = reqPostal ? 'Postal / ZIP code *' : 'Postal / ZIP code (optional)';
    document.getElementById('lbl-region').textContent = reqRegion ? 'State / Province / Region *' : 'State / Province / Region (optional)';
  }

  el.country.addEventListener('change', function () {
    syncCountryLabels();
    setError('country', '');
    setError('region', '');
    setError('postalCode', '');
  });

  FIELDS.forEach(function (f) {
    if (!el[f]) return;
    el[f].addEventListener('input', function () { setError(f, ''); });
  });

  Array.prototype.forEach.call(document.querySelectorAll('input[name="paymentMethod"]'), function (inp) {
    inp.addEventListener('change', function () {
      if (inp.checked) selectMethod(inp.value);
    });
  });

  /* --------------------------------------------------------- validation */

  function validEmail(v) { return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v); }

  function validateStep(step) {
    var ok = true;
    if (step === 1) {
      if (!validEmail(el.email.value.trim())) {
        setError('email', 'Enter a valid email address');
        ok = false;
      }
      if (el.fullName.value.trim().length < 2) {
        setError('fullName', 'Enter your full name (at least 2 characters)');
        ok = false;
      }
    }
    if (step === 2) {
      var c = el.country.value;
      if (!c) { setError('country', 'Select a country or region'); ok = false; }
      if (el.address.value.trim().length < 4) { setError('address', 'Enter your street address'); ok = false; }
      if (el.city.value.trim().length < 2) { setError('city', 'Enter your city'); ok = false; }
      if (STATE_REQUIRED[c] && el.region.value.trim().length < 2) {
        setError('region', 'Enter your state, province, or region');
        ok = false;
      }
      var postal = el.postalCode.value.trim();
      if (!POSTAL_OPTIONAL[c]) {
        if (!/^[A-Za-z0-9][A-Za-z0-9\s-]{1,11}$/.test(postal)) {
          setError('postalCode', 'Enter a valid postal or ZIP code');
          ok = false;
        }
      } else if (postal && !/^[A-Za-z0-9][A-Za-z0-9\s-]{1,11}$/.test(postal)) {
        setError('postalCode', 'Enter a valid postal code');
        ok = false;
      }
    }
    if (step === 3) {
      var stripeOn = Boolean(state.cfg && state.cfg.providers && state.cfg.providers.stripe && state.cfg.providers.stripe.enabled);
      var paypalOn = Boolean(state.cfg && state.cfg.providers && state.cfg.providers.paypal && state.cfg.providers.paypal.enabled);
      if (!stripeOn && !paypalOn) {
        setError('paymentMethod', 'No payment provider is configured in this environment.');
        ok = false;
      } else if (state.paymentMethod !== 'card' && state.paymentMethod !== 'paypal') {
        setError('paymentMethod', 'Select a payment method to continue');
        ok = false;
      } else if (state.paymentMethod === 'card' && !stripeOn) {
        setError('paymentMethod', 'Card checkout is not enabled');
        ok = false;
      } else if (state.paymentMethod === 'paypal' && !paypalOn) {
        setError('paymentMethod', 'PayPal is not enabled');
        ok = false;
      }
    }
    return ok;
  }

  function focusFirstInvalid() {
    for (var i = 0; i < FIELDS.length; i += 1) {
      var f = FIELDS[i];
      if (el['err' + f] && el['err' + f].textContent && el[f]) {
        el[f].focus();
        return;
      }
    }
  }

  function paintReview() {
    document.getElementById('rv-contact').textContent =
      el.fullName.value.trim() + ' · ' + el.email.value.trim();

    var countryLabel = el.country.options[el.country.selectedIndex]
      ? el.country.options[el.country.selectedIndex].text
      : el.country.value;
    document.getElementById('rv-billing').textContent = [
      el.address.value.trim(),
      el.address2.value.trim(),
      el.city.value.trim(),
      el.region.value.trim(),
      el.postalCode.value.trim(),
      countryLabel
    ].filter(Boolean).join(', ');

    document.getElementById('rv-pay').textContent = state.paymentMethod === 'paypal'
      ? 'PayPal (Hosted Approval)'
      : 'Credit or Debit Card (Stripe Hosted Checkout)';

    var order = (state.cfg && state.cfg.order) || {
      reference: 'ORD-4821',
      subtotalAmount: 129.5,
      feeAmount: 0,
      totalAmount: 129.5,
      currency: 'USD'
    };
    document.getElementById('rv-order-ref').textContent = order.reference;
    document.getElementById('rv-subtotal').textContent = money(order.subtotalAmount, order.currency);
    document.getElementById('rv-fee').textContent = money(order.feeAmount, order.currency);
    document.getElementById('rv-total').textContent = money(order.totalAmount, order.currency);
    document.getElementById('rv-status').textContent = 'Pending confirmation';
  }

  /* ---------------------------------------------------------- navigation */

  form.addEventListener('click', function (event) {
    var target = event.target.closest('[data-next],[data-back],[data-edit]');
    if (!target || state.busy) return;
    if (target.dataset.next) {
      var to = Number(target.dataset.next);
      clearErrors();
      if (!validateStep(state.step)) { focusFirstInvalid(); return; }
      saveDraft();
      if (to === 4) paintReview();
      showStep(to);
    }
    if (target.dataset.back) {
      clearErrors();
      saveDraft();
      showStep(Number(target.dataset.back));
    }
    if (target.dataset.edit) {
      clearErrors();
      showStep(Number(target.dataset.edit));
    }
  });

  form.addEventListener('submit', function (event) {
    event.preventDefault();
  });

  /* ----------------------------------------------------- session submit */

  function setBusy(busy) {
    state.busy = busy;
    confirmBtn.disabled = busy;
    confirmBtn.querySelector('.btn-text').textContent = busy ? 'Redirecting to provider…' : 'Confirm Payment';
    confirmBtn.querySelector('.spin').hidden = !busy;
  }

  function startCheckout() {
    if (state.busy) return;
    clearErrors();
    retryReviewBtn.hidden = true;

    for (var s = 1; s <= 3; s += 1) {
      if (!validateStep(s)) {
        showStep(s);
        focusFirstInvalid();
        return;
      }
    }

    saveDraft();
    setBusy(true);

    fetch('/api/checkout/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: el.email.value.trim(),
        fullName: el.fullName.value.trim(),
        country: el.country.value,
        address: el.address.value.trim(),
        address2: el.address2.value.trim(),
        city: el.city.value.trim(),
        region: el.region.value.trim(),
        postalCode: el.postalCode.value.trim(),
        paymentMethod: state.paymentMethod,
        idempotencyKey: state.idempotencyKey
      })
    })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (data) {
          return { status: res.status, data: data };
        });
      })
      .then(function (result) {
        if (result.status === 201 && result.data && result.data.checkoutUrl) {
          window.location.assign(result.data.checkoutUrl);
          return;
        }
        setBusy(false);
        if (result.data && result.data.errors) {
          var errs = result.data.errors;
          Object.keys(errs).forEach(function (field) { setError(field, errs[field]); });
          var first = Object.keys(errs)[0];
          if (first === 'paymentMethod') showStep(3);
          else if (['country', 'address', 'city', 'region', 'postalCode'].indexOf(first) !== -1) showStep(2);
          else if (['email', 'fullName'].indexOf(first) !== -1) showStep(1);
          setTimeout(focusFirstInvalid, 40);
          setError('form', errs.form || 'Check the highlighted fields and try again.');
        } else {
          state.idempotencyKey = generateIdempotencyKey();
          setError('form', (result.data && result.data.error) || 'Could not initialize payment session. Please retry.');
          retryReviewBtn.hidden = false;
        }
      })
      .catch(function () {
        setBusy(false);
        state.idempotencyKey = generateIdempotencyKey();
        setError('form', 'Network error while creating payment session. Please retry.');
        retryReviewBtn.hidden = false;
      });
  }

  confirmBtn.addEventListener('click', startCheckout);
  retryReviewBtn.addEventListener('click', startCheckout);

  /* ----------------------------------------- return / webhook status */

  function renderSuccess(tx) {
    clearDraft();
    var methodLabel = tx.provider === 'paypal'
      ? 'PayPal'
      : (tx.cardBrand ? (tx.cardBrand + (tx.cardLast4 ? ' •••• ' + tx.cardLast4 : '')) : 'Card (Stripe)');

    document.getElementById('done-line').textContent =
      'Payment of ' + money(tx.amount, tx.currency) + ' has been verified.';
    document.getElementById('done-ref').textContent = tx.reference;
    document.getElementById('done-order-ref').textContent = tx.orderReference;
    document.getElementById('done-email').textContent = tx.customerEmail;
    document.getElementById('done-method').textContent = methodLabel;
    document.getElementById('done-subtotal').textContent = money(tx.subtotalAmount, tx.currency);
    document.getElementById('done-fee').textContent = money(tx.feeAmount, tx.currency);
    document.getElementById('done-total').textContent = money(tx.amount, tx.currency);
    document.getElementById('done-paid-at').textContent = tx.paidAt
      ? new Date(tx.paidAt).toLocaleString()
      : new Date().toLocaleString();

    showView('done');

    var block = document.getElementById('redir');
    block.hidden = true;
    block.textContent = '';
    if (tx.redirectTo) {
      var bar = document.createElement('progress');
      bar.max = 100;
      bar.value = 0;
      block.textContent = 'Redirecting to destination…';
      block.appendChild(bar);
      block.hidden = false;
      var started = Date.now();
      var timer = setInterval(function () {
        var pct = Math.min(100, ((Date.now() - started) / 3500) * 100);
        bar.value = pct;
        if (pct >= 100) {
          clearInterval(timer);
          window.location.assign(tx.redirectTo);
        }
      }, 50);
    }
  }

  function renderFailed(reference, status, reason) {
    document.getElementById('fail-title').textContent =
      status === 'canceled' ? 'Payment canceled' : 'Payment failed';
    document.getElementById('fail-reason').textContent =
      reason || 'The payment was not completed. You can safely retry.';
    document.getElementById('fail-ref').textContent = reference || '—';
    var badge = document.getElementById('fail-status');
    badge.textContent = status || 'Failed';
    badge.className = 'status-pill ' + (status === 'canceled' ? 'canceled' : 'failed');
    showView('failed');
  }

  function checkTransactionStatus(reference, attemptsLeft) {
    fetch('/api/transactions/' + encodeURIComponent(reference) + '/status', { cache: 'no-store' })
      .then(function (r) {
        return r.json().then(function (d) { return { status: r.status, data: d }; });
      })
      .then(function (res) {
        if (res.status !== 200) {
          renderFailed(reference, 'failed', (res.data && res.data.error) || 'Transaction could not be found.');
          return;
        }
        var tx = res.data;
        if (tx.status === 'succeeded') {
          renderSuccess(tx);
          return;
        }
        if (tx.status === 'failed' || tx.status === 'canceled') {
          renderFailed(tx.reference, tx.status, tx.failureReason);
          return;
        }
        document.getElementById('verify-ref').textContent = tx.reference;
        document.getElementById('verify-status').textContent = tx.status;
        if (attemptsLeft > 0) {
          state.pollTimer = setTimeout(function () {
            checkTransactionStatus(reference, attemptsLeft - 1);
          }, 1500);
        } else {
          document.getElementById('verify-line').textContent =
            'Confirmation webhook has not arrived yet. Click "Check Status" to poll again.';
        }
      })
      .catch(function () {
        if (attemptsLeft > 0) {
          state.pollTimer = setTimeout(function () {
            checkTransactionStatus(reference, attemptsLeft - 1);
          }, 2000);
        } else {
          renderFailed(reference, 'failed', 'Unable to verify payment status.');
        }
      });
  }

  function handleProviderReturn() {
    var params = new URLSearchParams(window.location.search);
    var mode = params.get('checkout');
    var ref = params.get('ref');
    if (!mode || !ref) return false;

    if (mode === 'cancel') {
      fetch('/api/checkout/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reference: ref })
      })
        .catch(function () {})
        .finally(function () {
          renderFailed(ref, 'canceled', 'Payment was canceled before completion. You can safely retry.');
        });
      return true;
    }

    if (mode === 'paypal-return') {
      var token = params.get('token') || '';
      document.getElementById('verify-ref').textContent = ref;
      showView('verifying');
      fetch('/api/payments/paypal/capture', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reference: ref, orderId: token })
      })
        .then(function (r) { return r.json().then(function (d) { return { status: r.status, data: d }; }); })
        .then(function (res) {
          if (res.status >= 400) {
            renderFailed(ref, 'failed', (res.data && res.data.error) || 'PayPal capture could not be completed.');
            return;
          }
          checkTransactionStatus(ref, 10);
        })
        .catch(function () {
          renderFailed(ref, 'failed', 'Network error while capturing PayPal order.');
        });
      return true;
    }

    if (mode === 'success') {
      document.getElementById('verify-ref').textContent = ref;
      showView('verifying');
      checkTransactionStatus(ref, 10);
      return true;
    }

    return false;
  }

  function returnToHome() {
    if (state.pollTimer) clearTimeout(state.pollTimer);
    clearDraft();
    form.reset();
    clearErrors();
    state.idempotencyKey = generateIdempotencyKey();
    if (window.location.search) {
      window.history.replaceState({}, '', '/');
    }
    syncCountryLabels();
    loadConfig().then(function () { showStep(1); });
  }

  function retryAfterFailure() {
    if (state.pollTimer) clearTimeout(state.pollTimer);
    state.idempotencyKey = generateIdempotencyKey();
    if (window.location.search) {
      window.history.replaceState({}, '', '/');
    }
    restoreDraft();
    syncCountryLabels();
    loadConfig().then(function () {
      paintReview();
      showStep(4);
    });
  }

  document.getElementById('verify-refresh').addEventListener('click', function () {
    var ref = document.getElementById('verify-ref').textContent;
    if (ref) checkTransactionStatus(ref, 4);
  });
  document.getElementById('verify-home').addEventListener('click', returnToHome);
  document.getElementById('return-home').addEventListener('click', returnToHome);
  document.getElementById('fail-home').addEventListener('click', returnToHome);
  document.getElementById('retry-payment').addEventListener('click', retryAfterFailure);
  document.getElementById('print-receipt').addEventListener('click', function () { window.print(); });

  restoreDraft();
  syncCountryLabels();
  loadConfig();
  if (!handleProviderReturn()) {
    showStep(1);
    el.email.focus();
  }
})();
