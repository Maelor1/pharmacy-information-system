import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS pharmacies (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, license_number TEXT NOT NULL,
  address TEXT NOT NULL, district TEXT NOT NULL, phone_number TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS staff_accounts (
  id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE, full_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('OWNER','PHARMACIST','TECHNICIAN')),
  active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY, staff_id INTEGER NOT NULL REFERENCES staff_accounts(id),
  last_activity_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS depots (
  id INTEGER PRIMARY KEY, pharmacy_id INTEGER NOT NULL REFERENCES pharmacies(id), name TEXT NOT NULL,
  storage_condition TEXT NOT NULL CHECK (storage_condition IN ('ROOM_TEMPERATURE','COLD_CHAIN_2_8C'))
);
CREATE TABLE IF NOT EXISTS drugs (
  id INTEGER PRIMARY KEY, gtin TEXT NOT NULL UNIQUE, brand_name TEXT NOT NULL,
  active_ingredient TEXT NOT NULL, strength TEXT NOT NULL,
  product_type TEXT NOT NULL CHECK (product_type IN ('MEDICINE','VACCINE'))
);
CREATE TABLE IF NOT EXISTS stock_items (
  id INTEGER PRIMARY KEY, depot_id INTEGER NOT NULL REFERENCES depots(id),
  drug_id INTEGER NOT NULL REFERENCES drugs(id),
  quantity INTEGER NOT NULL CHECK (quantity >= 0),
  reserved_quantity INTEGER NOT NULL DEFAULT 0 CHECK (reserved_quantity BETWEEN 0 AND quantity), -- BR-3
  minimum_level INTEGER NOT NULL DEFAULT 0,
  UNIQUE (depot_id, drug_id)
);
-- BR-5: there is deliberately no column for national ID, prescription or diagnosis.
CREATE TABLE IF NOT EXISTS patients (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, phone_number TEXT NOT NULL,
  risk_group INTEGER NOT NULL CHECK (risk_group IN (0,1))
);
CREATE TABLE IF NOT EXISTS requests (
  id INTEGER PRIMARY KEY, patient_id INTEGER NOT NULL REFERENCES patients(id),
  drug_id INTEGER NOT NULL REFERENCES drugs(id), quantity INTEGER NOT NULL CHECK (quantity > 0),
  priority INTEGER NOT NULL CHECK (priority IN (1,2)),
  status TEXT NOT NULL CHECK (status IN ('WAITING','RESERVED','COLLECTED','CANCELLED')),
  request_date TEXT NOT NULL
);
`;

export function openDatabase(path = ':memory:') {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  return db;
}

/** Runs fn as one unit: either every change is saved or none is. */
export function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
