import { openDatabase } from '../src/db/database.js';
import { seed } from '../src/db/seed.js';
import { createServer } from '../src/server.js';
import { AuthService } from '../src/services/AuthService.js';
import { StockService } from '../src/services/StockService.js';
import { WaitingListService } from '../src/services/WaitingListService.js';

/** A fresh seeded database with a clock the test can move. */
export function setup() {
  const db = openDatabase();
  seed(db);
  const clock = { time: new Date('2026-12-28T09:00:00.000Z') };
  const now = () => clock.time;
  const auth = new AuthService(db, now);
  const waitingList = new WaitingListService(db, now);
  const stock = new StockService(db, waitingList);
  const as = (username) => auth.login(username, `${username}123`).account;
  return {
    db, clock, now, auth, waitingList, stock,
    owner: as('owner'), pharmacist: as('pharmacist'), technician: as('technician'),
  };
}

/** Starts the real HTTP server and returns a client that keeps its session cookie. */
export async function startApi(t) {
  const context = setup();
  const server = createServer(context.db, context.now);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = () => {
    let cookie = '';
    return async (method, path, body) => {
      const response = await fetch(base + path, {
        method, headers: { cookie }, body: body === undefined ? undefined : JSON.stringify(body),
      });
      cookie = response.headers.get('set-cookie')?.split(';')[0] ?? cookie;
      return { status: response.status, body: await response.json() };
    };
  };
  return { ...context, client };
}
