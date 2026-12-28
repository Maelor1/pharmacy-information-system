import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setup, startApi } from './helpers.js';
import { parseInvoice } from '../src/services/InvoiceParser.js';

const sample = (name) => readFileSync(new URL(`../samples/${name}.xml`, import.meta.url), 'utf8');
const EGE = sample('ege-ecza-EGE2026000000417');
const MENDERES = sample('menderes-ecza-MND2026000000052');
const ANADOLU = sample('anadolu-dagitim-AND2026000001208');

const freeStock = (stock) => Object.fromEntries(stock.listStockItems().map((item) => [item.brandName, item.freeQuantity]));
const importInvoice = ({ stock, technician }, xml) =>
  stock.confirmInvoiceImport(technician, stock.previewInvoice(technician, xml).id);
const proposalFor = (waitingList, drugId) => waitingList.generateProposals().find((entry) => entry.drugId === drugId);
const names = (requests) => requests.map((request) => request.patientName);

// ---------- US-01 Import a wholesaler e-invoice ----------

test('US-01: the invoices of all three wholesalers are read, whatever their XML style', () => {
  assert.deepEqual(parseInvoice(MENDERES), {
    invoiceNumber: 'MND2026000000052', issueDate: '2026-12-27',
    wholesaler: { name: 'Menderes Örnek Ecza & Medikal', taxNumber: '2222222222' },
    lines: [{ lineNumber: 1, productName: 'Prevenar 13', gtin: '08699532961147', quantity: 5, unitPriceKurus: 129000 }],
  });
  assert.equal(parseInvoice(ANADOLU).wholesaler.taxNumber, '3333333333');
  assert.deepEqual(parseInvoice(ANADOLU).lines.map((line) => line.gtin), ['08699504010312', '08699541010554']);
  assert.equal(parseInvoice(EGE).lines.length, 3);
});

test('US-01: every line with a known GTIN increases its stock item', () => {
  const context = setup();
  const before = freeStock(context.stock);
  assert.deepEqual(importInvoice(context, EGE), { importedLines: 2, unknownLines: 1, proposedRequests: 3 });
  assert.deepEqual(freeStock(context.stock), { ...before, 'Vaxigrip Tetra': 3, 'Pulmicort Nebules': 12 });
});

test('US-01: an unknown GTIN is listed and can be matched by hand, once', () => {
  const context = setup();
  const { stock, technician } = context;
  importInvoice(context, EGE);
  const [unknown] = stock.listImportedInvoices()[0].lines.filter((line) => !line.drugId);
  assert.equal(unknown.gtin, '08699504019995');
  assert.deepEqual(stock.matchInvoiceLine(technician, unknown.id, 6), { proposedRequests: 1 });
  assert.equal(freeStock(stock).Ritalin, 2);
  assert.throws(() => stock.matchInvoiceLine(technician, unknown.id, 6), { status: 409 });
  assert.equal(freeStock(stock).Ritalin, 2);
});

test('US-01, BR-4: the same invoice is refused the second time and stock stays the same', () => {
  const context = setup();
  const { stock, technician } = context;
  const openPreview = stock.previewInvoice(technician, EGE); // the same file opened on a second screen
  importInvoice(context, EGE);
  const after = freeStock(stock);
  assert.throws(() => stock.previewInvoice(technician, EGE), /BR-4/);
  assert.throws(() => stock.confirmInvoiceImport(technician, openPreview.id), /BR-4/);
  assert.deepEqual(freeStock(stock), after);
});

test('US-01, BR-4: another wholesaler may use the same invoice number', () => {
  const context = setup();
  importInvoice(context, EGE);
  importInvoice(context, MENDERES.replace('MND2026000000052', 'EGE2026000000417'));
  assert.equal(freeStock(context.stock)['Prevenar 13'], 8);
});

test('US-01: a broken file is refused with a clear message', () => {
  const { stock, technician } = setup();
  for (const [xml, message] of [
    ['', /Choose an e-invoice/],
    ['not xml', /not a valid XML/],
    [EGE.replace('</Invoice>', ''), /not a valid XML/],
    ['<!DOCTYPE x [<!ENTITY a "b">]><Invoice/>', /not a valid XML/],
    ['<Order><ID>1</ID></Order>', /no invoice number/],
    [EGE.replace('>10<', '>-10<'), /Line 2 has no valid quantity/],
    [EGE.replace('>95.00<', '><'), /Line 3 has no valid unit price/],
  ]) assert.throws(() => stock.previewInvoice(technician, xml), message);
});

// ---------- US-02 Check the invoice before saving ----------

test('US-02: the preview shows name, quantity and unit price and leaves the stock alone', () => {
  const { stock, technician } = setup();
  const before = freeStock(stock);
  const preview = stock.previewInvoice(technician, EGE);
  assert.deepEqual(preview.lines.map((l) => [l.productName, l.quantity, l.unitPriceKurus, l.brandName]), [
    ['Vaxigrip Tetra 0.5 mL', 3, 41250, 'Vaxigrip Tetra'],
    ['Pulmicort Nebules 0.5 mg/mL', 10, 18690, 'Pulmicort Nebules'],
    ['Ritalin 10 mg (30 Tablets), new package', 2, 9500, null]]);
  assert.deepEqual(freeStock(stock), before);
  assert.deepEqual(stock.listImportedInvoices(), []);
});

