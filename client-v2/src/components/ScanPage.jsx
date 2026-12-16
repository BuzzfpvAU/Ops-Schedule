import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../auth.jsx';
import Login from './Login.jsx';
import {
  getScanKit, getScanItem, getCheckoutJobs, getTeamMembers, checkOutKit, returnKit, setCheckoutDue, inspectionPdfUrl,
} from '../api.js';
import {
  searchJobs, exactJob, jobRef, fmtWhen, defaultDueDate, mapsUrl, whereText, sideOf,
} from '../lib/checkout.js';
import { fmtShort, today as todayIso, addDays } from '../lib/dates.js';
import useGeoFix from '../lib/useGeoFix.js';

// ── Scan page ────────────────────────────────────────────────────────────
//
// What a QR label opens, phone first and without the app shell:
//   /v2/?scan=<kitId>  — a box
//   /v2/?item=<id>     — a single item: its register details, then the same
//                        check-out / return as a box.
// Something that is in asks who is taking it and for which job; something
// that is out says who has it and offers Return. Signing in, if needed,
// happens right here and lands back on the same label.

export default function ScanPage({ kitId, itemId }) {
  const { user, loading } = useAuth();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [done, setDone] = useState(null); // result of the last action

  const isItem = !!itemId;
  const load = () => (isItem ? getScanItem(itemId) : getScanKit(kitId))
    .then((d) => { setData(d); setError(''); })
    .catch((e) => setError(e.message));

  useEffect(() => { if (user) load(); }, [user, kitId, itemId]); // eslint-disable-line react-hooks/exhaustive-deps
  const title = data?.kit?.name || data?.item?.name;
  useEffect(() => { if (title) document.title = `${title} — check out`; }, [title]);

  if (loading) return <div className="scan-wrap"><div className="scan-card scan-dim">Loading…</div></div>;
  if (!user) return <Login />;

  // An item inside a box that is out goes back with the box.
  const outInBox = isItem && data?.open?.kind === 'box';

  return (
    <div className="scan-wrap">
      <div className="scan-card">
        {error && <div className="banner banner-danger">{error}</div>}
        {!data && !error && <div className="scan-dim">Loading…</div>}
        {data && (
          <>
            {isItem ? <ItemHeader data={data} /> : <BoxHeader data={data} />}
            {done ? (
              <Done result={done} onNext={() => { setDone(null); load(); }} />
            ) : outInBox ? (
              <InBox open={data.open} />
            ) : data.open ? (
              <ReturnForm open={data.open} noun={isItem ? 'item' : 'box'} canAct={!user.isViewer}
                onDone={(r) => { setDone({ kind: 'return', ...r }); load(); }} onChanged={load} />
            ) : (
              <CheckoutForm target={isItem ? { item_id: data.item.id } : { kit_id: data.kit.id }}
                noun={isItem ? 'item' : 'box'} user={user} canAct={!user.isViewer}
                onDone={(r) => { setDone({ kind: 'out', ...r }); load(); }} />
            )}
            <History rows={data.history} showBox={isItem} />
          </>
        )}
      </div>
      <a className="scan-footer" href={`${import.meta.env.BASE_URL}?layout=mobile`}>Open Ops Schedule</a>
    </div>
  );
}

function StatusPill({ open }) {
  const cls = !open ? 'is-in' : open.overdue ? 'is-late' : 'is-out';
  return <span className={`scan-pill ${cls}`}>{!open ? 'In' : open.overdue ? 'Overdue' : 'Checked out'}</span>;
}

// Where the phone is, while the form is open. Sent with the form if there
// is a fix; otherwise the form still goes and the reason is recorded.
function GeoStatus({ geo }) {
  if (geo.status === 'ok') {
    return <div className="scan-geo is-ok">📍 Location captured (±{Math.round(geo.pos.accuracy)} m)</div>;
  }
  if (geo.status === 'asking') return <div className="scan-geo">📍 Getting your location…</div>;
  return (
    <div className="scan-geo is-warn">
      📍 No location ({geo.note}). It will be logged without one.
      {geo.note === 'permission denied' && ' To include it, allow location for this site in your browser settings.'}
    </div>
  );
}

// A recorded position, linked to the maps app when there is one.
// `label` ("From", "Out at"…) is left off when there is no position.
function Where({ co, side, label }) {
  const w = sideOf(co, side);
  const text = whereText(w);
  if (!Number.isFinite(w.lat)) return <span className="scan-dim">{text}</span>;
  return <>{label && <span className="scan-dim">{label} </span>}<a href={mapsUrl(w.lat, w.lng)} target="_blank" rel="noreferrer">{text}</a></>;
}

