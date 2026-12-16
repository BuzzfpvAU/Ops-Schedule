// V2 API client — same server, same endpoints, same httpOnly cookie session
// as the v1 UI. Nothing here is V2-specific except `getEquipmentBookings`.

const API = '/api';

export const STATUSES = {
  confirmed:   { label: 'Confirmed',     color: '#22c55e' },
  tentative:   { label: 'Tentative',     color: '#eab308' },
  note:        { label: 'Note',          color: '#3b82f6' },
  toil:        { label: 'TOIL',          color: '#a855f7' },
  leave:       { label: 'Leave',         color: '#10b981' },
  unavailable: { label: 'Not available', color: '#ef4444' },
};

export const JOB_STATUSES = {
  planning:  { label: 'Planning',  color: '#94a3b8' },
  confirmed: { label: 'Confirmed', color: '#38bdf8' },
  active:    { label: 'Active',    color: '#22c55e' },
  complete:  { label: 'Complete',  color: '#64748b' },
  cancelled: { label: 'Cancelled', color: '#ef4444' },
};

export const STATES = ['NSW', 'VIC', 'QLD', 'WA', 'SA', 'TAS', 'NT', 'ACT', 'Processing', 'Other'];

export const EQUIPMENT_CATEGORIES = [
  'Drones', 'Payloads', 'Batteries', 'Survey Equip', 'Accessories', 'Spare Parts', 'Vehicles',
];

