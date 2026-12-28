'use strict';

/*
 * Agent Payment Pre-flight Guard — static testnet demo.
 * Read-only: queries the public Horizon testnet from the browser.
 * No private keys, no signing, no transaction submission.
 */

var HORIZON = 'https://horizon-testnet.stellar.org';
var BASE_RESERVE_XLM = 0.5; // per-entry reserve on Stellar
var FEE_ESTIMATE_XLM = 0.00001; // 100 stroops, typical base fee

// Public testnet accounts used by the presets (verified live on Horizon testnet).
var PRESETS = {
  pass: {
    from: 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H',
    to: 'GAIH3ULLFQ4DGSECF2AR555KZ4KNDGEKN4AFI4SU2M7B43MGK3QJZNSR',
    asset: 'XLM',
    amount: '10',
    memo: 'invoice-1042',
    dailyLimit: '100',
    allowlist: 'GAIH3ULLFQ4DGSECF2AR555KZ4KNDGEKN4AFI4SU2M7B43MGK3QJZNSR'
  },
  block: {
    from: 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H',
    // Valid StrKey format + checksum, but this account does not exist on testnet.
    to: 'GCS3RZOKDOZSYALLDDYDNHEYW5OGIF7RB3XWF54PEESHBLDI4QLSKRB7',
    asset: 'XLM',
    amount: '10',
    memo: '',
    dailyLimit: '100',
    allowlist: ''
  }
};

/* ---------- StrKey (G…) validation: base32 + version byte + CRC16-XModem ---------- */

