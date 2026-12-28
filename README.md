# Pharmacy Information System (PIS)

CSE305 Software Engineering term project. PIS connects incoming scarce drugs and vaccines with the patients who are waiting for them.

## Run it

You need Node.js 24 or newer.

```
npm install
npm start
```

Then open http://localhost:3000. The first start creates `data/pis.db` with sample data. Delete that file to start over.

| Role | Username | Password |
| --- | --- | --- |
| Owner | `owner` | `owner123` |
| Pharmacist | `pharmacist` | `pharmacist123` |
| Technician | `technician` | `technician123` |

These accounts, patients and wholesalers are sample data only.

## Try Sprint 2

1. Log in as `technician` and open **Goods Receipt**.
2. Upload `samples/ege-ecza-EGE2026000000417.xml`, check the lines and confirm.
3. Open **Proposals**: the three new flu vaccines go to the first three patients in the queue.
4. Upload the same file again. It is refused (BR-4).

## Tests

```
npm test
npm run coverage
```

## Structure

| Folder | Content |
| --- | --- |
| `src/domain` | Business rules without database or HTTP |
| `src/services` | Controllers for login, stock and invoices, waiting list and proposals |
| `src/db` | SQLite schema and sample data |
| `src/server.js` | HTTP API |
| `public` | Web interface |
| `samples` | Sample UBL-TR e-invoices |
| `tests` | One file per sprint; test names start with the story ID |

## Business rules

- **BR-1** Risk group first, then the earliest request date.
- **BR-2** A reservation is valid for 24 hours (Sprint 3).
- **BR-3** Never promise more units than are free.
- **BR-4** An invoice can be imported only once per wholesaler.
- **BR-5** Only name, phone number and risk group are stored about a patient.
