import { createServer as createHttpServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openDatabase } from './db/database.js';
import { seed } from './db/seed.js';
import { AppError, badRequest, notFound } from './domain/errors.js';
import { AuthService } from './services/AuthService.js';
import { StockService } from './services/StockService.js';
import { WaitingListService } from './services/WaitingListService.js';

const MAX_BODY_BYTES = 1024 * 1024;
const PUBLIC_FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/deliveries.js': ['deliveries.js', 'text/javascript; charset=utf-8'],
  '/ui.js': ['ui.js', 'text/javascript; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
};

export function createServer(db, now = () => new Date()) {
  const auth = new AuthService(db, now);
  const waitingList = new WaitingListService(db, now);
  const stock = new StockService(db, waitingList);

  // Every route below needs a valid session. Services check the role themselves.
  const routes = [
    ['GET', '/api/session', ({ actor }) => ({
      account: actor.toDTO(),
      pharmacy: db.prepare('SELECT name, license_number AS licenseNumber, district FROM pharmacies').get(),
    })],
    ['GET', '/api/staff', ({ actor }) => auth.listStaff(actor).map((account) => account.toDTO())],
    ['POST', '/api/staff', ({ actor, body }) => auth.createStaffAccount(actor, body).toDTO()],
    ['PATCH', '/api/staff/:id', ({ actor, id, body }) => auth.setStaffAccountActive(actor, id, body.active).toDTO()],
    ['GET', '/api/depots', () => stock.listDepotsWithSummary()],
    ['GET', '/api/stock', ({ query }) => stock.listStockItems(numberOrNull(query.get('depotId')), query.get('q') ?? '')],
    ['GET', '/api/drugs', ({ query }) => stock.searchDrugs(query.get('q') ?? '')],
    ['GET', '/api/requests', ({ query }) =>
      waitingList.listWaitingRequests(numberOrNull(query.get('drugId')), query.get('status') ?? undefined)],
    ['POST', '/api/requests', ({ actor, body }) => waitingList.recordWaitingRequest(actor, body)],
    ['POST', '/api/requests/:id/hand-over', ({ actor, id }) => waitingList.handOver(actor, id)],
    ['POST', '/api/requests/:id/cancel', ({ actor, id }) => waitingList.cancelRequest(actor, id)],
    ['GET', '/api/proposals', () => waitingList.generateProposals()],
    ['GET', '/api/invoices', () => stock.listImportedInvoices()],
    ['POST', '/api/invoices/preview', ({ actor, body }) => stock.previewInvoice(actor, body.xml)],
    ['POST', '/api/invoices/:id/confirm', ({ actor, id }) => stock.confirmInvoiceImport(actor, id)],
    ['DELETE', '/api/invoices/:id', ({ actor, id }) => stock.cancelInvoicePreview(actor, id)],
    ['POST', '/api/invoice-lines/:id/match', ({ actor, id, body }) => stock.matchInvoiceLine(actor, id, body.drugId)],
  ].map(([method, path, handler]) => ({
    method, handler, pattern: new RegExp(`^${path.replace(':id', '(\\d+)')}$`),
  }));

  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && PUBLIC_FILES[url.pathname]) {
      const [file, type] = PUBLIC_FILES[url.pathname];
      const content = await readFile(new URL(`../public/${file}`, import.meta.url));
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' }).end(content);
      return;
    }
    const token = /(?:^|;\s*)session=([0-9a-f]+)/.exec(req.headers.cookie ?? '')?.[1];
    if (req.method === 'POST' && url.pathname === '/api/login') {
      const { username, password } = await readJson(req);
      const session = auth.login(username, password);
      res.setHeader('Set-Cookie', `session=${session.token}; HttpOnly; SameSite=Strict; Path=/`);
      return sendJson(res, 200, session.account.toDTO());
    }
    if (req.method === 'POST' && url.pathname === '/api/logout') {
      auth.logout(token);
      res.setHeader('Set-Cookie', 'session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
      return sendJson(res, 200, null);
    }
    const actor = auth.validateSession(token);
    const route = routes.find((entry) => entry.method === req.method && entry.pattern.test(url.pathname));
    if (!route) throw notFound('Not found');
    const result = route.handler({
      actor,
      id: Number(route.pattern.exec(url.pathname)[1]),
      query: url.searchParams,
      body: req.method === 'GET' ? null : await readJson(req),
    });
    sendJson(res, 200, result ?? null);
  }

  return createHttpServer((req, res) => {
    handle(req, res).catch((error) => {
      if (!(error instanceof AppError)) console.error(error);
      const [status, message] = error instanceof AppError
        ? [error.status, error.message] : [500, 'Something went wrong on the server'];
      sendJson(res, status, { error: message });
    });
  });
}

const numberOrNull = (value) => (/^\d+$/.test(value ?? '') ? Number(value) : null);

function sendJson(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(value));
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new AppError(413, 'The file is too large (limit: 1 MB)');
    chunks.push(chunk);
  }
  if (!size) return {};
  let value;
  try {
    value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw badRequest('The request is not valid JSON');
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw badRequest('Expected a JSON object');
  return value;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const db = openDatabase(process.env.PIS_DB ?? fileURLToPath(new URL('../data/pis.db', import.meta.url)));
  seed(db);
  const port = Number(process.env.PORT ?? 3000);
  createServer(db).listen(port, '127.0.0.1', () => console.log(`PIS is running on http://localhost:${port}`));
}