function BoxHeader({ data }) {
  const { kit, items, open } = data;
  return (
    <header className="scan-head">
      <div className="scan-eyebrow">Equipment box</div>
      <h1>{kit.name}</h1>
      <StatusPill open={open} />
      <details className="scan-items">
        <summary>{items.length} item{items.length === 1 ? '' : 's'} in this box</summary>
        <ul>
          {items.map((i) => (
            <li key={i.id}>
              {i.name}
              {i.serial_number && <span className="scan-dim"> · {i.serial_number}</span>}
              {i.serviceable !== 1 && <span className="scan-flag"> unserviceable</span>}
              {i.out_elsewhere && <span className="scan-flag"> out {i.out_elsewhere}</span>}
            </li>
          ))}
          {!items.length && <li className="scan-dim">Nothing listed — ask an admin to add the contents.</li>}
        </ul>
      </details>
    </header>
  );
}

function ItemHeader({ data }) {
  const { item, boxes, inspection, open } = data;
  const rows = [
    ['Serial', item.serial_number],
    ['Category', item.equipment_category],
    ['In box', boxes.map((b) => b.name).join(', ')],
    ['Size', item.dimensions],
    ['Weight', item.weight],
    ['Contents', item.contents],
    ['Dangerous goods', item.dangerous_goods ? (item.un_codes || 'Yes') : ''],
  ].filter(([, v]) => v);
  return (
    <header className="scan-head">
      <div className="scan-eyebrow">Equipment</div>
      <h1>{item.name}</h1>
      <StatusPill open={open} />
      {item.serviceable !== 1 && <div className="banner banner-danger">Marked unserviceable — check before taking it.</div>}
      {item.active === 0 && <div className="banner banner-warn">This item is marked inactive in the register.</div>}
      {item.description && <p className="scan-desc">{item.description}</p>}
      {rows.length > 0 && (
        <dl className="scan-kv">
          {rows.map(([k, v]) => <React.Fragment key={k}><dt>{k}</dt><dd>{v}</dd></React.Fragment>)}
        </dl>
      )}
      <div className="scan-inspect">
        {inspection ? (
          <>
            <span className="scan-dim">Last inspection</span>{' '}
            <a href={inspectionPdfUrl(inspection.id)} target="_blank" rel="noreferrer">
              #{inspection.number}, {fmtShort(String(inspection.inspected_at).slice(0, 10))}
            </a>
            {inspection.inspected_by_name && <span className="scan-dim"> · {inspection.inspected_by_name}</span>}
            {inspection.defect_count > 0 && (
              <span className="scan-flag"> · {inspection.defect_count} defect{inspection.defect_count === 1 ? '' : 's'}</span>
            )}
          </>
        ) : (
          <span className="scan-dim">No inspections recorded</span>
        )}
      </div>
      {(item.info_url || item.sds_url) && (
        <div className="scan-links">
          {item.info_url && <a className="btn" href={item.info_url} target="_blank" rel="noreferrer">Manual / info</a>}
          {item.sds_url && <a className="btn" href={item.sds_url} target="_blank" rel="noreferrer">SDS</a>}
        </div>
      )}
    </header>
  );
}

function InBox({ open }) {
  return (
    <div className="scan-form">
      <div className="scan-out">
        <div><span className="scan-dim">Out in box</span> <strong>{open.kit_name}</strong></div>
        <div><span className="scan-dim">With</span> <strong>{open.member_name}</strong></div>
        <div>
          <span className="scan-dim">Job</span> <strong>{open.job_ref}</strong>
          {open.job && <span className="scan-dim"> · {open.job.name}</span>}
        </div>
        <div><span className="scan-dim">Since</span> {fmtWhen(open.out_at)}</div>
        <DueLine open={open} />
        <div><Where co={open} side="out" label="From" /></div>
      </div>
      <p className="scan-dim scan-note">It comes back when the box is returned — scan the box&rsquo;s label to return it.</p>
    </div>
  );
}