test('US-02: after Cancel nothing is left and the invoice can be uploaded again', () => {
  const context = setup();
  const { stock, technician } = context;
  const before = freeStock(stock);
  const preview = stock.previewInvoice(technician, EGE);
  stock.cancelInvoicePreview(technician, preview.id);
  assert.deepEqual(freeStock(stock), before);
  assert.throws(() => stock.confirmInvoiceImport(technician, preview.id), { status: 404 });
  assert.equal(importInvoice(context, EGE).importedLines, 2);
});

test('US-02: if saving fails halfway, no line reaches the stock', () => {
  const { db, stock, technician } = setup();
  const before = freeStock(stock);
  const preview = stock.previewInvoice(technician, EGE);
  db.exec("CREATE TRIGGER fail BEFORE UPDATE ON stock_items WHEN NEW.drug_id = 3 BEGIN SELECT RAISE(ABORT, 'disk error'); END");
  assert.throws(() => stock.confirmInvoiceImport(technician, preview.id), /disk error/);
  assert.deepEqual(freeStock(stock), before);
  assert.deepEqual(stock.listImportedInvoices(), []);
});

// ---------- US-09 Propose who to serve ----------

test('US-09, BR-1: three new vaccines go to the first three in the queue', () => {
  const context = setup();
  importInvoice(context, EGE);
  const proposal = proposalFor(context.waitingList, 5);
  assert.deepEqual(names(proposal.proposed), ['Fatma Kaya', 'Ayşe Demir', 'Meral Aksoy']);
  assert.deepEqual(names(proposal.waiting), ['Ahmet Yılmaz', 'Burak Özkan']);
});

test('US-09: every drug with waiting requests gets a proposal, even with no stock', () => {
  const { waitingList } = setup();
  assert.deepEqual(waitingList.generateProposals().map((p) => [p.drugId, p.freeStock, p.proposed.length]).sort(),
    [[4, 3, 1], [5, 0, 0], [6, 0, 0]]);
});

test('US-09, BR-3: too few units; nobody is overtaken and reserved units are not offered', () => {
  const { db, waitingList } = setup();
  db.exec('UPDATE requests SET quantity = 3 WHERE id = 4'); // Ayşe, second in the queue, needs 3
  db.exec('UPDATE stock_items SET quantity = 3 WHERE drug_id = 5');
  assert.deepEqual(names(proposalFor(waitingList, 5).proposed), ['Fatma Kaya']);
  db.exec('UPDATE stock_items SET reserved_quantity = 3 WHERE drug_id = 5');
  assert.deepEqual(proposalFor(waitingList, 5).proposed, []);
});

test('US-09, BR-1: with the same date, the request recorded first wins', () => {
  const { db, waitingList } = setup();
  db.exec("UPDATE requests SET request_date = '2026-12-10T09:00:00.000Z' WHERE drug_id = 5");
  db.exec('UPDATE stock_items SET quantity = 1 WHERE drug_id = 5');
  assert.deepEqual(names(proposalFor(waitingList, 5).proposed), ['Fatma Kaya']);
});

test('US-09: a proposal reserves nothing', () => {
  const context = setup();
  importInvoice(context, EGE);
  context.waitingList.generateProposals();
  assert.equal(context.db.prepare('SELECT SUM(reserved_quantity) AS n FROM stock_items').get().n, 0);
  assert.equal(context.waitingList.listWaitingRequests(5).length, 5);
});

// ---------- The increment as a whole ----------

test('PSI-2 over HTTP: upload, preview, confirm, see the proposal, refuse the duplicate', async (t) => {
  const { client } = await startApi(t);
  const technician = client();
  await technician('POST', '/api/login', { username: 'technician', password: 'technician123' });
  const preview = await technician('POST', '/api/invoices/preview', { xml: EGE });
  assert.equal(preview.body.lines.length, 3);
  const imported = await technician('POST', `/api/invoices/${preview.body.id}/confirm`);
  assert.deepEqual(imported.body, { importedLines: 2, unknownLines: 1, proposedRequests: 3 });
  const duplicate = await technician('POST', '/api/invoices/preview', { xml: EGE });
  assert.equal(duplicate.status, 409);
  assert.match(duplicate.body.error, /BR-4/);

  const pharmacist = client();
  await pharmacist('POST', '/api/login', { username: 'pharmacist', password: 'pharmacist123' });
  const { body } = await pharmacist('GET', '/api/proposals');
  assert.deepEqual(names(body.find((proposal) => proposal.drugId === 5).proposed),
    ['Fatma Kaya', 'Ayşe Demir', 'Meral Aksoy']);
});
