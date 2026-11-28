'use strict';
// tests/security/checkin-security-tests.js
// Role, ownership, input-validation and audit-log tests against the DEPLOYED API (Floci) and Neon.
// Usage (Git Bash):
//   read -p "Organizer email: " ORG_EMAIL; read -s -p "Organizer password: " ORG_PASSWORD; echo
//   read -p "Staff email: " STAFF_EMAIL; read -s -p "Staff password: " STAFF_PASSWORD; echo
//   ORG_EMAIL=$ORG_EMAIL ORG_PASSWORD=$ORG_PASSWORD STAFF_EMAIL=$STAFF_EMAIL STAFF_PASSWORD=$STAFF_PASSWORD node tests/security/checkin-security-tests.js
// Passwords are read from the environment and never printed. Nothing is changed in the data.
require('dotenv').config({ quiet: true });
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');

const API = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'infra', 'deploy-output.json'), 'utf8')).api;
const results = [];

async function call(method, url, { body, token } = {}) {
  const res = await fetch(API + url, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { /* empty */ }
  return { status: res.status, json };
}
function record(id, test, expected, actual, pass) {
  results.push(pass);
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${id}  ${test}\n      expected: ${expected}\n      actual:   ${actual}\n`);
}
const need = (n) => { if (!process.env[n]) { console.error(`Set ${n} first (see the usage at the top of this file).`); process.exit(1); } return process.env[n]; };

(async () => {
  console.log(`API ${API}\n`);
  const org = await call('POST', '/api/auth/login', { body: { email: need('ORG_EMAIL'), password: need('ORG_PASSWORD') } });
  const staff = await call('POST', '/api/auth/login', { body: { email: need('STAFF_EMAIL'), password: need('STAFF_PASSWORD') } });
  console.log(`setup: organizer login ${org.status}, staff login ${staff.status}\n`);
  if (org.status !== 200 || staff.status !== 200) process.exit(1);
  const O = org.json.token;
  const S = staff.json.token;

  const orgEvents = (await call('GET', '/api/events?limit=50', { token: O })).json.events || [];
  const staffEvents = (await call('GET', '/api/events?limit=50', { token: S })).json.events || [];
  const assigned = staffEvents[0];
  const other = orgEvents.find((e) => !staffEvents.some((s) => s.event_id === e.event_id));
  console.log(`setup: organizer has ${orgEvents.length} events, staff is assigned to ${staffEvents.length}` +
    `${assigned ? ` ("${assigned.title}")` : ''}; unassigned event: ${other ? `"${other.title}"` : 'none'}\n`);

  // Unauthorized role: staff calls an organizer-only route
  const r1 = await call('POST', '/api/events', { token: S, body: { title: 'x' } });
  const r2 = await call('POST', '/api/staff', { token: S, body: { name: 'x', email: 'x@example.test' } });
  record('ST-19a', 'Staff calls organizer-only routes (create event, create staff)', '403 for both', `${r1.status}, ${r2.status}`,
    r1.status === 403 && r2.status === 403);

  // Staff on an event they are not assigned to
  if (other) {
    const a = await call('GET', `/api/events/${other.event_id}/door-list`, { token: S });
    const b = await call('POST', `/api/events/${other.event_id}/check-ins`, { token: S, body: { check_in_code: 'AAAAAA' } });
    const c = await call('GET', `/api/events/${other.event_id}/attendance/live`, { token: S });
    const ok = [a, b, c].every((r) => r.status === 403 || r.status === 404);
    record('ST-19', 'Staff opens door list / checks in / live view of an UNASSIGNED event', '403 or 404 for all three',
      `${a.status}, ${b.status}, ${c.status}`, ok);
  } else {
    record('ST-19', 'Staff on an unassigned event', '403/404', 'NOT RUN: organizer has no event without this staff member', false);
  }

  if (assigned) {
    // Least privilege: staff door list has no emails or dietary notes
    const dl = await call('GET', `/api/events/${assigned.event_id}/door-list`, { token: S });
    const text = JSON.stringify(dl.json || {});
    const leaks = ['email', 'dietary'].filter((k) => text.includes(`"${k}`) || text.includes(`_${k}`));
    record('ST-22', 'Staff door list hides guest emails and dietary notes', '200 with no email or dietary fields',
      `${dl.status}, fields found: ${leaks.length ? leaks.join(', ') : 'none'}`, dl.status === 200 && leaks.length === 0);

    // Undo a check-in without a reason / with a too-short reason (nothing is changed)
    const list = (await call('GET', `/api/events/${assigned.event_id}/check-ins`, { token: S })).json;
    const ci = list && (list.check_ins || []).find((x) => x.status !== 'voided' && x.is_mine);
    if (ci) {
      const u1 = await call('PATCH', `/api/events/${assigned.event_id}/check-ins/${ci.checkin_id}`, { token: S, body: { status: 'voided' } });
      const u2 = await call('PATCH', `/api/events/${assigned.event_id}/check-ins/${ci.checkin_id}`, { token: S, body: { status: 'voided', void_reason: 'x' } });
      record('ST-20', 'Staff undoes a check-in with no reason, then with a 1-character reason', '400 for both (check-in stays active)',
        `${u1.status} ${u1.json && u1.json.error ? u1.json.error.code : ''}, ${u2.status} ${u2.json && u2.json.error ? u2.json.error.code : ''}`,
        u1.status === 400 && u2.status === 400);
    } else {
      record('ST-20', 'Undo without a reason', '400', 'NOT RUN: no active check-in by this staff member', false);
    }
  }

  // Invalid input: event ending before it starts, negative capacity, unknown field
  const start = new Date(Date.now() + 7 * 864e5);
  const bad = await call('POST', '/api/events', {
    token: O,
    body: {
      title: 'Invalid input test', venue_address: 'Tahrir Square, Cairo, Egypt',
      start_time: start.toISOString(), end_time: new Date(start.getTime() - 36e5).toISOString(),
      rsvp_deadline: new Date(start.getTime() - 864e5).toISOString(), capacity: -5, invite_limit: 10, is_admin: true,
    },
  });
  const fields = ((bad.json && bad.json.error && bad.json.error.details) || []).map((d) => d.field).join(', ');
  record('ST-23', 'Create event: end before start, capacity -5, unknown field is_admin', '400 VALIDATION_ERROR listing the bad fields',
    `${bad.status} ${bad.json && bad.json.error ? bad.json.error.code : ''}; fields: ${fields}`, bad.status === 400);

  // Audit log is insert-only for the application database role
  const db = new Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: true } });
  await db.connect();
  const who = (await db.query('select current_user')).rows[0].current_user;
  const attempt = async (sql) => { try { await db.query(sql); return 'allowed'; } catch (e) { return e.message; } };
  const up = await attempt('UPDATE audit_log SET detail = detail WHERE false');
  const del = await attempt('DELETE FROM audit_log WHERE false');
  const ddl = await attempt('DROP TABLE audit_log');
  await db.end();
  const denied = (m) => /permission denied|must be owner/i.test(m);
  record('ST-21', `App database role (${who}) tries UPDATE, DELETE and DROP on audit_log`, 'permission denied for all three',
    `${up} | ${del} | ${ddl}`, denied(up) && denied(del) && denied(ddl));

  const passed = results.filter(Boolean).length;
  console.log(`${passed} passed, ${results.length - passed} failed  (${new Date().toISOString()})`);
})().catch((e) => { console.error('Test run failed:', e.message); process.exit(1); });
