/* Renders only payment brand logos that are enabled in /api/config. */
(function () {
  'use strict';

  function applyBrands(enabledBrands) {
    var footer = document.getElementById('payment-footer');
    if (!footer) return;
    var list = footer.querySelector('.brandbar-list');
    var empty = document.getElementById('brandbar-empty');
    var enabled = Array.isArray(enabledBrands) ? enabledBrands : [];
    var items = footer.querySelectorAll('[data-brand]');
    var visibleCount = 0;

    Array.prototype.forEach.call(items, function (item) {
      var show = enabled.indexOf(item.dataset.brand) !== -1;
      item.hidden = !show;
      if (show) visibleCount += 1;
    });

    if (list) list.hidden = visibleCount === 0;
    if (empty) empty.hidden = visibleCount > 0;
  }

  window.PaymentBrands = { apply: applyBrands };

  fetch('/api/config', { cache: 'no-store' })
    .then(function (r) { return r.json(); })
    .then(function (cfg) { applyBrands(cfg && cfg.enabledBrands); })
    .catch(function () { applyBrands([]); });
})();
