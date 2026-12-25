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
  assert.ok(swiggy && swiggy.category === 'Food & Snacks' && swiggy.utr === '635600000002');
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

// 10. Real PhonePe PDF: same-day duplicate amount with distinct UTRs MUST NOT collide
test('Keeps distinct PhonePe payments on the same day with same merchant & amount', () => {
  const lines = [
    'Transaction Statement for 8553466648',
    '25 Nov, 2026 - 25 Dec, 2026',
    'Date Transaction Details Type Amount',
    'Dec 23, 2026',
    '08:08 pm',
    'Paid to BMTC DEBIT ₹18',
    'Transaction ID T2612232008441411565038',
    'UTR No. 834127886949',
    'Paid by XXXXXX3266',
    'Dec 23, 2026',
    '05:50 pm',
    'Paid to BMTC DEBIT ₹18',
    'Transaction ID T2612231750561725446621',
    'UTR No. 077691404897',
    'Paid by XXXXXX3266',
    'Page 2 of 16',
    'This is a system generated statement. For any queries, contact us at https://support.phonepe.com/statement.',
  ];
  const res = P.analyzeBatch([{ name: 'phonepe_bmtc.pdf', kind: 'pdf', method: 'pdf-text', lines }], []);
  assert.strictEqual(res.transactions.length, 2);
  assert.strictEqual(res.duplicatesSkipped, 0);
  assert.strictEqual(res.summary.totalExpense, 36);
  assert.strictEqual(res.transactions[0].party, 'BMTC');
  assert.strictEqual(res.transactions[0].category, 'Commute & Transport');
  assert.strictEqual(res.transactions[0].time, '20:08');
  assert.strictEqual(res.transactions[1].time, '17:50');
});

// 11. Real PhonePe PDF: wrapped multi-line merchant names after "Paid to DEBIT ₹..."
test('Rejoins wrapped multi-line PhonePe merchant names and strips DEBIT/₹', () => {
  const lines = [
    'Transaction Statement for 8553466648',
    'Dec 14, 2026',
    '11:44 am',
    'Paid to DEBIT ₹517',
    'KALYANA KARNATAKA ROAD TRANSPORT',
    'CORPORATION',
    'Transaction ID T2612141144193555859299',
    'UTR No. 221353883745',
    'Paid by XXXXXX3266',
    'Dec 11, 2026',
    '01:31 pm',
    'Paid to DEBIT ₹3,087.36',
    'STATE PROJECT MONITORING UNIT UNIFIED AND',
    'UNIVERSITY COLLEGE',
    'Transaction ID T2612111331334221580209',
    'UTR No. 384224458751',
    'Paid by XXXXXX3266',
    'Dec 18, 2026',
    '09:07 am',
    'Paid to MADHU MEDICALS DEBIT ₹50',
    'Transaction ID T2612180907502620188789',
    'UTR No. 239057564670',
    'Paid by XXXXXX3266',
  ];
  const res = P.analyzeBatch([{ name: 'phonepe_wrap.pdf', kind: 'pdf', method: 'pdf-text', lines }], []);
  assert.strictEqual(res.transactions.length, 3);
  const kk = res.transactions.find(r => r.utr === '221353883745');
  const sp = res.transactions.find(r => r.utr === '384224458751');
  const md = res.transactions.find(r => r.utr === '239057564670');
  assert.strictEqual(kk.party, 'KALYANA KARNATAKA ROAD TRANSPORT CORPORATION');
  assert.strictEqual(kk.category, 'Commute & Transport');
  assert.strictEqual(sp.party, 'STATE PROJECT MONITORING UNIT UNIFIED AND UNIVERSITY COLLEGE');
  assert.strictEqual(sp.category, 'Education');
  assert.strictEqual(md.party, 'MADHU MEDICALS');
  assert.strictEqual(md.category, 'Health');
});

