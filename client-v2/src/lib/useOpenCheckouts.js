import { useEffect, useState } from 'react';
import { getOpenCheckouts } from '../api.js';
import { outByItem } from './checkout.js';

// Which equipment is checked out right now, keyed by equipment id. Loads on
// mount, again whenever `reloadKey` changes (the caller passes its equipment
// list, which is refetched after a change), and when the tab regains focus.
export default function useOpenCheckouts(reloadKey, enabled = true) {
  const [map, setMap] = useState(() => new Map());
  useEffect(() => {
    if (!enabled) return undefined;
    let live = true;
    const load = () => getOpenCheckouts()
      .then((list) => { if (live) setMap(outByItem(list)); })
      .catch(() => {});
    load();
    window.addEventListener('focus', load);
    return () => { live = false; window.removeEventListener('focus', load); };
  }, [reloadKey, enabled]);
  return map;
}
