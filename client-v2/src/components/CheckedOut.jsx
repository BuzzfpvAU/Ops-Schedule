import React from 'react';
import { Section, KV } from './ui.jsx';
import { fmtShort } from '../lib/dates.js';
import { fmtWhen, jobRef, mapsUrl, outTag, sideOf, whereText } from '../lib/checkout.js';

// ── Who has an item out ─────────────────────────────────────────────────
// The tag on an equipment list row, and the section at the top of an item's
// details, for gear checked out by scanning its (or its box's) QR label.

export function OutTag({ co }) {
  if (!co) return null;
  return (
    <span className={`tag ${co.overdue ? 'tag-danger' : 'tag-warn'}`}
      title={`Checked out to ${co.member_name}${co.due_date ? `, back by ${fmtShort(co.due_date)}` : ''}`}>
      {outTag(co)}
    </span>
  );
}

export function CheckedOutSection({ co }) {
  if (!co) return null;
  const w = sideOf(co, 'out');
  const job = co.job ? `${jobRef(co.job)} · ${co.job.name}` : co.job_ref;
  return (
    <Section title="Checked out">
      <div className={`co-panel${co.overdue ? ' is-overdue' : ''}`}>
        <KV label="Who"><strong>{co.member_name || 'Unknown'}</strong></KV>
        {job && <KV label="Job">{job}</KV>}
        {co.kind === 'box' && <KV label="In box">{co.kit_name}</KV>}
        <KV label="Out">{fmtWhen(co.out_at)}{co.out_by_name && co.out_by_name !== co.member_name ? ` (by ${co.out_by_name})` : ''}</KV>
        <KV label="Back by">
          {co.due_date
            ? <span className={co.overdue ? 'co-late' : ''}>{fmtShort(co.due_date)}{co.overdue ? ' — overdue' : ''}</span>
            : 'Not set'}
        </KV>
        <KV label="Where">
          {Number.isFinite(w.lat)
            ? <a href={mapsUrl(w.lat, w.lng)} target="_blank" rel="noopener noreferrer">{whereText(w)} ↗</a>
            : whereText(w)}
        </KV>
        {co.notes && <KV label="Notes">{co.notes}</KV>}
        <div className="co-hint">Scan the label to return it.</div>
      </div>
    </Section>
  );
}
