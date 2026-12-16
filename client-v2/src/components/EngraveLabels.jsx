import React, { useEffect, useMemo, useState } from 'react';
import { ButtonGroup, SearchBox } from './ui.jsx';
import { getEquipment, getCheckoutKits, engraveSvgUrl, downloadEngraveZip } from '../api.js';

// ── Settings: labels for laser engraving ──────────────────────────────────
//
// Pick equipment items and/or boxes and download a zip with one 50 × 25 mm
// SVG per label: the QR code and text are vector outlines and the label
// outline is a red hairline for a cut layer (server: services/engraveLabels.js).
// An item's QR opens its details with Check out / Return; a box's opens the
// box check-out page.

const keyOf = (kind, id) => `${kind}:${id}`;

export default function EngraveLabels({ showToast }) {
  const [items, setItems] = useState([]);
  const [kits, setKits] = useState([]);
  const [kind, setKind] = useState('item');
  const [category, setCategory] = useState('');
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState(() => new Set());
  const [preview, setPreview] = useState(null); // { kind, id }
  const [invert, setInvert] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    getEquipment().then(setItems).catch(() => setItems([]));
    getCheckoutKits().then(setKits).catch(() => setKits([]));
  }, []);

  const categories = useMemo(
    () => [...new Set(items.map((i) => i.equipment_category).filter(Boolean))].sort(),
    [items]
  );

  const rows = useMemo(() => {
    const t = q.trim().toLowerCase();
    const src = kind === 'item'
      ? items.filter((i) => !category || i.equipment_category === category)
        .map((i) => ({ id: i.id, name: i.name, sub: [i.equipment_category, i.serial_number].filter(Boolean).join(' · ') }))
      : kits.map((k) => ({ id: k.id, name: k.name, sub: `${k.items.length} item${k.items.length === 1 ? '' : 's'}` }));
    return t ? src.filter((r) => `${r.name} ${r.sub}`.toLowerCase().includes(t)) : src;
  }, [kind, items, kits, category, q]);

  const toggle = (id) => setPicked((s) => {
    const n = new Set(s);
    const k = keyOf(kind, id);
    if (n.has(k)) n.delete(k); else n.add(k);
    return n;
  });
  const setAll = (on) => setPicked((s) => {
    const n = new Set(s);
    for (const r of rows) { if (on) n.add(keyOf(kind, r.id)); else n.delete(keyOf(kind, r.id)); }
    return n;
  });

  const chosen = useMemo(() => {
    const out = { items: [], kits: [] };
    for (const k of picked) {
      const [t, id] = k.split(':');
      (t === 'item' ? out.items : out.kits).push(id);
    }
    return out;
  }, [picked]);
  const total = chosen.items.length + chosen.kits.length;

  // Preview the row last clicked, else the first selected label.
  const shown = preview
    || (chosen.items[0] && { kind: 'item', id: chosen.items[0] })
    || (chosen.kits[0] && { kind: 'kit', id: chosen.kits[0] })
    || null;

  const download = async () => {
    setBusy(true);
    try {
      await downloadEngraveZip({ ...chosen, invert });
    } catch (e) {
      showToast?.(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const allShownPicked = rows.length > 0 && rows.every((r) => picked.has(keyOf(kind, r.id)));

  return (
    <div className="engrave">
      <h2 className="settings-title">Equipment labels — laser engraving</h2>
      <p className="settings-lead">
        50 × 25 mm tags, one SVG each, in a zip. The QR code and text are vector
        outlines, so no fonts are needed on the laser PC; black is the engrave layer
        and the red hairline is the label outline for a cut layer. Scanning an
        item&rsquo;s tag shows its details with Check out / Return; a box&rsquo;s tag opens
        the box check-out.
      </p>

      <div className="engrave-grid">
        <div className="engrave-pick">
          <div className="engrave-bar">
            <ButtonGroup
              value={kind}
              onChange={(v) => { setKind(v); setQ(''); }}
              options={[
                { value: 'item', label: `Items (${items.length})` },
                { value: 'kit', label: `Boxes (${kits.length})` },
              ]}
            />
            {kind === 'item' && (
              <select className="engrave-cat" value={category} onChange={(e) => setCategory(e.target.value)}>
                <option value="">All categories</option>
                {categories.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            )}
            <SearchBox value={q} onChange={setQ} placeholder={kind === 'item' ? 'Search equipment' : 'Search boxes'}
              found={rows.length} total={kind === 'item' ? items.length : kits.length} />
          </div>
          <div className="engrave-list">
            <label className="engrave-all">
              <input type="checkbox" checked={allShownPicked} onChange={(e) => setAll(e.target.checked)} disabled={!rows.length} />
              <span>Select all {rows.length} shown</span>
            </label>
            {rows.map((r) => {
              const k = keyOf(kind, r.id);
              const isPreview = shown?.kind === kind && shown?.id === r.id;
              return (
                <div key={r.id} className={`engrave-row${picked.has(k) ? ' is-on' : ''}${isPreview ? ' is-preview' : ''}`}>
                  <label>
                    <input type="checkbox" checked={picked.has(k)} onChange={() => toggle(r.id)} />
                    <span className="entry-name">{r.name}</span>
                    <span className="rl-sub">{r.sub}</span>
                  </label>
                  <button type="button" className="btn-link" onClick={() => setPreview({ kind, id: r.id })}>Preview</button>
                </div>
              );
            })}
            {!rows.length && <div className="rl-sub" style={{ padding: 10 }}>Nothing matches.</div>}
          </div>
        </div>

        <div className="engrave-side">
          <div className="engrave-preview">
            {shown ? (
              <img src={engraveSvgUrl({ [shown.kind]: shown.id, invert })} alt="Label preview" />
            ) : (
              <div className="rl-sub">Tick labels or click Preview to see one here.</div>
            )}
          </div>
          <div className="engrave-material">
            <div className="rl-sub">The engraved part of my plastic comes out</div>
            <ButtonGroup
              value={invert ? 'light' : 'dark'}
              onChange={(v) => setInvert(v === 'light')}
              options={[
                { value: 'dark', label: 'Dark', title: 'Light top layer, dark core: the QR squares are engraved' },
                { value: 'light', label: 'Light', title: 'Dark top layer, light core: the area round the QR squares is engraved' },
              ]}
            />
            <div className="rl-sub">
              {invert
                ? 'QR inverted: the square around the code is engraved so it still scans dark-on-light.'
                : 'QR squares engraved directly.'}
            </div>
          </div>
          <button className="btn btn-primary engrave-go" disabled={!total || busy} onClick={download}>
            {busy ? 'Preparing…' : total ? `Download ${total} SVG${total === 1 ? '' : 's'} (.zip)` : 'Select labels to download'}
          </button>
          {total > 0 && (
            <button className="btn-link" onClick={() => { setPicked(new Set()); setPreview(null); }}>Clear selection</button>
          )}
          <p className="rl-sub">Engrave and scan one tag before running a batch.</p>
        </div>
      </div>
    </div>
  );
}