async function api(path, options = {}) {
  const res = await fetch(`${API}${path}`, {
    headers: { 'Content-Type': 'application/json', ...options.headers },
    credentials: 'include',
    ...options,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    const e = new Error(err.error || `API error ${res.status}`);
    e.status = res.status;
    throw e;
  }
  return res.json();
}

// ── Auth ──
export const authMe = () => api('/auth/me');
export const authLogin = (email, password) =>
  api('/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) });
export const authLogout = () => api('/auth/logout', { method: 'POST' });

// ── Reference data ──
export const getTeamMembers = () => api('/team-members');
export const getEquipment = (includeInactive = false) =>
  api(`/team-members/equipment${includeInactive ? '?include_inactive=1' : ''}`);

export const createEquipment = (data) =>
  api('/team-members', { method: 'POST', body: JSON.stringify({ ...data, is_equipment: 1 }) });
export const updateEquipment = (id, data) =>
  api(`/team-members/${id}`, { method: 'PUT', body: JSON.stringify(data) });
export const getJobs = () => api('/jobs');
export const getJobCard = (id) => api(`/jobs/${id}`);

export const createJob = (data) =>
  api('/jobs', { method: 'POST', body: JSON.stringify(data) });

// Move a whole project — planned dates and every booking — by n days.
export const shiftJob = (id, days) =>
  api(`/jobs/${id}/shift`, { method: 'POST', body: JSON.stringify({ days }) });

// Move one person's or item's run of days on a job, or drag one end of it.
export const shiftJobBooking = (jobId, data) =>
  api(`/jobs/${jobId}/bookings/shift`, { method: 'POST', body: JSON.stringify(data) });

// ── Schedule ──
export const getSchedule = (start, end) =>
  api(`/schedule?start=${start}&end=${end}`);

export const assignSchedule = (data) =>
  api('/schedule', { method: 'PUT', body: JSON.stringify(data) });

export const bulkAssignSchedule = (data) =>
  api('/schedule/bulk', { method: 'PUT', body: JSON.stringify(data) });

export const quickEntry = (data) =>
  api('/schedule/quick', { method: 'POST', body: JSON.stringify(data) });

export const bookEquipmentOut = (data) =>
  api('/schedule/equipment-out', { method: 'POST', body: JSON.stringify(data) });

export const deleteScheduleEntry = (id) =>
  api(`/schedule/${id}`, { method: 'DELETE' });

export const updateScheduleStatus = (entryId, status) =>
  api('/schedule/status', { method: 'PUT', body: JSON.stringify({ entry_id: entryId, status }) });

// ── Job card ──
export const updateJob = (id, data) =>
  api(`/jobs/${id}`, { method: 'PUT', body: JSON.stringify(data) });

export const getJobReadiness = (id) => api(`/jobs/${id}/readiness`);

// What cancelling would release: crew, kit and days from today on.
export const getFutureBookings = (id) => api(`/jobs/${id}/future-bookings`);

export const setJobStatus = (id, status, overrideReason) =>
  api(`/jobs/${id}/status`, {
    method: 'POST',
    body: JSON.stringify({ status, override_reason: overrideReason }),
  });

export const addChecklistItem = (jobId, data) =>
  api(`/jobs/${jobId}/checklist`, { method: 'POST', body: JSON.stringify(data) });

export const updateChecklistItem = (itemId, data) =>
  api(`/jobs/checklist/${itemId}`, { method: 'PUT', body: JSON.stringify(data) });

export const deleteChecklistItem = (itemId) =>
  api(`/jobs/checklist/${itemId}`, { method: 'DELETE' });

export const applyChecklistTemplate = (jobId) =>
  api(`/jobs/${jobId}/checklist/template`, { method: 'POST' });

export const assignJobEquipment = (jobId, data) =>
  api(`/jobs/${jobId}/equipment`, { method: 'POST', body: JSON.stringify(data) });

// Redraws the item's booking as the job window plus the new transit pads.
export const setJobEquipmentPads = (assignmentId, pads) =>
  api(`/jobs/equipment/${assignmentId}/pads`, { method: 'PUT', body: JSON.stringify(pads) });

export const removeJobEquipment = (assignmentId) =>
  api(`/jobs/equipment/${assignmentId}`, { method: 'DELETE' });

export const confirmJobKit = (jobId, overrideReason) =>
  api(`/jobs/${jobId}/equipment/confirm`, {
    method: 'POST',
    body: JSON.stringify({ override_reason: overrideReason }),
  });

// ── Inspections ──
// The webform's questions come from the server, which also checks each
// submission and builds the PDF. Photos are uploaded one at a time as they
// are added, then the submission lists them by id under their area.
export const getInspectionTemplates = () => api('/inspections/templates');
export const getInspections = (equipmentId) =>
  api(`/inspections?equipment_id=${encodeURIComponent(equipmentId)}`);
export const uploadInspectionPhoto = (blob) =>
  api('/inspections/photos', { method: 'POST', headers: { 'Content-Type': blob.type }, body: blob });
export const deleteInspectionPhoto = (id) => api(`/inspections/photos/${id}`, { method: 'DELETE' });
export const inspectionPhotoUrl = (id) => `${API}/inspections/photos/${id}`;
export const submitInspection = (data) =>
  api('/inspections', { method: 'POST', body: JSON.stringify(data) });
export const deleteInspection = (id) => api(`/inspections/${id}`, { method: 'DELETE' });
export const inspectionPdfUrl = (id, { download = false } = {}) =>
  `${API}/inspections/${id}/pdf${download ? '?download=1' : ''}`;

export const getKits = () => api('/equipment/kits');

export const applyKitToJob = (jobId, kitId) =>
  api(`/jobs/${jobId}/apply-kit`, { method: 'POST', body: JSON.stringify({ kit_id: kitId }) });

export const clearMemberDay = (memberId, date) =>
  api(`/schedule/member/${memberId}/date/${date}`, { method: 'DELETE' });

// ── Equipment tracking (Find My) ──
export const getEquipmentLocations = () => api('/equipment/locations');
export const getTrackingStatus = () => api('/equipment/tracking-status');
export const getStaleDays = () => api('/equipment/tracker/stale-days');
export const geocodePlace = (q) => api(`/geocode?q=${encodeURIComponent(q)}`);
export const getEquipmentLocationHistory = (id, days = 7) => api(`/equipment/locations/${id}/history?days=${days}`);
export const getTrackerItems = () => api('/equipment/tracker/items');
export const updateTrackerItem = (identifier, data) =>
  api(`/equipment/tracker/items/${encodeURIComponent(identifier)}`, { method: 'PATCH', body: JSON.stringify(data) });
export const purgeTrackerItem = (identifier) =>
  api(`/equipment/tracker/items/${encodeURIComponent(identifier)}/purge`, { method: 'POST' });
export const restoreTrackerItem = (identifier) =>
  api(`/equipment/tracker/items/${encodeURIComponent(identifier)}/restore`, { method: 'POST' });
export const deleteTrackerItem = (identifier) =>
  api(`/equipment/tracker/items/${encodeURIComponent(identifier)}`, { method: 'DELETE' });
export const setTrackerStaleDays = (stale_days) =>
  api('/equipment/tracker/settings', { method: 'PUT', body: JSON.stringify({ stale_days }) });
export const getInvites = () => api('/equipment/tracker/invites');
export const createInvite = (label) =>
  api('/equipment/tracker/invites', { method: 'POST', body: JSON.stringify({ label }) });
export const cancelInvite = (id) => api(`/equipment/tracker/invites/${id}`, { method: 'DELETE' });

// ── Single project ──
export const getJobPlanner = (id, from, to) => {
  const q = from && to ? `?from=${from}&to=${to}` : '';
  return api(`/jobs/${id}/planner${q}`);
};

export const addJobDayNote = (jobId, data) =>
  api(`/jobs/${jobId}/day-notes`, { method: 'POST', body: JSON.stringify(data) });

export const deleteJobDayNote = (noteId) =>
  api(`/jobs/day-notes/${noteId}`, { method: 'DELETE' });

// ── Equipment allocation ──
// The booking index is the one endpoint V2 adds: it maps an equipment item's
// booked days back to the job_equipment assignment that owns them, which is
// what the travel-pad controls need.
export const getEquipmentBookings = (start, end) =>
  api(`/equipment/bookings?start=${start}&end=${end}`);

export const adjustBooking = (assignmentId, edge, delta) =>
  api(`/jobs/equipment/${assignmentId}/booking`, {
    method: 'POST',
    body: JSON.stringify({ edge, delta }),
  });

// ── Validation of Competency (VOC) ──
export const getVocCategories = () => api('/vocs/categories');
export const getVocEquipment = () => api('/vocs/equipment');
export const removeVocEquipment = (id) => api(`/vocs/equipment/${id}`, { method: 'DELETE' });
export const getVocs = (memberId) => api(`/vocs?member_id=${encodeURIComponent(memberId)}`);
export const submitVoc = (data) => api('/vocs', { method: 'POST', body: JSON.stringify(data) });
export const changeVocDate = (id, assessed_on) =>
  api(`/vocs/${id}`, { method: 'PATCH', body: JSON.stringify({ assessed_on }) });
export const deleteVoc = (id) => api(`/vocs/${id}`, { method: 'DELETE' });
export const setVocAssessor = (memberId, is_assessor) =>
  api(`/vocs/assessors/${memberId}`, { method: 'PUT', body: JSON.stringify({ is_assessor }) });
export const vocPdfUrl = (id, { download = false } = {}) =>
  `${API}/vocs/${id}/pdf${download ? '?download=1' : ''}`;

// ── Training & certifications ───────────────────────────────────────────
export const getCertTypes = () => api('/certs/types');
export const createCertType = (name) =>
  api('/certs/types', { method: 'POST', body: JSON.stringify({ name }) });
export const updateCertType = (id, data) =>
  api(`/certs/types/${id}`, { method: 'PUT', body: JSON.stringify(data) });
export const getMemberCerts = () => api('/certs/members');
export const putMemberCerts = (memberId, certs) =>
  api(`/certs/members/${memberId}`, { method: 'PUT', body: JSON.stringify({ certs }) });
export const getJobCerts = (jobId) => api(`/certs/jobs/${jobId}`);
export const putJobCerts = (jobId, cert_type_ids) =>
  api(`/certs/jobs/${jobId}`, { method: 'PUT', body: JSON.stringify({ cert_type_ids }) });

export const archiveJobsBulk = (ids) =>
  api('/jobs/archive-bulk', { method: 'POST', body: JSON.stringify({ ids }) });

// ── Box check-out (QR labels on kits) ──
export const getCheckoutJobs = () => api('/checkouts/jobs');
export const getCheckoutKits = () => api('/checkouts/kits');
export const getScanKit = (kitId) => api(`/checkouts/kits/${encodeURIComponent(kitId)}`);
export const checkOutKit = (data) => api('/checkouts', { method: 'POST', body: JSON.stringify(data) });
export const returnKit = (checkoutId, data) =>
  api(`/checkouts/${checkoutId}/return`, { method: 'POST', body: JSON.stringify(data) });
export const setCheckoutDue = (checkoutId, due_date) =>
  api(`/checkouts/${checkoutId}/due`, { method: 'PATCH', body: JSON.stringify({ due_date }) });
export const kitLabelsUrl = (kitIds) =>
  `${API}/checkouts/labels.pdf${kitIds?.length ? `?${kitIds.map((id) => `kit=${encodeURIComponent(id)}`).join('&')}` : ''}`;
export const getKitScanUrl = (kitId) => api(`/checkouts/kits/${encodeURIComponent(kitId)}/scan-url`);
export const createKit = (data) => api('/equipment/kits', { method: 'POST', body: JSON.stringify(data) });
export const updateKit = (id, data) => api(`/equipment/kits/${id}`, { method: 'PUT', body: JSON.stringify(data) });
export const deleteKit = (id) => api(`/equipment/kits/${id}`, { method: 'DELETE' });
export const getScanItem = (itemId) => api(`/checkouts/items/${encodeURIComponent(itemId)}`);
export const engraveSvgUrl = ({ item, kit, invert }) =>
  `${API}/checkouts/engrave.svg?${item ? `item=${encodeURIComponent(item)}` : `kit=${encodeURIComponent(kit)}`}${invert ? '&invert=1' : ''}`;
// POST, so a long selection does not overflow the URL; saved via a blob link.
export async function downloadEngraveZip({ items = [], kits = [], invert = false }) {
  const res = await fetch(`${API}/checkouts/engrave.zip`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ items, kits, invert }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || `API error ${res.status}`);
  }
  const name = res.headers.get('content-disposition')?.match(/filename="([^"]+)"/)?.[1] || 'engraving-labels.zip';
  const url = URL.createObjectURL(await res.blob());
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
export const getOpenCheckouts = () => api('/checkouts/open');

// ── Notifications (the same table the v1 bell reads) ──
export const getNotifications = (memberId) => api(`/notifications/member/${memberId}`);
export const getUnreadCount = (memberId) => api(`/notifications/member/${memberId}/unread`);
export const markNotificationRead = (id) => api(`/notifications/${id}/read`, { method: 'PUT' });
export const markAllNotificationsRead = (memberId) => api(`/notifications/member/${memberId}/read-all`, { method: 'PUT' });
