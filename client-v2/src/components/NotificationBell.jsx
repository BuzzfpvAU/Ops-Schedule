import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  getNotifications, getUnreadCount, markNotificationRead, markAllNotificationsRead,
} from '../api.js';
import { fmtWhen } from '../lib/checkout.js';

// The bell in the V2 header: the same notifications the classic UI shows
// (readiness alerts, overdue gear…). Polls the unread count once a minute —
// that poll is also what triggers the overdue-gear check on the server.

const POLL_MS = 60000;

export default function NotificationBell({ memberId }) {
  const [count, setCount] = useState(0);
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState(null);
  const wrap = useRef(null);

  const poll = useCallback(() => {
    getUnreadCount(memberId).then((r) => setCount(r.count || 0)).catch(() => {});
  }, [memberId]);

  useEffect(() => {
    poll();
    const t = setInterval(poll, POLL_MS);
    const onFocus = () => poll();
    window.addEventListener('focus', onFocus);
    return () => { clearInterval(t); window.removeEventListener('focus', onFocus); };
  }, [poll]);

  useEffect(() => {
    if (!open) return undefined;
    getNotifications(memberId).then(setItems).catch(() => setItems([]));
    const onDown = (e) => { if (!wrap.current?.contains(e.target)) setOpen(false); };
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open, memberId]);

  const read = async (n) => {
    if (n.read) return;
    setItems((xs) => xs.map((x) => (x.id === n.id ? { ...x, read: 1 } : x)));
    setCount((c) => Math.max(0, c - 1));
    await markNotificationRead(n.id).catch(() => {});
  };
  const readAll = async () => {
    setItems((xs) => xs?.map((x) => ({ ...x, read: 1 })));
    setCount(0);
    await markAllNotificationsRead(memberId).catch(() => {});
  };

  return (
    <div className="bell" ref={wrap}>
      <button className={`icon-btn${open ? ' is-active' : ''}`} onClick={() => setOpen((v) => !v)}
              title="Notifications" aria-label={`Notifications${count ? `, ${count} unread` : ''}`}>
        <svg width="15" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <path d="M18 8a6 6 0 1 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" /><path d="M13.73 21a2 2 0 0 1-3.46 0" />
        </svg>
        {count > 0 && <span className="bell-count">{count > 99 ? '99+' : count}</span>}
      </button>
      {open && (
        <div className="bell-panel" role="dialog" aria-label="Notifications">
          <div className="bell-head">
            <strong>Notifications</strong>
            {count > 0 && <button className="btn-link" onClick={readAll}>Mark all read</button>}
          </div>
          <div className="bell-list">
            {!items && <div className="rl-sub bell-empty">Loading…</div>}
            {items?.length === 0 && <div className="rl-sub bell-empty">Nothing yet.</div>}
            {items?.map((n) => (
              <button key={n.id} className={`bell-item${n.read ? '' : ' is-unread'}${n.type === 'alert' ? ' is-alert' : ''}`}
                      onClick={() => read(n)}>
                <span>{n.message}</span>
                <span className="rl-sub">{fmtWhen(n.created_at)}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
