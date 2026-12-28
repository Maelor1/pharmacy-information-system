import { Request, StaffAccount } from '../domain/models.js';
import { transaction } from './database.js';

/** Sample data: the state the Sprint 1 demo ended in. Only fills an empty database. */
export function seed(db) {
  if (db.prepare('SELECT 1 FROM pharmacies').get()) return;
  transaction(db, () => {
    db.prepare('INSERT INTO pharmacies VALUES (1,?,?,?,?,?)')
      .run('Ege Şifa Pharmacy', 'TR-09-EFE-2026', 'Sample Street 1', 'Efeler / Aydın', '+90 256 000 00 00');

    const staff = db.prepare(
      'INSERT INTO staff_accounts (username, full_name, password_hash, role, created_at) VALUES (?,?,?,?,?)');
    for (const [username, fullName, role] of [
      ['owner', 'Mehmet Ali Ordu', 'OWNER'],
      ['pharmacist', 'İsmail Eyüp Parlak', 'PHARMACIST'],
      ['technician', 'Mehmet Ergül Zengi', 'TECHNICIAN'],
    ]) staff.run(username, fullName, StaffAccount.hashPassword(`${username}123`), role, '2026-12-01T09:00:00.000Z');

    const depot = db.prepare('INSERT INTO depots VALUES (?,1,?,?)');
    depot.run(1, 'Main Storeroom', 'ROOM_TEMPERATURE');
    depot.run(2, 'Vaccine Refrigerator (+2/+8 °C)', 'COLD_CHAIN_2_8C');
    depot.run(3, 'Controlled & Scarce Medicines Cabinet', 'ROOM_TEMPERATURE');

    const drug = db.prepare('INSERT INTO drugs VALUES (?,?,?,?,?,?)');
    const stock = db.prepare(
      'INSERT INTO stock_items (depot_id, drug_id, quantity, minimum_level) VALUES (?,?,?,?)');
    for (const [id, gtin, brand, ingredient, strength, type, depotId, quantity, minimum] of [
      [1, '08699525091889', 'Amoklavin-BID', 'Amoxicillin + Clavulanic Acid', '1000 mg (14 Tablets)', 'MEDICINE', 1, 24, 12],
      [2, '08699541010554', 'Euthyrox', 'Levothyroxine Sodium', '100 mcg (50 Tablets)', 'MEDICINE', 1, 18, 10],
      [3, '08699786540088', 'Pulmicort Nebules', 'Budesonide', '0.5 mg/mL Suspension', 'MEDICINE', 1, 2, 6],
      [4, '08699532961147', 'Prevenar 13', 'Pneumococcal Polysaccharide Conjugate Vaccine', '0.5 mL Suspension', 'VACCINE', 2, 3, 8],
      [5, '08699546960125', 'Vaxigrip Tetra', 'Quadrivalent Influenza Vaccine', '0.5 mL Pre-filled Syringe', 'VACCINE', 2, 0, 10],
      [6, '08699504010312', 'Ritalin', 'Methylphenidate HCl', '10 mg (30 Tablets)', 'MEDICINE', 3, 0, 5],
    ]) {
      drug.run(id, gtin, brand, ingredient, strength, type);
      stock.run(depotId, id, quantity, minimum);
    }

    const patient = db.prepare('INSERT INTO patients (name, phone_number, risk_group) VALUES (?,?,?)');
    const request = db.prepare(
      "INSERT INTO requests (patient_id, drug_id, quantity, priority, status, request_date) VALUES (?,?,1,?,'WAITING',?)");
    for (const [name, phone, risk, drugId, date] of [
      ['Fatma Kaya', '+90 500 000 00 01', 1, 5, '2026-12-09T11:05:00.000Z'],
      ['Ahmet Yılmaz', '+90 500 000 00 02', 0, 5, '2026-12-10T09:15:00.000Z'],
      ['Mustafa Çelik', '+90 500 000 00 03', 0, 6, '2026-12-11T10:20:00.000Z'],
      ['Ayşe Demir', '+90 500 000 00 04', 1, 5, '2026-12-11T14:40:00.000Z'],
      ['Zeynep Aydın', '+90 500 000 00 05', 1, 4, '2026-12-12T08:50:00.000Z'],
      ['Burak Özkan', '+90 500 000 00 06', 0, 5, '2026-12-12T10:12:00.000Z'],
      ['Meral Aksoy', '+90 500 000 00 07', 1, 5, '2026-12-12T10:14:00.000Z'],
    ]) {
      const { lastInsertRowid } = patient.run(name, phone, risk);
      request.run(lastInsertRowid, drugId, Request.derivePriority(risk), date);
    }
  });
}
