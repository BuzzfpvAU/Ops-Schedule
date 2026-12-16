import React, { useEffect, useMemo, useState } from 'react';
import { Section } from './ui.jsx';
import {
  getCheckoutKits, getEquipment, createKit, updateKit, deleteKit, kitLabelsUrl, getOpenCheckouts,
} from '../api.js';
import { fmtWhen, mapsUrl, whereText, sideOf } from '../lib/checkout.js';
import { fmtShort } from '../lib/dates.js';

function OutWhere({ co }) {
  const w = sideOf(co, 'out');
  const text = whereText(w);
  return Number.isFinite(w.lat)
    ? <>From <a href={mapsUrl(w.lat, w.lng)} target="_blank" rel="noreferrer">{text}</a></>
    : <span>{text}</span>;
}

// ── Settings: equipment boxes and their QR labels ─────────────────────────
//
// A box is an equipment kit. Each gets a QR label that opens its check-out
// page; scanning it asks who is taking the box and for which job. Here an
// admin sets up the boxes and their contents, prints labels, and sees which
// boxes are out.

const scanHref = (kitId) => `${import.meta.env.BASE_URL}?scan=${encodeURIComponent(kitId)}`;

function BoxEditor({ kit, equipment, onSave, onCancel, onDelete, busy }) {
  const [name, setName] = useState(kit?.name || '');
  const [notes, setNotes] = useState(kit?.notes || '');
  const [items, setItems] = useState(() => new Set((kit?.items || []).map((i) => i.id)));
  const [q, setQ] = useState('');

  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    const list = t
      ? equipment.filter((e) => [e.name, e.serial_number, e.equipment_category].some((v) => String(v || '').toLowerCase().includes(t)))
      : equipment;
    // Ticked items first, so the box's contents are visible at a glance.
    return [...list].sort((a, b) => (items.has(b.id) - items.has(a.id)) || a.name.localeCompare(b.name));
  }, [equipment, q, items]);

  const toggle = (id) => setItems((s) => {
    const n = new Set(s);
    if (n.has(id)) n.delete(id); else n.add(id);
    return n;
  });

  return (
    <div className="box-editor">
      <div className="box-editor-row">
        <label>
          Box name
          <input type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Scout case 1" autoFocus />
        </label>
        <label>
          Notes
          <input type="text" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional" />
        </label>
      </div>
      <div className="box-editor-items">
        <div className="box-editor-items-head">
          <strong>Contents</strong> <span className="rl-sub">{items.size} selected</span>
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search equipment" />
        </div>
        <div className="box-editor-list">
          {shown.map((e) => (
            <label key={e.id} className={items.has(e.id) ? 'is-on' : ''}>
              <input type="checkbox" checked={items.has(e.id)} onChange={() => toggle(e.id)} />
              <span>{e.name}</span>
              <span className="rl-sub">{[e.equipment_category, e.serial_number].filter(Boolean).join(' · ')}</span>
            </label>
          ))}
          {!shown.length && <div className="rl-sub" style={{ padding: 8 }}>No equipment matches.</div>}
        </div>
      </div>
      <div className="box-editor-actions">
        {kit && (
          <button className="btn btn-danger" disabled={busy} onClick={() => onDelete(kit)}>Delete box</button>
        )}
        <div style={{ flex: 1 }} />
        <button className="btn" onClick={onCancel} disabled={busy}>Cancel</button>
        <button className="btn btn-primary" disabled={busy || !name.trim()}
          onClick={() => onSave({ name: name.trim(), notes, items: [...items] })}>
          {kit ? 'Save' : 'Create box'}
        </button>
      </div>
    </div>
  );
}

