/* CastLink TV app: waiting screen, boxes, remote control keys, connection to the PC.
 *
 * One link plays straight from its source. Two or four arrive as a single stream the
 * PC has combined, and this page draws the box outline on top of it. */
(function () {
  'use strict';
  function $(id) { return document.getElementById(id); }

  // The installed Samsung app. Samsung's web browser has parts of this too, but loads the page from the website.
  var isTizen = !!window.tizen && !/^http/.test(location.protocol);
  var isWebos = !!(window.PalmServiceBridge || window.webOS || /web0s|webos/i.test(navigator.userAgent));

  var android = window.CastLinkAndroid;      // the Fire TV and Android TV app (android/)
  var fireApp = !!android && /\bAFT/.test(navigator.userAgent);       // on a Fire TV: Amazon's model names start with AFT

  var desktop = window.CastLinkDesktop;      // the Windows, Mac and Linux app (desktop/): a mouse and a window, as in a browser
  var inBrowser = !!desktop || /^http/.test(location.protocol) && !android;        // the website, not an installed app
  var isTv = !inBrowser || /AFT|Silk|Web0S|webOS|Tizen|SMART-?TV|GoogleTV|Android TV|VIDAA|Hisense|BRAVIA|PlayStation|Xbox/i.test(navigator.userAgent);
  var onPhone = /^http/.test(location.protocol) && /iPhone|iPod|Android.*Mobile/.test(navigator.userAgent), barSmall = false;

  // Some TVs do not say what they are, but no phone or tablet comes without a touch screen.
  var maybeTv = isTv || /Android/.test(navigator.userAgent) && !navigator.maxTouchPoints;
  if (inBrowser && !desktop && !maybeTv) $('swap').className = 'swap';
  if (inBrowser && !maybeTv && !onPhone) document.documentElement.className = 'wide';
  // Two of these pages in one browser share a pairing and would both play a link. The remote page asks before it opens another.
  if (inBrowser && window.BroadcastChannel) {
    var tabs = new window.BroadcastChannel('castlink');
    tabs.onmessage = function (e) { if (e.data === 'tv?') tabs.postMessage('tv'); };
  }

  // In a TV's web browser the window can be any size: fit the 1920x1080 page into it.
  function fit() {
    var w = window.innerWidth, h = window.innerHeight, k = Math.min(w / 1920, h / 1080);
    var how = Math.abs(k - 1) < 0.002 && w - 1920 * k < 4 && h - 1080 * k < 4 ? '' : 'translate(' + Math.round((w - 1920 * k) / 2) + 'px,' + Math.round((h - 1080 * k) / 2) + 'px) scale(' + k + ')';
    document.body.style.webkitTransform = how;
    document.body.style.transform = how;
    // One pixel of a phone, as many pixels of this page. Phones shrink the whole page to fit.
    var phoneWide = w > h ? Math.max(screen.width, screen.height) : Math.min(screen.width, screen.height);
    var unit = (onPhone ? w / phoneWide : 1) / k, big = Math.min(2.2, Math.max(1, unit * 36 / 84));
    var grow = big > 1 ? 'scale(' + big + ')' : '';
    ['osd', 'unmute', 'note'].forEach(function (id) { $(id).style.webkitTransform = $(id).style.transform = grow; });
    barSmall = big > 1.3;
    $('osd').style.width = big > 1 ? Math.round((barSmall ? 1840 : 1728) / big) + 'px' : '';
    $('osd').style.left = big > 1 ? Math.round(960 - (barSmall ? 1840 : 1728) / big / 2) + 'px' : '';
    $('osd').style.bottom = barSmall ? '30px' : '';
    if (!onPhone) return;
    var here = $('here').style;
    document.body.style.overflow = 'visible';
    here.left = -(w - 1920 * k) / 2 / k + 'px';
    here.top = -(h - 1080 * k) / 2 / k + 'px';
    here.width = w / k + 'px';
    here.height = h / k + 'px';
    here.fontSize = 16 * unit + 'px';
  }
  if (android || desktop || /^http/.test(location.protocol)) {
    window.addEventListener('resize', fit);
    fit();
  }

  // ---- saved settings ----
  function load(key, fallback) {
    try {
      var v = JSON.parse(localStorage.getItem('castlink.' + key));
      return v === null ? fallback : v;
    } catch (e) { return fallback; }
  }
  function save(key, value) {
    try { localStorage.setItem('castlink.' + key, JSON.stringify(value)); } catch (e) {}
  }
  var tvId = load('id', '');
  if (!tvId) {
    tvId = 'tv' + Math.random().toString(36).slice(2, 12);
    save('id', tvId);
  }
  var tvName = load('name', desktop ? desktop.name : isTizen ? 'Samsung TV' : android ? android.name() : isWebos ? 'LG TV' : /Silk/.test(navigator.userAgent) ? 'Fire TV browser' : 'Browser');
  // Served by castlink.py itself (browser testing): use that same address.
  var sameOrigin = /^http/.test(location.protocol) && !CASTLINK_CONFIG.site ? location.host : '';
  // 4K TVs get a sharper combined picture.
  var uhd = !isTizen && !isWebos && screen.width * (window.devicePixelRatio || 1) > 1920;
  try { if (isTizen) uhd = window.webapis.productinfo.isUdPanelSupported(); } catch (e) {}
  if (window.PalmServiceBridge) {
    var info = new window.PalmServiceBridge();
    info.onservicecallback = function (msg) {
      try { uhd = String(JSON.parse(msg).UHD).toLowerCase() === 'true'; } catch (e) {}
    };
    info.call('luna://com.webos.service.tv.systemproperty/getSystemInfo', JSON.stringify({ keys: ['UHD'] }));
  }
  var server = load('server', CASTLINK_CONFIG.server || sameOrigin);
  var last = load('last', []);
  var fileNames = {};       // address made for a file on this computer -> its name
  function isFile(url) { return /^(blob:|http:\/\/127\.0\.0\.1:\d+\/castlink\/)/.test(url); }
  function keepLast() { if (!last.some(isFile)) save('last', last); }        // those addresses end with this window
  // The website, if this TV was built with one, and the secret that proves it is this TV.
  var site = CASTLINK_CONFIG.site || '', siteOk = false, pairCode = '', justPaired = false, justUnpaired = false, siteAsk = null, siteTimer = 0;
  var siteKey = load('key', '');
  if (!siteKey) newKey();
  function newKey() {
    siteKey = '';
    var bytes = new Uint8Array(24);
    window.crypto.getRandomValues(bytes);
    for (var b = 0; b < bytes.length; b++) siteKey += ('0' + bytes[b].toString(16)).slice(-2);
    save('key', siteKey);
  }

  function cleanServer(s) {
    s = s.replace(/\s/g, '').replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
    return s && !/:\d+$/.test(s) ? s + ':8787' : s;
  }

  // ---- what is on screen ----
  // show: null, or
  //   items   links by box
  //   native  the TV itself is playing 2 or 4 links (grid.js)
  //   mix     address of the PC's combined stream, '' when the TV plays the link itself
  //   states  per box: loading, playing, reconnecting, error, empty
  //   audio   box with the sound, -1 when muted
  //   sel     box the remote is on
  //   full    box shown alone, -1 for all
  var show = null, waiting = false, lastError = '';

  function kindOf(url) {
    if (isFile(url)) return 'file';
    var path = url.split(/[?#]/)[0].toLowerCase();
    if (/\.m3u8?$/.test(path) || /[?&=.]m3u8\b/i.test(url)) return 'hls';
    if (/\.mpd$/.test(path)) return 'dash';
    var m = /\.(mp4|m4v|mov|webm|mkv|ts)$/.exec(path);
    if (!m) return '';
    return m[1] === 'm4v' || m[1] === 'mov' ? 'mp4' : m[1];
  }
  // One of several boxes, shown alone. It is controlled like a single video.
  function solo() { return !!(show && show.native && show.full >= 0); }
  // The bar and the keys work on the box you hear. A picture combined by a PC cannot be paused or moved.
  function deck() { return show && show.native ? Grid : Player; }
  function now() { return show && show.native ? Grid.state() : Player.state; }
  function fixed() { return inMix() && !show.native; }
  function inMix() { return !!(show && (show.mix || show.native) && show.items.length > 1 && show.full < 0); }
  function playsMix() { return !!(show && show.mix && show.full < 0); }

  function loadCurrent(from) {
    var box = Math.max(0, show.full);
    if (playsMix()) Player.load(show.mix, 'hls');
    else Player.load(show.items[box], show.kind || kindOf(show.items[box]), from);
  }

  function endGrid() {
    if (!show || !show.native) return;
    Grid.stop();
    hideOsd();
    show = null;
    document.body.className = '';
    drawBoxes(false);       // or the gold box would stay, on top of whatever comes next
    hideNote();
  }
  function startGrid(items) {
    closeDialog();
    closeSettings();
    clearTimeout(retryTimer);
    lastError = '';
    last = items;
    keepLast();
    if (show && show.native) {
      show.items = items;
      show.full = -1;
      var heard = Grid.update(items, kindOf);
      show.sel = Math.max(heard, 0);
      show.audio = heard;
      show.states = Grid.states();
      drawBoxes(true);
      report();
      return;
    }
    endGrid();
    show = null;
    waiting = false;
    if (Player.state.state !== 'idle') Player.stop();
    document.body.className = 'playing html5';
    show = { items: items, mix: '', native: true, states: [], audio: 0, sel: 0, full: -1 };
    show.audio = show.sel = Grid.start(items, kindOf, function () {
      if (!show || !show.native) return;
      var began = show.states.indexOf('playing') < 0;
      show.states = Grid.states();
      began = began && show.states.indexOf('playing') >= 0;
      if (began) saidAt = Date.now();
      drawBoxes(began || 'keep');
      report();
    });
    show.states = Grid.states();
    drawBoxes(true);
    report();
  }

  function start(cmd) {
    endGrid();
    closeDialog();
    closeSettings();
    waiting = false;
    lastError = '';
    last = cmd.items;
    keepLast();
    if (!recovering) tries = 0;
    clearTimeout(retryTimer);
    if (cmd.kind === 'page') { show = null; openInBrowser(cmd.items[0]); return; }
    var audio = cmd.audio || 0;
    show = {
      items: cmd.items, mix: cmd.mix ? 'http://' + server + cmd.mix : '', kind: cmd.kind || '',
      states: cmd.states || [], audio: audio, sel: Math.max(0, audio), full: -1
    };
    everPlayed = false;
    loadCurrent(0);
  }

  function wait() {
    endGrid();
    closeDialog();
    closeSettings();
    clearTimeout(retryTimer);
    if (Player.state.state !== 'idle') { show = null; Player.stop(); }
    waiting = true;
    lastError = '';
    drawHome();
    report();
  }

  function stopAll() {
    endGrid();
    clearTimeout(retryTimer);
    recovering = false;
    show = null;
    waiting = false;
    if (Player.state.state !== 'idle') Player.stop(); else { drawHome(); report(); }
    tellPc({ action: 'stop' });
  }

  function fail(text) {
    endGrid();
    clearTimeout(retryTimer);
    recovering = false;
    waiting = false;
    lastError = text;
    show = null;
    if (Player.state.state !== 'idle') Player.stop();
    drawHome();
    report();
  }

  // ---- staying on air ----
  var tries = 0, retryTimer = 0, everPlayed = false, recovering = false, goodTimer = 0;

  function recover(message) {
    if (!show) { fail(message); return; }
    var direct = !playsMix(), from = Player.state.duration ? Player.state.time : 0;
    if (direct && !everPlayed) {
      // The TV itself cannot play this link. Full screen: go back to the boxes.
      // One box: let the PC convert it, unless the PC has already had its turn.
      if (show.full >= 0) { leaveFull(); return; }
      if (isFile(show.items[0])) { fail('This computer cannot play that file. Try an .mp4 file.'); return; }
      if (!connected && location.protocol === 'https:' && /^http:/i.test(show.items[0])) {
        fail('This link starts with http://, which TV web browsers block. Ask for an https:// link, or use the CastLink app.');
        return;
      }
      if (connected) { var items = show.items; wait(); tellPc({ action: 'convert', items: items }); return; }
      fail(message);
      return;
    }
    if (playsMix() && !everPlayed && tries === 1) {
      // Never managed to show it: ask for the plain 1080p picture instead.
      tries++;
      recovering = true;
      var again = show.items;
      wait();
      tellPc({ action: again.length > 1 ? 'again' : 'convert', items: again, simple: true });
      return;
    }
    if (++tries > 8) { fail(message); tellPc({ action: 'stop' }); return; }
    recovering = true;
    showOsd();
    clearTimeout(retryTimer);
    retryTimer = setTimeout(function () {
      if (!show) return;
      // Reloading was not enough: the PC may have restarted, so ask it to begin again.
      if (playsMix() && tries > 1) tellPc({ action: show.items.length > 1 ? 'again' : 'convert', items: show.items });
      if (playsMix() && tries > 1) { recover(message); return; }
      loadCurrent(from);
    }, Math.min(tries * 2000, 10000));
  }

  // A load that never finishes counts as a drop.
  var stuck = 0;
  setInterval(function () {
    stuck = show && Player.state.state === 'loading' ? stuck + 1 : 0;
    if (stuck > (playsMix() ? 12 : 25)) { stuck = 0; recover('The stream stopped responding.'); }
  }, 1000);

  // Coming back to the app: pick up the live picture again.
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && show && !show.native && !isTizen) loadCurrent(Player.state.duration ? Player.state.time : 0);
  });

  // ---- boxes ----
  function pickAudio(box) {
    if (!show || !(show.mix || show.native) || show.items.length < 2 || (box >= 0 && !show.items[box])) return;
    if (box >= 0) show.sel = box;
    if (box !== show.audio) {
      show.audio = box;
      saidAt = Date.now();
      if (show.native) Grid.audio(box); else tellPc({ action: 'audio', box: box });
      report();
    }
    drawBoxes(true);
  }
  // With 2 boxes, one can be bigger: 0 the same, 1 left, 2 right. Or it fills the screen, with the
  // other one in the corner: 3 left, 4 right. Or both are larger and overlap: 5 left, 6 right. This TV remembers it.
  var boxSize = load('size', 0);
  Grid.size(boxSize);
  function pickSize(n) {
    if (!(n >= 0 && n <= 6) || n % 1) return;
    boxSize = n;
    save('size', n);
    Grid.size(n);
    if (inMix()) drawBoxes(true);
    report();
  }
  // Up brings the time bar and Down the buttons, as with one video. With 4 boxes, only from the edge.
  function openBar(up) {
    showOsd(true);
    $(up && $('osd-grab').style.visibility !== 'hidden' ? 'osd-track' : 'k-play').focus();
  }
  function moveBox(dx, dy) {
    var col = show.sel % 2 + dx, row = Math.floor(show.sel / 2) + dy;
    if (col >= 0 && col < 2 && row >= 0 && row < show.items.length / 2 && show.items[row * 2 + col]) pickAudio(row * 2 + col);
    else if (dy && show.native) openBar(dy < 0);
    else drawBoxes(true);
  }
  // The PC keeps combining while one box is full screen, so the others carry on.
  function goFull(box) {
    if (!show || !(show.mix || show.native) || !show.items[box] || show.states[box] !== 'playing') return;
    pickAudio(box);
    show.full = box;
    if (show.native) { Grid.full(box); drawBoxes(false); showOsd(); report(); return; }
    everPlayed = false;
    drawBoxes(false);
    var mine = show;
    tellPc({ action: 'where', box: box }, function (reply) {
      if (show === mine && show.full === box) loadCurrent(reply && reply.position || 0);
    });
  }
  function leaveFull() {
    show.full = -1;
    if (show.native) { hideOsd(); Grid.full(-1); drawBoxes(true); report(); return; }
    everPlayed = true;
    loadCurrent(0);
  }

  function openInBrowser(url) {
    if (Player.state.state !== 'idle') Player.stop();
    function failed() { fail('Could not open the TV browser.'); }
    if (isTizen) {
      try {
        window.tizen.application.launchAppControl(
          new window.tizen.ApplicationControl('http://tizen.org/appcontrol/operation/view', url),
          null, function () {}, failed);
      } catch (e) { failed(); }
    } else if (window.PalmServiceBridge) {
      var bridge = new window.PalmServiceBridge();
      bridge.onservicecallback = function (msg) {
        try { if (JSON.parse(msg).returnValue === false) failed(); } catch (e) {}
      };
      bridge.call('luna://com.webos.applicationManager/launch',
        JSON.stringify({ id: 'com.webos.app.browser', params: { target: url } }));
    } else if (!window.open(url, '_blank')) failed();
  }

  // ---- updates of the installed apps ----
  // The website says which version it has. On Fire TV and Android TV the app downloads it, and the TV asks before
  // installing. On a computer the button opens the download page, and the person puts the new file in place.
  var newest = null, updating = '';       // '', loading, ready, opening, back or failed
  function updateWaiting() { return !!newest && (desktop ? newest.build > desktop.build : !!android && !!android.version && newest.code > android.version()); }
  function setUpdate(state, percent) {
    updating = state;
    percent = percent || 0;
    drawUpdate(percent);
  }
  function drawUpdate(percent) {
    var is = updating, on = updateWaiting(), busy = is === 'loading' || is === 'opening';
    var blocked = is === 'back' && on && !android.mayInstall(), had = document.activeElement === document.body;
    $('update').className = on ? '' : 'hidden';
    if (!on) return;
    var name = 'CastLink ' + newest.name, same = newest.name === CASTLINK_CONFIG.version;      // the name can stay when the app changes
    $('update-title').textContent = is === 'loading' ? 'Getting ' + name : is === 'opening' ? 'Opening the installer' : is === 'ready' ? name + ' is downloaded'
      : is === 'failed' ? 'The update did not download' : blocked ? 'Allow CastLink to install updates' : same ? 'An update is ready' : name + ' is ready';
    $('update-text').textContent = is === 'loading' ? 'Next, choose Install' : is === 'opening' ? 'Choose Install, then open CastLink again.'
      : is === 'ready' ? 'Choose Install to finish. Your pairing is kept.' : is === 'failed' ? 'Check the internet and try again.'
      : blocked ? (android.name() === 'Fire TV' ? 'Settings, My Fire TV, Developer options, Install unknown apps. Then try again.'
        : 'Turn it on under Install unknown apps in the TV\u2019s settings. Then try again.')
      : desktop ? 'Use the new download in place of this one. Your pairing is kept.'
      : 'Takes about a minute. Your pairing is kept.';
    $('btn-update').textContent = is === 'ready' ? 'Install' : is === 'failed' || blocked ? 'Try again' : desktop ? 'Download' : 'Update';
    $('btn-update').className = busy ? 'hidden' : '';
    $('update-track').className = $('update-percent').className = is === 'loading' ? '' : 'hidden';
    if (percent !== undefined) {
      $('update-fill').style.width = percent + '%';
      $('update-percent').textContent = percent + '%';
    }
    // The button was hidden while it worked: pick it out again, unless something else is by now.
    if (!busy && wasBusy && had && !show && !dialog) $('btn-update').focus();
    wasBusy = busy;
  }
  var wasBusy = false;
  function install() { setUpdate('opening'); android.install(); }
  window.castlinkUpdate = function (state, percent) {
    // Never over a video or a question: the button waits on the home screen instead.
    if (state === 'ready' && !show && !waiting && !dialog) install(); else setUpdate(state, percent);
  };
  $('btn-update').onclick = function () {
    if (desktop) { window.open(site + '/get/desktop', '_blank'); return; }
    if (updating === 'ready') { install(); return; }
    $('btn-update').blur();
    setUpdate('loading');
    android.download();
  };

  // ---- waiting screen ----
  var connected = false;
  function drawHome() {
    var web = site && siteOk, code = web ? pairCode : '';
    var address = site ? site.replace(/^https?:\/\//, '') : server || 'Not set yet';
    $('panel-title').textContent = lastError ? 'That did not work' : waiting ? 'Getting ready' : web && justPaired ? 'Paired' : 'Ready for links';
    $('panel-title').className = lastError ? 'bad' : '';
    $('tv-name').textContent = tvName;
    fitText($('page-address'), address, 92, 1020);
    $('type-title').textContent = site ? 'Or enter this code' : 'Or open this address';
    $('type-label').textContent = site ? 'Open the address below on any phone or computer' : 'On any phone or computer';
    // The code travels after a #, which browsers never send over the internet.
    drawQr(site ? (code ? site + '/#pair=' + code : '') : server ? 'http://' + server : '');
    $('paste').className = site ? 'hidden' : '';
    $('pair-code').className = site ? '' : 'hidden';
    $('pair-code').innerHTML = '';
    for (var i = 0; site && i < 6; i++) {
      var tile = document.createElement('i');
      tile.textContent = code.charAt(i) || '\u00b7';
      $('pair-code').appendChild(tile);
    }
    $('page-note').textContent = lastError ? lastError.replace(/ \([\w ]+\)$/, '')    // the phone page shows the code
      : waiting ? 'Opening your links\u2026'
      : web && justUnpaired ? 'All phones are unpaired. Pair yours again with this new code.'
      : web && justPaired ? 'Now paste a link on your phone or computer.'
      : web && canOpen ? 'Pair a phone, or play something here.'
      : web && inBrowser && !isTv ? 'Pair a phone to send links, or paste one here.'
      : web ? 'You only pair once. After that, send links from anywhere.'
      : site ? 'Connecting\u2026 This can take a minute if CastLink has been asleep.'
      : !server ? 'Choose PC address and enter the one shown in the CastLink window.'
      : connected ? 'Links you send play right here.'
      : 'Start CastLink on your PC. If it is running, check the PC address.';
    $('page-note').className = lastError ? 'bad' : '';
    $('keys').className = $('keys-title').className = lastError ? 'hidden' : '';      // a long message needs their room
    $('link-state').textContent = site ? (web ? 'Online' : 'Connecting') : connected ? 'Connected to PC' : 'Not connected';
    $('link-state').className = web || connected ? 'ok' : '';
    drawUpdate();
    $('btn-again').className = $('here-again').className = last.length ? '' : 'hidden';
    $('btn-paste').className = inBrowser && !isTv ? '' : 'hidden';
    $('btn-file').className = canOpen ? '' : 'hidden';
    $('here').className = onPhone ? '' : 'hidden';
    $('here-note').textContent = lastError ? lastError.replace(/ \([\w ]+\)$/, '') : web && justPaired ? 'Paired. Links you send play here.' : '';
    $('here-note').className = lastError ? 'bad' : '';
    $('here-site').textContent = address;
    $('here-code').textContent = code ? code.slice(0, 3) + ' ' + code.slice(3) : 'the code';
    $('btn-server').className = site ? 'hidden' : '';
    $('set-phones').className = web ? 'set' : 'set hidden';
    if (settingsOn()) drawSettings();
  }
  var qrShown = null;
  function drawQr(text) {
    if (text === qrShown) return;
    qrShown = text;
    $('qr').className = text ? '' : 'off';
    if (!text) { $('qr').innerHTML = ''; return; }
    var q = window.qrcode(0, 'L'), path = '';
    q.addData(text);
    q.make();
    for (var r = 0, n = q.getModuleCount(); r < n; r++) {
      for (var c = 0; c < n; c++) if (q.isDark(r, c)) path += 'M' + c + ' ' + r + 'h1v1h-1z';
    }
    $('qr').innerHTML = '<svg viewBox="0 0 ' + n + ' ' + n + '" shape-rendering="crispEdges"><path fill="#0a1424" d="' + path + '"/></svg>';
  }
  // As large as fits on one line.
  function fitText(el, text, size, width) {
    if (el.textContent === text) return;
    el.textContent = text;
    do { el.style.fontSize = size + 'px'; size -= 4; } while (size > 28 && el.offsetWidth > width);
  }

  // ---- box outline ----
  // The box with the sound gets a gold border, which stays, so you can always tell which
  // one you are hearing. A gold label says so in words when the sound moves, then goes, so
  // it does not cover the video. With 2 boxes the border goes with it. Boxes with a problem say so until it clears.
  var boxTimer = 0, boldTill = 0;
  var SPEAKER = '<path d="M3.6 10.2v3.6c0 .7.5 1.2 1.2 1.2h2.1l3.7 3.1c.6.5 1.4.1 1.4-.7V6.6c0-.8-.8-1.2-1.4-.7L6.9 9H4.8c-.7 0-1.2.5-1.2 1.2z"/><path class="w" d="';
  var MUTED = '<svg viewBox="0 0 24 24">' + SPEAKER + 'M16 9.7l4.6 4.6M20.6 9.7L16 14.3"/></svg>';
  SPEAKER = '<svg viewBox="0 0 24 24">' + SPEAKER + 'M15.6 9.2a4.2 4.2 0 0 1 0 5.6M18.4 6.6a8 8 0 0 1 0 10.8"/></svg>';
  var PROBLEMS = { loading: 'Loading', reconnecting: 'Reconnecting', error: 'Can\u2019t open this link', limit: 'Too many boxes for this TV' };
  var saidAt = 0, SAY_MS = 5000;      // when the sound last moved or began: only then is it spelled out, briefly
  function drawBoxes(bold) {      // 'keep': as bold as it was, and no longer
    clearTimeout(boxTimer);
    if (bold === 'keep') bold = Date.now() < boldTill;
    else boldTill = bold ? Date.now() + 5000 : 0;
    var said = Date.now() - saidAt, saying = said >= 0 && said < SAY_MS;
    var layer = $('boxes');
    if (!inMix() || !show.native && Player.state.state !== 'playing') { layer.className = 'hidden'; return; }
    layer.className = bold ? 'bold' : '';
    layer.innerHTML = '';
    var lit = bold || saying || osdShown() || show.items.length !== 2;
    show.items.forEach(function (url, i) {
      var d = document.createElement('div');
      var sound = i === show.audio, muted = show.audio < 0 && i === show.sel;
      d.className = 'box' + (!lit ? '' : sound ? ' on' : muted ? ' sel' : '');
      var at = show.native ? Grid.spot(i, show.items.length, boxSize) : { left: i % 2 * 960, top: show.items.length === 4 ? Math.floor(i / 2) * 540 : 270, width: 960, height: 540 };
      d.style.left = at.left + 'px';
      d.style.top = at.top + 'px';
      d.style.width = at.width + 'px';
      d.style.height = at.height + 'px';
      if (at.over) d.className += ' over';
      if (at.under) d.className += ' under';
      if (at.aside) d.className += ' aside';      // the small one covers its left corner: the label goes right
      var problem = url && PROBLEMS[show.states[i]];
      if (problem && show.native && show.states[i] === 'error') problem = 'Can\u2019t play this here';
      if (sound && saying || muted || problem) {
        var s = document.createElement('span');
        s.className = sound || muted ? 'sound' : '';
        s.innerHTML = (sound ? SPEAKER : muted ? MUTED : '') + '<b></b>';
        s.lastChild.textContent = problem || (muted ? 'Muted' : 'Sound on');
        if (sound && saying && !problem) {
          s.className = 'sound said';   // it fades at the end, and carries on from here if redrawn meanwhile
          s.style.webkitAnimationDelay = s.style.animationDelay = -said + 'ms';
        }
        d.appendChild(s);
      }
      d.onclick = function () { if (sound) goFull(i); else pickAudio(i); };
      layer.appendChild(d);
    });
    if (bold || saying) boxTimer = setTimeout(function () { drawBoxes(false); }, Math.max(bold ? boldTill - Date.now() : SAY_MS - said, 20));
  }

  // ---- settings, from the home screen ----
  function settingsOn() { return $('settings').className !== 'hidden'; }
  function pName(n) { return n >= 2160 ? '4K' : n + 'p'; }
  function drawSettings() {
    var build = desktop ? desktop.build : android && android.version ? android.version() : 0;
    var most = Stream.most(), limit = Stream.quality().limit, list = [0], picks = $('set-quality');
    $('set-name').textContent = tvName;
    $('set-version').textContent = 'CastLink ' + (CASTLINK_CONFIG.version || '') + (build ? ' \u00b7 build ' + build : '');
    if (most) [2160, 1440, 1080, 720, 480].forEach(function (n) { if (n <= most[0]) list.push(n); });
    if (limit && list.indexOf(limit) < 0) list.push(limit);       // one picked while a video played
    if (!most) list = [];
    // Drawn again only when it differs, or the button someone is on would go.
    if (picks.getAttribute('data-is') !== list + '|' + limit) {
      var had = picks.contains(document.activeElement);
      picks.setAttribute('data-is', list + '|' + limit);
      picks.innerHTML = '';
      list.forEach(function (n) {
        var b = document.createElement('button');
        b.textContent = n ? pName(n) : 'Auto';
        b.className = n === limit ? 'is' : '';
        b.onclick = function () { pickQuality(n); drawSettings(); };
        picks.appendChild(b);
        if (had && n === limit) b.focus();
      });
    }
    $('set-quality-text').textContent = !most ? 'This TV\u2019s own player picks the quality. It follows your internet speed.'
      : limit ? 'Stays at ' + pName(limit) + ' when the video has it. On slow internet it stops to load instead of looking blurry.'
      : 'The best the video has, up to ' + pName(most[0]) + ' on this screen. It drops lower if your internet slows down. With 2 boxes each goes up to '
        + pName(most[1]) + (most[2] === most[1] ? ', and with 4 too.' : ', and with 4 up to ' + pName(most[2]) + '.');
  }
  function openSettings() {
    $('settings').className = '';
    drawSettings();
    ($('set-quality').querySelector('.is') || $('btn-name')).focus();
  }
  function closeSettings() {
    if (!settingsOn()) return;
    $('settings').className = 'hidden';
    $('btn-settings').focus();
  }
  // Left and Right along a row, Up and Down between them.
  function moveSettings(key) {
    var rows = [].map.call(document.querySelectorAll('#settings .picks'), function (p) { return [].slice.call(p.querySelectorAll('button')); })
      .filter(function (r) { return r.length && r[0].offsetWidth; });
    for (var i = 0; i < rows.length; i++) {
      var at = rows[i].indexOf(document.activeElement), to = null;
      if (at < 0) continue;
      if (key === KEY.LEFT || key === KEY.RIGHT) to = rows[i][at + (key === KEY.RIGHT ? 1 : -1)];
      else if (to = rows[i + (key === KEY.DOWN ? 1 : -1)]) to = to.filter(function (b) { return b.className === 'is'; })[0] || to[0];
      if (to) to.focus();
      return;
    }
    rows[0][0].focus();
  }
  $('btn-settings').onclick = openSettings;
  $('btn-done').onclick = $('set-x').firstChild.onclick = closeSettings;
  $('settings').onclick = function (e) { if (e.target === this) closeSettings(); };

  // ---- dialog, used for the PC address and TV name ----
  var dialog = null, focusBefore = null;
  function ask(opts) {
    focusBefore = document.activeElement;
    dialog = opts;
    $('dialog-title').textContent = opts.title;
    $('dialog-text').textContent = opts.text;
    $('dialog-ok').textContent = opts.ok || opts.go || 'OK';
    $('dialog-input').value = opts.value || '';
    $('dialog-input').className = opts.ok ? 'hidden' : '';      // a yes or no question has nothing to type
    $('dialog').className = '';
    $(opts.ok ? 'dialog-cancel' : 'dialog-input').focus();
  }
  function closeDialog() {
    if (!dialog) return;
    dialog = null;
    $('dialog-input').blur();
    $('dialog').className = 'hidden';
    focusBefore.focus();
    var waited = held;
    held = null;
    if (waited) fromSite(waited);      // the answer was no: carry on as if never asked
  }
  function submitDialog() {
    if (!dialog) return;
    var action = dialog.action, value = $('dialog-input').value;
    held = null;
    closeDialog();
    action(value);
  }
  $('dialog-ok').onclick = submitDialog;
  $('dialog-cancel').onclick = closeDialog;

  $('btn-again').onclick = function () {
    if (last.length === 1) {
      var kind = kindOf(last[0]);
      if (kind || !connected) { start({ items: last, kind: kind }); return; }
    }
    if (connected) tellPc({ action: 'again', items: last });
    else startGrid(last);
  };
  // Videos on this computer, in the desktop app. They play straight from the drive: neither they nor their names go
  // to the website, and only someone at this computer can choose them.
  function playFiles(files) {
    var items = [], names = {}, i;
    for (i = 0; i < files.length && items.length < 4; i++) {
      if (!/^video\//.test(files[i].type) && !/\.(mp4|m4v|mov|webm|mkv|avi|ts|mts|m2ts|mpe?g|ogv|wmv|flv|3gp)$/i.test(files[i].name)) continue;
      items.push(files[i].url || URL.createObjectURL(files[i]));
      names[items[items.length - 1]] = files[i].name;
    }
    if (!items.length) {
      if (show) note('That is not a video file', 4000);
      else { lastError = 'That is not a video file. Choose one such as an .mp4.'; drawHome(); }
      return;
    }
    var old = fileNames;
    fileNames = names;
    if (items.length === 3) items.push('');
    if (items.length > 1) startGrid(items); else start({ items: items });
    for (i in old) URL.revokeObjectURL(i);
  }
  var canOpen = !!desktop && desktop.files;
  if (canOpen) {
    $('btn-file').onclick = function () { if (desktop.pick) { window.ipc.postMessage('pick'); return; } $('file').value = ''; $('file').click(); };
    $('file').onchange = function () { if (this.files.length) playFiles(this.files); };
    // Some old kinds play their sound but no picture.
    setInterval(function () {
      var v = show && !show.native && isFile(show.items[0]) && Player.video();
      if (v && v.currentTime > 1 && !v.videoWidth) fail('This computer cannot show that kind of video. Try an .mp4 file.');
    }, 1000);
    var dropTimer = 0;
    document.addEventListener('dragover', function (e) {
      e.preventDefault();
      var some = [].indexOf.call(e.dataTransfer.types, 'Files') >= 0;
      e.dataTransfer.dropEffect = some ? 'copy' : 'none';
      if (!some) return;
      $('drop').className = '';
      clearTimeout(dropTimer);
      dropTimer = setTimeout(function () { $('drop').className = 'hidden'; }, 300);      // it left the window
    });
    document.addEventListener('drop', function (e) {
      e.preventDefault();
      $('drop').className = 'hidden';
      if (e.dataTransfer.files.length) { closeDialog(); playFiles(e.dataTransfer.files); }
    });
  }
  // "Open with CastLink". Windows hands over the files themselves, Mac and Linux an address for each.
  if (canOpen && window.ipc) {
    var handed = [], handTimer = 0;
    // Several at once can come one by one, so wait a moment for the rest.
    var hand = function (file) {
      handed.push(file);
      clearTimeout(handTimer);
      handTimer = setTimeout(function () {
        var files = handed;
        handed = [];
        closeDialog();
        playFiles(files);
      }, 500);
    };
    window.castlinkFiles = function (list) {
      $('drop').className = 'hidden';
      list.forEach(function (f) { hand({ url: f[0], name: f[1], type: '' }); });
    };
    window.castlinkHover = function (on) { $('drop').className = on ? '' : 'hidden'; };
    window.castlinkCannotOpen = function () {
      if (show) note('That file could not be opened', 4000);
      else { lastError = 'That file could not be opened. Try Open a file instead.'; drawHome(); }
    };
    if (window.chrome && window.chrome.webview) window.chrome.webview.addEventListener('message', function (e) {
      [].forEach.call(e.additionalObjects || [], function (one) { one.getFile().then(hand, window.castlinkCannotOpen); });
    });
    window.ipc.postMessage('ready');
  }
  // For someone who opened this page on the same device they copy links on.
  function playHere(text) {
    var link = (/https?:\/\/\S+/i.exec(text) || [text.replace(/^\s+|\s+$/g, '')])[0];
    if (link && !/:\/\//.test(link)) link = 'https://' + link;
    if (/^https?:\/\/[^\/\s]+\.[^\s]+$/i.test(link)) { start({ items: [link] }); return; }
    lastError = 'That is not a full link. Copy the address of the video itself, often ending in .mp4 or .m3u8.';
    drawHome();
  }
  $('btn-paste').onclick = function () {
    ask({ title: 'Paste a video link', text: 'Plays here, on this screen.', go: 'Play', action: playHere });
  };
  $('here-form').onsubmit = function (e) {
    e.preventDefault();
    $('here-link').blur();
    playHere($('here-link').value);
  };
  $('here-again').onclick = function () { $('btn-again').onclick(); };
  $('btn-server').onclick = function () {
    ask({
      title: 'PC address', text: 'Shown in the CastLink window on your PC, for example 192.168.1.20', value: server,
      action: function (v) { server = cleanServer(v); save('server', server); connected = false; connect(); }
    });
  };
  // Pairings belong to this TV's secret key, so a new key ends them all.
  $('btn-unpair').onclick = function () {
    ask({
      title: 'Unpair all phones?', ok: 'Unpair all',
      text: 'Every phone and computer stops being able to send to this TV, including yours. Pair again with the new code.',
      action: function () {
        closeSettings();      // the new code is behind it
        if (siteAsk) siteAsk.abort();
        clearTimeout(siteTimer);
        var x = new XMLHttpRequest();
        x.open('POST', site + '/api/unpair');
        x.setRequestHeader('Content-Type', 'text/plain');
        x.send(JSON.stringify({ key: siteKey }));
        newKey();
        siteOk = justPaired = false;
        justUnpaired = true;
        pairCode = lastError = '';
        setTimeout(function () { justUnpaired = false; if (!show) drawHome(); }, 15000);
        drawHome();
        focusHome();
        pollSite(true);
      }
    });
  };
  $('btn-name').onclick = $('tv-chip').onclick = function () {
    ask({
      title: 'TV name', text: 'How this TV appears on the link page.', value: tvName,
      action: function (v) { if (v) { tvName = v.slice(0, 40); save('name', tvName); connect(); drawHome(); } }
    });
  };

  // ---- playback bar, for one link or the box you hear ----
  var osdTimer = 0, word = '', withKeys = false, sliding = -1, pointed = -1;     // pointed: the time under the mouse
  function clock(s) {
    s = Math.max(0, Math.floor(s));
    var h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = s % 60;
    return (h ? h + ':' + (m < 10 ? '0' : '') : '') + m + ':' + (x < 10 ? '0' : '') + x;
  }
  // The site and the file are enough to know a link by. The rest is long, and often holds
  // private codes that have no business on a TV screen.
  function shortLink(url) {
    if (isFile(url)) return fileNames[url] || 'Video file';
    var parts = url.replace(/^[a-z]+:\/\//i, '').split(/[?#]/)[0].split('/');
    var host = parts[0].replace(/^.*@/, '').replace(/^www\./i, ''), file = parts.length > 1 ? parts[parts.length - 1] : '';
    // Just ".m3u8" says nothing: use its folder, unless that is a long code.
    if (/^\.\w+$/.test(file)) {
      file = parts.length > 2 ? parts[parts.length - 2] : '';
      if (file.length > 24 || file.length > 11 && /\d/.test(file)) file = '';
    }
    try { file = decodeURIComponent(file); } catch (e) {}
    function cut(s, most) { return s.length > most ? s.slice(0, most - 13) + '\u2026' + s.slice(-12) : s; }
    return cut(host, 40) + (file ? ' \u00b7 ' + cut(file, 34) : '');
  }
  function drawOsd() {
    var s = now(), mix = fixed(), live = !s.duration, range = live && s.live, wait = s.state === 'loading' || recovering;
    var time = sliding >= 0 ? sliding : s.time, late = range ? Math.max(0, range.to - time) : 0;
    var url = show ? show.items[show.full >= 0 ? show.full : show.native ? show.sel : 0] : '';
    $('osd-title').textContent = mix ? '' : shortLink(url);
    var picking = sliding >= 0 && onTrack();
    $('osd-state').className = (word || picking) && !recovering ? 'new' : '';
    $('osd-state').textContent = recovering ? 'Reconnecting' : picking ? 'OK to jump' : word || s.state === 'playing' && Stream.holding() && 'Buffering' ||
      { loading: 'Loading', playing: 'Playing', paused: 'Paused' }[s.state] || '';
    if (late < 5) late = 0;
    $('osd-time').textContent = wait || mix ? '' : live ? (late ? '\u2212' + clock(late) : 'Live') : clock(time) + ' / ' + clock(s.duration);
    $('osd-grab').style.visibility = live && !range || mix ? 'hidden' : 'visible';
    var along = (range ? (late ? Math.min(100, Math.max(0, (time - range.from) / (range.to - range.from) * 100)) : 100)
      : live ? 0 : Math.min(100, time / s.duration * 100)) + '%', spot = sliding >= 0 ? sliding : pointed;
    $('osd-fill').style.width = $('osd-knob').style.left = along;
    // The time that a click or OK would go to, above the bar.
    $('osd-peek').className = spot >= 0 && withKeys && (range || !live) ? '' : 'hidden';
    $('osd-peek').textContent = range ? (range.to - spot < 5 ? 'Live' : '\u2212' + clock(range.to - spot)) : clock(spot);
    $('osd-peek').style.left = (range ? (spot - range.from) / (range.to - range.from) : spot / s.duration) * 100 + '%';
    $('k-live').className = late && withKeys ? '' : 'hidden';
    if (!withKeys) return;
    var can = !!(s.duration || range) && !mix, q = Stream.quality(), page = inBrowser;
    function key(id, on, more) { $(id).className = on ? more || '' : 'hidden'; }
    key('k-back', can); key('k-next', can && (!live || late));
    key('k-play', !mix, s.state === 'paused' ? 'paused' : '');
    $('k-play').setAttribute('aria-label', s.state === 'paused' ? 'Play' : 'Pause');
    if (desktop) drawVolume();
    key('k-sound', page || inMix(), quiet() ? 'muted' : '');
    $('k-sound').setAttribute('aria-label', quiet() ? 'Sound on' : 'Mute');
    key('k-captions', Captions.names(heardVideo()).length, Captions.now(heardVideo()) >= 0 ? 'is' : '');
    key('k-quality', q.best);
    $('k-quality').textContent = q.limit ? q.limit + 'p' : 'Auto';
    key('k-boxes', show && show.items.length > 1 && show.full >= 0);
    key('k-size', inMix() && show.native && show.items.length === 2);
    key('k-full', page, fullOn() ? 'is' : '');
    $('k-full').setAttribute('aria-label', fullOn() ? 'Leave full screen' : 'Full screen');
  }
  function osdShown() { return $('osd').className.indexOf('hidden') < 0; }
  function showOsd(keys) {
    if (keys) withKeys = true;
    if (inMix() && !withKeys) return;
    var fresh = !osdShown();
    drawOsd();
    $('osd').className = (withKeys ? 'keys' : '') + (fixed() ? ' mix' : '') + (barSmall ? ' small' : '') + (fireApp && inMix() ? ' plain' : '');
    if (fresh && inMix()) drawBoxes('keep');      // the border says which box the bar is for
    clearTimeout(osdTimer);
    osdTimer = setTimeout(function () {
      if (sliding >= 0 && !onTrack() || !menuOff() || turning) showOsd();
      else if (now().state === 'playing' || inMix()) hideOsd();
      else if (withKeys && !inBar()) { withKeys = false; showOsd(); }
    }, withKeys ? 6000 : 4000);
  }
  function hideOsd() {
    clearTimeout(osdTimer);
    if (inBar()) document.activeElement.blur();
    withKeys = false;
    sliding = pointed = -1;
    closeMenu();
    var was = osdShown();
    $('osd').className = 'hidden';
    if (was && inMix()) drawBoxes('keep');
  }
  setInterval(function () { if (osdShown()) drawOsd(); }, 500);

  // ---- the buttons in the bar ----
  function inBar() { return !!document.activeElement && $('osd').contains(document.activeElement); }
  function heardVideo() { return show && show.native ? (solo() ? Grid.video() : Grid.heard()) : Player.video(); }
  var hushed = false;       // muted here, with the button
  function silent() { return inMix() ? show.audio < 0 : hushed || Autoplay.blocked(); }
  // The volume, in the desktop app: beside the sound button while the mouse is on it. It is kept for next time.
  var turning = false, lastLoud = 1;
  function quiet() { return silent() || !Volume.get(); }
  function drawVolume() {
    var n = quiet() ? 0 : Volume.get(), at = n / Volume.most * 100 + '%';
    $('vol-text').textContent = Math.round(n * 100) + '%';
    $('vol-fill').style.width = $('vol-knob').style.left = at;
  }
  function setVolume(n) {
    n = Math.round(Math.max(0, Math.min(Volume.most, n)) * 100) / 100;
    Volume.set(n);
    if (n) { lastLoud = n; save('volume', n); }       // never opens silent the next time
    if (n && silent()) sound();
    showOsd(true);
  }
  // It takes the empty part of the bar. When that is too short, the buttons it would cover step aside.
  function makeRoom(on) {
    var k = $('osd').getBoundingClientRect().width / $('osd').offsetWidth, from = $('k-volume').getBoundingClientRect().right / k, wide = 360;
    var next = ['k-captions', 'k-quality', 'k-size', 'k-boxes', 'k-full'].map(function (id) { return $(id); }).filter(function (b) { return b.offsetWidth; });
    function start(b) { return b.getBoundingClientRect().left / k; }
    if (next[0]) wide = Math.max(240, Math.min(360, start(next[0]) - from - 6));
    wide = Math.min(wide, $('osd').getBoundingClientRect().right / k - from - 24);      // never past the end of the bar
    $('vol').style.width = wide + 'px';
    next.forEach(function (b) { b.style.visibility = on && start(b) < from + wide ? 'hidden' : ''; });
  }
  function turn(e) {
    var r = $('vol-track').getBoundingClientRect(), n = (e.clientX - r.left) / r.width * Volume.most;
    setVolume(n < 0.02 ? 0 : Volume.most > 1 && Math.abs(n - 1) < 0.06 ? 1 : n);      // the bottom and 100% are easy to find
  }
  if (desktop) {
    lastLoud = Math.min(Volume.most, Number(load('volume', 1)) || 1);
    Volume.set(lastLoud);
    $('k-volume').className = Volume.most > 1 ? 'on more' : 'on';
    $('vol-grab').addEventListener('mousedown', function (e) {
      if (e.button) return;
      e.preventDefault();
      turning = true;
      $('k-volume').className += ' turning';
      turn(e);
    });
    document.addEventListener('mousemove', function (e) { if (turning) turn(e); });
    document.addEventListener('mouseup', function (e) {
      if (!turning) return;
      turning = false;
      $('k-volume').className = $('k-volume').className.replace(' turning', '');
      if (!$('k-volume').contains(e.target)) makeRoom(false);
    });
    $('k-volume').addEventListener('mouseenter', function () { makeRoom(true); });
    $('k-volume').addEventListener('mouseleave', function () { if (!turning) makeRoom(false); });
    $('k-volume').addEventListener('wheel', function (e) {
      e.preventDefault();
      if (e.deltaY < 0 || !quiet()) setVolume(Volume.get() + (e.deltaY < 0 ? 0.05 : -0.05));
    });
  }
  function sound() {
    if (!Volume.get()) { Volume.set(lastLoud); if (!silent()) return; }
    if (inMix()) { pickAudio(show.audio < 0 ? show.sel : -1); return; }
    hushed = !silent();
    Autoplay.hush(hushed);
  }
  function showCaptions() {
    if (!show) return;
    var heard = heardVideo();
    (show.native ? Grid.videos() : [Player.video()]).forEach(function (v) { if (v) Captions.show(v, v === heard); });
  }
  setInterval(showCaptions, 1000);
  function pickCaptions(at) {
    var names = Captions.names(heardVideo());
    save('captions', Captions.pick(heardVideo(), at));
    showCaptions();
    note(at < 0 || !names[at] ? 'Captions off' : 'Captions: ' + names[at], 2500);
    report();
  }
  function pickQuality(n) {
    save('quality', n);
    Stream.limit(n);
    setTimeout(report, 1500);
    if (show) note((inMix() ? 'Quality: ' : '') + (n ? n + 'p' : inMix() ? 'Auto' : 'Auto quality'), 4000);
  }
  function menuOff() { return $('osd-menu').className === 'hidden'; }
  var menuFrom = null;
  function closeMenu() {
    if (menuOff()) return;
    var back = $('osd-menu').contains(document.activeElement);
    $('osd-menu').className = 'hidden';
    if (back && menuFrom) menuFrom.focus();
  }
  // choices: [words, chosen now, what to do, whether a line goes above it, a picture]
  function openMenu(from, choices, byHand) {
    if (!menuOff() && menuFrom === from) { closeMenu(); return; }
    menuFrom = from;
    var menu = $('osd-menu'), first = null;
    menu.innerHTML = '';
    choices.forEach(function (c) {
      if (c[3]) menu.appendChild(document.createElement('hr'));
      var b = document.createElement('button');
      b.innerHTML = (c[4] || '') + '<span></span>';
      b.lastChild.textContent = c[0];
      if (c[1]) { b.className = 'is'; first = b; }
      b.onclick = function (e) { closeMenu(); if (e.detail) from.blur(); c[2](); };
      menu.appendChild(b);
    });
    menu.className = choices[0][4] ? 'pics' : '';
    if (!byHand) (first || menu.firstChild).focus();
  }
  function press(id, fn) {
    $(id).onclick = function (e) {
      // A click leaves nothing picked out, so the arrow keys still skip.
      var byHand = e.detail > 0;
      if (byHand) this.blur();
      showOsd(true);
      fn(byHand);
      if (show) showOsd();
    };
  }
  press('k-back', function () { jump(-10); });
  press('k-next', function () { jump(10); });
  press('k-play', function () { togglePlay(); });
  press('k-live', function () { jump(99999); });
  press('k-sound', sound);
  press('k-boxes', function () { leaveFull(); });
  press('k-stop', function () { stopAll(); });
  press('k-full', function () { if (fullOn()) leaveFullScreen(); else fullScreen(); });
  // A small TV with the two boxes where they would go. The number is on the big one.
  function sizePicture(size) {
    var back = '', front = '';
    [0, 1].forEach(function (i) {
      var at = Grid.spot(i, 2, size), k = 88 / 1920, w = at.width * k - 2, h = at.height * k - 2, x = 5 + at.left * k, y = 5 + at.top * k;
      var box = '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" rx="2.2" class="' + (at.over ? 'over' : size && at.width < 960 ? 'less' : '') + '"/>';
      if (at.over) { front = box; return; }
      if (!size || at.width > 960) box += '<text x="' + (x + w * (at.width === 1920 ? 0.44 : 0.5)) + '" y="' + (y + h / 2 + (size ? 10 : 7)) + '" font-size="' + (size ? 28 : 20) + '">' + (i + 1) + '</text>';
      back += box;
    });
    return '<svg viewBox="0 0 96 57.5"><rect x="1.5" y="1.5" width="93" height="54.5" rx="6" class="tv"/>' + back + front + '</svg>';
  }
  var SWAP = '<svg viewBox="0 0 96 57.5"><path d="M24 19h46M59 8l11 11-11 11M72 39H26M37 28L26 39l11 11"/></svg>';
  // The videos trade places and play on. Phones that sent these links see the new order and follow.
  function swapBoxes() {
    if (inMix() && show.native && show.items.length === 2) startGrid([show.items[1], show.items[0]]);
  }
  // A short fingerprint of the links in their order. phone/index.html makes the same one.
  function orderOf(items) {
    var text = items.join('\n'), h = 5381;
    for (var i = 0; i < text.length; i++) h = (h * 33 ^ text.charCodeAt(i)) >>> 0;
    return h.toString(36);
  }
  press('k-size', function (byHand) {
    openMenu($('k-size'), [['Same size', 0], ['Left bigger', 1, 1], ['Right bigger', 2], ['Left, overlap', 5, 1], ['Right, overlap', 6],
      ['Left, corner', 3, 1], ['Right, corner', 4]].map(function (c) {
      return [c[0], c[1] === boxSize, function () { pickSize(c[1]); }, c[2], sizePicture(c[1])];
    }).concat([['Swap 1 and 2', false, swapBoxes, 1, SWAP]]), byHand);
  });
  press('k-captions', function (byHand) {
    var at = Captions.now(heardVideo());
    openMenu($('k-captions'), [['Off', at < 0, function () { pickCaptions(-1); }]].concat(Captions.names(heardVideo()).map(function (name, i) {
      return [name, i === at, function () { pickCaptions(i); }];
    })), byHand);
  });
  press('k-quality', function (byHand) {
    var q = Stream.quality(), list = [1440, 1080, 720, 480, 360].filter(function (n) { return n < q.best; }).slice(0, 3);
    if (q.best) list.unshift(q.best);
    if (q.limit && list.indexOf(q.limit) < 0) list.unshift(q.limit);
    openMenu($('k-quality'), [['Auto' + (q.now && !q.limit ? ' \u00b7 ' + q.now + 'p' : ''), !q.limit, function () { pickQuality(0); }]].concat(list.map(function (n) {
      return [n + 'p' + (n === q.best ? ' \u00b7 Max' : ''), n === q.limit, function () { pickQuality(n); }];
    })), byHand);
  });
  // The time bar, picked out with Up. Down goes to the buttons. Left and Right choose a time, OK goes there. The video plays on until then.
  function onTrack() { return document.activeElement === $('osd-track'); }
  var scrubs = 0, scrubbedAt = 0, scrubWay = 0;
  function scrub(way) {
    var s = now(), from = s.live ? s.live.from : 0, to = s.live ? s.live.to : s.duration - 1, step = to - from < 600 ? 10 : 30;
    if (to <= from) return;
    // Held down, or pressed quickly: larger steps.
    scrubs = way === scrubWay && Date.now() - scrubbedAt < 400 ? scrubs + 1 : 0;
    scrubWay = way;
    scrubbedAt = Date.now();
    step = Math.max(step, Math.min(step * (scrubs < 5 ? 1 : scrubs < 15 ? 4 : 10), (to - from) / 20));
    sliding = Math.max(from, Math.min(to, (sliding >= 0 ? sliding : s.time) + way * step));
  }
  // Arrows and Back while a button is picked out. Returns whether the key was used.
  function barKey(k, back) {
    if (!inBar()) return false;
    if (onTrack()) {
      if (k === KEY.LEFT || k === KEY.RIGHT) scrub(k === KEY.RIGHT ? 1 : -1);
      else if (k === KEY.OK && sliding >= 0) slideEnd();
      else if (back || k === KEY.UP || k === KEY.DOWN) { sliding = -1; $('k-play').focus(); }
      else return false;
      showOsd();
      return true;
    }
    var menu = !menuOff(), list = [].slice.call($(menu ? 'osd-menu' : 'osd').querySelectorAll('button')).filter(function (b) { return b.offsetWidth > 0; });
    var at = list.indexOf(document.activeElement), ahead = menu ? KEY.DOWN : KEY.RIGHT, behind = menu ? KEY.UP : KEY.LEFT;
    if (k === ahead || k === behind) { var to = list[at + (k === ahead ? 1 : -1)]; if (to) to.focus(); }
    else if (menu && (back || k === KEY.LEFT || k === KEY.RIGHT)) closeMenu();
    else if (!menu && k === KEY.UP && $('osd-grab').style.visibility !== 'hidden') $('osd-track').focus();
    else if (back || k === KEY.UP || k === KEY.DOWN) { hideOsd(); return true; }
    else return false;
    showOsd();
    return true;
  }
  // The time slider in the bar, for a mouse or a finger.
  function spotAt(x) {
    var r = $('osd-track').getBoundingClientRect(), f = Math.max(0, Math.min(1, (x - r.left) / r.width)), s = now();
    return s.duration ? f * s.duration : s.live ? s.live.from + f * (s.live.to - s.live.from) : -1;
  }
  function slideStart(e) {
    var t = e.touches ? e.touches[0] : e;
    if (!withKeys || fixed()) return;
    e.preventDefault();
    sliding = spotAt(t.clientX);
    showOsd();
  }
  function slideMove(e) {
    if (sliding < 0) return;
    sliding = spotAt((e.touches ? e.touches[0] : e).clientX);
    drawOsd();
  }
  function slideEnd() {
    if (sliding < 0) return;
    var to = sliding;
    sliding = -1;
    deck().seek(to);
    skipped = 0;
    showOsd();
    report();
  }
  $('osd-grab').addEventListener('mousedown', slideStart);
  $('osd-grab').addEventListener('touchstart', slideStart);
  $('osd-grab').addEventListener('mousemove', function (e) { if (Date.now() - touchedAt > 1000) { pointed = spotAt(e.clientX); drawOsd(); } });
  $('osd-grab').addEventListener('mouseleave', function () { pointed = -1; drawOsd(); });
  document.addEventListener('mousemove', slideMove);
  document.addEventListener('touchmove', slideMove);
  document.addEventListener('mouseup', slideEnd);
  document.addEventListener('touchend', slideEnd);
  document.addEventListener('touchcancel', function () { sliding = -1; });

  Player.onChange(function (s) {
    if (s.state === 'loading' || s.state === 'playing' || s.state === 'paused') {
      if (s.state === 'playing') {
        everPlayed = true;
        recovering = false;
        clearTimeout(goodTimer);
        goodTimer = setTimeout(function () { if (Player.state.state === 'playing') tries = 0; }, 10000);
      }
      if (inMix() && s.state === 'playing') { hideOsd(); drawBoxes(true); }
      else { drawBoxes(false); showOsd(); }
      report();
      return;
    }
    if (s.state === 'ended' && s.duration > 5) { loadCurrent(0); return; }   // videos loop
    if (s.state === 'ended' || s.state === 'error') {
      drawBoxes(false);
      recover(s.error || 'The stream ended.');
      report();
      return;
    }
    hideOsd();
    hideNote();
    drawBoxes(false);
    drawHome();
    report();
    focusHome();
  });

  // A mouse click pauses, as in any player. A finger, or the pointer of a TV remote, first brings the buttons.
  var touchedAt = 0, mouseAt = '';
  document.addEventListener('touchstart', function () { touchedAt = Date.now(); }, true);
  function tapped() {
    if (inMix()) { drawBoxes(true); showOsd(true); return; }
    if (Date.now() - touchedAt < 1000 || isTv || !inBrowser) { if (withKeys) hideOsd(); else showOsd(true); return; }
    togglePlay();
    showOsd(true);
  }
  $('video').onclick = $('grid').onclick = tapped;
  $('video').ondblclick = $('grid').ondblclick = function () { if (inBrowser && !isTv && !fullOn()) fullScreen(); else if (inBrowser && !isTv) leaveFullScreen(); };
  document.addEventListener('mousemove', function (e) {
    var at = e.clientX + ',' + e.clientY;
    // Browsers also send this when something moves under a mouse that is standing still.
    if (!show || waiting || at === mouseAt || Date.now() - touchedAt < 1000) { mouseAt = at; return; }
    if (mouseAt) showOsd(true);
    mouseAt = at;
  });
  function togglePlay() {
    if (now().state === 'paused') deck().resume(); else deck().pause();
  }
  // ---- a short word on what just changed: in the bar, or at the top when several boxes play ----
  var noteTimer = 0;
  function note(text, ms) {
    if (inMix() && !osdShown()) {
      $('note').innerHTML = '<b></b>';
      $('note').firstChild.textContent = text;
      $('note').className = 'on';
    } else { word = text; showOsd(); }
    clearTimeout(noteTimer);
    noteTimer = setTimeout(hideNote, ms);
  }
  function hideNote() {
    skipped = 0;
    word = $('note').className = '';
    if (osdShown()) drawOsd();
  }

  // Quick presses the same way add up: +10, +20, +30 seconds.
  var skipped = 0;
  function jump(seconds) {
    var s = now(), before = s.time;
    if (!s.duration && !s.live) { showOsd(); return; }
    deck().seek(before + seconds);
    var after = now(), moved = after.time - before;       // less than asked for near the start or the end
    showOsd();
    if (skipped * seconds < 0) skipped = 0;
    skipped += moved;
    var n = Math.round(Math.abs(skipped));
    note(s.live && seconds > 0 && after.time >= s.live.to - 4 ? 'Live' : n ? (seconds < 0 ? '\u2212' : '+') + n + (n === 1 ? ' second' : ' seconds')
      : seconds < 0 ? 'At the start' : 'At the end', 2000);
    report();
  }
  // The slider on the phone names the exact time.
  function goTo(time) {
    if (!now().duration) return;
    deck().seek(time);
    skipped = 0;
    note('Moved to ' + clock(now().time), 2000);
    report();
  }
  // With nothing useful to press yet, nothing is picked out: the first arrow press does that.
  function focusHome() {
    if (last.length) $('btn-again').focus();
    else if (!site) $('btn-server').focus();
    else if (document.activeElement) document.activeElement.blur();
  }

  // ---- remote control ----
  var KEY = {
    LEFT: 37, UP: 38, RIGHT: 39, DOWN: 40, OK: 13, ESC: 27,
    LG_BACK: 461, TZ_BACK: 10009, IME_DONE: 65376, IME_CANCEL: 65385,
    PLAY: 415, PAUSE: 19, PLAYPAUSE: 10252, STOP: 413, FF: 417, RW: 412
  };
  if (isTizen) {
    try {
      window.tizen.tvinputdevice.registerKeyBatch(
        ['MediaPlay', 'MediaPause', 'MediaPlayPause', 'MediaStop', 'MediaFastForward', 'MediaRewind']);
    } catch (e) {}
  }

  // Everything focusable sits in one row, with the TV's name above it and then any update, or the dialog's input.
  function moveFocus(key) {
    var from = document.activeElement;
    var row = [].slice.call($(dialog ? 'dialog' : 'actions').querySelectorAll('button')).filter(function (b) {
      return b.offsetWidth > 0;
    });
    var at = row.indexOf(from);
    var update = $('btn-update'), chip = $('tv-chip');
    if (!dialog && update.offsetWidth && (key === KEY.UP && from === chip || at < 0 && from !== chip && from !== update)) { update.focus(); return; }
    if (!dialog && from === update) { if (key === KEY.DOWN) chip.focus(); return; }
    if (key === KEY.UP || !row.length) {
      if (!dialog) chip.focus();
      else if (!dialog.ok) $('dialog-input').focus();
      return;
    }
    if (key === KEY.DOWN || at < 0) { if (at < 0) row[0].focus(); return; }
    var next = row[at + (key === KEY.RIGHT ? 1 : -1)];
    if (next) next.focus();
  }

  function exitApp() {
    if (isTizen) { try { window.tizen.application.getCurrentApplication().exit(); } catch (e) {} }
    else if (android) android.exit();
    else if (window.webOS && window.webOS.platformBack) window.webOS.platformBack();
    else if (window.PalmSystem && window.PalmSystem.platformBack) window.PalmSystem.platformBack();
    else window.close();
  }

  document.addEventListener('keydown', function (e) {
    var k = e.keyCode;
    var back = k === KEY.LG_BACK || k === KEY.TZ_BACK || k === KEY.ESC;
    var typing = document.activeElement === $('dialog-input');

    if (dialog) {
      if (back) closeDialog();
      else if (typing && (k === KEY.OK || k === KEY.IME_DONE)) submitDialog();
      else if (typing && k === KEY.IME_CANCEL) $('dialog-ok').focus();
      else if (k === KEY.UP || k === KEY.DOWN || (!typing && (k === KEY.LEFT || k === KEY.RIGHT))) moveFocus(k);
      else return;
    } else if (settingsOn()) {
      if (back) closeSettings();
      else if (k >= KEY.LEFT && k <= KEY.DOWN) moveSettings(k);
      else return;
    } else if (inMix()) {
      if (barKey(k, back)) { /* done */ }
      else if (inBar() && (k === KEY.OK || k === 32)) return;       // the button itself takes this press
      else if (back || k === KEY.STOP) stopAll();
      else if (show.native && (k === KEY.RW || k === KEY.FF)) jump(k === KEY.RW ? -60 : 60);
      else if (k === KEY.OK) goFull(show.sel);
      else if (k === KEY.PAUSE || k === KEY.PLAYPAUSE && show.audio >= 0) pickAudio(-1);
      else if (k === KEY.PLAY || k === KEY.PLAYPAUSE) pickAudio(show.sel);
      else if (k === KEY.LEFT) moveBox(-1, 0);
      else if (k === KEY.RIGHT) moveBox(1, 0);
      else if (k === KEY.UP) moveBox(0, -1);
      else if (k === KEY.DOWN) moveBox(0, 1);
      else return;
    } else if (solo() || Player.state.state !== 'idle') {
      var held = document.activeElement && document.activeElement.tagName === 'BUTTON' && inBar();
      if (barKey(k, back)) { /* done */ }
      else if (back) { if (show && show.full >= 0) leaveFull(); else stopAll(); }
      else if (k === KEY.STOP) stopAll();
      else if (held && (k === KEY.OK || k === 32)) return;       // the button itself takes this press
      else if (k === KEY.OK || k === KEY.PLAYPAUSE || k === 32) togglePlay();
      else if (k === KEY.PLAY) deck().resume();
      else if (k === KEY.PAUSE) deck().pause();
      else if (k === KEY.LEFT) jump(-10);
      else if (k === KEY.RIGHT) jump(10);
      else if (k === KEY.RW) jump(-60);
      else if (k === KEY.FF) jump(60);
      else if (k === KEY.UP || k === KEY.DOWN) openBar(k === KEY.UP);
      else return;
    } else if (back) { if (waiting) stopAll(); else exitApp(); }
    else if (k >= KEY.LEFT && k <= KEY.DOWN) moveFocus(k);
    else return;
    e.preventDefault();
  });
  // Magic Remote pointer: hovering a button focuses it.
  document.addEventListener('mouseover', function (e) {
    if (e.target.tagName === 'BUTTON' && !$('osd').contains(e.target) && !onPhone) e.target.focus();
  });

  // ---- connection to the PC ----
  var generation = 0, lastId = 0, misses = 0;

  // If the PC's address changed, look for it on the same home network.
  function findPc(mine) {
    var m = /^(\d+\.\d+\.\d+\.)\d+:(\d+)$/.exec(server), next = 1, found = false;
    if (!m) return;
    function look() {
      if (found || connected || mine !== generation || next > 254) return;
      var host = m[1] + next++ + ':' + m[2], x = new XMLHttpRequest();
      x.open('GET', 'http://' + host + '/api/hello');
      x.timeout = 1500;
      x.onload = function () {
        if (found || connected || mine !== generation || x.responseText.indexOf('"castlink"') < 0) { look(); return; }
        found = true;
        server = host;
        save('server', server);
        connect();
      };
      x.onerror = x.ontimeout = look;
      x.send();
    }
    for (var i = 0; i < 16; i++) look();
  }

  function run(cmd) {
    var n = Number(cmd.value) || 0;
    if (cmd.type === 'play') start(cmd);
    else if (cmd.type === 'wait') wait();
    else if (cmd.type === 'fail') fail(cmd.text);
    else if (cmd.type === 'stop') stopAll();
    else if (cmd.type === 'audio') pickAudio(n);
    else if (cmd.type === 'size') pickSize(n);
    else if (cmd.type === 'quality') pickQuality(n);
    else if (cmd.type === 'captions') { if (show) pickCaptions(n); }
    else if (cmd.type === 'rename') { if (cmd.text) { tvName = String(cmd.text).slice(0, 40); save('name', tvName); connect(); } }
    else if (cmd.type === 'states') { if (show && show.mix) { show.states = cmd.states; report(); drawBoxes('keep'); } }
    else if (cmd.type === 'items') {
      if (!show) return;
      show.items = last = cmd.items;
      show.states = cmd.states;
      keepLast();
      if (show.full >= 0) leaveFull(); else drawBoxes(true);
      report();
    }
    else if (cmd.type === 'full') { if (n < 0) { if (show && show.full >= 0) leaveFull(); } else goFull(n); }
    else if (inMix()) return;   // the combined picture cannot pause or skip
    else if (cmd.type === 'pause') deck().pause();
    else if (cmd.type === 'resume') deck().resume();
    else if (cmd.type === 'jump') jump(n);
    else if (cmd.type === 'seek') goTo(n);
  }

  function connect() {
    var mine = ++generation;
    drawHome();
    if (!server) return;
    function again(delay) { setTimeout(function () { if (mine === generation) poll(); }, delay); }
    function mark(ok) {
      misses = ok ? 0 : misses + 1;
      if (misses === 3) findPc(mine);
      if (ok === connected) return;
      connected = ok;
      drawHome();
      if (ok) report();
    }
    function poll() {
      var x = new XMLHttpRequest();
      x.open('GET', 'http://' + server + '/api/poll?tv=' + tvId + '&ack=' + lastId +
        '&uhd=' + (uhd ? 1 : 0) + '&name=' + encodeURIComponent(tvName) + (connected ? '' : '&hello=1') + '&t=' + new Date().getTime());
      x.timeout = 35000;
      x.onload = function () {
        if (mine !== generation) return;
        var cmds, mix;
        try { var reply = JSON.parse(x.responseText); cmds = reply.commands; mix = reply.mix; } catch (e) {}
        if (x.status !== 200 || !cmds) { mark(false); again(5000); return; }
        mark(true);
        cmds.forEach(function (c) {
          if (c.id <= lastId) return;
          lastId = c.id;
          try { run(c); } catch (e) { fail('Something went wrong: ' + e.message); }
        });
        // The PC restarted and no longer has our stream: ask for it again right away.
        if (show && show.mix && !cmds.length && show.mix.indexOf('/' + (mix || '?') + '/') < 0) {
          recovering = true;
          tellPc({ action: show.items.length > 1 ? 'again' : 'convert', items: show.items });
          wait();
        }
        again(50);
      };
      x.onerror = x.ontimeout = function () {
        if (mine !== generation) return;
        mark(false);
        again(4000);
      };
      x.send();
    }
    poll();
  }

  // ---- connection to the website ----
  var siteLast = 0;
  // Unpairing is how to lock someone out, so what they send must not take the question away.
  var held = null;
  function fromSite(c) {
    if (dialog && dialog.ok && c.type !== 'paired') {
      if (c.type === 'play') held = c; else if (c.type === 'stop') held = null;
      return;
    }
    if (c.type === 'paired') {
      lastError = '';
      justPaired = true;
      justUnpaired = false;
      report();
      setTimeout(function () { justPaired = false; if (!show) drawHome(); }, 15000);
      if (!show) drawHome();
      return;
    }
    if (c.type !== 'play') { run(c); return; }
    // A PC running CastLink at home helps if there is one, but is not needed.
    if (connected && (c.items.length > 1 || !kindOf(c.items[0]))) tellPc({ action: 'play', items: c.items });
    else if (c.items.length > 1) startGrid(c.items);
    else { if (show && show.mix) tellPc({ action: 'stop' }); start({ items: c.items }); }
  }
  // A phone freezes a page that is not in view. Back in view: ask again now, not when the old request gives up.
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) return;
    stayAwake();
    if (!siteAsk) return;
    siteAsk.abort();
    clearTimeout(siteTimer);
    pollSite(true);
  });
  // A phone or tablet used as the screen would go to sleep and look closed.
  function stayAwake() {
    if (android || !navigator.wakeLock || !/iPhone|iPad|Android.*Mobile/.test(navigator.userAgent)) return;
    navigator.wakeLock.request('screen').then(null, function () { /* low battery: the phone decides */ });
  }
  stayAwake();
  function pollSite(hello) {
    var x = siteAsk = new XMLHttpRequest();
    x.open('POST', site + '/api/poll');
    x.setRequestHeader('Content-Type', 'text/plain');
    x.timeout = 60000;      // a free host can take a minute to wake up
    x.onload = function () {
      var reply;
      try { reply = JSON.parse(x.responseText); } catch (e) {}
      if (x.status !== 200 || !reply || !reply.commands) { lost(); return; }
      var first = !siteOk;
      siteOk = true;
      pairCode = reply.code;
      if (desktop) newest = reply.desktop || null;
      else if (reply.android && !/ing|ready/.test(updating)) newest = reply.android;
      if (Player.state.state === 'idle') drawHome();
      if (first) report();
      reply.commands.forEach(function (c) {
        if (c.id <= siteLast) return;
        siteLast = c.id;
        try { fromSite(c); } catch (e) { fail('Something went wrong: ' + e.message); }
      });
      siteTimer = setTimeout(pollSite, 50);
    };
    function lost() {
      siteOk = false;
      if (Player.state.state === 'idle') drawHome();
      siteTimer = setTimeout(function () { pollSite(true); }, 4000);
    }
    x.onerror = x.ontimeout = lost;
    x.send(JSON.stringify({ key: siteKey, name: tvName, ack: siteLast, hello: hello === true }));
  }

  // text/plain avoids a CORS preflight, which older TVs handle badly for local apps.
  function post(path, body, done) {
    if (!server) { if (done) done(null); return; }
    var x = new XMLHttpRequest();
    x.timeout = 5000;
    if (done) x.onload = x.onerror = x.ontimeout = function () {
      var reply = null;
      try { reply = JSON.parse(x.responseText); } catch (e) {}
      done(reply);
    };
    x.open('POST', 'http://' + server + path);
    x.setRequestHeader('Content-Type', 'text/plain');
    body.tv = tvId;
    x.send(JSON.stringify(body));
  }
  function tellPc(body, done) { if (connected || done) post('/api/tv', body, done); }
  // ---- in a web browser, not an installed app ----
  var guarded = false;
  // Back would leave the page. While something plays there is one extra step to go back through.
  function guardBack() {
    if (!inBrowser || guarded || !(show || waiting) || !history.pushState) return;
    guarded = true;
    history.pushState({ castlink: 1 }, '');
  }
  window.addEventListener('popstate', function () {
    if (!guarded) return;
    guarded = false;
    if (dialog) { closeDialog(); guardBack(); }
    else if (show && show.full >= 0) { leaveFull(); guardBack(); }
    else if (show || waiting) stopAll();
    else history.back();        // nothing was playing any more: leave, as asked
  });
  // The address bar takes part of a TV's screen. Browsers only allow full screen on a press.
  function fullOn() {
    return document.fullscreenElement || document.webkitFullscreenElement || document.webkitCurrentFullScreenElement || document.mozFullScreenElement || null;
  }
  function call(on, names) {
    for (var i = 0; i < names.length; i++) if (on && on[names[i]]) { try { return { answer: on[names[i]]() }; } catch (e) {} }
    return null;
  }
  var FULL = ['requestFullscreen', 'webkitRequestFullscreen', 'webkitRequestFullScreen', 'mozRequestFullScreen'];
  // Some browsers refuse a whole page but do allow a video, such as Safari on an iPhone.
  function fullScreen(quiet) {
    var done = false, went = call(document.documentElement, FULL);
    function videoOnly() {
      if (done || fullOn() || !show) return;
      done = true;
      var v = heardVideo(), asked = call(v, ['webkitEnterFullscreen'].concat(FULL));
      if (quiet) { if (asked && asked.answer && asked.answer['catch']) asked.answer['catch'](function () {}); return; }
      function no() { note('This browser cannot go full screen', 4000); }
      if (!asked) no();
      else if (asked.answer && asked.answer['catch']) asked.answer['catch'](no);
    }
    if (!went) { videoOnly(); return; }
    if (went.answer && went.answer['catch']) went.answer['catch'](videoOnly);
    setTimeout(videoOnly, 800);
  }
  function leaveFullScreen() {
    var gone = call(document, ['exitFullscreen', 'webkitExitFullscreen', 'webkitCancelFullScreen', 'mozCancelFullScreen']);
    if (gone && gone.answer && gone.answer['catch']) gone.answer['catch'](function () {});
  }
  // A video that fills the screen by itself hides this page's buttons, so it gets the browser's own.
  function fullChanged() {
    var on = fullOn();
    [Player.video()].concat(Grid.videos()).forEach(function (v) { if (v) v.controls = v === on; });
    if (osdShown()) drawOsd();
  }
  ['fullscreenchange', 'webkitfullscreenchange', 'mozfullscreenchange'].forEach(function (name) { document.addEventListener(name, fullChanged); });
  if (Player.video()) Player.video().addEventListener('webkitendfullscreen', function () { setTimeout(function () { Player.resume(); }, 300); });   // iPhones pause it
  var offered = false;        // on a TV or Android phone the first press also goes full screen, once for each time something plays
  document.addEventListener('click', function (e) {
    guardBack();
    if (!inBrowser || !show || offered || fullOn() || $('osd').contains(e.target) || !isTv && !/Android/.test(navigator.userAgent)) return;
    offered = true;
    fullScreen(true);
  }, true);

  function report() {
    guardBack();
    if (!show) offered = false;
    if (!show && hushed) { hushed = false; Autoplay.hush(false); }      // the next video has sound again
    if (android) android.keepAwake(!!show);
    var s = now(), away = !inMix() && !s.duration && s.live;
    var body = {
      state: waiting ? 'waiting' : solo() ? s.state : show && show.native ? (show.states.indexOf('playing') < 0 ? 'loading' : 'playing') : show && recovering ? 'loading' : s.state,
      time: Math.round(s.time), duration: inMix() ? 0 : Math.round(s.duration),
      boxes: show ? show.items.length : 0, audio: show ? show.audio : 0, full: show ? show.full : -1, error: lastError
    };
    var q = Stream.quality();
    body.best = q.best;
    body.now = q.now;
    body.limit = q.limit;
    body.seek = 1;      // this app can go to an exact time
    body.can = 2;       // and it can be renamed from the phone
    // A live stream: how many seconds there are to go back, and how far behind now it is.
    body.back = away ? Math.max(0, Math.round(s.time - away.from)) : 0;
    body.late = away ? Math.max(0, Math.round(away.to - s.time)) : 0;
    body.captions = show ? Captions.names(heardVideo()).slice(0, 12) : [];
    body.caption = show ? Captions.now(heardVideo()) : -1;
    post('/api/status', body);
    if (!siteOk) return;
    delete body.tv;
    body.key = siteKey;
    if (!connected && !(show && show.mix)) { body.size = boxSize; body.sizes = 7; }      // a PC makes its boxes all the same
    if (show && show.native && show.items.length === 2) body.order = orderOf(show.items);
    var reasons = show && show.native ? Grid.reasons() : [];
    body.errors = show ? show.states.map(function (state, i) {
      return state === 'error' ? (reasons[i] ? 'would not play. ' + reasons[i] : show.native ? 'would not play. The link may be bad, or this TV may need fewer boxes'
        : 'could not be opened, still trying') : state === 'reconnecting' ? 'dropped out, reconnecting' :
        state === 'limit' ? 'is one too many for this TV. Choose its box to hear and see it instead' : '';
    }) : [];
    var x = new XMLHttpRequest();
    x.open('POST', site + '/api/status');
    x.setRequestHeader('Content-Type', 'text/plain');
    x.send(JSON.stringify(body));
  }
  setInterval(function () { if (show) report(); }, 3000);

  focusHome();
  connect();
  if (site) pollSite(true);
  Stream.limit(load('quality', 0));
  Captions.want(load('captions', null));
  if (inBrowser && isTv) $('unmute-text').textContent = 'Press OK for sound and full screen';
  focusHome();
  window.castlinkStarted = true;
})();
