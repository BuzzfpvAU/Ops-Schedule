import { useCallback, useEffect, useState } from 'react';

// ── Phone or full layout ────────────────────────────────────────────
// Phones get the field view (MobileApp) automatically; anything wider gets
// the planning timeline. Either can be overridden from the other — the
// choice is remembered on the device, and "auto" goes back to detecting.

// Portrait phones, and phones turned sideways (wide but very short with a
// touch screen), but not a tablet or a narrowed desktop window.
export const PHONE_QUERY = '(max-width: 760px), (pointer: coarse) and (max-height: 500px)';
const KEY = 'v2.layout';
// Set for the rest of a browser tab opened from a QR label: someone who
// scanned gear is on their phone, whatever layout this device remembers.
const QR_KEY = 'v2.layout.qr';

export function pickLayout(choice, isPhone) {
  if (choice === 'mobile' || choice === 'full') return choice;
  return isPhone ? 'mobile' : 'full';
}

/** A QR visit's phone layout wins over the device's remembered choice. */
export function resolveChoice(saved, qr) {
  if (qr === 'mobile') return 'mobile';
  return saved === 'mobile' || saved === 'full' ? saved : 'auto';
}

function readChoice() {
  let saved = null;
  let qr = null;
  try { saved = localStorage.getItem(KEY); } catch { /* private mode */ }
  try { qr = sessionStorage.getItem(QR_KEY); } catch { /* private mode */ }
  return resolveChoice(saved, qr);
}

/** Call when the page was opened from a QR label (?scan= / ?item=). */
export function markQrVisit() {
  try { sessionStorage.setItem(QR_KEY, 'mobile'); } catch { /* private mode */ }
}

export default function useLayout() {
  const query = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(PHONE_QUERY) : null;
  const [isPhone, setIsPhone] = useState(() => !!query?.matches);
  const [choice, setChoiceState] = useState(readChoice);

  useEffect(() => {
    if (!query) return undefined;
    const onChange = (e) => setIsPhone(e.matches);
    query.addEventListener?.('change', onChange);
    return () => query.removeEventListener?.('change', onChange);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Choosing the layout this device would get anyway clears the override,
  // so detection carries on working if the screen changes.
  const setChoice = useCallback((next) => {
    const value = next === pickLayout('auto', isPhone) ? 'auto' : next;
    // Choosing a layout by hand ends the QR visit's override.
    try { sessionStorage.removeItem(QR_KEY); } catch { /* private mode */ }
    try {
      if (value === 'auto') localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, value);
    } catch { /* private mode: the choice lasts this visit only */ }
    setChoiceState(value);
  }, [isPhone]);

  return { layout: pickLayout(choice, isPhone), isPhone, choice, setChoice };
}