// 12. Real Google Pay PDF: Received from block containing "Paid to <Bank> 3266" + header Sent/Received reconciliation
test('Classifies Google Pay Received from as Income despite Paid to Bank settlement line', () => {
  const lines = [
    'Transaction statement',
    '8553466648, sample@gmail.com',
    'Note: This statement reflects payments made by you on the Google Pay app. Self transfer payments are not included in the total money paid and',
    'received. Any payments transactions and activity deleted from your Google Account will not show up in this statement.',
    'Page 1 of 8',
    'Transaction statement period',
    '01 November 2026 - 30 November 2026',
    'Sent',
    '₹53.70',
    'Received',
    '₹500',
    'Date & time Transaction details Amount',
    '02 Nov, 2026',
    '08:35 AM',
    'Received from ARJUN V KAMBAR',
    'UPI Transaction ID: 576469396844',
    'Paid to Punjab National Bank 3266',
    '₹300',
    '04 Nov, 2026',
    '08:02 PM',
    'Received from ARJUN VITHAL KAMBAR',
    'UPI Transaction ID: 633633532467',
    'Paid to Punjab National Bank 3266',
    '₹200',
    '04 Nov, 2026',
    '08:04 PM',
    'Paid to Cake Mane',
    'UPI Transaction ID: 630868008737',
    'Paid by Punjab National Bank 3266',
    '₹30',
    '27 Nov, 2026',
    '03:35 AM',
    'Paid to UBER INDIA SYSTEMS PRIVATE LIMITED',
    'UPI Transaction ID: 669762308114',
    'Paid by Punjab National Bank 3266',
    '₹23.70',
  ];
  const res = P.analyzeBatch([{ name: 'gpay.pdf', kind: 'pdf', method: 'pdf-text', lines }], []);
  assert.strictEqual(res.sourceApp, 'Google Pay');
  assert.strictEqual(res.transactions.length, 4);
  assert.strictEqual(res.summary.creditCount, 2);
  assert.strictEqual(res.summary.totalIncome, 500);
  assert.strictEqual(res.summary.debitCount, 2);
  assert.strictEqual(res.summary.totalExpense, 53.7);
  assert.strictEqual(res.summary.netSavings, 446.3);
  assert.strictEqual(res.summary.reconciled, true);
  assert.strictEqual(res.summary.debitDiff, 0);
  assert.strictEqual(res.summary.creditDiff, 0);
});

// 13. Combined PhonePe (no stated total) + GPay (with Sent/Received totals) reconciles per-file cleanly
test('Reconciles combined PhonePe + GPay uploads per-file with zero false mismatch', () => {
  const ppLines = [
    'Transaction Statement for 8553466648',
    'Dec 24, 2026',
    '08:54 pm',
    'Paid to Prajwal S DEBIT ₹60',
    'Transaction ID T2612242054556457121219',
    'UTR No. 767176819123',
    'Paid by XXXXXX3266',
  ];
  const gpLines = [
    'Transaction statement period',
    '01 November 2026 - 30 November 2026',
    'Sent',
    '₹30',
    'Received',
    '₹300',
    '02 Nov, 2026',
    '08:35 AM',
    'Received from ARJUN V KAMBAR',
    'UPI Transaction ID: 576469396844',
    'Paid to Punjab National Bank 3266',
    '₹300',
    '04 Nov, 2026',
    '08:04 PM',
    'Paid to Cake Mane',
    'UPI Transaction ID: 630868008737',
    'Paid by Punjab National Bank 3266',
    '₹30',
  ];
  const res = P.analyzeBatch([
    { name: 'PhonePe.pdf', kind: 'pdf', method: 'pdf-text', lines: ppLines },
    { name: 'GPay.pdf', kind: 'pdf', method: 'pdf-text', lines: gpLines },
  ], []);
  assert.strictEqual(res.sourceApp, 'PhonePe & GPay');
  assert.strictEqual(res.transactions.length, 3);
  assert.strictEqual(res.summary.totalExpense, 90);
  assert.strictEqual(res.summary.totalIncome, 300);
  assert.strictEqual(res.summary.reconciled, true);
  assert.strictEqual(res.fileReconciliations.length, 1);
  assert.strictEqual(res.fileReconciliations[0].reconciled, true);
});