var B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Decode(str) {
  var bits = 0, value = 0, out = [];
  for (var i = 0; i < str.length; i++) {
    var idx = B32.indexOf(str[i]);
    if (idx === -1) return null;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return out;
}

function crc16Xmodem(bytes) {
  var crc = 0;
  for (var i = 0; i < bytes.length; i++) {
    crc ^= bytes[i] << 8;
    for (var j = 0; j < 8; j++) {
      crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}

// Returns null when valid, otherwise a human-readable problem.
function accountIdProblem(id) {
  if (!id) return 'address is empty';
  if (!/^G[A-Z2-7]{55}$/.test(id)) {
    return 'not a 56-character G… account id (uppercase base32)';
  }
  var raw = base32Decode(id);
  if (!raw || raw.length !== 35) return 'base32 decoding failed';
  if (raw[0] !== 48) return 'wrong version byte (not an account id)'; // 6 << 3
  var expected = crc16Xmodem(raw.slice(0, 33));
  var actual = raw[33] | (raw[34] << 8); // little-endian checksum
  if (expected !== actual) return 'checksum mismatch — likely a typo in the address';
  return null;
}

/* ---------- parsing helpers ---------- */

// "XLM" -> native; "CODE:ISSUER" -> issued asset. Returns {error} or asset object.
function parseAsset(text) {
  var t = (text || '').trim();
  if (/^xlm$/i.test(t) || /^native$/i.test(t)) {
    return { native: true, code: 'XLM', issuer: null, label: 'XLM (native)' };
  }
  var m = t.match(/^([A-Za-z0-9]{1,12}):(G[A-Z2-7]{55})$/);
  if (!m) {
    return { error: 'use XLM, or an issued asset as CODE:ISSUER (code 1–12 chars, issuer a G… account)' };
  }
  var issuerProblem = accountIdProblem(m[2]);
  if (issuerProblem) return { error: 'issuer ' + issuerProblem };
  return { native: false, code: m[1], issuer: m[2], label: m[1] + ' issued by ' + short(m[2]) };
}

function parseAmount(text) {
  var t = (text || '').trim();
  if (!/^\d+(\.\d{1,7})?$/.test(t)) return null; // Stellar amounts: max 7 decimals
  var n = Number(t);
  return n > 0 ? n : null;
}

function short(id) {
  return id && id.length > 14 ? id.slice(0, 6) + '…' + id.slice(-4) : id;
}

function fmt(n) {
  return Number(n).toLocaleString('en-US', { maximumFractionDigits: 7 });
}

/* ---------- Horizon (read-only) ---------- */

// Resolves to {status:200, account} | {status:404} | {status:0, error}
function fetchAccount(id) {
  return fetch(HORIZON + '/accounts/' + encodeURIComponent(id), {
    headers: { Accept: 'application/json' }
  }).then(function (res) {
    if (res.status === 404) return { status: 404 };
    if (!res.ok) return { status: res.status };
    return res.json().then(function (account) {
      return { status: 200, account: account };
    });
  }).catch(function (err) {
    return { status: 0, error: String(err && err.message ? err.message : err) };
  });
}

function nativeBalance(account) {
  var b = (account.balances || []).filter(function (x) { return x.asset_type === 'native'; })[0];
  return b ? Number(b.balance) : 0;
}

function assetBalanceEntry(account, asset) {
  return (account.balances || []).filter(function (x) {
    return x.asset_code === asset.code && x.asset_issuer === asset.issuer;
  })[0] || null;
}

// Minimum XLM the account must keep locked: (2 + subentries + sponsoring − sponsored) × 0.5
function minReserve(account) {
  var entries = 2 +
    (account.subentry_count || 0) +
    (account.num_sponsoring || 0) -
    (account.num_sponsored || 0);
  return Math.max(entries, 0) * BASE_RESERVE_XLM;
}

function memoRequired(account) {
  var data = account.data || {};
  var raw = data['config.memo_required']; // SEP-29
  if (!raw) return false;
  try {
    return atob(raw) === '1';
  } catch (e) {
    return false;
  }
}

/* ---------- check engine ---------- */

function runChecks(intent) {
  var checks = [];
  function add(status, name, detail) {
    checks.push({ status: status, name: name, detail: detail });
  }

  var fromProblem = accountIdProblem(intent.from);
  var toProblem = accountIdProblem(intent.to);
  var asset = parseAsset(intent.asset);
  var amount = parseAmount(intent.amount);

  add(fromProblem ? 'fail' : 'pass', 'Sender address format',
    fromProblem ? 'From ' + fromProblem + '.' : short(intent.from) + ' is a valid account id (format + checksum).');
  add(toProblem ? 'fail' : 'pass', 'Destination address format',
    toProblem ? 'To ' + toProblem + '.' : short(intent.to) + ' is a valid account id (format + checksum).');

  if (asset.error) {
    add('fail', 'Asset format', 'Asset invalid: ' + asset.error + '.');
  } else {
    add('pass', 'Asset format', asset.label + '.');
  }

  if (amount === null) {
    add('fail', 'Amount', 'Amount must be a positive number with at most 7 decimal places.');
  } else {
    add('pass', 'Amount', fmt(amount) + ' ' + (asset.error ? '' : asset.code) + '.');
  }

  if (!fromProblem && !toProblem && intent.from === intent.to) {
    add('warn', 'Self-payment', 'Sender and destination are the same account — usually an agent mistake.');
  }

  // Memo size (SEP-29 requirement itself is checked against the destination below).
  var memoBytes = new TextEncoder().encode(intent.memo || '').length;
  if (memoBytes > 28) {
    add('fail', 'Memo size', 'Memo is ' + memoBytes + ' bytes; a text memo holds at most 28 bytes.');
  } else if (intent.memo) {
    add('pass', 'Memo size', 'Memo "' + intent.memo + '" fits (' + memoBytes + '/28 bytes).');
  }

  /* Local agent policy (client-side, no network). */
  var limitText = (intent.dailyLimit || '').trim();
  if (!limitText) {
    add('skip', 'Policy: daily limit', 'No daily limit configured for this agent.');
  } else {
    var limit = parseAmount(limitText);
    if (limit === null) {
      add('fail', 'Policy: daily limit', 'Daily limit "' + limitText + '" is not a valid positive amount.');
    } else if (amount !== null && amount > limit) {
      add('fail', 'Policy: daily limit',
        'Amount ' + fmt(amount) + ' exceeds the agent daily limit of ' + fmt(limit) +
        (asset.error ? '' : ' ' + asset.code) + '. Blocked locally, before any signing.');
    } else {
      add('pass', 'Policy: daily limit',
        'Amount ' + fmt(amount || 0) + ' is within the agent daily limit of ' + fmt(limit) +
        (asset.error ? '' : ' ' + asset.code) + '.');
    }
  }

  var allowlist = (intent.allowlist || '')
    .split(/[\s,]+/).map(function (s) { return s.trim(); }).filter(Boolean);
  if (allowlist.length === 0) {
    add('skip', 'Policy: destination allowlist', 'No allowlist configured — any destination is permitted by policy.');
  } else if (allowlist.indexOf(intent.to) !== -1) {
    add('pass', 'Policy: destination allowlist',
      short(intent.to) + ' is on the agent allowlist (' + allowlist.length + ' entr' +
      (allowlist.length === 1 ? 'y' : 'ies') + ').');
  } else {
    add('fail', 'Policy: destination allowlist',
      short(intent.to) + ' is NOT on the agent allowlist. Blocked locally, before any signing.');
  }

  // Network checks need well-formed inputs; bail out with what we have otherwise.
  var inputsUsable = !fromProblem && !toProblem && !asset.error && amount !== null;
  if (!inputsUsable) {
    add('skip', 'Horizon testnet checks', 'Skipped until the format problems above are fixed.');
    return Promise.resolve(checks);
  }

  var jobs = [fetchAccount(intent.from), fetchAccount(intent.to)];
  if (!asset.native) jobs.push(fetchAccount(asset.issuer));

  return Promise.all(jobs).then(function (results) {
    var sender = results[0], dest = results[1], issuer = results[2];

    /* Sender existence, reserve and balance. */
    if (sender.status === 404) {
      add('fail', 'Sender exists on testnet',
        short(intent.from) + ' was not found on Horizon testnet (404). Fund it via Friendbot first — an unfunded account cannot pay.');
    } else if (sender.status !== 200) {
      add('fail', 'Sender exists on testnet',
        'Could not verify the sender via Horizon (HTTP ' + sender.status + (sender.error ? ': ' + sender.error : '') +
        '). Failing closed: do not sign what cannot be verified.');
    } else {
      var sAcct = sender.account;
      var sNative = nativeBalance(sAcct);
      var reserve = minReserve(sAcct);
      var spendable = sNative - reserve;
      add('pass', 'Sender exists on testnet',
        short(intent.from) + ' found · ' + fmt(sNative) + ' XLM · ' +
        (sAcct.subentry_count || 0) + ' subentries.');

      if (asset.native) {
        var needed = amount + FEE_ESTIMATE_XLM;
        if (needed <= spendable) {
          add('pass', 'Sender reserve & balance',
            'Spendable ' + fmt(spendable) + ' XLM (balance ' + fmt(sNative) + ' − minimum reserve ' +
            fmt(reserve) + ') covers ' + fmt(amount) + ' XLM + ~' + FEE_ESTIMATE_XLM + ' fee.');
        } else {
          add('fail', 'Sender reserve & balance',
            'Needs ' + fmt(needed) + ' XLM incl. fee but only ' + fmt(Math.max(spendable, 0)) +
            ' XLM is spendable (balance ' + fmt(sNative) + ' − minimum reserve ' + fmt(reserve) +
            '). The payment would fail with op_underfunded / reserve errors.');
        }
      } else {
        var sEntry = assetBalanceEntry(sAcct, asset);
        if (!sEntry) {
          add('fail', 'Sender trustline & balance',
            'Sender holds no trustline for ' + asset.label + ', so it cannot send this asset.');
        } else if (Number(sEntry.balance) < amount) {
          add('fail', 'Sender trustline & balance',
            'Sender holds ' + fmt(sEntry.balance) + ' ' + asset.code + ', less than the ' +
            fmt(amount) + ' to send.');
        } else {
          add('pass', 'Sender trustline & balance',
            'Sender holds ' + fmt(sEntry.balance) + ' ' + asset.code + ', covering ' + fmt(amount) + '.');
        }
        if (sNative - reserve >= FEE_ESTIMATE_XLM) {
          add('pass', 'Sender XLM reserve (fees)',
            'Spendable ' + fmt(spendable) + ' XLM above the ' + fmt(reserve) + ' XLM reserve covers the network fee.');
        } else {
          add('fail', 'Sender XLM reserve (fees)',
            'Sender has ' + fmt(sNative) + ' XLM against a ' + fmt(reserve) +
            ' XLM minimum reserve — nothing left to pay the network fee.');
        }
      }
    }

    /* Destination existence, trustline, SEP-29. */
    if (dest.status === 404) {
      add('fail', 'Destination exists on testnet',
        short(intent.to) + ' was not found on Horizon testnet (404). A payment operation to a ' +
        'non-existent account fails with op_no_destination — this is exactly the kind of ' +
        'hallucinated / stale address an agent must not pay.');
      add('skip', 'Destination trustline & issuer', 'Skipped — destination does not exist.');
      add('skip', 'SEP-29 memo-required', 'Skipped — destination does not exist.');
    } else if (dest.status !== 200) {
      add('fail', 'Destination exists on testnet',
        'Could not verify the destination via Horizon (HTTP ' + dest.status +
        (dest.error ? ': ' + dest.error : '') + '). Failing closed.');
      add('skip', 'Destination trustline & issuer', 'Skipped — destination unverified.');
      add('skip', 'SEP-29 memo-required', 'Skipped — destination unverified.');
    } else {
      var dAcct = dest.account;
      add('pass', 'Destination exists on testnet',
        short(intent.to) + ' found · ' + fmt(nativeBalance(dAcct)) + ' XLM.');

      if (asset.native) {
        add('pass', 'Destination trustline & issuer',
          'Native XLM needs no trustline; every existing account can receive it.');
      } else {
        if (issuer && issuer.status === 404) {
          add('fail', 'Destination trustline & issuer',
            'Issuer ' + short(asset.issuer) + ' does not exist on testnet — ' + asset.code +
            ' from this issuer is not a real asset here.');
        } else {
          var dEntry = assetBalanceEntry(dAcct, asset);
          if (!dEntry) {
            add('fail', 'Destination trustline & issuer',
              'Destination has no trustline for ' + asset.label +
              '. The payment would fail with op_no_trust; the destination must add the trustline first.');
          } else if (dEntry.is_authorized === false) {
            add('fail', 'Destination trustline & issuer',
              'Destination trustline for ' + asset.code + ' exists but is not authorized by the issuer.');
          } else if (Number(dEntry.limit) > 0 &&
                     Number(dEntry.balance) + amount > Number(dEntry.limit)) {
            add('fail', 'Destination trustline & issuer',
              'Trustline limit exceeded: balance ' + fmt(dEntry.balance) + ' + ' + fmt(amount) +
              ' > limit ' + fmt(dEntry.limit) + ' ' + asset.code + ' (op_line_full).');
          } else {
            add('pass', 'Destination trustline & issuer',
              'Trustline present and authorized · balance ' + fmt(dEntry.balance) + ' ' + asset.code +
              ' · issuer ' + short(asset.issuer) + ' exists on testnet.');
          }
        }
      }

      if (memoRequired(dAcct)) {
        if (intent.memo) {
          add('pass', 'SEP-29 memo-required',
            'Destination requires a memo (config.memo_required = 1) and memo "' + intent.memo + '" is set.');
        } else {
          add('fail', 'SEP-29 memo-required',
            'Destination requires a memo (SEP-29 config.memo_required = 1) but none is set. ' +
            'Exchanges use this to credit deposits — paying without it can strand the funds.');
        }
      } else {
        add('pass', 'SEP-29 memo-required',
          'Destination does not require a memo' + (intent.memo ? ' (memo will still be attached).' : '.'));
      }
    }

    return checks;
  });
}

/* ---------- UI wiring ---------- */

function readIntent() {
  return {
    from: document.getElementById('from').value.trim(),
    to: document.getElementById('to').value.trim(),
    asset: document.getElementById('asset').value.trim(),
    amount: document.getElementById('amount').value.trim(),
    memo: document.getElementById('memo').value.trim(),
    dailyLimit: document.getElementById('daily-limit').value.trim(),
    allowlist: document.getElementById('allowlist').value
  };
}

function fillIntent(p) {
  document.getElementById('from').value = p.from;
  document.getElementById('to').value = p.to;
  document.getElementById('asset').value = p.asset;
  document.getElementById('amount').value = p.amount;
  document.getElementById('memo').value = p.memo;
  document.getElementById('daily-limit').value = p.dailyLimit;
  document.getElementById('allowlist').value = p.allowlist;
}

var ICONS = { pass: '✓', fail: '✕', warn: '!', skip: '–' };

function render(checks) {
  var failed = checks.filter(function (c) { return c.status === 'fail'; });
  var warned = checks.filter(function (c) { return c.status === 'warn'; });
  var verdict = document.getElementById('verdict');
  var word = verdict.querySelector('.verdict-word');
  var sub = verdict.querySelector('.verdict-sub');

  if (failed.length === 0) {
    verdict.className = 'verdict verdict-pass';
    word.textContent = 'PASS';
    sub.textContent = 'All checks passed' +
      (warned.length ? ' (' + warned.length + ' warning' + (warned.length > 1 ? 's' : '') + ')' : '') +
      '. Safe to hand this intent to a signer — nothing has been signed or sent.';
  } else {
    verdict.className = 'verdict verdict-block';
    word.textContent = 'BLOCK';
    sub.textContent = failed.length + ' check' + (failed.length > 1 ? 's' : '') +
      ' failed. Do not sign this payment until the reasons below are fixed.';
  }

  var list = document.getElementById('checks');
  list.innerHTML = '';
  checks.forEach(function (c) {
    var li = document.createElement('li');
    li.className = c.status;
    var icon = document.createElement('span');
    icon.className = 'icon';
    icon.textContent = ICONS[c.status] || '?';
    var body = document.createElement('div');
    var name = document.createElement('div');
    name.className = 'name';
    name.textContent = c.name;
    var detail = document.createElement('div');
    detail.className = 'detail';
    detail.textContent = c.detail;
    body.appendChild(name);
    body.appendChild(detail);
    li.appendChild(icon);
    li.appendChild(body);
    list.appendChild(li);
  });

  document.getElementById('meta').textContent =
    'Checked ' + new Date().toLocaleString() +
    ' against ' + HORIZON + ' (testnet, read-only). Balances can change — re-run right before signing.';
}

function run() {
  var btn = document.getElementById('check-btn');
  var verdict = document.getElementById('verdict');
  btn.disabled = true;
  btn.textContent = 'Checking against Horizon testnet…';
  verdict.className = 'verdict verdict-running';
  verdict.querySelector('.verdict-word').textContent = 'Checking…';
  verdict.querySelector('.verdict-sub').textContent = 'Querying Horizon testnet (read-only).';

  return runChecks(readIntent())
    .then(render)
    .catch(function (err) {
      render([{
        status: 'fail',
        name: 'Pre-flight check',
        detail: 'Unexpected error: ' + (err && err.message ? err.message : err) +
          '. Failing closed — do not sign.'
      }]);
    })
    .then(function () {
      btn.disabled = false;
      btn.textContent = 'Run pre-flight check';
    });
}

document.getElementById('intent-form').addEventListener('submit', function (ev) {
  ev.preventDefault();
  run();
});
document.getElementById('preset-pass').addEventListener('click', function () {
  fillIntent(PRESETS.pass);
  run();
});
document.getElementById('preset-block').addEventListener('click', function () {
  fillIntent(PRESETS.block);
  run();
});
