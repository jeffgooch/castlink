/* Plays HLS streams with hls.js (Apache 2.0, see THIRD-PARTY.md), which feeds the video
 * element piece by piece. On LG and Samsung it is the backup for streams the TV's own player
 * cannot open, as that player is lighter and has fewer limits. Elsewhere it goes first: the
 * player built into Chrome, Edge and Android can stay stuck on the lowest quality.
 *
 * Each video gets the quality it is shown at and no more, so the TV does no wasted work:
 * full screen up to 1440p (4K on a 4K screen), one of two boxes 720p, one of four about
 * 540p, and a box hidden behind a full screen one the lowest there is. The viewer can also pick a
 * quality. It then stays there, and waits for the video to load rather than drop lower. */
var Stream = (function () {
  'use strict';
  var waiting = null;     // callbacks while hls.min.js loads
  function ready(fn) {
    if (window.Hls) { fn(); return; }
    if (waiting) { waiting.push(fn); return; }
    waiting = [fn];
    var s = document.createElement('script');
    s.src = 'hls.min.js';
    s.onload = s.onerror = function () {
      var list = waiting;
      waiting = null;
      list.forEach(function (f) { f(); });
    };
    document.body.appendChild(s);
  }
  var tvPlayer = /web0s|webos|tizen/i.test(navigator.userAgent) || !!window.tizen || !!window.PalmServiceBridge;
  var sharp = Math.max(screen.width, screen.height) * (window.devicePixelRatio || 1) > 2560;
  var LINES = { full: sharp ? 2160 : 1440, half: sharp ? 1080 : 720, box: sharp ? 1080 : 540, hidden: 0 };
  var FIRST_GUESS = [9000000, 5000000];        // bits a second, full screen and in a box
  var limit = 0, playing = [];        // the quality the viewer picked, in lines (0 is automatic), and what is playing now
  // The lowest quality that fills this many lines, or the best there is. Wide films have
  // fewer lines than their width suggests, so width counts too.
  function levelFor(levels, lines) {
    for (var i = 0; i < levels.length; i++) {
      if (levels[i].height >= lines || levels[i].width >= lines * 16 / 9) {
        // Same picture size at a higher bitrate looks better and costs the TV little more.
        while (levels[i + 1] && levels[i + 1].height === levels[i].height && lines) i++;
        return i;
      }
    }
    return levels.length - 1;
  }
  // What went wrong, in words, from hls.js's own details.
  function why(info) {
    var code = info.response && info.response.code || 0, d = info.details || '';
    if (code === 401 || code === 403 || code === 410) {
      return 'The video\u2019s site refused this link (' + code + '). It may have expired, or only work on another internet connection. Copy a fresh link and try again';
    }
    if (code === 404) return 'The video is not there any more (404). The stream may have ended, or the link has expired';
    if (code >= 400) return 'The video\u2019s site is having trouble (' + code + '). Try again in a few minutes';
    if (/codec|addCodec|bufferAppend/i.test(d)) return 'This device cannot play this video\u2019s format';
    if (/manifestParsing/i.test(d)) return 'This link is not a video stream. It may be a web page';
    if (info.type === 'keySystemError') return 'This video is copy protected, so it only plays in its own app';
    if (/TimeOut/i.test(d)) return 'The video\u2019s site took too long to answer';
    if (info.type === 'networkError') {
      return location.protocol === 'file:' ? 'The video\u2019s site did not answer'
        : 'The video\u2019s site did not answer, or does not allow playing in a web browser. The CastLink app for your TV may still open it';
    }
    return '';
  }
  return {
    // Stay at this many lines, now and from here on. 0 is automatic again.
    limit: function (lines) {
      limit = lines;
      playing.forEach(function (p) { p.fit(true, true); });
    },
    // A live stream often keeps its last minutes. { from, to } is how far one can move in it, or null.
    live: function (video) {
      if (isFinite(video.duration) || !video.duration) return null;
      var p = playing.filter(function (one) { return one.video === video; })[0], range = null;
      if (p) range = p.live();
      else if (video.seekable && video.seekable.length) range = { from: video.seekable.start(0), to: video.seekable.end(video.seekable.length - 1) };
      return range && range.to - range.from >= 15 ? range : null;
    },
    // Let this live video stay behind, instead of jumping forward to now.
    stay: function (video, on) {
      playing.forEach(function (p) { if (p.video === video) p.stay(on); });
    },
    // The most lines automatic goes up to, for one video, two and four. null where the TV's own player decides.
    most: function () { return tvPlayer ? null : [LINES.full, LINES.half, LINES.box]; },
    // Is a video standing still until enough of it has loaded?
    holding: function () { return playing.some(function (p) { return p.holding(); }); },
    // { best: the most lines on offer, now: the lines in use, limit }. best is 0 if there is no choice.
    quality: function () {
      var best = 0, now = 0;
      playing.forEach(function (p) {
        var q = p.lines();
        best = Math.max(best, q.best);
        if (q.now) now = q.now;
      });
      return { best: best, now: now, limit: limit };
    },
    // Should this go before the built-in player?
    first: function (kind) { return !tvPlayer && kind === 'hls' && this.possible(kind); },
    // Some addresses do not say what they lead to. Read the first few bytes to see if it is a
    // stream, then stop. fn gets 'hls', or the kind as it was if that cannot be told.
    look: function (url, kind, fn) {
      if (kind || tvPlayer || !window.fetch || !window.AbortController || !this.possible('hls')) { fn(kind); return; }
      var stop = new window.AbortController(), told = false;
      function tell(k) {
        if (told) return;
        told = true;
        clearTimeout(timer);
        stop.abort();
        fn(k);
      }
      var timer = setTimeout(function () { tell(kind); }, 4000);
      window.fetch(url, { signal: stop.signal }).then(function (r) { return r.body.getReader().read(); }).then(function (part) {
        var start = '';
        for (var i = 0; part.value && i < 12 && i < part.value.length; i++) start += String.fromCharCode(part.value[i]);
        tell(start.indexOf('#EXTM3U') >= 0 ? 'hls' : kind);
      })['catch'](function () { tell(kind); });
    },
    // Could this link be a stream hls.js can open?
    possible: function (kind) {
      return !!(window.MediaSource || window.WebKitMediaSource) && (kind === 'hls' || !kind);
    },
    // Plays url in the video element, shown as 'full', 'half' (one of two), 'box' (one of four) or 'hidden'.
    // Returns { end: stop it, show: say that it is now shown another way }.
    play: function (video, url, shown, onFail) {
      var hls = null, over = false, mended = 0, mendedAt = 0, tooFast = 1000;
      var small = shown !== 'full', gaveUp = false, holdTimer = 0;
      function best() { return levelFor(hls.levels, LINES[shown]); }
      // The quality nearest to the one picked, but no larger than this box can use.
      function picked() {
        var top = best(), at = 0;
        for (var i = 1; i <= top; i++) {
          if (Math.abs(hls.levels[i].height - limit) <= Math.abs(hls.levels[at].height - limit)) at = i;
        }
        return at;
      }
      function locked() { return !!limit && !gaveUp && shown !== 'hidden'; }
      function fit(now, asked) {
        if (!hls || !hls.levels || !hls.levels.length) return;
        if (asked) gaveUp = false;
        var lock = locked(), before = hls.loadLevel, cap;
        // More is loaded ahead at a picked quality, to ride out a slow connection.
        hls.config.maxBufferLength = small && !lock ? 12 : 30;
        hls.config.maxMaxBufferLength = small && !lock ? 20 : 60;
        hls.config.preserveManualLevelOnError = lock;
        if (lock) {
          cap = picked();
          hls.autoLevelCapping = 0;           // dropped frames do not move it either
          if (!now) { hls.startLevel = cap; hls.loadLevel = cap; }
          else if (hls.currentLevel !== cap || hls.loadLevel !== cap) {
            if (asked) hls.currentLevel = cap; else hls.nextLevel = cap;
          }
          return;
        }
        if (hls.manualLevel >= 0) hls.loadLevel = -1;
        if (asked) hls.bandwidthEstimate = FIRST_GUESS[small ? 1 : 0];     // small pictures say little about the speed
        cap = Math.min(best(), tooFast);
        hls.autoLevelCapping = cap;
        if (!now || shown === 'hidden') return;
        // Shown larger: fetch the better picture straight away instead of after the buffer.
        while (cap > 0 && hls.levels[cap].bitrate > hls.bandwidthEstimate * 0.7) cap--;
        if (cap > before) { hls.nextLevel = cap; hls.loadLevel = -1; }
      }
      // Ran dry at a picked quality: stand still until several seconds are ready, instead of
      // starting and stopping. Never so long that the box is taken for stuck.
      function ahead() {
        for (var i = 0, b = video.buffered; i < b.length; i++) {
          if (b.start(i) <= video.currentTime + 0.5 && b.end(i) > video.currentTime) return b.end(i) - video.currentTime;
        }
        return 0;
      }
      function hold() {
        if (holdTimer || over || !hls || !locked()) return;
        var since = Date.now();
        video.playbackRate = 0;
        holdTimer = setInterval(function () {
          var left = isFinite(video.duration) ? video.duration - video.currentTime - 0.5 : 1e9;
          if (locked() && ahead() < Math.min(6, left) && Date.now() - since < 12000) return;
          release();
        }, 250);
      }
      function release() {
        clearInterval(holdTimer);
        holdTimer = 0;
        video.playbackRate = 1;
      }
      video.addEventListener('waiting', hold);
      // The first piece is asked for in high quality. On a slow connection that could take a
      // minute, so if it is not nearly there after a few seconds, start with one that fits.
      var startTimer = 0;
      function watchStart(frag) {
        var since = Date.now();
        clearInterval(startTimer);
        startTimer = setInterval(function () {
          var spent = (Date.now() - since) / 1000, got = frag.stats.loaded, all = frag.stats.total;
          if (over || locked() || frag.stats.loading.end) { clearInterval(startTimer); return; }
          if (spent < 3 || !got || all && (all - got) / got * spent < 3) return;
          clearInterval(startTimer);
          var speed = got * 8 / spent, to = hls.loadLevel;
          while (to > 0 && hls.levels[to].bitrate > speed * 0.7) to--;
          if (to >= hls.loadLevel) return;
          hls.stopLoad();
          hls.bandwidthEstimate = speed;
          hls.loadLevel = to;
          hls.startLoad(-1);
          hls.once(window.Hls.Events.FRAG_BUFFERED, function () { if (!over && !locked()) hls.loadLevel = -1; });
        }, 500);
      }
      var me = {
        fit: fit,
        video: video,
        live: function () {
          var level = hls && hls.levels && hls.levels[hls.currentLevel < 0 ? hls.loadLevel : hls.currentLevel], d = level && level.details;
          if (!d || !d.live || !(hls.liveSyncPosition > 0)) return null;
          return { from: d.fragmentStart + 2, to: hls.liveSyncPosition };
        },
        stay: function (on) { if (hls) hls.config.liveMaxLatencyDurationCount = on ? Infinity : 10; },
        holding: function () { return !!holdTimer; },
        lines: function () {
          if (!hls || !hls.levels || !hls.levels.length || shown === 'hidden') return { best: 0, now: 0 };
          var used = hls.levels[hls.currentLevel], top = hls.levels.length > 1 ? hls.levels[best()].height || 0 : 0;
          return { best: hls.levels[0].height < top ? top : 0, now: used && used.height || 0 };
        }
      };
      playing.push(me);
      ready(function () {
        if (over) return;
        if (!window.Hls || !window.Hls.isSupported()) { onFail(); return; }
        hls = new window.Hls({
          abrEwmaDefaultEstimate: FIRST_GUESS[small ? 1 : 0], testBandwidth: false,      // start sharp, then follow the real speed
          capLevelOnFPSDrop: true,                // step down if the TV cannot keep up
          maxBufferLength: small ? 12 : 30, maxMaxBufferLength: small ? 20 : 60, backBufferLength: 5,
          maxBufferSize: (small ? 12 : 40) * 1000 * 1000,       // memory, per video
          lowLatencyMode: false,
          liveDurationInfinity: true,             // so a live stream is known to be live
          liveSyncDurationCount: 3, liveMaxLatencyDurationCount: 10     // too far behind: jump forward to now
        });
        hls.on(window.Hls.Events.MANIFEST_PARSED, function () { fit(false); });
        hls.once(window.Hls.Events.FRAG_LOADING, function (name, info) { watchStart(info.frag); });
        hls.on(window.Hls.Events.FPS_DROP_LEVEL_CAPPING, function (name, info) {
          if (shown !== 'hidden' && !document.hidden) tooFast = info.level;      // frames nobody sees do not count
        });
        hls.on(window.Hls.Events.ERROR, function (name, info) {
          if (over || !info.fatal) return;
          if (info.type === window.Hls.ErrorTypes.MEDIA_ERROR) {
            // A glitch now and then is mended for as long as it plays. Several in a row is a real fault.
            if (Date.now() - mendedAt > 60000) mended = 0;
            mendedAt = Date.now();
            if (mended++ < 2) { hls.recoverMediaError(); return; }
          }
          // The picked quality will not load at all: any quality is better than none.
          if (locked() && info.type === window.Hls.ErrorTypes.NETWORK_ERROR && hls.levels && hls.levels.length > 1) {
            gaveUp = true;
            fit(false);
            hls.startLoad();
            return;
          }
          onFail(why(info));
        });
        hls.loadSource(url);
        hls.attachMedia(video);
      });
      return {
        end: function () {
          over = true;
          clearInterval(startTimer);
          video.removeEventListener('waiting', hold);
          if (holdTimer) release();
          playing = playing.filter(function (p) { return p !== me; });
          if (hls) hls.destroy();
          hls = null;
        },
        show: function (how) { if (how !== shown) { shown = how; fit(true); } }
      };
    }
  };
})();