// 14. Real GPay OCR where ML Kit DROPS ₹ on integer amounts (fixes the "only ₹300" bug!)
test('Recovers all GPay integer amounts when ML Kit OCR drops ₹ symbol', () => {
  const lines = [
    'Transaction statement',
    'Transaction statement period',
    '01 November 2026 - 30 November 2026',
    'Sent',
    '3,559.70',
    'Received',
    '580 [GREEN_AMT]',
    'Date & time  |  Transaction details  |  Amount',
    '02 Nov, 2026  |  Received from ARJUN V KAMBAR  |  300 [GREEN_AMT]',
    '08:35 AM  |  UPI Transaction ID: 576469396844',
    'Paid to Punjab National Bank 3266',
    '02 Nov, 2026  |  Received from ARJUN V KAMBAR  |  r200 [GREEN_AMT]',
    '07:54 PM  |  UPI Transaction ID: 504019254132',
    'Paid to Punjab National Bank 3266',
    '02 Nov, 2026  |  Received from Ujwal R  |  ?80 [GREEN_AMT]',
    '08:29 PM  |  UPI Transaction ID: 667295527019',
    'Paid to Punjab National Bank 3266',
    '04 Nov, 2026  |  Paid to BMTC  |  6',
    '10:56 AM  |  UPI Transaction ID: 667430727053',
    'Paid by Punjab National Bank 3266',
    '04 Nov, 2026  |  Paid to Cake Mane  |  t30',
    '08:04 PM  |  UPI Transaction ID: 630868008737',
    'Paid by Punjab National Bank 3266',
    '26 Nov, 2026  |  Paid to MA ANITHA  |  3,500',
    '08:53 AM  |  UPI Transaction ID: 633046413652',
    'Paid by Punjab National Bank 3266',
    '27 Nov, 2026  |  Paid to UBER INDIA SYSTEMS PRIVATE LIMITED  |  23.70',
    '03:35 AM  |  UPI Transaction ID: 669762308114',
    'Paid by Punjab National Bank 3266',
  ];
  const res = P.analyzeBatch([{ name: 'gpay_ocr.pdf', kind: 'pdf', method: 'pdf-ocr', lines }], []);
  assert.strictEqual(res.sourceApp, 'Google Pay');
  assert.strictEqual(res.transactions.length, 7);
  assert.strictEqual(res.summary.creditCount, 3);
  assert.strictEqual(res.summary.totalIncome, 580);
  assert.strictEqual(res.summary.debitCount, 4);
  assert.strictEqual(res.summary.totalExpense, 3559.7);
  assert.strictEqual(res.summary.reconciled, true);
  assert.strictEqual(res.summary.debitDiff, 0);
  assert.strictEqual(res.summary.creditDiff, 0);
  assert.ok(!res.transactions.some(t => /GREEN_AMT/.test(t.party) || /GREEN_AMT/.test(t.evidence)), 'GREEN_AMT tag leaked!');
});

// 15. GPay Credit classification even when OCR mangles "Received from" (green ink + bank credit line)
test('Detects Credit via green ink and Paid to Bank settlement even when verb is mangled', () => {
  const lines = [
    '15 Nov, 2026  |  ARJUN VITHAL KAMBAR  |  1,500 [GREEN_AMT]',
    '08:10 AM  |  UPI Transaction ID: 245721634035',
    'Paid to Punjab National Bank 3266',
    '16 Nov, 2026  |  BMTC  |  18',
    '07:21 PM  |  UPI Transaction ID: 632080132493',
    'Paid by Punjab National Bank 3266',
  ];
  const res = P.analyzeBatch([{ name: 'gpay_mangled.pdf', kind: 'pdf', method: 'pdf-ocr', lines }], []);
  assert.strictEqual(res.transactions.length, 2);
  const cr = res.transactions.find(r => r.utr === '245721634035');
  const dr = res.transactions.find(r => r.utr === '632080132493');
  assert.strictEqual(cr.type, 'income');
  assert.strictEqual(cr.amount, 1500);
  assert.strictEqual(dr.type, 'expense');
  assert.strictEqual(dr.amount, 18);
  assert.strictEqual(dr.category, 'Commute & Transport');
});

