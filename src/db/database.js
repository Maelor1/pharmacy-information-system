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
  active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL,
  pharmacy_id INTEGER NOT NULL DEFAULT 1 REFERENCES pharmacies(id)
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
CREATE TABLE IF NOT EXISTS wholesalers (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, tax_number TEXT NOT NULL UNIQUE
);
-- An invoice with confirmed = 0 is only a preview; it has not touched the stock.
CREATE TABLE IF NOT EXISTS purchase_invoices (
  id INTEGER PRIMARY KEY, wholesaler_id INTEGER NOT NULL REFERENCES wholesalers(id),
  pharmacy_id INTEGER NOT NULL REFERENCES pharmacies(id),
  invoice_number TEXT NOT NULL, issue_date TEXT NOT NULL,
  confirmed INTEGER NOT NULL DEFAULT 0 CHECK (confirmed IN (0,1))
);
CREATE UNIQUE INDEX IF NOT EXISTS one_import_per_invoice -- BR-4
  ON purchase_invoices (wholesaler_id, invoice_number) WHERE confirmed = 1;
CREATE TABLE IF NOT EXISTS invoice_lines (
  id INTEGER PRIMARY KEY, invoice_id INTEGER NOT NULL REFERENCES purchase_invoices(id) ON DELETE CASCADE,
  line_number INTEGER NOT NULL, gtin TEXT NOT NULL, product_name TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0), unit_price_kurus INTEGER NOT NULL,
  drug_id INTEGER REFERENCES drugs(id) -- NULL while the GTIN is unknown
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