/* Browsers do not let a page start video with sound until someone has pressed something on it,
 * and links arrive from a phone. So the video starts silent, says so, and the first click or
 * button press turns the sound on. Installed apps are not held back like this. */
var Autoplay = (function () {
  'use strict';
  var blocked = false, hushed = false, listeners = [];
  function tell(now) {
    blocked = now;
    document.getElementById('unmute').className = now ? 'on' : '';
    listeners.forEach(function (fn) { fn(); });
  }
  function pressed(e) {
    if (!blocked || navigator.userActivation && !navigator.userActivation.hasBeenActive) return;
    e.preventDefault();             // this press is for the sound, not for pause or a box
    e.stopPropagation();
    tell(false);
  }
  document.addEventListener('keydown', pressed, true);
  document.addEventListener('click', pressed, true);
  return {
    blocked: function () { return blocked || hushed; },
    // Muted with the button. Turning it on again also answers the browser's question.
    hush: function (on) { hushed = on; tell(on && blocked); },
    onChange: function (fn) { listeners.push(fn); },
    play: function (video, onRefused) {
      var p = video.play();
      if (p && p['catch']) p['catch'](function (e) {
        if (e.name !== 'NotAllowedError') return;
        if (video.muted) { if (onRefused) onRefused(); return; }
        video.muted = true;
        if (!blocked) tell(true);
        var again = video.play();
        if (again && again['catch']) again['catch'](function (e2) { if (e2.name === 'NotAllowedError' && onRefused) onRefused(); });
      });
    }
  };
})();

