import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { badRequest } from '../domain/errors.js';

const parser = new XMLParser({
  ignoreAttributes: false,
  removeNSPrefix: true, // wholesalers use different prefixes for the same UBL elements
  parseTagValue: false, // keeps the leading zeros of a GTIN
  parseAttributeValue: false,
});

const list = (value) => (value === undefined ? [] : [value].flat());
const text = (node) => String(node?.['#text'] ?? node ?? '').trim();
const idWithScheme = (nodes, scheme) =>
  text(list(nodes).map((node) => node.ID).find((id) => id?.['@_schemeID'] === scheme));

/** A 13-digit barcode is the same product as the 14-digit GTIN with a leading zero. */
export const normalizeGtin = (code) => (/^\d{8,14}$/.test(code) ? code.padStart(14, '0') : code);

/** Reads a UBL-TR e-invoice into plain data. Prices are whole kuruş to avoid rounding errors. */
export function parseInvoice(xml) {
  if (typeof xml !== 'string' || !xml.trim()) throw badRequest('Choose an e-invoice file');
  if (/<!DOCTYPE/i.test(xml) || XMLValidator.validate(xml) !== true) {
    throw badRequest('This file is not a valid XML e-invoice');
  }
  const invoice = parser.parse(xml).Invoice;
  const supplier = invoice?.AccountingSupplierParty?.Party;
  const result = {
    invoiceNumber: text(invoice?.ID),
    issueDate: text(invoice?.IssueDate),
    wholesaler: { name: text(supplier?.PartyName?.Name), taxNumber: idWithScheme(supplier?.PartyIdentification, 'VKN') },
    lines: list(invoice?.InvoiceLine).map(readLine),
  };
  if (!result.invoiceNumber) throw badRequest('The e-invoice has no invoice number');
  if (!result.wholesaler.taxNumber || !result.wholesaler.name) throw badRequest('The e-invoice does not name its wholesaler');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(result.issueDate)) throw badRequest('The e-invoice has no valid issue date');
  if (!result.lines.length) throw badRequest('The e-invoice has no lines');
  return result;
}

function readLine(line, index) {
  const lineNumber = index + 1;
  const quantity = Number(text(line.InvoicedQuantity));
  const price = text(line.Price?.PriceAmount);
  if (!Number.isInteger(quantity) || quantity < 1) throw badRequest(`Line ${lineNumber} has no valid quantity`);
  if (!/^\d+(\.\d+)?$/.test(price)) throw badRequest(`Line ${lineNumber} has no valid unit price`);
  const item = line.Item ?? {};
  return {
    lineNumber,
    productName: text(item.Name),
    gtin: normalizeGtin(text(item.StandardItemIdentification?.ID) || idWithScheme(item.AdditionalItemIdentification, 'GTIN')),
    quantity,
    unitPriceKurus: Math.round(Number(price) * 100),
  };
}
