/* Zero-hallucination accuracy tests for PhonePe, GPay & UPI statement parsing */
'use strict';
const assert = require('assert');
const P = require('./statement-parser.js');

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log('PASS', name);
}

// 1. PhonePe multi-line card format + Indian lakh formatting + Failed + Self transfer + Reconciliation
test('PhonePe multi-line PDF with failed, self-transfer, and lakh formatting', () => {
  const lines = [
    'PhonePe Transaction Statement',
    'Dec 24, 2026',
    'Received from Acme Payroll',
    'Transaction ID T2612240900000001234',
    'UTR No. 635800000001',
    'CREDIT  |  ₹1,25,000.50',
    'Dec 22, 2026',
    'Paid to Swiggy',
    'Transaction ID T2612221900000005678',
    'UTR No. 635600000002',
    'DEBIT  |  ₹420.00',
    'Dec 21, 2026',
    'Paid to Zomato',
    'FAILED',
    'UTR No. 635500000003',
    'DEBIT  |  ₹390.00',
    'Dec 20, 2026',
    'Self transfer to HDFC Savings',
    'UTR No. 635400000004',
    'DEBIT  |  ₹10,000.00',
    'Total Debits: ₹420.00',
    'Total Credits: ₹1,25,000.50',
  ];
  const res = P.analyzeBatch([{ name: 'phonepe.pdf', kind: 'pdf', method: 'pdf-text', lines, rawText: lines.join('\n') }], []);
  assert.strictEqual(res.sourceApp, 'PhonePe');
  assert.strictEqual(res.summary.totalIncome, 125000.5);
  assert.strictEqual(res.summary.totalExpense, 420);
  assert.strictEqual(res.summary.netSavings, 124580.5);
  assert.strictEqual(res.summary.failedCount, 1);
  assert.strictEqual(res.summary.selfTransferCount, 1);
  assert.strictEqual(res.summary.reconciled, true);
  assert.strictEqual(res.summary.debitDiff, 0);
  assert.strictEqual(res.summary.creditDiff, 0);
  const swiggy = res.transactions.find(t => /Swiggy/i.test(t.party));
  assert.ok(swiggy && swiggy.category === 'Food' && swiggy.utr === '635600000002');
});

// 2. Overlapping multi-screenshot deduplication by UTR
test('Deduplicates overlapping screenshots sharing the same UTR', () => {
  const shot1 = [
    'Dec 21, 2026  |  Paid to Uber India  |  DEBIT  |  ₹340.00  |  UTR No. 635511112222',
    'Dec 20, 2026  |  Paid to Metro BMRCL  |  DEBIT  |  ₹60.00  |  UTR No. 635411112222',
  ];
  const shot2 = [
    'Dec 20, 2026  |  Paid to Metro BMRCL  |  DEBIT  |  ₹60.00  |  UTR No. 635411112222',
    'Dec 19, 2026  |  Paid to BESCOM  |  DEBIT  |  ₹1,200.00  |  UTR No. 635311112222',
  ];
  const res = P.analyzeBatch([
    { name: 'shot1.jpg', kind: 'image', method: 'image-ocr', lines: shot1, rawText: shot1.join('\n') },
    { name: 'shot2.jpg', kind: 'image', method: 'image-ocr', lines: shot2, rawText: shot2.join('\n') },
  ], []);
  assert.strictEqual(res.summary.duplicatesSkipped, 1);
  assert.strictEqual(res.summary.debitCount, 3);
  assert.strictEqual(res.summary.totalExpense, 1600);
});

// 3. Google Pay single-receipt screenshot
test('Parses Google Pay single payment success receipt', () => {
  const lines = [
    'Google Pay',
    'Payment Successful',
    'Paid to Apollo Pharmacy',
    '₹415.00',
    '18 Dec 2026',
    'UPI transaction ID 635299998888',
  ];
  const res = P.analyzeBatch([{ name: 'gpay_receipt.png', kind: 'image', method: 'image-ocr', lines, rawText: lines.join('\n') }], []);
  assert.strictEqual(res.sourceApp, 'Google Pay');
  assert.strictEqual(res.summary.totalExpense, 415);
  assert.strictEqual(res.transactions[0].date, '2026-12-18');
  assert.strictEqual(res.transactions[0].category, 'Health');
  assert.strictEqual(res.transactions[0].utr, '635299998888');
  assert.strictEqual(res.transactions[0].confidence, 'high');
});