// 16. Smart category separation: BMTC/Metro/KKRTC -> Transport vs SPMU/University -> Education vs SIP -> Savings
test('Distinguishes BMTC/Metro/KKRTC as Transport, SPMU University as Education, SIP as Savings', () => {
  const lines = [
    'Dec 14, 2026  |  Paid to KALYANA KARNATAKA ROAD TRANSPORT CORPORATION  |  DEBIT  |  ₹517  |  UTR No. 221353883745',
    'Dec 11, 2026  |  Paid to STATE PROJECT MONITORING UNIT UNIFIED AND UNIVERSITY COLLEGE  |  DEBIT  |  ₹3,087.36  |  UTR No. 384224458751',
    'Dec 09, 2026  |  Paid to BMRCL MADAVARA  |  DEBIT  |  ₹70  |  UTR No. 645035590067',
    'Dec 08, 2026  |  Paid to BMTC  |  DEBIT  |  ₹35  |  UTR No. 976138942694',
    'Dec 05, 2026  |  Paid to Zerodha Mutual Fund SIP  |  DEBIT  |  ₹2,000  |  UTR No. 976138949999',
  ];
  const res = P.analyzeBatch([{ name: 'smart_cat.pdf', kind: 'pdf', method: 'pdf-text', lines }], []);
  assert.strictEqual(res.transactions.length, 5);
  assert.strictEqual(res.transactions.find(r => r.utr === '221353883745').category, 'Commute & Transport');
  assert.strictEqual(res.transactions.find(r => r.utr === '384224458751').category, 'Education');
  assert.strictEqual(res.transactions.find(r => r.utr === '645035590067').category, 'Commute & Transport');
  assert.strictEqual(res.transactions.find(r => r.utr === '976138942694').category, 'Commute & Transport');
  assert.strictEqual(res.transactions.find(r => r.utr === '976138949999').intent, 'Savings');
  assert.strictEqual(res.summary.savingsTxTotal, 2000);
});

// 17. Top Senders (Credits) + Top Merchants (Debits) both populated cleanly
test('Populates both topSenders (Credits) and topMerchants (Debits)', () => {
  const lines = [
    '02 Nov, 2026  |  Received from ARJUN V KAMBAR  |  ₹300 [GREEN_AMT]  |  UPI Transaction ID: 576469396844',
    '04 Nov, 2026  |  Received from ARJUN V KAMBAR  |  ₹200 [GREEN_AMT]  |  UPI Transaction ID: 504019254132',
    '04 Nov, 2026  |  Paid to BMTC  |  ₹18  |  UPI Transaction ID: 667430727053',
  ];
  const res = P.analyzeBatch([{ name: 'senders.pdf', kind: 'pdf', method: 'pdf-ocr', lines }], []);
  assert.strictEqual(res.summary.topSenders.length, 1);
  assert.strictEqual(res.summary.topSenders[0].name, 'ARJUN V KAMBAR');
  assert.strictEqual(res.summary.topSenders[0].total, 500);
  assert.strictEqual(res.summary.topSenders[0].count, 2);
  assert.strictEqual(res.summary.topMerchants.length, 1);
  assert.strictEqual(res.summary.topMerchants[0].name, 'BMTC');
});

// 18. Horizontal 2-row GPay Page 1 header ("Transaction statement period | Sent | Received") + Hard Reconciliation Gate
test('Parses horizontal 2-row GPay Page 1 totals and flags OCR 2/7 inflation via hard gate', () => {
  const lines = [
    'Transaction statement period  |  Sent  |  Received',
    '01 November 2026 - 30 November 2026  |  ₹3,506.00  |  ₹3,600',
    'Date & time  |  Transaction details  |  Amount',
    '04 Nov, 2026  |  Paid to BMTC  |  76 [AMBIG_RUPEE_OCR]',
    '10:56 AM  |  UPI Transaction ID: 667430727053',
    'Paid by Punjab National Bank 3266',
    '26 Nov, 2026  |  Paid to MA ANITHA  |  23,500 [AMBIG_RUPEE_OCR]',
    '08:53 AM  |  UPI Transaction ID: 633046413652',
    'Paid by Punjab National Bank 3266',
    '26 Nov, 2026  |  Received from ARJUN VITHAL KAMBAR  |  23,600 [GREEN_AMT] [AMBIG_RUPEE_OCR]',
    '08:49 AM  |  UPI Transaction ID: 889054435941',
    'Paid to Punjab National Bank 3266',
  ];
  const res = P.analyzeBatch([{ name: 'ocr_inflated.pdf', kind: 'pdf', method: 'pdf-ocr', lines }], []);
  assert.strictEqual(res.statedDebits, 3506);
  assert.strictEqual(res.statedCredits, 3600);
  assert.strictEqual(res.summary.reconciled, false);
  assert.ok(res.summary.needsReviewCount >= 3, 'Hard gate must flag suspicious OCR rows');
  assert.ok(res.warnings.some(w => /Reconciliation mismatch/i.test(w)), 'Missing reconciliation warning');
});

