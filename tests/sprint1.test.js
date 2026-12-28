import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, startApi } from './helpers.js';

const patient = { name: 'Hasan Yıldız', phoneNumber: '+90 500 000 00 08', riskGroup: false, drugId: 5, quantity: 1 };

test('US-18: passwords are stored salted and hashed', () => {
  const { db, auth } = setup();
  const hashes = db.prepare('SELECT password_hash AS hash FROM staff_accounts').all().map((row) => row.hash);
  assert.equal(new Set(hashes).size, 3);
  assert.ok(hashes.every((hash) => /^[0-9a-f]{32}:[0-9a-f]{128}$/.test(hash)));
  assert.throws(() => auth.login('owner', 'wrong'), { status: 401 });
});

test('US-18: activity renews the session, 15 idle minutes end it', () => {
  const { auth, clock } = setup();
  const { token } = auth.login('owner', 'owner123');
  const wait = (minutes) => { clock.time = new Date(clock.time.getTime() + minutes * 60_000); };
  wait(14);
  auth.validateSession(token);
  wait(14);
  assert.equal(auth.validateSession(token).username, 'owner');
  wait(16);
  assert.throws(() => auth.validateSession(token), { status: 401 });
});

test('US-17: only the owner manages accounts, and a disabled account is locked out at once', () => {
  const { auth, owner, pharmacist, technician } = setup();
  const account = { username: 'deniz.korkmaz', fullName: 'Ecz. Deniz Korkmaz', password: 'longenough', role: 'PHARMACIST' };
  assert.throws(() => auth.createStaffAccount(pharmacist, account), { status: 403 });
  assert.throws(() => auth.setStaffAccountActive(technician, 2, false), { status: 403 });
  const created = auth.createStaffAccount(owner, account);
  const { token } = auth.login('deniz.korkmaz', 'longenough');
  auth.setStaffAccountActive(owner, created.id, false);
  assert.throws(() => auth.validateSession(token), { status: 401 });
  assert.throws(() => auth.login('deniz.korkmaz', 'longenough'), { status: 401 });
});

test('US-04: stock is listed per depot with its storage condition and free quantity', () => {
  const { stock } = setup();
  assert.deepEqual(stock.listDepotsWithSummary().map((d) => [d.storageCondition, d.items, d.freeUnits, d.low]), [
    ['ROOM_TEMPERATURE', 3, 44, 1], ['COLD_CHAIN_2_8C', 2, 3, 2], ['ROOM_TEMPERATURE', 1, 0, 1]]);
  assert.deepEqual(stock.listStockItems(2).map((i) => [i.brandName, i.freeQuantity, i.stockStatus]), [
    ['Prevenar 13', 3, 'LOW'], ['Vaxigrip Tetra', 0, 'OUT_OF_STOCK']]);
});

test('US-06: a request can be recorded; drugs are found by part of the name or ingredient', () => {
  const { stock, waitingList, pharmacist, technician } = setup();
  assert.deepEqual(stock.searchDrugs('influ').map((drug) => drug.id), [5]);
  assert.deepEqual(stock.searchDrugs('ritA').map((drug) => drug.id), [6]);
  const saved = waitingList.recordWaitingRequest(pharmacist, patient);
  assert.deepEqual([saved.status, saved.priority, saved.queueRank], ['WAITING', 2, 6]);
  assert.throws(() => waitingList.recordWaitingRequest(technician, patient), { status: 403 });
});

test('US-06, BR-5: extra patient data is refused and nothing is saved', () => {
  const { db, waitingList, pharmacist } = setup();
  assert.throws(() => waitingList.recordWaitingRequest(pharmacist, { ...patient, diagnosis: 'x' }), /BR-5.*diagnosis/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM patients').get().n, 7);
});

test('US-07, US-08, BR-1: risk group first, then the earliest request', () => {
  const { waitingList, pharmacist } = setup();
  waitingList.recordWaitingRequest(pharmacist, { ...patient, riskGroup: true });
  assert.deepEqual(waitingList.listWaitingRequests(5).map((r) => r.patientName),
    ['Fatma Kaya', 'Ayşe Demir', 'Meral Aksoy', 'Hasan Yıldız', 'Ahmet Yılmaz', 'Burak Özkan']);
  waitingList.cancelRequest(pharmacist, 1);
  assert.deepEqual(waitingList.listWaitingRequests(null, 'CANCELLED').map((r) => r.patientName), ['Fatma Kaya']);
});

test('BR-3: a drug that is out of stock cannot be handed over', () => {
  const { stock, waitingList, pharmacist } = setup();
  assert.throws(() => waitingList.handOver(pharmacist, 1), /BR-3/);
  waitingList.handOver(pharmacist, 5);
  assert.equal(stock.searchDrugs('Prevenar')[0].freeStock, 2);
  assert.throws(() => waitingList.handOver(pharmacist, 5), /already closed/);
});

test('PSI-1 over HTTP: owner creates a pharmacist, who records a patient', async (t) => {
  const { client } = await startApi(t);
  const owner = client();
  assert.equal((await owner('GET', '/api/requests')).status, 401);
  await owner('POST', '/api/login', { username: 'owner', password: 'owner123' });
  const created = await owner('POST', '/api/staff',
    { username: 'deniz.korkmaz', fullName: 'Ecz. Deniz Korkmaz', password: 'longenough', role: 'PHARMACIST' });
  assert.equal(created.status, 200);
  assert.ok(!('passwordHash' in created.body));
  const pharmacist = client();
  await pharmacist('POST', '/api/login', { username: 'deniz.korkmaz', password: 'longenough' });
  assert.equal((await pharmacist('POST', '/api/requests', patient)).body.queueRank, 6);
  assert.equal((await pharmacist('GET', '/api/staff')).status, 403);
  await pharmacist('POST', '/api/logout');
  assert.equal((await pharmacist('GET', '/api/requests')).status, 401);
});
