// The Windows app has no bar of its own: its buttons sit in the page. They hide while a video plays, until
// the mouse moves. The top edge moves the window, or changes its size right at the border.
(function () {
  if (location.href.indexOf('HOME') !== 0) return;
  function send(what) { window.ipc.postMessage(what); }
  var max = false, timer = 0, held = null, box, grip;
  window.castlinkMax = function (on) { max = on; if (box) { box.classList.toggle('max', on); grip.classList.toggle('max', on); } };
  function high() { return Math.round(Math.min(32, Math.max(24, 48 * Math.min(innerWidth / 1920, innerHeight / 1080)))); }
  function full() { return !!document.fullscreenElement; }
  function atTop(e) { return !full() && !(box && box.contains(e.target)) && e.clientY < high() && !e.target.closest('button,a,input,#osd'); }
  function atEdge(e) { return atTop(e) && !max && e.clientY < 5; }

  addEventListener('DOMContentLoaded', function () {
    var css = document.createElement('style');
    css.textContent = '#wb{position:fixed;z-index:2147483647;top:0;right:0;display:flex;transition:opacity .15s}' +
      '#wb i{display:flex;align-items:center;justify-content:center;width:46px;height:100%;color:#dfe7ef;transition:background .1s}' +
      '#wb i:hover{background:rgba(255,255,255,.14);color:#fff}#wb i:active{background:rgba(255,255,255,.22)}' +
      '#wb i.x:hover{background:#e81123}#wb i.x:active{background:#b50d1c}' +
      '#wb svg{width:12px;height:12px;fill:none;stroke:currentColor;stroke-width:1.1}' +
      '#wb .two,#wb.max .one{display:none}#wb.max .two{display:block}' +
      'body.playing~#wb{opacity:0;pointer-events:none}body.playing~#wb.on{opacity:1;pointer-events:auto;background:rgba(10,20,36,.72);border-bottom-left-radius:10px;overflow:hidden}' +
      '#wg{position:fixed;z-index:2147483647;right:0;bottom:0;width:24px;height:24px;cursor:nwse-resize;color:rgba(190,208,230,.5);transition:color .1s,opacity .15s}#wg:hover{color:#ffd166}' +
      '#wg svg{position:absolute;right:4px;bottom:4px;width:14px;height:14px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round}' +
      '#wg.max,:fullscreen #wg{display:none}body.playing~#wg{opacity:0}body.playing~#wg.on{opacity:1}' +
      ':fullscreen #wb{display:none}html.top,html.top *{cursor:ns-resize!important}';
    document.head.appendChild(css);
    box = document.createElement('div');
    box.id = 'wb';
    box.innerHTML = '<i title="Minimize"><svg viewBox="0 0 12 12"><path d="M1 6.5h10"/></svg></i>' +
      '<i title="Maximize"><svg class="one" viewBox="0 0 12 12"><rect x="1.5" y="1.5" width="9" height="9" rx="1.2"/></svg>' +
      '<svg class="two" viewBox="0 0 12 12"><rect x="1.5" y="3.5" width="7" height="7" rx="1.2"/><path d="M4 1.5h5.2a1.3 1.3 0 0 1 1.3 1.3V8"/></svg></i>' +
      '<i class="x" title="Close"><svg viewBox="0 0 12 12"><path d="M1.5 1.5l9 9M10.5 1.5l-9 9"/></svg></i>';
    // Beside the page, not in it: the page is scaled to fit the window and these are not.
    document.documentElement.appendChild(box);
    // The real corner is only a few pixels wide, so there is one to see and get hold of.
    grip = document.createElement('div');
    grip.id = 'wg';
    grip.innerHTML = '<svg viewBox="0 0 14 14"><path d="M13 3L3 13M13 9l-4 4"/></svg>';
    document.documentElement.appendChild(grip);
    grip.addEventListener('mousedown', function (e) { if (!e.button) { e.preventDefault(); e.stopPropagation(); send('corner'); } });
    window.castlinkMax(max);
    ['min', 'max', 'quit'].forEach(function (what, i) {
      box.children[i].addEventListener('click', function (e) { e.stopPropagation(); send(what); });
    });
    function size() { box.style.height = high() + 'px'; }
    addEventListener('resize', size);
    size();
  });

  addEventListener('mousemove', function (e) {
    if (held && e.buttons & 1 && Math.abs(e.screenX - held.x) + Math.abs(e.screenY - held.y) > 3) { held = null; send('drag'); return; }
    document.documentElement.classList.toggle('top', atEdge(e));
    if (!box) return;
    box.classList.add('on');
    grip.classList.add('on');
    clearTimeout(timer);
    timer = setTimeout(function () { if (!box.matches(':hover')) { box.classList.remove('on'); grip.classList.remove('on'); } }, 2500);
  }, true);
  document.addEventListener('mouseleave', function () { document.documentElement.classList.remove('top'); if (box) { box.classList.remove('on'); grip.classList.remove('on'); } });
  addEventListener('mousedown', function (e) {
    held = null;
    if (e.button || !atTop(e)) return;
    if (atEdge(e)) { e.preventDefault(); send('top'); } else held = { x: e.screenX, y: e.screenY };
  }, true);
  addEventListener('mouseup', function () { held = null; }, true);
  addEventListener('dblclick', function (e) { if (atTop(e)) { e.preventDefault(); e.stopPropagation(); send('max'); } }, true);
})();
