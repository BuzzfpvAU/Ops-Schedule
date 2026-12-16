import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { VOC_CATEGORIES, vocCertTypeId, vocCertTypeName } from './services/vocTemplates.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function initDb() {
  const defaultPath = path.join(__dirname, '..', 'data', 'ops-schedule.db');
  const dbPath = process.env.DATABASE_PATH || defaultPath;

  // Ensure the directory exists
  const dbDir = path.dirname(dbPath);
  if (!fs.existsSync(dbDir)) {
    fs.mkdirSync(dbDir, { recursive: true });
  }

  const existed = fs.existsSync(dbPath);
  const db = new Database(dbPath);
  console.log(`Database: ${dbPath} (${existed ? 'existing' : 'new'})`);

  // Enable WAL mode for better concurrent access
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  // Create tables
  db.exec(`
    CREATE TABLE IF NOT EXISTS team_members (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      role TEXT DEFAULT '',
      location TEXT DEFAULT '',
      timezone TEXT DEFAULT 'Australia/Sydney',
      color TEXT DEFAULT '#3B82F6',
      sort_order INTEGER DEFAULT 0,
      is_equipment INTEGER DEFAULT 0,
      info_url TEXT DEFAULT '',
      active INTEGER DEFAULT 1,
      created_at TEXT DEFAULT (datetime('now', '+10 hours')),
      updated_at TEXT DEFAULT (datetime('now', '+10 hours'))
    );

    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      description TEXT DEFAULT '',
      color TEXT DEFAULT '#3B82F6',
      client TEXT DEFAULT '',
      file_url TEXT DEFAULT '',
      active INTEGER DEFAULT 1,
      created_at TEXT DEFAULT (datetime('now', '+10 hours')),
      updated_at TEXT DEFAULT (datetime('now', '+10 hours'))
    );

    CREATE TABLE IF NOT EXISTS schedule_entries (
      id TEXT PRIMARY KEY,
      team_member_id TEXT NOT NULL,
      job_id TEXT NOT NULL,
      date TEXT NOT NULL,
      notes TEXT DEFAULT '',
      status TEXT DEFAULT 'tentative',
      created_at TEXT DEFAULT (datetime('now', '+10 hours')),
      updated_at TEXT DEFAULT (datetime('now', '+10 hours')),
      FOREIGN KEY (team_member_id) REFERENCES team_members(id) ON DELETE CASCADE,
      FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_schedule_date ON schedule_entries(date);
    CREATE INDEX IF NOT EXISTS idx_schedule_member ON schedule_entries(team_member_id);
    CREATE INDEX IF NOT EXISTS idx_schedule_job ON schedule_entries(job_id);
    CREATE INDEX IF NOT EXISTS idx_schedule_member_date ON schedule_entries(team_member_id, date);

    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      team_member_id TEXT NOT NULL,
      type TEXT DEFAULT 'info',
      message TEXT NOT NULL,
      date TEXT,
      job_code TEXT,
      read INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now', '+10 hours')),
      FOREIGN KEY (team_member_id) REFERENCES team_members(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_notifications_member ON notifications(team_member_id, read);
  `);

  // Migrate: remove UNIQUE(team_member_id, date) to allow multiple entries per cell
  const hasUniqueConstraint = db.prepare(
    "SELECT sql FROM sqlite_master WHERE type='table' AND name='schedule_entries'"
  ).get();
  if (hasUniqueConstraint && hasUniqueConstraint.sql.includes('UNIQUE(team_member_id, date)')) {
    console.log('Migrating: removing UNIQUE(team_member_id, date) constraint...');
    db.transaction(() => {
    db.exec(`
      CREATE TABLE schedule_entries_new (
        id TEXT PRIMARY KEY,
        team_member_id TEXT NOT NULL,
        job_id TEXT NOT NULL,
        date TEXT NOT NULL,
        notes TEXT DEFAULT '',
        status TEXT DEFAULT 'tentative',
        created_at TEXT DEFAULT (datetime('now', '+10 hours')),
        updated_at TEXT DEFAULT (datetime('now', '+10 hours')),
        FOREIGN KEY (team_member_id) REFERENCES team_members(id) ON DELETE CASCADE,
        FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE
      );
      INSERT INTO schedule_entries_new SELECT * FROM schedule_entries;
      DROP TABLE schedule_entries;
      ALTER TABLE schedule_entries_new RENAME TO schedule_entries;
      CREATE INDEX idx_schedule_date ON schedule_entries(date);
      CREATE INDEX idx_schedule_member ON schedule_entries(team_member_id);
      CREATE INDEX idx_schedule_job ON schedule_entries(job_id);
      CREATE INDEX idx_schedule_member_date ON schedule_entries(team_member_id, date);
    `);
    })();
    console.log('Migration complete: UNIQUE constraint removed');
  }

  // Migrate: add auth columns to team_members
  const columns = db.pragma('table_info(team_members)').map(c => c.name);
  if (!columns.includes('email')) {
    db.exec(`ALTER TABLE team_members ADD COLUMN email TEXT`);
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_team_members_email ON team_members(email) WHERE email IS NOT NULL`);
  }
  if (!columns.includes('password_hash')) {
    db.exec(`ALTER TABLE team_members ADD COLUMN password_hash TEXT`);
  }
  if (!columns.includes('is_admin')) {
    db.exec(`ALTER TABLE team_members ADD COLUMN is_admin INTEGER DEFAULT 0`);
  }
  // Non-admins an admin has allowed to record VOC assessments.
  if (!columns.includes('is_voc_assessor')) {
    db.exec(`ALTER TABLE team_members ADD COLUMN is_voc_assessor INTEGER NOT NULL DEFAULT 0`);
  }
  if (!columns.includes('must_change_password')) {
    db.exec(`ALTER TABLE team_members ADD COLUMN must_change_password INTEGER DEFAULT 0`);
  }
  if (!columns.includes('is_viewer')) {
    db.exec(`ALTER TABLE team_members ADD COLUMN is_viewer INTEGER DEFAULT 0`);
  }

  // Migrate: add equipment-specific columns
  if (!columns.includes('serial_number')) {
    db.exec(`ALTER TABLE team_members ADD COLUMN serial_number TEXT DEFAULT ''`);
  }
  // What is in the box, one line per item ("1 x Controller") — printed on
  // the equipment packing list sent to clients.
  if (!columns.includes('contents')) {
    db.exec(`ALTER TABLE team_members ADD COLUMN contents TEXT DEFAULT ''`);
  }
  // A fuller description of an equipment item, shown on manifests next to
  // its name (the name doubles as the asset number, e.g. "M300 2B").
  if (!columns.includes('description')) {
    db.exec(`ALTER TABLE team_members ADD COLUMN description TEXT DEFAULT ''`);
  }
  if (!columns.includes('dimensions')) {
    db.exec(`ALTER TABLE team_members ADD COLUMN dimensions TEXT DEFAULT ''`);
  }
  if (!columns.includes('weight')) {
    db.exec(`ALTER TABLE team_members ADD COLUMN weight TEXT DEFAULT ''`);
  }
  if (!columns.includes('serviceable')) {
    db.exec(`ALTER TABLE team_members ADD COLUMN serviceable INTEGER DEFAULT 1`);
  }
  // Dangerous goods: a flag, and the UN numbers that apply as one
  // comma-separated string ("UN3480,UN3481").
  if (!columns.includes('dangerous_goods')) {
    db.exec(`ALTER TABLE team_members ADD COLUMN dangerous_goods INTEGER DEFAULT 0`);
  }
  if (!columns.includes('un_codes')) {
    db.exec(`ALTER TABLE team_members ADD COLUMN un_codes TEXT DEFAULT ''`);
  }
  if (!columns.includes('sds_url')) {
    db.exec(`ALTER TABLE team_members ADD COLUMN sds_url TEXT DEFAULT ''`);
  }
  if (!columns.includes('airtag_name')) {
    db.exec(`ALTER TABLE team_members ADD COLUMN airtag_name TEXT DEFAULT ''`);
  }
  if (!columns.includes('equipment_category')) {
    db.exec(`ALTER TABLE team_members ADD COLUMN equipment_category TEXT DEFAULT ''`);
    // Backfill categories from name/role keywords (only rows still unset)
    const backfill = (kw, cat) => db.prepare(
      `UPDATE team_members SET equipment_category = ?
       WHERE is_equipment = 1 AND equipment_category = ''
         AND (lower(COALESCE(role,'')) LIKE ? OR lower(COALESCE(name,'')) LIKE ?)`
    ).run(cat, `%${kw}%`, `%${kw}%`);
    backfill('battery', 'Batteries');
    backfill('payload', 'Payloads');
    backfill('camera', 'Payloads');
    backfill('sensor', 'Payloads');
    backfill('lidar', 'Payloads');
    backfill('thermal', 'Payloads');
    backfill('survey', 'Survey Equip');
    backfill('drtk', 'Survey Equip');
    backfill('pole', 'Survey Equip');
    backfill('gnss', 'Survey Equip');
    // Anything not matched is a drone
    db.prepare(
      "UPDATE team_members SET equipment_category = 'Drones' WHERE is_equipment = 1 AND equipment_category = ''"
    ).run();
  }

  // Migrate: expand jobs into full job-readiness cards (16 Sep 2026)
  const jobColumns = db.pragma('table_info(jobs)').map(c => c.name);
  const addJobColumn = (name, ddl) => {
    if (!jobColumns.includes(name)) db.exec(`ALTER TABLE jobs ADD COLUMN ${ddl}`);
  };
  addJobColumn('job_number', `job_number TEXT DEFAULT ''`);        // external main job reference
  addJobColumn('sharepoint_url', `sharepoint_url TEXT DEFAULT ''`);
  addJobColumn('status', `status TEXT DEFAULT 'planning'`);        // planning|confirmed|active|complete|cancelled
  addJobColumn('site_address', `site_address TEXT DEFAULT ''`);
  addJobColumn('site_lat', `site_lat REAL`);                          // geocoded from site_address
  addJobColumn('site_lng', `site_lng REAL`);
  addJobColumn('site_geocoded_address', `site_geocoded_address TEXT`); // the address those belong to
  addJobColumn('site_contact', `site_contact TEXT DEFAULT ''`);
  addJobColumn('notes', `notes TEXT DEFAULT ''`);
  addJobColumn('rental_required', `rental_required INTEGER DEFAULT 0`);
  addJobColumn('archived', `archived INTEGER DEFAULT 0`);
  addJobColumn('archived_at', `archived_at TEXT DEFAULT ''`);
  addJobColumn('state', `state TEXT DEFAULT ''`);                  // WA|VIC|QLD|NSW|NT|Processing — drives the schedule's Unallocated line
  addJobColumn('crew_size', `crew_size INTEGER DEFAULT 1`);       // job counts as unallocated while distinct rostered crew < crew_size
  addJobColumn('planned_start', `planned_start TEXT DEFAULT ''`); // planned window shown on the Unallocated line
  addJobColumn('planned_end', `planned_end TEXT DEFAULT ''`);
  addJobColumn('lead_id', `lead_id TEXT DEFAULT ''`);              // project lead (team member) running the job — the job's state follows their base location

  // Job card: readiness checklists, flights, accommodation, rentals, equipment kit
  db.exec(`
    CREATE TABLE IF NOT EXISTS job_checklist_items (
      id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'other',
      label TEXT NOT NULL,
      notes TEXT DEFAULT '',
      due_date TEXT DEFAULT '',
      assigned_to TEXT DEFAULT '',
      done INTEGER DEFAULT 0,
      done_by TEXT DEFAULT '',
      done_at TEXT DEFAULT '',
      sort_order INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now', '+10 hours')),
      updated_at TEXT DEFAULT (datetime('now', '+10 hours')),
      FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_job_checklist_job ON job_checklist_items(job_id, category, sort_order);

    CREATE TABLE IF NOT EXISTS job_flights (
      id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL,
      person_id TEXT DEFAULT '',
      person_name TEXT DEFAULT '',
      direction TEXT DEFAULT 'out',
      airline TEXT DEFAULT '',
      flight_number TEXT DEFAULT '',
      depart_airport TEXT DEFAULT '',
      depart_at TEXT DEFAULT '',
      arrive_airport TEXT DEFAULT '',
      arrive_at TEXT DEFAULT '',
      booking_ref TEXT DEFAULT '',
      notes TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now', '+10 hours')),
      FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_job_flights_job ON job_flights(job_id);

    CREATE TABLE IF NOT EXISTS job_accommodation (
      id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL,
      person_id TEXT DEFAULT '',
      person_name TEXT DEFAULT '',
      venue TEXT DEFAULT '',
      address TEXT DEFAULT '',
      check_in TEXT DEFAULT '',
      check_out TEXT DEFAULT '',
      booking_ref TEXT DEFAULT '',
      notes TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now', '+10 hours')),
      FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_job_accommodation_job ON job_accommodation(job_id);

    CREATE TABLE IF NOT EXISTS job_rentals (
      id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL,
      company TEXT DEFAULT '',
      vehicle_desc TEXT DEFAULT '',
      rego TEXT DEFAULT '',
      pickup_location TEXT DEFAULT '',
      pickup_at TEXT DEFAULT '',
      return_at TEXT DEFAULT '',
      booked_under TEXT DEFAULT '',
      booking_ref TEXT DEFAULT '',
      notes TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now', '+10 hours')),
      FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_job_rentals_job ON job_rentals(job_id);

    CREATE TABLE IF NOT EXISTS job_equipment (
      id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL,
      equipment_id TEXT NOT NULL,
      assigned_to TEXT DEFAULT '',
      notes TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now', '+10 hours')),
      UNIQUE(job_id, equipment_id),
      FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE,
      FOREIGN KEY (equipment_id) REFERENCES team_members(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_job_equipment_job ON job_equipment(job_id);
  `);

  // Migrate: equipment transit windows on job_equipment (minutes; 0 = hand-carried)
  const jeColumns = db.pragma('table_info(job_equipment)').map(c => c.name);
  if (!jeColumns.includes('transit_before')) {
    db.exec(`ALTER TABLE job_equipment ADD COLUMN transit_before INTEGER DEFAULT 0`);
  }
  if (!jeColumns.includes('transit_after')) {
    db.exec(`ALTER TABLE job_equipment ADD COLUMN transit_after INTEGER DEFAULT 0`);
  }

  // Per-person compliance records (site inductions, White Card, licences, medicals…)
  db.exec(`
    CREATE TABLE IF NOT EXISTS member_compliance (
      id TEXT PRIMARY KEY,
      team_member_id TEXT NOT NULL,
      type TEXT NOT NULL,
      reference TEXT DEFAULT '',
      site TEXT DEFAULT '',
      issued_at TEXT DEFAULT '',
      expires_at TEXT DEFAULT '',
      file_url TEXT DEFAULT '',
      notes TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now', '+10 hours')),
      updated_at TEXT DEFAULT (datetime('now', '+10 hours')),
      FOREIGN KEY (team_member_id) REFERENCES team_members(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_member_compliance_member ON member_compliance(team_member_id);
  `);

  // ── Planning workflow (18 Sep 2026) ─────────────────────────────────────
  // Gate tiers on checklist items (required + stage), job types, and per-job
  // required compliance records. See docs/superpowers/specs/2026-09-18-*.
  const jcCols = db.pragma('table_info(job_checklist_items)').map(c => c.name);
  if (!jcCols.includes('required')) {
    db.exec(`ALTER TABLE job_checklist_items ADD COLUMN required INTEGER DEFAULT 0`);
  }
  if (!jcCols.includes('stage')) {
    db.exec(`ALTER TABLE job_checklist_items ADD COLUMN stage TEXT DEFAULT ''`);
  }
  addJobColumn('job_type', `job_type TEXT DEFAULT ''`);

  db.exec(`
    CREATE TABLE IF NOT EXISTS job_requirements (
      id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL,
      compliance_type TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now', '+10 hours')),
      UNIQUE(job_id, compliance_type),
      FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE
    );
  `);

  // Backfill standard-template items with their gate tier. Guarded by
  // stage='' so it can never clobber a tier once set.
  const WORKFLOW_TIERS = [
    // planning gate — blocks "Confirmed"
    ['Confirm equipment kit list', 1, 'planning'],
    ['Site inductions arranged', 1, 'planning'],
    ['SWMS / JSA completed', 1, 'planning'],
    ['CASA / airspace approval', 1, 'planning'],
    ['Site access passes arranged', 1, 'planning'],
    ['Client site contact confirmed', 1, 'planning'],
    // prep gate — blocks "Active" (dispatch)
    ['Charge batteries', 1, 'active'],
    ['Pack equipment cases', 1, 'active'],
    ['Check serviceability / calibration', 1, 'active'],
    // logistics — advisory only
    ['Book accommodation', 0, 'confirmed'],
    ['Confirm check-in / check-out dates', 0, 'confirmed'],
    ['Send booking details to crew', 0, 'confirmed'],
    ['Book flights', 0, 'confirmed'],
    ['Confirm flight details with crew', 0, 'confirmed'],
    ['Check baggage / equipment allowances', 0, 'confirmed'],
    ['Assign vehicle', 0, 'confirmed'],
    ['Book rental car (if required)', 0, 'confirmed'],
    ['Confirm pickup / return details', 0, 'confirmed'],
  ];
  const tierStmt = db.prepare(
    `UPDATE job_checklist_items SET required = ?, stage = ? WHERE label = ? AND stage = ''`
  );
  for (const [label, required, stage] of WORKFLOW_TIERS) {
    tierStmt.run(required, stage, label);
  }

  // Equipment allocation: buffer pads + allocation status + kits.
  const jeAllocCols = db.pragma('table_info(job_equipment)').map(c => c.name);
  if (!jeAllocCols.includes('status')) {
    db.exec(`ALTER TABLE job_equipment ADD COLUMN status TEXT DEFAULT 'tentative'`);
  }
  if (!jeAllocCols.includes('pad_before')) {
    db.exec(`ALTER TABLE job_equipment ADD COLUMN pad_before INTEGER DEFAULT 1`);
  }
  if (!jeAllocCols.includes('pad_after')) {
    db.exec(`ALTER TABLE job_equipment ADD COLUMN pad_after INTEGER DEFAULT 1`);
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS equipment_kits (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      notes TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now', '+10 hours')),
      updated_at TEXT DEFAULT (datetime('now', '+10 hours'))
    );
    CREATE TABLE IF NOT EXISTS equipment_kit_items (
      id TEXT PRIMARY KEY,
      kit_id TEXT NOT NULL,
      equipment_id TEXT NOT NULL,
      UNIQUE(kit_id, equipment_id),
      FOREIGN KEY (kit_id) REFERENCES equipment_kits(id) ON DELETE CASCADE,
      FOREIGN KEY (equipment_id) REFERENCES team_members(id) ON DELETE CASCADE
    );
  `);

  // Box check-out: a kit is a physical box with a QR label. Scanning it
  // records who took it and for which job; it stays open until returned.
  // job_id is empty when the job typed in is not one in the schedule — the
  // check-out is still logged, it just books nothing on the timeline.
  // kit_checkout_items snapshots what was in the box at the time, and
  // whether the check-out created the job assignment (only those bookings
  // are trimmed again on return; a planner's own booking is left alone).
  // No foreign key to the kit: deleting a box keeps its history.
  db.exec(`
    CREATE TABLE IF NOT EXISTS kit_checkouts (
      id TEXT PRIMARY KEY,
      kit_id TEXT NOT NULL,
      kit_name TEXT NOT NULL DEFAULT '',
      job_id TEXT DEFAULT '',
      job_ref TEXT NOT NULL DEFAULT '',
      member_id TEXT DEFAULT '',
      member_name TEXT NOT NULL DEFAULT '',
      notes TEXT DEFAULT '',
      out_at TEXT DEFAULT (datetime('now', '+10 hours')),
      out_by_id TEXT DEFAULT '',
      out_by_name TEXT DEFAULT '',
      returned_at TEXT DEFAULT '',
      returned_by_id TEXT DEFAULT '',
      returned_by_name TEXT DEFAULT '',
      return_note TEXT DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_kit_checkouts_kit ON kit_checkouts(kit_id, returned_at);
    CREATE TABLE IF NOT EXISTS kit_checkout_items (
      checkout_id TEXT NOT NULL,
      equipment_id TEXT NOT NULL,
      equipment_name TEXT NOT NULL DEFAULT '',
      created_assignment INTEGER DEFAULT 0,
      PRIMARY KEY (checkout_id, equipment_id),
      FOREIGN KEY (checkout_id) REFERENCES kit_checkouts(id) ON DELETE CASCADE
    );
  `);
  // A single item can be checked out on its own (its own QR label). Such a
  // check-out has item_id set and kit_id empty.
  if (!db.pragma('table_info(kit_checkouts)').some((c) => c.name === 'item_id')) {
    db.exec(`ALTER TABLE kit_checkouts ADD COLUMN item_id TEXT DEFAULT ''`);
  }
  db.exec(`CREATE INDEX IF NOT EXISTS idx_kit_checkouts_item ON kit_checkouts(item_id, returned_at)`);

  // Where the phone was when gear went out and came back (optional: the
  // person may refuse location), the place name looked up from it, and the
  // estimated return date. overdue_notified_at stops repeat alerts.
  {
    const have = new Set(db.pragma('table_info(kit_checkouts)').map((c) => c.name));
    const add = (name, def) => { if (!have.has(name)) db.exec(`ALTER TABLE kit_checkouts ADD COLUMN ${name} ${def}`); };
    add('due_date', "TEXT DEFAULT ''");
    add('overdue_notified_at', "TEXT DEFAULT ''");
    for (const side of ['out', 'return']) {
      add(`${side}_lat`, 'REAL');
      add(`${side}_lng`, 'REAL');
      add(`${side}_accuracy`, 'REAL');
      add(`${side}_place`, "TEXT DEFAULT ''");
      add(`${side}_location_note`, "TEXT DEFAULT ''"); // why there is no fix
    }
  }

  // Per-day notes on a job, against one person or equipment item.
  //
  // Deliberately separate from schedule_entries.notes: this is an append-only
  // log ("dispatched to KTA, tracking 12345" then "arrived KTA"), so a day can
  // carry several entries, each keeps who wrote it and when, and nothing is
  // overwritten. It is also independent of bookings, so a day the kit is not
  // rostered on can still be annotated.
  db.exec(`
    CREATE TABLE IF NOT EXISTS job_day_notes (
      id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      date TEXT NOT NULL,
      text TEXT NOT NULL,
      author_id TEXT DEFAULT '',
      author_name TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now', '+10 hours')),
      FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE,
      FOREIGN KEY (entity_id) REFERENCES team_members(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_job_day_notes_job ON job_day_notes(job_id, date);
    CREATE INDEX IF NOT EXISTS idx_job_day_notes_cell ON job_day_notes(job_id, entity_id, date);
  `);

  // Project notes panel: a note may now stand alone (no person/kit, no day) or
  // link to the timeline. SQLite cannot drop NOT NULL in place, so rebuild the
  // table once, keeping every existing row (they all stay linked).
  const noteCols = db.pragma('table_info(job_day_notes)');
  if (noteCols.some((c) => c.name === 'entity_id' && c.notnull)) {
    db.exec(`
      CREATE TABLE job_day_notes_new (
        id TEXT PRIMARY KEY,
        job_id TEXT NOT NULL,
        entity_id TEXT,
        date TEXT,
        text TEXT NOT NULL,
        author_id TEXT DEFAULT '',
        author_name TEXT DEFAULT '',
        created_at TEXT DEFAULT (datetime('now', '+10 hours')),
        FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE,
        FOREIGN KEY (entity_id) REFERENCES team_members(id) ON DELETE CASCADE
      );
      INSERT INTO job_day_notes_new SELECT id, job_id, entity_id, date, text, author_id, author_name, created_at FROM job_day_notes;
      DROP TABLE job_day_notes;
      ALTER TABLE job_day_notes_new RENAME TO job_day_notes;
      CREATE INDEX IF NOT EXISTS idx_job_day_notes_job ON job_day_notes(job_id, date);
      CREATE INDEX IF NOT EXISTS idx_job_day_notes_cell ON job_day_notes(job_id, entity_id, date);
    `);
  }

  // Training and certifications. cert_types is the business-wide list (admins
  // can add to it); member_certs records who holds which, with an optional
  // expiry. A record means "has held it" — an expired one is kept and
  // flagged rather than hidden. job_required_certs is what a job needs.
  db.exec(`
    CREATE TABLE IF NOT EXISTS cert_types (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      active INTEGER NOT NULL DEFAULT 1,
      sort INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS member_certs (
      member_id TEXT NOT NULL,
      cert_type_id TEXT NOT NULL,
      expiry_date TEXT,
      PRIMARY KEY (member_id, cert_type_id),
      FOREIGN KEY (member_id) REFERENCES team_members(id) ON DELETE CASCADE,
      FOREIGN KEY (cert_type_id) REFERENCES cert_types(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS job_required_certs (
      job_id TEXT NOT NULL,
      cert_type_id TEXT NOT NULL,
      PRIMARY KEY (job_id, cert_type_id),
      FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE,
      FOREIGN KEY (cert_type_id) REFERENCES cert_types(id) ON DELETE CASCADE
    );
  `);
  // A certificate that never lapses (some licences have no expiry) is marked
  // rather than left blank, so it is not mistaken for "expiry not recorded".
  if (!db.pragma('table_info(member_certs)').some((c) => c.name === 'no_expiry')) {
    db.exec('ALTER TABLE member_certs ADD COLUMN no_expiry INTEGER NOT NULL DEFAULT 0');
  }
  if (!db.prepare('SELECT 1 FROM cert_types LIMIT 1').get()) {
    const seed = ['Confined Space', 'Working at Heights', 'RePL', 'AROC', 'BOSIET', 'MSIC', 'ASIC'];
    const ins = db.prepare('INSERT INTO cert_types (id, name, sort) VALUES (?, ?, ?)');
    seed.forEach((name, i) => ins.run(`cert-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`, name, i));
  }

  // Equipment location history (AirTag pings + manual updates)
  db.exec(`
    CREATE TABLE IF NOT EXISTS equipment_locations (
      id TEXT PRIMARY KEY,
      team_member_id TEXT NOT NULL,
      lat REAL NOT NULL,
      lng REAL NOT NULL,
      accuracy REAL,
      battery TEXT DEFAULT '',
      source TEXT DEFAULT 'manual',
      seen_at TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now', '+10 hours')),
      FOREIGN KEY (team_member_id) REFERENCES team_members(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_equipment_locations_member_seen
      ON equipment_locations(team_member_id, seen_at DESC);
  `);
  // A place name for a position, filled in after the fact (check-out scans).
  if (!db.pragma('table_info(equipment_locations)').some((c) => c.name === 'place')) {
    db.exec(`ALTER TABLE equipment_locations ADD COLUMN place TEXT DEFAULT ''`);
  }

  // Find My items the tracker Mac holds keys for (tags and Apple devices).
  // Keyed by the export's permanent identifier; linked to equipment by id.
  db.exec(`
    CREATE TABLE IF NOT EXISTS tracker_items (
      identifier TEXT PRIMARY KEY,
      account TEXT NOT NULL DEFAULT '',
      name TEXT NOT NULL DEFAULT '',
      emoji TEXT NOT NULL DEFAULT '',
      model TEXT NOT NULL DEFAULT '',
      serial_number TEXT NOT NULL DEFAULT '',
      kind TEXT NOT NULL DEFAULT 'tag',
      included INTEGER NOT NULL DEFAULT 0,
      equipment_id TEXT,
      first_seen_at TEXT NOT NULL,
      last_inventory_at TEXT NOT NULL,
      last_seen_at TEXT,
      battery TEXT,
      FOREIGN KEY (equipment_id) REFERENCES team_members(id) ON DELETE SET NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_tracker_items_equipment
      ON tracker_items(equipment_id) WHERE equipment_id IS NOT NULL;

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS tracker_invites (
      id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      label TEXT NOT NULL,
      created_by TEXT,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      attempts_left INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      tags_saved INTEGER NOT NULL DEFAULT 0,
      note TEXT NOT NULL DEFAULT ''
    );
  `);
  // When the current attempt started, so an attempt the portal never
  // finished (it restarted mid-export) does not hold the invite forever.
  if (!db.pragma('table_info(tracker_invites)').some((c) => c.name === 'attempted_at')) {
    db.exec(`ALTER TABLE tracker_invites ADD COLUMN attempted_at TEXT`);
  }
  // Removed items stay as a record so a re-export cannot bring them back;
  // the tracker Mac is told to delete their key files.
  const trackerCols = db.prepare('PRAGMA table_info(tracker_items)').all().map((c) => c.name);
  if (!trackerCols.includes('removed_at')) db.exec('ALTER TABLE tracker_items ADD COLUMN removed_at TEXT');
  // Purged: gone from every list; only the identifier is kept so it stays removed.
  if (!trackerCols.includes('purged_at')) db.exec('ALTER TABLE tracker_items ADD COLUMN purged_at TEXT');

  // Equipment inspections. Each report keeps a copy of the template it was
  // filled from, so it reads the same after the questions change. Photos
  // and the generated PDF live on disk beside the database (see
  // services/inspections.js); a photo with no inspection_id is uploaded but
  // not yet part of a submitted report.
  db.exec(`
    CREATE TABLE IF NOT EXISTS equipment_inspections (
      id TEXT PRIMARY KEY,
      number INTEGER NOT NULL UNIQUE,
      equipment_id TEXT NOT NULL,
      template_id TEXT NOT NULL,
      template_json TEXT NOT NULL,
      details_json TEXT NOT NULL DEFAULT '{}',
      answers_json TEXT NOT NULL DEFAULT '{}',
      comments TEXT NOT NULL DEFAULT '',
      defect_count INTEGER NOT NULL DEFAULT 0,
      marked_unserviceable INTEGER NOT NULL DEFAULT 0,
      inspected_by_id TEXT,
      inspected_by_name TEXT NOT NULL DEFAULT '',
      inspected_at TEXT NOT NULL,
      pdf_file TEXT,
      FOREIGN KEY (equipment_id) REFERENCES team_members(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_equipment_inspections_item
      ON equipment_inspections(equipment_id, inspected_at DESC);

    CREATE TABLE IF NOT EXISTS equipment_inspection_photos (
      id TEXT PRIMARY KEY,
      inspection_id TEXT,
      area_key TEXT,
      sort INTEGER NOT NULL DEFAULT 0,
      file TEXT NOT NULL,
      mime TEXT NOT NULL,
      size INTEGER NOT NULL,
      uploaded_by TEXT,
      uploaded_at TEXT NOT NULL,
      FOREIGN KEY (inspection_id) REFERENCES equipment_inspections(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_equipment_inspection_photos_inspection
      ON equipment_inspection_photos(inspection_id);
  `);
  // The item's register details (size, weight, DG, links) as they were when
  // the report was submitted, for the PDF. Older reports have none.
  const inspectionCols = db.prepare('PRAGMA table_info(equipment_inspections)').all().map((c) => c.name);
  if (!inspectionCols.includes('item_json')) {
    db.exec(`ALTER TABLE equipment_inspections ADD COLUMN item_json TEXT NOT NULL DEFAULT '{}'`);
  }

  // Validation of Competency (VOC) assessments. Like inspections, each keeps
  // a copy of the categories it was assessed against; the PDF certificate
  // lives on disk beside the database (see services/vocs.js). assessed_on
  // is the date of assessment (admins may move it, e.g. to back-date) and
  // expires_on follows it, one year on. voc_equipment is the pick-list of
  // models per category, built up from what assessors have entered.
  db.exec(`
    CREATE TABLE IF NOT EXISTS voc_assessments (
      id TEXT PRIMARY KEY,
      number INTEGER NOT NULL UNIQUE,
      member_id TEXT NOT NULL,
      member_name TEXT NOT NULL DEFAULT '',
      categories_json TEXT NOT NULL,
      results_json TEXT NOT NULL,
      comments TEXT NOT NULL DEFAULT '',
      assessed_on TEXT NOT NULL,
      expires_on TEXT NOT NULL,
      assessor_id TEXT,
      assessor_name TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      pdf_file TEXT,
      FOREIGN KEY (member_id) REFERENCES team_members(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_voc_assessments_member
      ON voc_assessments(member_id, assessed_on DESC);

    CREATE TABLE IF NOT EXISTS voc_equipment (
      id TEXT PRIMARY KEY,
      category_key TEXT NOT NULL,
      name TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE (category_key, name COLLATE NOCASE)
    );
  `);
  // Certificate types kept up to date by something else (a VOC) are marked,
  // so the certificates drawer shows them read-only.
  if (!db.pragma('table_info(cert_types)').some((c) => c.name === 'source')) {
    db.exec("ALTER TABLE cert_types ADD COLUMN source TEXT NOT NULL DEFAULT ''");
  }
  {
    const sort = db.prepare('SELECT COALESCE(MAX(sort), -1) AS n FROM cert_types').get().n;
    const ins = db.prepare(
      "INSERT OR IGNORE INTO cert_types (id, name, sort, source) VALUES (?, ?, ?, 'voc')"
    );
    const clash = db.prepare('SELECT 1 FROM cert_types WHERE name = ? COLLATE NOCASE AND id != ?');
    VOC_CATEGORIES.forEach((c, i) => {
      const id = vocCertTypeId(c.key);
      const name = vocCertTypeName(c);
      // A hand-made type of the same name would block it; leave that be.
      if (clash.get(name, id)) return;
      // A category renamed since the type was made keeps its id; follow the name.
      if (db.prepare('SELECT 1 FROM cert_types WHERE id = ?').get(id)) {
        db.prepare('UPDATE cert_types SET name = ? WHERE id = ? AND name != ?').run(name, id, name);
      } else {
        ins.run(id, name, sort + 1 + i);
      }
    });
  }

  // New tables for auth
  db.exec(`
    CREATE TABLE IF NOT EXISTS passkey_credentials (
      id TEXT PRIMARY KEY,
      team_member_id TEXT NOT NULL,
      public_key TEXT NOT NULL,
      counter INTEGER NOT NULL DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now', '+10 hours')),
      FOREIGN KEY (team_member_id) REFERENCES team_members(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS password_reset_tokens (
      id TEXT PRIMARY KEY,
      team_member_id TEXT NOT NULL,
      token_hash TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      used INTEGER DEFAULT 0,
      FOREIGN KEY (team_member_id) REFERENCES team_members(id) ON DELETE CASCADE
    );
  `);

  // Calendar-subscription feed tokens — separate table (not a column on
  // team_members/jobs) so the SELECT * list endpoints never leak tokens.
  // Tokens are created lazily when a feed URL is requested in the UI.
  db.exec(`
    CREATE TABLE IF NOT EXISTS calendar_tokens (
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      token TEXT NOT NULL UNIQUE,
      created_at TEXT DEFAULT (datetime('now', '+10 hours')),
      PRIMARY KEY (entity_type, entity_id)
    );
  `);

  // Create shared viewer account if it doesn't exist
  const viewerExists = db.prepare("SELECT id FROM team_members WHERE email = 'view@auav.com.au'").get();
  if (!viewerExists) {
    const viewerHash = bcrypt.hashSync('rh2FpFcU34xvDs', 12);
    db.prepare(
      "INSERT INTO team_members (id, name, email, password_hash, is_viewer, is_admin, active) VALUES (?, 'Viewer', 'view@auav.com.au', ?, 1, 0, 1)"
    ).run(crypto.randomUUID(), viewerHash);
    console.log('Created shared viewer account: view@auav.com.au');
  }

  return db;
}
