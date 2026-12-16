import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../auth.jsx';
import Login from './Login.jsx';
import {
  getScanKit, getCheckoutJobs, getTeamMembers, checkOutKit, returnKit,
} from '../api.js';
import { searchJobs, exactJob, jobRef, fmtWhen } from '../lib/checkout.js';
import { fmtShort } from '../lib/dates.js';

// ── Box scan page ────────────────────────────────────────────────────────
//
// What a box's QR label opens (/v2/?scan=<kitId>). Phone first, no app
// shell. A box that is in asks who is taking it and for which job; a box
// that is out says who has it and offers Return. Signing in, if needed,
// happens right here and lands back on the same box.

export default function ScanPage({ kitId }) {
  const { user, loading } = useAuth();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [done, setDone] = useState(null); // result of the last action

  const load = () => getScanKit(kitId).then((d) => { setData(d); setError(''); }).catch((e) => setError(e.message));

  useEffect(() => { if (user) load(); }, [user, kitId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (data?.kit) document.title = `${data.kit.name} — check out`; }, [data]);

  if (loading) return <div className="scan-wrap"><div className="scan-card scan-dim">Loading…</div></div>;
  if (!user) return <Login />;

  return (
    <div className="scan-wrap">
      <div className="scan-card">
        {error && <div className="banner banner-danger">{error}</div>}
        {!data && !error && <div className="scan-dim">Loading…</div>}
        {data && (
          <>
            <BoxHeader data={data} />
            {done ? (
              <Done result={done} onNext={() => { setDone(null); load(); }} />
            ) : data.open ? (
              <ReturnForm open={data.open} canAct={!user.isViewer}
                onDone={(r) => { setDone({ kind: 'return', ...r }); load(); }} />
            ) : (
              <CheckoutForm kit={data.kit} user={user} canAct={!user.isViewer}
                onDone={(r) => { setDone({ kind: 'out', ...r }); load(); }} />
            )}
            <History rows={data.history} />
          </>
        )}
      </div>
      <a className="scan-footer" href={import.meta.env.BASE_URL}>Open Ops Schedule</a>
    </div>
  );
}

function BoxHeader({ data }) {
  const { kit, items, open } = data;
  return (
    <header className="scan-head">
      <div className="scan-eyebrow">Equipment box</div>
      <h1>{kit.name}</h1>
      <span className={`scan-pill ${open ? 'is-out' : 'is-in'}`}>{open ? 'Checked out' : 'In'}</span>
      <details className="scan-items">
        <summary>{items.length} item{items.length === 1 ? '' : 's'} in this box</summary>
        <ul>
          {items.map((i) => (
            <li key={i.id}>
              {i.name}
              {i.serial_number && <span className="scan-dim"> · {i.serial_number}</span>}
              {i.serviceable !== 1 && <span className="scan-flag"> unserviceable</span>}
            </li>
          ))}
          {!items.length && <li className="scan-dim">Nothing listed — ask an admin to add the contents.</li>}
        </ul>
      </details>
    </header>
  );
}

function CheckoutForm({ kit, user, canAct, onDone }) {
  const [members, setMembers] = useState([]);
  const [jobs, setJobs] = useState([]);
  const [memberId, setMemberId] = useState(user.memberId);
  const [jobText, setJobText] = useState('');
  const [picked, setPicked] = useState(null); // a job chosen from the list
  const [listOpen, setListOpen] = useState(false);
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const blurTimer = useRef(null);

  useEffect(() => {
    getTeamMembers().then(setMembers).catch(() => setMembers([]));
    getCheckoutJobs().then(setJobs).catch(() => setJobs([]));
  }, []);

  const matches = useMemo(() => searchJobs(jobs, jobText), [jobs, jobText]);
  const job = picked || exactJob(jobs, jobText);

  const pick = (j) => { setPicked(j); setJobText(jobRef(j)); setListOpen(false); };

  const submit = async (e) => {
    e.preventDefault();
    if (!jobText.trim()) { setError('Enter the job number'); return; }
    setBusy(true);
    setError('');
    try {
      const r = await checkOutKit({
        kit_id: kit.id, member_id: memberId, notes,
        ...(job ? { job_id: job.id } : { job_text: jobText }),
      });
      onDone(r);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  if (!canAct) return <div className="banner banner-warn">Viewer accounts can see boxes but not check them out.</div>;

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
          <div className="scan-hint is-ok">
            ✓ {job.name}
            {job.planned_end ? ` — booked on the timeline until ${fmtShort(job.planned_end)}` : ' — booked on the timeline'}
          </div>
        ) : (
          <div className="scan-hint is-warn">Not an open job in the schedule — the check-out is logged but nothing is booked.</div>
        )
      )}

      <label htmlFor="scan-notes">Notes <span className="scan-dim">(optional)</span></label>
      <input id="scan-notes" type="text" value={notes} onChange={(e) => setNotes(e.target.value)}
             placeholder="e.g. taking the spare batteries too" />

      {error && <div className="banner banner-danger">{error}</div>}
      <button className="btn btn-primary scan-go" type="submit" disabled={busy}>
        {busy ? 'Checking out…' : 'Check out box'}
      </button>
    </form>
  );
}

function ReturnForm({ open, canAct, onDone }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      onDone(await returnKit(open.id, note));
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
        {open.notes && <div className="scan-dim">“{open.notes}”</div>}
      </div>
      {canAct ? (
        <>
          <label htmlFor="scan-rnote">Return note <span className="scan-dim">(optional)</span></label>
          <input id="scan-rnote" type="text" value={note} onChange={(e) => setNote(e.target.value)}
                 placeholder="e.g. one prop chipped" />
          {error && <div className="banner banner-danger">{error}</div>}
          <button className="btn btn-primary scan-go" type="submit" disabled={busy}>
            {busy ? 'Returning…' : 'Return box'}
          </button>
        </>
      ) : (
        <div className="banner banner-warn">Viewer accounts can see boxes but not return them.</div>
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
          {result.booked && (
            <p className="scan-dim">
              Booked on the timeline {fmtShort(result.booked.from)}
              {result.booked.to !== result.booked.from ? ` – ${fmtShort(result.booked.to)}` : ''}.
            </p>
          )}
          {!result.matched_job && (
            <div className="banner banner-warn">“{co.job_ref}” is not an open job, so nothing was booked on the timeline.</div>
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

function History({ rows }) {
  if (!rows?.length) return null;
  return (
    <details className="scan-history">
      <summary>Recent use</summary>
      <ul>
        {rows.map((r) => (
          <li key={r.id}>
            <strong>{r.member_name}</strong> · {r.job_ref}
            <div className="scan-dim">
              Out {fmtWhen(r.out_at)}{r.returned_at ? ` · back ${fmtWhen(r.returned_at)}` : ' · still out'}
            </div>
            {r.return_note && <div className="scan-dim">“{r.return_note}”</div>}
          </li>
        ))}
      </ul>
    </details>
  );
}
