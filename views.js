/* Visit counter for the owner. Sends one small ping when the page opens and a heartbeat every 2 minutes while the tab is visible.
   Sends: a random id kept in this browser (no name, email or location), screen touch points. The server adds device type/browser from the user-agent.
   Never touches the market data or the refresh loop. Fails silently. */
(function () {
  try {
    var E = 'https://pulse-gate.rydawg2026.workers.dev/__v/';
    var KEY = 'pulseReaderVid';
    var v = null;
    try { v = localStorage.getItem(KEY); } catch (e) {}
    if (!v || !/^[A-Za-z0-9_-]{16,40}$/.test(v)) {
      var a = new Uint8Array(16); crypto.getRandomValues(a);
      v = btoa(String.fromCharCode.apply(null, a)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      try { localStorage.setItem(KEY, v); } catch (e) {}
    }
    var tp = navigator.maxTouchPoints || 0;
    function send(path, extra) {
      var body = { v: v, tp: tp };
      for (var k in extra) body[k] = extra[k];
      try { fetch(E + path, { method: 'POST', keepalive: true, headers: { 'content-type': 'text/plain' }, body: JSON.stringify(body) }).catch(function () {}); } catch (e) {}
    }
    var m = location.hash.match(/pvclaim=([A-Za-z0-9_-]{20,64})/);
    if (m) {
      send('claim', { t: m[1] });
      try { history.replaceState(null, '', location.pathname + location.search); } catch (e) {}
    }
    send('hit', {});
    var last = Date.now();
    setInterval(function () { if (document.visibilityState === 'visible') { last = Date.now(); send('ping', {}); } }, 120000);
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible' && Date.now() - last > 300000) { last = Date.now(); send('ping', {}); }
    });
  } catch (e) {}
})();