// 4. Zero-hallucination: missing date MUST stay empty & be flagged needs-review
test('Never fabricates missing dates; flags needs-review', () => {
  const lines = [
    'Paid to Local Bakery  |  DEBIT  |  ₹180.00',
  ];
  const res = P.analyzeBatch([{ name: 'cropped.png', kind: 'image', method: 'image-ocr', lines, rawText: lines.join('\n') }], []);
  assert.strictEqual(res.transactions.length, 1);
  assert.strictEqual(res.transactions[0].date, '');
  assert.strictEqual(res.transactions[0].confidence, 'needs-review');
  assert.strictEqual(res.summary.needsReviewCount, 1);
});

// 5. Zero-hallucination: unreadable OCR amount (O instead of 0) MUST NOT invent number
test('Refuses to guess ambiguous OCR digits like ₹1O0.00', () => {
  const lines = [
    'Dec 20, 2026  |  Paid to Shop  |  DEBIT  |  ₹1O0.00',
  ];
  const res = P.analyzeBatch([{ name: 'blurry.jpg', kind: 'image', method: 'image-ocr', lines, rawText: lines.join('\n') }], []);
  assert.strictEqual(res.transactions.length, 0);
  assert.strictEqual(res.warnings.length, 1);
});

// 6. Reconciliation mismatch detection
test('Flags reconciliation difference honestly when totals differ', () => {
  const lines = [
    'Dec 20, 2026  |  Paid to Swiggy  |  DEBIT  |  ₹250.00  |  UTR No. 635499991111',
    'Total Debits: ₹500.00',
  ];
  const res = P.analyzeBatch([{ name: 'partial.pdf', kind: 'pdf', method: 'pdf-text', lines, rawText: lines.join('\n') }], []);
  assert.strictEqual(res.summary.reconciled, false);
  assert.strictEqual(res.summary.debitDiff, -250);
});

// 7. Strict invalid calendar date rejection
test('Rejects invalid dates like 32/13/2026', () => {
  assert.strictEqual(P.parseDateFromText('32/13/2026'), null);
  assert.deepStrictEqual(P.parseDateFromText('21 Dec 2026').iso, '2026-12-21');
});

// 8. Structured CSV parsing
test('Parses structured statement CSV with Debit/Credit columns', () => {
  const lines = [
    'Date,Description,Debit,Credit,UTR',
    '2026-12-15,Swiggy Order,320.00,,63500001',
    '2026-12-16,Salary Credit,,15000.00,63500002',
  ];
  const res = P.analyzeBatch([{ name: 'stmt.csv', kind: 'csv', method: 'csv', lines, rawText: lines.join('\n') }], []);
  assert.strictEqual(res.summary.totalExpense, 320);
  assert.strictEqual(res.summary.totalIncome, 15000);
  assert.strictEqual(res.summary.netSavings, 14680);
});

// 9. Existing SpendTrack ledger duplicate UTR detection
test('Skips auto-selecting rows whose UTR already exists in ledger', () => {
  const lines = [
    'Dec 20, 2026  |  Paid to Swiggy  |  DEBIT  |  ₹420.00  |  UTR No. 635488887777',
  ];
  const res = P.analyzeBatch(
    [{ name: 'reupload.pdf', kind: 'pdf', method: 'pdf-text', lines, rawText: lines.join('\n') }],
    [{ date: '2026-12-20', amount: 420, type: 'expense', note: 'Swiggy', utr: '635488887777' }]
  );
  assert.strictEqual(res.transactions.length, 1);
  assert.strictEqual(res.transactions[0].include, false);
  assert.ok(res.transactions[0].reviewReasons.some(r => /already in/i.test(r)));
});

console.log(`\nALL ${passed} STATEMENT PARSER TESTS PASSED`);
