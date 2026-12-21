import { readFileSync } from 'node:fs';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { parsePdf, fingerprintAll } from '../src/parsers.js';
const file = process.argv[2];
const r = await parsePdf(pdfjs, new Uint8Array(readFileSync(file)), file);
if (process.env.BRIEF) { console.log(r.issuer, r.productName, r.last4, r.periodStart, r.periodEnd, r.transactions.length); process.exit(0); }
const t = r.transactions;
console.log({ issuer: r.issuer, product: r.productName, last4: r.last4, start: r.periodStart, end: r.periodEnd, warnings: r.warnings, count: t.length });
const sum = k => t.filter(x => x.kind === k).reduce((a, b) => a + b.amount, 0).toFixed(2);
console.log('purchase', sum('purchase'), 'credit', sum('credit'), 'payment', sum('payment'));
console.log(t.filter(x=>x.kind!=='purchase'));
console.log(t.slice(0,3), t.slice(-3));
const fps = fingerprintAll('c', t); console.log('unique fps', new Set(fps.map(f=>f.fingerprint)).size);
console.log(t.filter(x=>/UNITED|REPUBLICAN|SPROUTS/.test(x.description)));
