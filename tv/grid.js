/* Plays 2 or 4 links at once on the TV itself, for when no PC is combining them.
 * How many work depends on the TV: some can only decode one or two videos. A box the TV
 * refuses is marked instead of upsetting the others. */
var Grid = (function () {
  'use strict';
  var layer = document.getElementById('grid');
  var cells = [], sound = 0, big = -1, size = 0, aim = 0, changed = function () {};
  var MIME = { hls: 'application/x-mpegURL', dash: 'application/dash+xml', ts: 'video/mp2t', mp4: 'video/mp4' };

  function cell(url, kindOf) {
    var kind = kindOf(url);
    return { url: url, kind: kind, state: url ? 'loading' : 'empty', tries: 0, taken: 0, quiet: 0, since: 0, backup: Stream.first(kind) };
  }
  function set(c, state) {
    if (c.dead || c.state === state) return;
    c.state = state;
    changed();
  }
  // The smaller of two boxes is about as small as one of four, so it uses no more than that.
  function shownAs(i) {
    if (big >= 0) return big === i ? 'full' : 'hidden';
    if (cells.length !== 2) return 'box';
    return !size || size === i + 1 || size === i + 5 ? 'half' : size === i + 3 ? 'full' : 'box';
  }
  // Where box i of n goes. With 2 boxes, either side can be the bigger one, or fill the
  // screen with the other one in the corner. In between, both are larger and overlap a little.
  function spot(i, n, as) {      // as: which of the sizes below
    if (n === 2 && as > 4) return as === i + 5 ? { left: i ? 512 : 0, top: 0, width: 1408, height: 792, under: true, aside: !!i } : { left: i ? 1152 : 0, top: 648, width: 768, height: 432, over: true };
    if (n === 2 && as > 2) return as === i + 3 ? { left: 0, top: 0, width: 1920, height: 1080 } : { left: 1392, top: 762, width: 480, height: 270, over: true };
    var w = n === 2 && as ? (as === i + 1 ? 1280 : 640) : 960, h = w * 9 / 16;
    return { left: i % 2 ? 1920 - w : 0, top: n === 4 ? Math.floor(i / 2) * 540 : (1080 - h) / 2, width: w, height: h };
  }
  function place() {
    cells.forEach(function (c, i) {
      if (!c.video) return;
      var s = c.video.style, alone = big === i, at = spot(i, cells.length, size);
      s.left = alone ? '0' : at.left + 'px';
      s.top = alone ? '0' : at.top + 'px';
      s.width = alone ? '1920px' : at.width + 'px';
      s.height = alone ? '1080px' : at.height + 'px';
      s.zIndex = alone ? 3 : at.over ? 2 : 1;
      s.visibility = big < 0 || alone ? 'visible' : 'hidden';
      if (c.endBackup) c.endBackup.show(shownAs(i));
    });
  }
  function drop(c) {
    var v = c.video;
    if (!v) return;
    c.video = null;
    if (c.endBackup) { c.endBackup.end(); c.endBackup = null; }
    Volume.drop(v);
    v.pause();
    while (v.firstChild) v.removeChild(v.firstChild);
    v.load();
    layer.removeChild(v);
  }
  function open(c, from) {
    if (c.dead) return;
    drop(c);
    if (!c.kind && !c.looked) {
      c.looked = true;
      Stream.look(c.url, c.kind, function (k) { c.kind = k; c.backup = Stream.first(k); open(c, from); });
      return;
    }
    var v = c.video = document.createElement('video'), src = document.createElement('source');
    var mine = function (fn) { return function () { if (!c.dead && c.video === v) fn(); }; };
    c.quiet = 0;
    c.held = false;
    v.muted = cells.indexOf(c) !== sound || Autoplay.blocked();
    Volume.add(v);
    v.setAttribute('playsinline', '');
    src.src = c.url;
    if (MIME[c.kind]) src.type = MIME[c.kind];
    var failed = mine(function () {
      if (c.played || c.backup || !Stream.possible(c.kind)) { if (!c.endBackup) again(c); return; }
      c.backup = true;        // could not open it: use hls.js for this box from now on
      open(c, from);
    });
    src.onerror = failed;
    v.onerror = failed;
    v.onplaying = mine(function () { c.played = true; c.quiet = 0; c.since = 0; c.why = ''; set(c, 'playing'); });
    v.ontimeupdate = mine(function () { c.quiet = 0; });
    v.onloadedmetadata = mine(function () { if (from && isFinite(v.duration)) v.currentTime = from; });
    v.onended = mine(function () { if (isFinite(v.duration)) open(c, 0); else again(c); });
    // A TV out of decoders pauses one video to start another. The box with the sound wins:
    // the others give way after a second time, and come back when they are chosen.
    v.onpause = mine(function () {
      if (v.ended || document.hidden || c.held) return;
      if (++c.taken > 1 && cells.indexOf(c) !== sound) { drop(c); set(c, 'limit'); }
      else setTimeout(mine(function () { play(v); }), 1000);
    });
    layer.appendChild(v);
    place();
    if (c.backup) c.endBackup = Stream.play(v, c.url, shownAs(cells.indexOf(c)), function (why) {
      if (c.dead || c.video !== v) return;
      c.why = why || c.why;
      if (!c.played) c.backup = false;
      again(c);
    });
    else { v.appendChild(src); v.load(); }
    play(v);
  }
  // The box the player bar works on: the one shown alone, or else the one you hear (or last heard).
  function target() { return cells[big >= 0 ? big : aim]; }
  function hold(c, on) {
    if (!c.video) return;
    c.held = on;
    c.quiet = 0;
    if (on) { if (Stream.live(c.video)) Stream.stay(c.video, true); c.video.pause(); } else play(c.video);
    changed();
  }
  function play(v) { Autoplay.play(v); }
  function mute() { cells.forEach(function (c, i) { if (c.video) c.video.muted = i !== sound || Autoplay.blocked(); }); }
  Autoplay.onChange(mute);
  function again(c) {
    var from = c.played && c.video && isFinite(c.video.duration) ? c.video.currentTime : 0;
    drop(c);
    c.tries++;
    set(c, c.played ? 'reconnecting' : c.tries > 1 ? 'error' : 'loading');
    clearTimeout(c.timer);
    c.timer = setTimeout(function () { open(c, from); }, Math.min(c.tries * 2000, 15000));
  }
  // Coming back to the app: videos were paused while it was away.
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) cells.forEach(function (c) { if (c.video) open(c, isFinite(c.video.duration) ? c.video.currentTime : 0); });
  });
  setInterval(function () {
    cells.forEach(function (c) {
      if (!c.video || document.hidden || c.held) return;
      if (++c.quiet > 20) again(c);                          // nothing has moved for 20 seconds
      else if (c.state === 'playing' && ++c.since > 20) c.tries = c.taken = 0;
    });
  }, 1000);

  return {
    spot: spot,
    // 0: both the same, 1: the left one bigger, 2: the right one, 3: the left one full with the other in the corner, 4: the right one,
    // 5: the left one bigger and overlapping, 6: the right one
    size: function (n) { size = n; place(); },
    start: function (items, kindOf, onChange) {
      this.stop();
      changed = onChange;
      sound = 0;
      while (sound < items.length - 1 && !items[sound]) sound++;
      aim = sound;
      big = -1;
      cells = items.map(function (url) { return cell(url, kindOf); });
      layer.style.display = 'block';
      cells.forEach(function (c) { if (c.url) open(c, 0); });
      return sound;
    },
    // New links or another number of boxes. Videos already playing carry on, in their new
    // places if they moved, and so does the sound. Returns the box with the sound.
    update: function (items, kindOf) {
      var old = cells, heard = cells[sound], fresh = [];
      function take(url, at) {
        for (var j = 0; j < old.length; j++) {
          var c = old[j];
          if (!c || c.url !== url || at >= 0 && j !== at) continue;
          // Sent again in the same place because it is not playing: start it over.
          if (c.state === 'playing' || j !== at && c.state !== 'error') { old[j] = null; return c; }
        }
        return null;
      }
      old = old.slice();
      big = -1;
      var next = items.map(function (url, i) { return url ? take(url, i) : null; });
      next = next.map(function (c, i) {
        c = c || items[i] && take(items[i], -1);
        if (c) return c;
        c = cell(items[i], kindOf);
        if (c.url) fresh.push(c);
        return c;
      });
      old.forEach(function (c) { if (c) { clearTimeout(c.timer); drop(c); c.dead = true; } });
      cells = next;
      if (sound >= 0) {
        sound = cells.indexOf(heard);
        for (var i = 0; sound < 0 && i < cells.length; i++) if (cells[i].url) sound = i;
      }
      aim = Math.max(sound, 0);
      mute();
      place();
      fresh.forEach(function (c) { open(c, 0); });
      return sound;
    },
    stop: function () {
      cells.forEach(function (c) { clearTimeout(c.timer); drop(c); c.dead = true; });
      cells = [];
      layer.style.display = 'none';
    },
    reasons: function () { return cells.map(function (c) { return c.why || ''; }); },
    states: function () { return cells.map(function (c) { return c.state; }); },
    audio: function (box) {
      sound = box;
      if (box >= 0) aim = box;
      cells.forEach(function (c) { c.taken = 0; });
      mute();
      var chosen = cells[box];
      if (chosen && (chosen.state === 'limit' || chosen.state === 'error')) {
        clearTimeout(chosen.timer);
        chosen.tries = 0;
        set(chosen, 'loading');
        open(chosen, 0);
      }
    },
    full: function (box) {
      cells.forEach(function (c) { if (c.held) hold(c, false); });
      big = box;
      place();
    },
    // That box can be paused and moved like a single video.
    video: function () { return target() && target().video || null; },
    videos: function () { return cells.map(function (c) { return c.video; }).filter(Boolean); },
    heard: function () { return cells[sound] && cells[sound].video || null; },
    state: function () {
      var c = target(), v = c && c.video;
      if (!v) return { state: 'loading', time: 0, duration: 0, live: null };
      return { state: c.held ? 'paused' : c.state === 'playing' ? 'playing' : 'loading', time: v.currentTime,
        duration: isFinite(v.duration) ? v.duration : 0, live: Stream.live(v) };
    },
    pause: function () { if (target() && target().state === 'playing') hold(target(), true); },
    resume: function () { if (target() && target().held) hold(target(), false); },
    seek: function (t) { var v = this.video(); if (v) { target().quiet = 0; Player.move(v, t); } }
  };
})();
