// Minimal browser bridge for W3C Web Push (Safari iOS/macOS, Firefox, Chrome/Edge).
// Registers /app/push/sw.js on load so the user's tap only triggers
// Notification.requestPermission() + pushManager.subscribe() inside the gesture.

(function () {
  const SW_URL = '/app/push/sw.js';
  const SW_SCOPE = '/app/push/';
  let regPromise = null;

  function detectIos() {
    const ua = navigator.userAgent || '';
    const isIosUa = /iPad|iPhone|iPod/.test(ua);
    const isIpadOs =
      navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1;
    return isIosUa || isIpadOs;
  }

  function detectStandalone() {
    try {
      if (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) {
        return true;
      }
    } catch (_) {}
    return window.navigator && window.navigator.standalone === true;
  }

  function isSupported() {
    return (
      typeof window !== 'undefined' &&
      'serviceWorker' in navigator &&
      'PushManager' in window &&
      'Notification' in window
    );
  }

  function ensureRegistration() {
    if (!('serviceWorker' in navigator)) return Promise.resolve(null);
    if (!regPromise) {
      regPromise = navigator.serviceWorker
        .register(SW_URL, { scope: SW_SCOPE })
        .catch(() => null);
    }
    return regPromise;
  }

  function base64UrlToUint8Array(base64Url) {
    const padding = '='.repeat((4 - (base64Url.length % 4)) % 4);
    const base64 = (base64Url + padding).replace(/-/g, '+').replace(/_/g, '/');
    const raw = atob(base64);
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) {
      out[i] = raw.charCodeAt(i);
    }
    return out;
  }

  function arrayBufferToBase64Url(buf) {
    if (!buf) return '';
    const bytes = new Uint8Array(buf);
    let bin = '';
    for (let i = 0; i < bytes.length; i++) {
      bin += String.fromCharCode(bytes[i]);
    }
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  }

  function bytesEqual(a, b) {
    if (!a || !b || a.byteLength !== b.byteLength) return false;
    const va = new Uint8Array(a);
    const vb = new Uint8Array(b);
    for (let i = 0; i < va.length; i++) {
      if (va[i] !== vb[i]) return false;
    }
    return true;
  }

  // Register push service worker eagerly on page load so tap handlers stay within
  // Safari/Firefox user-activation windows.
  if (isSupported()) {
    ensureRegistration();
  }

  window.kinbrainPush = {
    async status() {
      const isIos = detectIos();
      const isStandalone = detectStandalone();
      const needsHomeScreen = isIos && !isStandalone;
      const supported = isSupported();
      let permission = 'unsupported';
      let subscribed = false;
      let endpoint = null;

      if (supported) {
        permission = Notification.permission || 'default';
        try {
          const reg = (await ensureRegistration()) ||
            (await navigator.serviceWorker.getRegistration(SW_SCOPE));
          if (reg && reg.pushManager) {
            const sub = await reg.pushManager.getSubscription();
            if (sub) {
              subscribed = true;
              endpoint = sub.endpoint || null;
            }
          }
        } catch (_) {}
      }

      return JSON.stringify({
        supported,
        permission,
        subscribed,
        endpoint,
        isIos,
        isStandalone,
        needsHomeScreen,
      });
    },

    async subscribe(vapidPublicKey) {
      if (!isSupported()) {
        return JSON.stringify({
          ok: false,
          error: 'This browser does not support Web Push notifications.',
        });
      }
      try {
        // Trigger permission prompt immediately while inside the user's tap gesture.
        let perm = Notification.permission;
        if (perm === 'default') {
          perm = await Notification.requestPermission();
        }
        if (perm !== 'granted') {
          return JSON.stringify({
            ok: false,
            error:
              perm === 'denied'
                ? 'Notifications are blocked in your browser settings for this site.'
                : 'Notification permission was not granted.',
          });
        }

        const reg = await ensureRegistration();
        if (!reg || !reg.pushManager) {
          return JSON.stringify({
            ok: false,
            error: 'Could not register the notification service worker.',
          });
        }

        // Wait until the service worker is active if it is still installing.
        if (!reg.active && (reg.installing || reg.waiting)) {
          const worker = reg.installing || reg.waiting;
          await new Promise((resolve) => {
            if (worker.state === 'activated') {
              resolve();
              return;
            }
            const timer = setTimeout(resolve, 4000);
            worker.addEventListener('statechange', () => {
              if (worker.state === 'activated' || worker.state === 'redundant') {
                clearTimeout(timer);
                resolve();
              }
            });
          });
        }

        const appKey = base64UrlToUint8Array(vapidPublicKey);
        let sub = await reg.pushManager.getSubscription();
        if (sub) {
          const existingKey = sub.options && sub.options.applicationServerKey;
          if (existingKey && !bytesEqual(existingKey, appKey)) {
            await sub.unsubscribe().catch(() => {});
            sub = null;
          }
        }
        if (!sub) {
          sub = await reg.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: appKey,
          });
        }

        const p256dh = arrayBufferToBase64Url(sub.getKey('p256dh'));
        const auth = arrayBufferToBase64Url(sub.getKey('auth'));
        if (!sub.endpoint || !p256dh || !auth) {
          return JSON.stringify({
            ok: false,
            error: 'Browser returned an incomplete push subscription.',
          });
        }

        return JSON.stringify({
          ok: true,
          endpoint: sub.endpoint,
          p256dh,
          auth,
        });
      } catch (err) {
        return JSON.stringify({
          ok: false,
          error: (err && err.message) ? String(err.message) : 'Failed to enable notifications.',
        });
      }
    },

    async unsubscribe() {
      if (!isSupported()) {
        return JSON.stringify({ ok: true, endpoint: null });
      }
      try {
        const reg =
          (await navigator.serviceWorker.getRegistration(SW_SCOPE)) ||
          (await ensureRegistration());
        if (!reg || !reg.pushManager) {
          return JSON.stringify({ ok: true, endpoint: null });
        }
        const sub = await reg.pushManager.getSubscription();
        if (!sub) {
          return JSON.stringify({ ok: true, endpoint: null });
        }
        const endpoint = sub.endpoint || null;
        await sub.unsubscribe();
        return JSON.stringify({ ok: true, endpoint });
      } catch (err) {
        return JSON.stringify({
          ok: false,
          endpoint: null,
          error: (err && err.message) ? String(err.message) : 'Failed to unsubscribe.',
        });
      }
    },
  };
})();
