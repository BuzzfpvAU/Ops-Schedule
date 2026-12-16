import { useCallback, useEffect, useRef, useState } from 'react';

// The phone's position for a check-out or return. Starts asking as soon as
// the form opens, so the permission prompt and the GPS fix happen while the
// person is filling it in rather than after they press the button. Never
// blocks: when there is no fix the form goes ahead and records why.
//
// state: { status: 'asking' | 'ok' | 'none', pos?: { lat, lng, accuracy }, note? }

const NOTES = { 1: 'permission denied', 2: 'position unavailable', 3: 'timed out' };

export default function useGeoFix(enabled = true) {
  const [state, setState] = useState({ status: 'asking' });
  const ref = useRef(state);
  ref.current = state;

  useEffect(() => {
    if (!enabled) return undefined;
    if (!window.isSecureContext) { setState({ status: 'none', note: 'needs a secure (https) page' }); return undefined; }
    if (!('geolocation' in navigator)) { setState({ status: 'none', note: 'not supported on this device' }); return undefined; }
    setState({ status: 'asking' });
    const id = navigator.geolocation.watchPosition(
      (p) => setState({
        status: 'ok',
        pos: { lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy },
      }),
      (e) => {
        // Keep a fix already had; only report the failure when there is none.
        if (ref.current.status !== 'ok') setState({ status: 'none', note: NOTES[e.code] || 'position unavailable' });
        if (e.code === 1) navigator.geolocation.clearWatch(id);
      },
      { enableHighAccuracy: true, maximumAge: 60000, timeout: 20000 }
    );
    return () => navigator.geolocation.clearWatch(id);
  }, [enabled]);

  // What to send with the form: the fix, or why there is none. Waits a few
  // seconds for a fix still on its way.
  const settle = useCallback(async (waitMs = 6000) => {
    const end = Date.now() + waitMs;
    while (ref.current.status === 'asking' && Date.now() < end) {
      await new Promise((r) => setTimeout(r, 200));
    }
    const s = ref.current;
    if (s.status === 'ok') return { position: s.pos };
    return { location_note: s.status === 'asking' ? 'timed out' : s.note };
  }, []);

  return { ...state, settle };
}
