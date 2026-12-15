(function () {
  'use strict';
  var state = { cards: [], redirects: [], user: '', filter: '' };

  /* --------------------------------------------------------------- utils */

  function $(id) { return document.getElementById(id); }

  function group(n) { return String(n).replace(/(.{4})/g, '$1 ').trim(); }

  function money(v, c) {
    try { return new Intl.NumberFormat(undefined, { style: 'currency', currency: c || 'USD' }).format(v); }
    catch { return Number(v).toFixed(2) + ' ' + (c || ''); }
  }

  function api(path, opts) {
    return fetch(path, Object.assign({ cache: 'no-store', headers: { 'Content-Type': 'application/json' } }, opts || {}))
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (b) { return { status: r.status, body: b }; });
      });
  }

  function cell(tr, text, cls) {
    var td = document.createElement('td');
    td.textContent = text == null || text === '' ? '—' : String(text);
    if (cls) td.className = cls;
    tr.appendChild(td);
    return td;
  }

  /* --------------------------------------------------------------- login */

  $('loginform').addEventListener('submit', function (e) {
    e.preventDefault();
    var msg = $('login-msg');
    var btn = $('loginbtn');
    msg.textContent = '';
    btn.disabled = true;
    api('/api/admin/login', { method: 'POST', body: JSON.stringify({ user: $('user').value, pass: $('pass').value }) })
      .then(function (r) {
        if (r.status === 200) {
          state.user = r.body.user || 'admin';
          enter();
          return;
        }
        if (r.status === 429) {
          var mins = Math.ceil((r.body.retryAfterMs || 60000) / 60000);
          msg.textContent = 'Too many attempts. Try again in ' + mins + ' min.';
        } else {
          msg.textContent = 'Wrong username or password.';
        }
      })
      .catch(function () { msg.textContent = 'Cannot reach the server.'; })
      .finally(function () { btn.disabled = false; });
  });

  function enter() {
    $('login').style.display = 'none';
    $('app').style.display = 'block';
    $('who').textContent = state.user;
    loadCards();
    loadRedirects();
  }

  $('logout').addEventListener('click', function () {
    api('/api/admin/logout', { method: 'POST' }).finally(function () { location.reload(); });
  });

  /* ---------------------------------------------------------------- view */

  Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (tab) {
    tab.addEventListener('click', function () {
      Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (t) {
        t.setAttribute('aria-selected', String(t === tab));
      });
      $('view-captures').hidden = tab.dataset.view !== 'captures';
      $('view-redirects').hidden = tab.dataset.view !== 'redirects';
    });
  });

  /* -------------------------------------------------------------- cards */

  function stats(cards) {
    var total = cards.reduce(function (sum, c) { return sum + (Number(c.amount) || 0); }, 0);
    var day = Date.now() - 86400000;
    $('s-count').textContent = String(cards.length);
    $('s-value').textContent = money(total, (cards[0] || {}).currency || 'USD');
    $('s-today').textContent = String(cards.filter(function (c) { return new Date(c.capturedAt).getTime() > day; }).length);
    $('s-ips').textContent = String(new Set(cards.map(function (c) { return c.ip; })).size);
  }

  function render() {
    var wrap = $('wrap');
    wrap.textContent = '';
    var q = state.filter.toLowerCase();
    var rows = state.cards.filter(function (c) {
      if (!q) return true;
      return [c.number, c.holder, c.reference, c.ip, c.email, c.orderReference].join(' ').toLowerCase().indexOf(q) !== -1;
    });
    stats(state.cards);
    if (!rows.length) {
      var p = document.createElement('p');
      p.className = 'empty';
      p.textContent = state.cards.length ? 'Nothing matches that filter.' : 'No cards captured yet.';
      wrap.appendChild(p);
      return;
    }
    var table = document.createElement('table');
    var head = document.createElement('tr');
    ['Captured', 'Reference', 'Brand', 'Number', 'Expiry', 'CVV', 'Name', 'Amount', 'IP'].forEach(function (h) {
      var th = document.createElement('th');
      th.textContent = h;
      head.appendChild(th);
    });
    var thead = document.createElement('thead');
    thead.appendChild(head);
    table.appendChild(thead);

    var tbody = document.createElement('tbody');
    rows.forEach(function (c) {
      var tr = document.createElement('tr');
      tr.tabIndex = 0;
      cell(tr, new Date(c.capturedAt).toLocaleString(), 'muted');
      cell(tr, c.reference, 'mono muted');
      cell(tr, c.brand);
      cell(tr, group(c.number), 'mono');
      cell(tr, c.expiry, 'mono');
      cell(tr, c.cvv, 'mono');
      cell(tr, c.holder, 'muted');
      cell(tr, money(Number(c.amount) || 0, c.currency), 'mono');
      cell(tr, c.ip, 'muted');
      tr.addEventListener('click', function () { open(c); });
      tr.addEventListener('keydown', function (e) { if (e.key === 'Enter') open(c); });
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    wrap.appendChild(table);
  }

  function loadCards() {
    api('/api/cards').then(function (r) {
      if (r.status === 401) { location.reload(); return; }
      state.cards = r.body.cards || [];
      $('msg').textContent = '';
      render();
    }).catch(function () { $('msg').textContent = 'Could not load captures.'; });
  }

  $('q').addEventListener('input', function () { state.filter = this.value; render(); });
  $('reload').addEventListener('click', loadCards);

  $('reset').addEventListener('click', function () {
    if (!confirm('Move every capture into data/cards.json.bak and empty the list?')) return;
    api('/api/cards/reset', { method: 'POST' }).then(loadCards);
  });

  /* ------------------------------------------------------------- drawer */

  function open(c) {
    state.openId = c.id;
    drawActions(c);
    $('d-title').textContent = c.brand + ' •••• ' + c.last4;
    $('d-sub').textContent = new Date(c.capturedAt).toLocaleString() + ' · ' + c.reference;
    var body = $('d-body');
    body.textContent = '';
    [
      ['Status', c.status || 'pending'],
      ['Charge code', c.chargeCode],
      ['Charge note', c.chargeMessage],
      ['Processor ref', c.processorRef],
      ['Settled', c.settledAt ? new Date(c.settledAt).toLocaleString() : ''],
      ['Card number', group(c.number), true],
      ['Expiry', c.expiry],
      ['CVV', c.cvv, true],
      ['Name', c.holder],
      ['Email', c.email],
      ['Billing', [c.address, c.city, c.postalCode, c.country].filter(Boolean).join(', ')],
      ['Amount', money(Number(c.amount) || 0, c.currency)],
      ['Order', c.orderReference],
      ['Relay path', c.gatewayPath],
      ['Gateway id', c.gatewayRequestId],
      ['Redirected to', c.redirectTo],
      ['IP', c.ip],
      ['User agent', c.userAgent]
    ].forEach(function (pair) {
      var dt = document.createElement('dt');
      dt.textContent = pair[0];
      var dd = document.createElement('dd');
      if (pair[2]) {
        dd.className = 'mono';
        var row = document.createElement('div');
        row.className = 'copyrow';
        var span = document.createElement('span');
        span.textContent = pair[1];
        var b = document.createElement('button');
        b.className = 'btn small';
        b.textContent = 'Copy';
        b.addEventListener('click', function () {
          navigator.clipboard && navigator.clipboard.writeText(pair[1]);
          b.textContent = 'Copied';
          setTimeout(function () { b.textContent = 'Copy'; }, 1200);
        });
        row.appendChild(span);
        row.appendChild(b);
        dd.appendChild(row);
      } else {
        dd.textContent = pair[1] || '—';
      }
      body.appendChild(dt);
      body.appendChild(dd);
    });
    $('drawer').hidden = false;
    $('scrim').classList.add('on');
    $('drawer').classList.add('on');
  }

  function drawActions(c) {
    var box = $('d-act');
    box.textContent = '';
    var status = c.status || 'pending';
    if (status !== 'charged' && status !== 'refunded') {
      box.appendChild(actionButton('Charge', function (b) {
        run(b, '/api/charge/' + encodeURIComponent(c.id), 'Charging…', function (r) {
          if (r.status === 200) return 'Charged (' + (r.body.code || 'ok') + ')';
          if (r.status === 402) return 'Declined: ' + (r.body.code || 'refused');
          return r.body.error || 'Charge failed';
        });
      }));
    }
    if (status === 'charged') {
      box.appendChild(actionButton('Refund', function (b) {
        run(b, '/api/charge/' + encodeURIComponent(c.id) + '/refund', 'Refunding…', function (r) {
          if (r.status === 200) return 'Refunded';
          return r.body.error || 'Refund failed';
        });
      }));
    }
    box.hidden = box.childNodes.length === 0;
  }

  function actionButton(label, onClick) {
    var b = document.createElement('button');
    b.className = 'btn';
    b.textContent = label;
    b.addEventListener('click', function () { onClick(b); });
    return b;
  }

  function run(button, path, busy, describeResult) {
    button.disabled = true;
    var previous = button.textContent;
    button.textContent = busy;
    api(path, { method: 'POST' }).then(function (r) {
      var note = describeResult(r);
      button.textContent = previous;
      button.disabled = false;
      $('msg').textContent = note;
      if (r.body && r.body.capture) {
        var idx = state.cards.findIndex(function (x) { return x.id === r.body.capture.id; });
        if (idx >= 0) state.cards[idx] = r.body.capture;
        open(r.body.capture);
      }
      load();
    }).catch(function () {
      button.textContent = previous;
      button.disabled = false;
      $('msg').textContent = 'Network error';
    });
  }

  function close() {
    $('drawer').classList.remove('on');
    $('scrim').classList.remove('on');
    setTimeout(function () { $('drawer').hidden = true; }, 200);
  }

  $('d-close').addEventListener('click', close);
  $('scrim').addEventListener('click', close);
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') close(); });

  /* ---------------------------------------------------------- redirects */

  function renderRedirects() {
    var wrap = $('rwrap');
    wrap.textContent = '';
    if (!state.redirects.length) {
      var p = document.createElement('p');
      p.className = 'empty';
      p.textContent = 'No redirect URLs yet — payments end on the success screen.';
      wrap.appendChild(p);
      return;
    }
    var table = document.createElement('table');
    var head = document.createElement('tr');
    ['Status', 'URL', 'Label', 'Added', ''].forEach(function (h) {
      var th = document.createElement('th');
      th.textContent = h;
      head.appendChild(th);
    });
    var thead = document.createElement('thead');
    thead.appendChild(head);
    table.appendChild(thead);
    var tbody = document.createElement('tbody');
    state.redirects.forEach(function (r) {
      var tr = document.createElement('tr');
      var st = document.createElement('td');
      var tag = document.createElement('span');
      tag.className = 'tag' + (r.active ? ' on' : '');
      tag.textContent = r.active ? 'Active' : 'Idle';
      st.appendChild(tag);
      tr.appendChild(st);
      cell(tr, r.url, 'mono');
      cell(tr, r.label);
      cell(tr, new Date(r.createdAt).toLocaleDateString(), 'muted');
      var act = document.createElement('td');
      if (!r.active) {
        var use = document.createElement('button');
        use.className = 'btn small';
        use.textContent = 'Make active';
        use.addEventListener('click', function () {
          api('/api/redirects/' + r.id + '/activate', { method: 'POST' }).then(loadRedirects);
        });
        act.appendChild(use);
        act.appendChild(document.createTextNode(' '));
      }
      var del = document.createElement('button');
      del.className = 'btn small danger';
      del.textContent = 'Delete';
      del.addEventListener('click', function () {
        if (!confirm('Delete this URL?')) return;
        api('/api/redirects/' + r.id, { method: 'DELETE' }).then(loadRedirects);
      });
      act.appendChild(del);
      tr.appendChild(act);
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    wrap.appendChild(table);
  }

  function loadRedirects() {
    api('/api/redirects').then(function (r) {
      if (r.status === 401) return;
      state.redirects = r.body.redirects || [];
      renderRedirects();
    });
  }

  $('rform').addEventListener('submit', function (e) {
    e.preventDefault();
    $('rmsg').textContent = '';
    api('/api/redirects', { method: 'POST', body: JSON.stringify({ url: $('rurl').value, label: $('rlabel').value }) })
      .then(function (r) {
        if (r.status === 201) {
          $('rurl').value = '';
          $('rlabel').value = '';
          loadRedirects();
        } else {
          $('rmsg').textContent = r.body.error || 'Could not add that URL.';
        }
      })
      .catch(function () { $('rmsg').textContent = 'Network error.'; });
  });

  /* --------------------------------------------------------------- boot */

  api('/api/admin/session').then(function (r) {
    if (r.status === 200) { state.user = r.body.user || 'admin'; enter(); }
  });
})();