export default function BoxLabels({ showToast }) {
  const [kits, setKits] = useState(null);
  const [open, setOpen] = useState([]);
  const [equipment, setEquipment] = useState([]);
  const [editing, setEditing] = useState(null); // kit id, 'new', or null
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = () => Promise.all([getCheckoutKits(), getOpenCheckouts()])
    .then(([k, o]) => { setKits(k); setOpen(o); setError(''); })
    .catch((e) => setError(e.message));

  useEffect(() => {
    load();
    getEquipment().then(setEquipment).catch(() => setEquipment([]));
  }, []);

  const save = async (kit, data) => {
    setBusy(true);
    try {
      if (kit) await updateKit(kit.id, data);
      else await createKit(data);
      showToast?.(kit ? 'Box saved' : 'Box created — print its label below', 'success');
      setEditing(null);
      await load();
    } catch (e) {
      showToast?.(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const remove = async (kit) => {
    if (!window.confirm(`Delete the box "${kit.name}"? Its label will stop working. Past check-outs stay on record.`)) return;
    setBusy(true);
    try {
      await deleteKit(kit.id);
      setEditing(null);
      await load();
    } catch (e) {
      showToast?.(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const out = kits?.filter((k) => k.open).length || 0;
  const late = open.filter((c) => c.overdue).length;

  return (
    <div className="box-labels">
      <h2 className="settings-title">Equipment check-out — QR labels</h2>
      <p className="settings-lead">
        Give each box a QR label. Scanning it with a phone camera opens the box&rsquo;s
        page: crew pick who is taking it and type or pick the job number, and the
        gear is booked on that job&rsquo;s timeline. Scanning a box that is out offers
        Return. The contents listed here are what gets booked.
      </p>

      {error && <div className="banner banner-danger">{error}</div>}

      <div className="box-toolbar">
        <button className="btn btn-primary" onClick={() => setEditing('new')} disabled={editing === 'new'}>New box</button>
        {kits?.length > 0 && (
          <a className="btn" href={kitLabelsUrl()} target="_blank" rel="noreferrer">Print all labels</a>
        )}
        <span className="rl-sub">
          {kits ? `${kits.length} box${kits.length === 1 ? '' : 'es'} · ${out} out` : 'Loading…'}
        </span>
      </div>

      <Section title={`Out now · ${open.length}${late ? ` · ${late} overdue` : ''}`}>
        {!open.length && <div className="rl-sub">Nothing is checked out.</div>}
        <div className="box-list">
          {open.map((c) => (
            <div key={c.id} className={`box-row${c.overdue ? ' is-late' : ''}`}>
              <div className="box-row-main">
                <div>
                  <span className={`tag ${c.overdue ? 'tag-danger' : 'tag-warn'}`}>{c.overdue ? 'Overdue' : 'Out'}</span>{' '}
                  <span className="entry-name">{c.kit_name}</span>
                  <span className="rl-sub"> · {c.kind === 'box' ? `box, ${c.items.length} item${c.items.length === 1 ? '' : 's'}` : 'item'}</span>
                </div>
                <div className="rl-sub">
                  {c.member_name} · {c.job_ref}{c.job ? ` (${c.job.name})` : ''} · since {fmtWhen(c.out_at)}
                  {c.due_date && <> · back by <strong className={c.overdue ? 'scan-late' : ''}>{fmtShort(c.due_date)}</strong></>}
                </div>
                <div className="rl-sub"><OutWhere co={c} /></div>
              </div>
              <div className="box-row-actions">
                <a className="btn" href={`${import.meta.env.BASE_URL}?${c.kind === 'box' ? `scan=${encodeURIComponent(c.kit_id)}` : `item=${encodeURIComponent(c.item_id)}`}`}
                   target="_blank" rel="noreferrer">Open</a>
              </div>
            </div>
          ))}
        </div>
      </Section>

      {editing === 'new' && (
        <BoxEditor equipment={equipment} busy={busy} onCancel={() => setEditing(null)}
          onSave={(d) => save(null, d)} />
      )}

      <Section title="Boxes">
        {kits && !kits.length && <div className="rl-sub">No boxes yet. Kits saved from a job card show up here too.</div>}
        <div className="box-list">
          {kits?.map((k) => (
            <div key={k.id} className="box-row">
              <div className="box-row-main">
                <div>
                  <span className="entry-name">{k.name}</span>
                  <span className="rl-sub"> · {k.items.length} item{k.items.length === 1 ? '' : 's'}</span>
                </div>
                {k.open ? (
                  <div className="rl-sub">
                    <span className={`tag ${k.open.overdue ? 'tag-danger' : 'tag-warn'}`}>{k.open.overdue ? 'Overdue' : 'Out'}</span>{' '}
                    {k.open.member_name} · {k.open.job_ref} · since {fmtWhen(k.open.out_at)}
                    {k.open.due_date && <> · back by {fmtShort(k.open.due_date)}</>}
                    <div><OutWhere co={k.open} /></div>
                  </div>
                ) : (
                  <div className="rl-sub"><span className="tag tag-ok">In</span></div>
                )}
              </div>
              <div className="box-row-actions">
                <a className="btn" href={kitLabelsUrl([k.id])} target="_blank" rel="noreferrer">Label</a>
                <a className="btn" href={scanHref(k.id)} target="_blank" rel="noreferrer" title="What the QR code opens">Scan page</a>
                <button className="btn" onClick={() => setEditing(editing === k.id ? null : k.id)}>
                  {editing === k.id ? 'Close' : 'Edit'}
                </button>
              </div>
              {editing === k.id && (
                <BoxEditor kit={k} equipment={equipment} busy={busy} onCancel={() => setEditing(null)}
                  onSave={(d) => save(k, d)} onDelete={remove} />
              )}
            </div>
          ))}
        </div>
      </Section>
    </div>
  );
}