/* How loud, 1 being the video as it is. Only the desktop app changes it: a TV has its own remote for that.
 * A video cannot go above 1 by itself, so louder than that passes through the browser's sound tools,
 * with a limiter so loud parts do not crackle. Those are left alone until someone asks for more than 1. */
var Volume = (function () {
  'use strict';
  var level = 1, all = [], ctx = null, limiter = null;
  function wire(o) {
    var loud = level > 1;
    if (loud && !o.gain && ctx && ctx.state === 'running') {
      try {
        o.from = ctx.createMediaElementSource(o.video);
        o.gain = ctx.createGain();
        o.from.connect(o.gain);
      } catch (e) { o.gain = null; }
    }
    if (o.gain) {
      o.gain.gain.value = Math.max(1, level);
      if (o.loud !== loud) {
        o.gain.disconnect();
        o.gain.connect(loud ? limiter : ctx.destination);
        o.loud = loud;
      }
    }
    o.video.volume = Math.min(1, level);
  }
  function apply() { all.forEach(wire); }
  return {
    // Mac and Linux have other engines, which go silent instead of louder with some videos.
    most: window.CastLinkDesktop && window.chrome && window.AudioContext ? 2 : 1,
    add: function (video) { var o = { video: video }; all.push(o); if (level !== 1) wire(o); },
    drop: function (video) {
      all = all.filter(function (o) {
        if (o.video === video && o.gain) { o.from.disconnect(); o.gain.disconnect(); }
        return o.video !== video;
      });
    },
    get: function () { return level; },
    set: function (n) {
      level = Math.max(0, Math.min(this.most, n));
      if (level > 1 && !ctx) {
        ctx = new window.AudioContext();
        ctx.destination.channelCount = ctx.destination.maxChannelCount;       // surround sound stays surround
        limiter = ctx.createDynamicsCompressor();
        limiter.threshold.value = -2;
        limiter.knee.value = 0;
        limiter.ratio.value = 20;
        limiter.attack.value = 0.002;
        limiter.release.value = 0.15;
        limiter.connect(ctx.destination);
        ctx.onstatechange = apply;
      }
      if (level > 1 && ctx.state !== 'running') ctx.resume();
      apply();
    }
  };
})();