function CheckoutForm({ target, noun, user, canAct, onDone }) {
  const [members, setMembers] = useState([]);
  const [jobs, setJobs] = useState([]);
  const [memberId, setMemberId] = useState(user.memberId);
  const [jobText, setJobText] = useState('');
  const [picked, setPicked] = useState(null); // a job chosen from the list
  const [listOpen, setListOpen] = useState(false);
  const [notes, setNotes] = useState('');
  const [due, setDue] = useState(todayIso());
  const [dueTouched, setDueTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const blurTimer = useRef(null);
  const geo = useGeoFix(canAct);

  useEffect(() => {
    getTeamMembers().then(setMembers).catch(() => setMembers([]));
    getCheckoutJobs().then(setJobs).catch(() => setJobs([]));
  }, []);

  const matches = useMemo(() => searchJobs(jobs, jobText), [jobs, jobText]);
  const job = picked || exactJob(jobs, jobText);

  // Follow the job's end date until the person picks a date themselves.
  useEffect(() => {
    if (!dueTouched) setDue(defaultDueDate(job, todayIso()));
  }, [job, dueTouched]);

  const pick = (j) => { setPicked(j); setJobText(jobRef(j)); setListOpen(false); };

  const submit = async (e) => {
    e.preventDefault();
    if (!jobText.trim()) { setError('Enter the job number'); return; }
    if (!due) { setError('Enter an estimated return date'); return; }
    setBusy(true);
    setError('');
    try {
      const where = await geo.settle();
      const r = await checkOutKit({
        ...target, member_id: memberId, notes, due_date: due, ...where,
        ...(job ? { job_id: job.id } : { job_text: jobText }),
      });
      onDone(r);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  if (!canAct) return <div className="banner banner-warn">Viewer accounts can look but not check gear out.</div>;

  return (
    <form className="scan-form" onSubmit={submit}>
      <label htmlFor="scan-who">Who is taking it?</label>
      <select id="scan-who" value={memberId} onChange={(e) => setMemberId(e.target.value)}>
        {!members.some((m) => m.id === user.memberId) && <option value={user.memberId}>{user.name}</option>}
        {members.map((m) => <option key={m.id} value={m.id}>{m.name}{m.id === user.memberId ? ' (me)' : ''}</option>)}
      </select>

      <label htmlFor="scan-job">Job number</label>
      <div className="scan-combo">
        <input
          id="scan-job"
          type="text"
          inputMode="text"
          autoComplete="off"
          autoCapitalize="characters"
          placeholder="Type or pick a job"
          value={jobText}
          onChange={(e) => { setJobText(e.target.value); setPicked(null); setListOpen(true); }}
          onFocus={() => setListOpen(true)}
          onBlur={() => { blurTimer.current = setTimeout(() => setListOpen(false), 150); }}
          role="combobox"
          aria-expanded={listOpen}
          aria-controls="scan-job-list"
        />
        {listOpen && matches.length > 0 && (
          <ul className="scan-list" id="scan-job-list" role="listbox"
              onMouseDown={() => clearTimeout(blurTimer.current)}>
            {matches.map((j) => (
              <li key={j.id} role="option" aria-selected={job?.id === j.id}>
                <button type="button" onClick={() => pick(j)}>
                  <strong>{jobRef(j)}</strong>
                  <span>{j.name}{j.client ? ` · ${j.client}` : ''}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {jobText.trim() && (
        job ? (
          <div className="scan-hint is-ok">✓ {job.name}{job.planned_end ? ` · ends ${fmtShort(job.planned_end)}` : ''}</div>
        ) : (
          <div className="scan-hint is-warn">Not an open job in the schedule — the check-out is logged but nothing is booked.</div>
        )
      )}

      <label htmlFor="scan-due">Back by (estimated)</label>
      <input id="scan-due" type="date" required value={due} min={todayIso()} max={addDays(todayIso(), 366)}
             onChange={(e) => { setDue(e.target.value); setDueTouched(true); }} />
      {job && <div className="scan-hint">Booked on the timeline until this date.</div>}

      <label htmlFor="scan-notes">Notes <span className="scan-dim">(optional)</span></label>
      <input id="scan-notes" type="text" value={notes} onChange={(e) => setNotes(e.target.value)}
             placeholder={noun === 'box' ? 'e.g. taking the spare batteries too' : 'e.g. going with the Scout kit'} />

      <GeoStatus geo={geo} />
      {error && <div className="banner banner-danger">{error}</div>}
      <button className="btn btn-primary scan-go" type="submit" disabled={busy}>
        {busy ? (geo.status === 'asking' ? 'Getting location…' : 'Checking out…') : `Check out ${noun}`}
      </button>
    </form>
  );
}

// The estimated return date, flagged when it has passed, with a way to move
// it (the job ran over) without returning and checking out again.
function DueLine({ open, canEdit, onChanged }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(open.due_date || todayIso());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!open.due_date && !canEdit) return null;

  const save = async () => {
    setBusy(true);
    setError('');
    try {
      await setCheckoutDue(open.id, value);
      setEditing(false);
      onChanged?.();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <span className="scan-dim">Back by</span>{' '}
      {open.due_date ? <strong className={open.overdue ? 'scan-late' : ''}>{fmtShort(open.due_date)}{open.overdue ? ' — overdue' : ''}</strong> : <span className="scan-dim">not set</span>}
      {canEdit && !editing && (
        <button type="button" className="btn-link scan-change" onClick={() => setEditing(true)}>Change</button>
      )}
      {editing && (
        <div className="scan-due-edit">
          <input type="date" value={value} min={todayIso()} max={addDays(todayIso(), 366)} onChange={(e) => setValue(e.target.value)} />
          <button type="button" className="btn btn-primary" disabled={busy || !value} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>
          <button type="button" className="btn" onClick={() => setEditing(false)}>Cancel</button>
          {error && <div className="scan-late">{error}</div>}
        </div>
      )}
    </div>
  );
}

function ReturnForm({ open, noun, canAct, onDone, onChanged }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const geo = useGeoFix(canAct);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      onDone(await returnKit(open.id, { note, ...(await geo.settle()) }));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="scan-form" onSubmit={submit}>
      <div className="scan-out">
        <div><span className="scan-dim">With</span> <strong>{open.member_name}</strong></div>
        <div>
          <span className="scan-dim">Job</span> <strong>{open.job_ref}</strong>
          {open.job && <span className="scan-dim"> · {open.job.name}</span>}
        </div>
        <div><span className="scan-dim">Since</span> {fmtWhen(open.out_at)}</div>
        <DueLine open={open} canEdit={canAct} onChanged={onChanged} />
        <div><Where co={open} side="out" label="From" /></div>
        {open.notes && <div className="scan-dim">“{open.notes}”</div>}
      </div>
      {canAct ? (
        <>
          <label htmlFor="scan-rnote">Return note <span className="scan-dim">(optional)</span></label>
          <input id="scan-rnote" type="text" value={note} onChange={(e) => setNote(e.target.value)}
                 placeholder="e.g. one prop chipped" />
          <GeoStatus geo={geo} />
          {error && <div className="banner banner-danger">{error}</div>}
          <button className="btn btn-primary scan-go" type="submit" disabled={busy}>
            {busy ? (geo.status === 'asking' ? 'Getting location…' : 'Returning…') : `Return ${noun}`}
          </button>
        </>
      ) : (
        <div className="banner banner-warn">Viewer accounts can look but not return gear.</div>
      )}
    </form>
  );
}

function Done({ result, onNext }) {
  const co = result.checkout;
  return (
    <div className="scan-done">
      <div className="scan-tick">✓</div>
      {result.kind === 'out' ? (
        <>
          <h2>Checked out to {co.member_name}</h2>
          <p>for {co.job_ref}{co.job ? ` — ${co.job.name}` : ''}</p>
          <p className="scan-dim">Back by {fmtShort(co.due_date)}</p>
          {!Number.isFinite(co.out_lat) && (
            <p className="scan-dim">Logged without a location ({co.out_location_note || 'not shared'}).</p>
          )}
          {result.booked && (
            <p className="scan-dim">
              Booked on the timeline {fmtShort(result.booked.from)}
              {result.booked.to !== result.booked.from ? ` – ${fmtShort(result.booked.to)}` : ''}.
            </p>
          )}
          {!result.matched_job && (
            <div className="banner banner-warn">“{co.job_ref}” is not an open job, so nothing was booked on the timeline.</div>
          )}
          {result.left_out?.length > 0 && (
            <div className="banner banner-warn">
              Left out — already out on its own:
              <ul>{result.left_out.map((i) => <li key={i.id}>{i.name} — {i.out}</li>)}</ul>
            </div>
          )}
          {result.unserviceable?.length > 0 && (
            <div className="banner banner-warn">Marked unserviceable: {result.unserviceable.join(', ')}.</div>
          )}
          {result.conflicts?.length > 0 && (
            <div className="banner banner-danger">
              Also booked on another job:
              <ul>
                {result.conflicts.map((c, i) => (
                  <li key={i}>{c.equipment_name} — {c.code} ({fmtShort(c.from)}{c.to !== c.from ? ` – ${fmtShort(c.to)}` : ''})</li>
                ))}
              </ul>
            </div>
          )}
        </>
      ) : (
        <>
          <h2>Returned</h2>
          <p>Back from {co.member_name} · {co.job_ref}</p>
        </>
      )}
      <button className="btn scan-go" onClick={onNext}>Done</button>
    </div>
  );
}

function History({ rows, showBox }) {
  if (!rows?.length) return null;
  return (
    <details className="scan-history">
      <summary>Recent use</summary>
      <ul>
        {rows.map((r) => (
          <li key={r.id}>
            <strong>{r.member_name}</strong> · {r.job_ref}
            {showBox && r.kit_id && <span className="scan-dim"> · in {r.kit_name}</span>}
            <div className="scan-dim">
              Out {fmtWhen(r.out_at)}{r.returned_at ? ` · back ${fmtWhen(r.returned_at)}` : ` · still out${r.due_date ? `, due ${fmtShort(r.due_date)}` : ''}`}
            </div>
            <div className="scan-dim"><Where co={r} side="out" label="Out at" /></div>
            {r.returned_at && <div className="scan-dim"><Where co={r} side="return" label="Back at" /></div>}
            {r.return_note && <div className="scan-dim">“{r.return_note}”</div>}
          </li>
        ))}
      </ul>
    </details>
  );
}
