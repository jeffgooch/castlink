/* One player interface over two engines:
 *   Samsung: AVPlay (HLS, DASH, MP4, TS...)
 *   LG and desktop browsers: the native <video> element
 * ES5 only, so older TVs can run it. Times are in seconds. */
var Player = (function () {
  'use strict';
  var video = document.getElementById('video');
  var hasAv = !!(window.webapis && window.webapis.avplay) && !/^http/.test(location.protocol);     // the app, not Samsung's browser
  var session = 0;      // bumped on every load/stop so late callbacks are ignored
  var onChange = function () {};
  var startAt = 0;
  var endBackup = null;     // set while stream.js is playing instead of the TV's own player
  var st = { state: 'idle', time: 0, duration: 0, error: '', live: null };     // live: how far a live stream can be moved in, or null

  var MIME = {
    hls: 'application/x-mpegURL', dash: 'application/dash+xml', ts: 'video/mp2t',
    mp4: 'video/mp4', webm: 'video/webm', mkv: 'video/x-matroska'
  };

  function set(state, error) {
    st.state = state;
    st.error = error || '';
    onChange(st);
  }

  function setBody(on) {
    document.body.className = on ? 'playing ' + (hasAv ? 'avplay' : 'html5') : '';
  }

  function screensaver(allowed) {
    try {
      var c = window.webapis.appcommon, s = c.AppCommonScreenSaverState;
      c.setScreenSaver(allowed ? s.SCREEN_SAVER_ON : s.SCREEN_SAVER_OFF);
    } catch (e) { /* not a Samsung TV */ }
  }

  // ---- Samsung AVPlay ----
  function avState() {
    try { return window.webapis.avplay.getState(); } catch (e) { return 'NONE'; }
  }
  function avClose() {
    var s = avState();
    try { if (s === 'PLAYING' || s === 'PAUSED' || s === 'READY') window.webapis.avplay.stop(); } catch (e) {}
    try { if (s !== 'NONE') window.webapis.avplay.close(); } catch (e2) {}
  }
  function avLoad(url, id, from) {
    var av = window.webapis.avplay;
    function mine() { return id === session; }
    function fail(e) {
      if (!mine()) return;
      avClose();
      set('error', describe((e && (e.name || e.message)) || e));
    }
    try {
      av.open(url);
      av.setDisplayRect(0, 0, 1920, 1080);
      av.setDisplayMethod('PLAYER_DISPLAY_MODE_LETTER_BOX');
      av.setListener({
        onbufferingstart: function () { if (mine()) set('loading'); },
        onbufferingcomplete: function () {
          if (mine()) set(avState() === 'PAUSED' ? 'paused' : 'playing');
        },
        oncurrentplaytime: function (ms) { if (mine()) st.time = ms / 1000; },
        onstreamcompleted: function () { if (mine()) { avClose(); set('ended'); } },
        onerror: fail
      });
      av.prepareAsync(function () {
        if (!mine()) return;
        try {
          st.duration = av.getDuration() / 1000 || 0;
          var go = function () {
            if (!mine()) return;
            try { av.play(); set('playing'); } catch (e) { fail(e); }
          };
          if (from && st.duration > from) av.seekTo(Math.round(from * 1000), go, go); else go();
        } catch (e) { fail(e); }
      }, fail);
    } catch (e) { fail(e); }
  }

  // ---- HTML5 video ----
  var onVideoError = function () {};
  function clearVideo() {
    if (endBackup) { endBackup.end(); endBackup = null; }
    video.pause();
    while (video.firstChild) video.removeChild(video.firstChild);
    video.removeAttribute('src');
    video.load();
  }
  function h5Load(url, kind, id, from) {
    clearVideo();
    startAt = from;
    var started = false, first = Stream.first(kind), reason = '';
    video.onplaying = function () { started = true; };
    // One way is tried, then the other, before giving up.
    function withStream() {
      clearVideo();
      startAt = from;
      endBackup = Stream.play(video, url, 'full', function (why) {
        if (id !== session) return;
        reason = why || reason;
        if (first && !started) withTv();
        else set('error', reason ? reason + '.' : describe(started ? 'network' : 'MEDIA_ERR_SRC_NOT_SUPPORTED'));
      });
      play();
    }
    function withTv() {
      clearVideo();
      startAt = from;
      var src = document.createElement('source');
      src.src = url;
      if (MIME[kind]) src.type = MIME[kind];
      // With <source> children, load failures fire on the source, not the video.
      src.onerror = function () { failed('MEDIA_ERR_SRC_NOT_SUPPORTED'); };
      video.appendChild(src);
      video.load();
      play();
    }
    function failed(code) {
      if (id !== session) return;
      if (started || first || endBackup || !Stream.possible(kind)) set('error', reason ? reason + '.' : describe(code));
      else withStream();
    }
    onVideoError = failed;
    if (first) withStream(); else withTv();
    function play() {
      video.muted = Autoplay.blocked();
      Autoplay.play(video, function () { if (id === session) set('paused'); });
    }
  }
  Volume.add(video);
  Autoplay.onChange(function () { if (!hasAv) video.muted = Autoplay.blocked(); });
  function h5Active() { return !hasAv && st.state !== 'idle' && st.state !== 'error'; }
  function h5On(name, fn) { video.addEventListener(name, function () { if (h5Active()) fn(); }); }
  h5On('playing', function () { set('playing'); });
  h5On('waiting', function () { set('loading'); });
  h5On('pause', function () { if (!video.ended) set('paused'); });
  h5On('ended', function () { set('ended'); });
  h5On('timeupdate', function () { st.time = video.currentTime; st.live = Stream.live(video); });
  h5On('durationchange', function () {
    st.duration = isFinite(video.duration) ? video.duration : 0;
    if (startAt && st.duration > startAt) video.currentTime = startAt;
    startAt = 0;
  });
  h5On('error', function () {
    var names = ['', 'ABORTED', 'NETWORK', 'DECODE', 'SRC_NOT_SUPPORTED'];
    if (endBackup) return;      // hls.js mends or reports these itself
    onVideoError('MEDIA_ERR_' + (names[video.error ? video.error.code : 0] || 'UNKNOWN'));
  });

  function describe(code) {
    code = String(code);
    if (/not_?support/i.test(code)) {
      return 'The TV could not open this link. It may have expired, be a web page, or use a format the TV cannot play. (' + code + ')';
    }
    if (/network|connection/i.test(code)) return 'The stream did not respond or dropped out. (' + code + ')';
    if (/decode|codec/i.test(code)) return 'The TV cannot decode this video. (' + code + ')';
    return 'Playback failed. (' + code + ')';
  }

  // Leaving the app on Samsung must release the decoder, coming back restores it.
  document.addEventListener('visibilitychange', function () {
    if (!hasAv || st.state === 'idle' || st.state === 'error' || st.state === 'ended') return;
    try {
      if (document.hidden) window.webapis.avplay.suspend();
      else window.webapis.avplay.restore();
    } catch (e) {}
  });

  return {
    state: st,
    video: function () { return hasAv ? null : video; },
    // Moves a video as near to a time as it can go, and returns where that is.
    move: function (v, t) {
      var live = Stream.live(v), fixed = isFinite(v.duration) && v.duration > 0;
      if (!fixed && !live) return v.currentTime;
      if (live) {
        Stream.stay(v, t < live.to - 3);
        if (t >= live.to - 3 && v.currentTime >= live.to - 3) return v.currentTime;       // already there
      }
      t = fixed ? Math.max(0, Math.min(t, v.duration - 1)) : Math.max(live.from, Math.min(t, live.to));
      v.currentTime = t;
      return t;
    },
    onChange: function (fn) { onChange = fn; },
    load: function (url, kind, from) {
      var id = ++session;
      if (hasAv) avClose();
      st.time = 0; st.duration = 0; st.live = null;
      setBody(true);
      screensaver(false);
      set('loading');
      if (hasAv) avLoad(url, id, from || 0); else Stream.look(url, kind, function (k) { if (id === session) h5Load(url, k, id, from || 0); });
    },
    stop: function () {
      session++;
      st.state = 'idle';
      if (hasAv) avClose(); else clearVideo();
      setBody(false);
      screensaver(true);
      set('idle');
    },
    pause: function () {
      if (st.state !== 'playing' && st.state !== 'loading') return;
      if (!hasAv) { if (st.live) Stream.stay(video, true); video.pause(); return; }
      try { window.webapis.avplay.pause(); set('paused'); } catch (e) {}
    },
    resume: function () {
      if (st.state !== 'paused') return;
      if (!hasAv) { Autoplay.play(video); return; }
      try { window.webapis.avplay.play(); set('playing'); } catch (e) {}
    },
    seek: function (t) {
      if (!hasAv) { st.time = Player.move(video, t); return; }
      if (!st.duration) return;   // live streams have no fixed length
      t = Math.max(0, Math.min(t, st.duration - 1));
      st.time = t;
      try { window.webapis.avplay.seekTo(Math.round(t * 1000), function () {}, function () {}); } catch (e) {}
    }
  };
})();