/* Captions, wherever they come from: hls.js and the browser both put them in the video's own
 * list of text tracks. The choice is kept for the next video. Off until someone turns them on. */
var Captions = (function () {
  'use strict';
  var want = null;        // null is off, or { label, lang }
  function tracks(video) {
    var out = [], all = video && video.textTracks || [];
    for (var i = 0; i < all.length; i++) if (all[i].kind === 'captions' || all[i].kind === 'subtitles') out.push(all[i]);
    return out;
  }
  function name(t, i) { return String(t.label || t.language || 'Captions ' + (i + 1)).slice(0, 40); }
  // The same one as before, or the same language, or else the first there is.
  function chosen(list) {
    var i;
    if (!want || !list.length) return -1;
    for (i = 0; i < list.length; i++) if (name(list[i], i) === want.label) return i;
    for (i = 0; i < list.length; i++) if (want.lang && list[i].language === want.lang) return i;
    return 0;
  }
  return {
    want: function (v) { want = v; },
    names: function (video) { return tracks(video).map(name); },
    now: function (video) { return chosen(tracks(video)); },
    // -1 is off. Returns what to remember.
    pick: function (video, at) {
      var t = tracks(video)[at];
      want = t ? { label: name(t, at), lang: t.language || '' } : null;
      this.show(video, true);
      return want;
    },
    show: function (video, on) {
      var list = tracks(video), at = on ? chosen(list) : -1;
      list.forEach(function (t, i) {
        var mode = i === at ? 'showing' : 'disabled';
        if (t.mode !== mode) t.mode = mode;
      });
    }
  };
})();