// 19. Dedicated categories: Retail & Groceries vs Food & Snacks vs P2P Transfers vs Commute & Transport
test('Categorizes Retail & Groceries, Food & Snacks, P2P Transfers, and Commute & Transport accurately', () => {
  const lines = [
    '12 Nov, 2026  |  Paid to AVENUE SUPERMARTS LTD  |  ₹45',
    '12:55 PM  |  UPI Transaction ID: 668201509067',
    'Paid by Punjab National Bank 3266',
    '27 Nov, 2026  |  Paid to SHREE RAGAVENDRA PROVISION STORE  |  ₹5',
    '08:34 PM  |  UPI Transaction ID: 633116118007',
    'Paid by Punjab National Bank 3266',
    '15 Nov, 2026  |  Paid to SRI GURU KRUPA TIFFEN CENTER  |  ₹250',
    '08:15 AM  |  UPI Transaction ID: 668525690907',
    'Paid by Punjab National Bank 3266',
    '26 Nov, 2026  |  Paid to MA ANITHA  |  ₹3,500',
    '08:53 AM  |  UPI Transaction ID: 633046413652',
    'Paid by Punjab National Bank 3266',
    '04 Nov, 2026  |  Paid to Shreyas Gowda B N  |  ₹40',
    '09:15 PM  |  UPI Transaction ID: 630819226203',
    'Paid by Punjab National Bank 3266',
    '12 Nov, 2026  |  Paid to KUMARI JYOTI  |  ₹25',
    '08:26 PM  |  UPI Transaction ID: 668200246863',
    'Paid by Punjab National Bank 3266',
  ];
  const res = P.analyzeBatch([{ name: 'cats.pdf', kind: 'pdf', method: 'pdf-text', lines }], []);
  assert.strictEqual(res.transactions.find(r => r.utr === '668201509067').category, 'Retail & Groceries');
  assert.strictEqual(res.transactions.find(r => r.utr === '633116118007').category, 'Retail & Groceries');
  assert.strictEqual(res.transactions.find(r => r.utr === '668525690907').category, 'Food & Snacks');
  assert.strictEqual(res.transactions.find(r => r.utr === '633046413652').category, 'P2P Transfers');
  assert.strictEqual(res.transactions.find(r => r.utr === '630819226203').category, 'P2P Transfers');
  assert.strictEqual(res.transactions.find(r => r.utr === '668200246863').category, 'P2P Transfers');
  assert.ok(res.summary.outlierP2p && res.summary.outlierP2p.party === 'MA ANITHA');
  assert.strictEqual(res.summary.everydaySpend, 365);
});

// 20. UTR-anchored extraction recovers tightly packed rows + wrapped timestamp UTR
test('UTR-anchored extraction preserves tightly packed BMTC rows and wrapped timestamp UTR', () => {
  const lines = [
    '11 Nov, 2026  |  Paid to BMTC  |  ₹58',
    '09:34 AM  |  UPI Transaction ID: 668136740512',
    'Paid by Punjab National Bank 3266',
    '11 Nov, 2026  |  Paid to BMTC  |  ₹10',
    '11:00 AM  |  UPI Transaction ID: 668173134281',
    'Paid by Punjab National Bank 3266',
    '14 Nov, 2026  |  Paid to BMTC  |  ₹10',
    '02:44 PM  |  UPI Transaction ID: 631819843033',
    'Paid by Punjab National Bank 3266',
    '27 Nov, 2026  |  Received from GANGAMMA A K  |  ₹200',
    '01:17',
    'PM  |  UPI Transaction ID: 485393609921',
    'Paid to Punjab National Bank 3266',
  ];
  const res = P.analyzeBatch([{ name: 'packed.pdf', kind: 'pdf', method: 'pdf-text', lines }], []);
  assert.strictEqual(res.transactions.length, 4);
  assert.ok(res.transactions.every(r => /^\d{12}$/.test(r.utr)), 'Blank UTR detected!');
  const g = res.transactions.find(r => r.utr === '485393609921');
  assert.strictEqual(g.party, 'GANGAMMA A K');
  assert.strictEqual(g.type, 'income');
  assert.strictEqual(g.amount, 200);
  assert.ok(res.transactions.some(r => r.utr === '668173134281' && r.amount === 10));
  assert.ok(res.transactions.some(r => r.utr === '631819843033' && r.amount === 10));
});

console.log(`\nALL ${passed} STATEMENT PARSER TESTS PASSED`);
