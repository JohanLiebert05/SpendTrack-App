/* ==========================================================================
   SpendTrack Statement Parser — PhonePe, Google Pay (GPay) & UPI
   --------------------------------------------------------------------------
   Deterministic, evidence-grounded, zero-hallucination parser.
   - Every transaction traces back to verbatim raw lines from the PDF/image.
   - Never fabricates amounts, dates, or merchants; ambiguous entries are
     explicitly flagged with `confidence: 'needs-review'` + `reviewReasons`.
   - Failed, declined, pending, and self-transfer entries are isolated and
     excluded from spending/income totals by default.
   - Overlapping multi-screenshot uploads deduplicate cleanly via UTR /
     Transaction ID or exact (date + amount + type + party) fingerprint.
   - Optional PDF stated-total reconciliation verifies our math.
   ========================================================================== */
(function (global) {
  'use strict';

  const MONTHS = {
    jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3,
    apr: 4, april: 4, may: 5, jun: 6, june: 6, jul: 7, july: 7,
    aug: 8, august: 8, sep: 9, sept: 9, september: 9,
    oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
  };

  const CATEGORY_RULES = [
    { category: 'Bills & Utilities', re: /\b(rent|pg|hostel|electric|electricity|bescom|msedcl|tata power|power|water|bwssb|gas|indane|hp gas|bharat gas|cylinder|broadband|act fibernet|airtel|jio|vi |vodafone|bsnl|wifi|internet|recharge|postpaid|prepaid|bill|insurance|lic|emi|loan|mortgage|maintenance|fastag|municipal|property tax)\b/i },
    { category: 'Food',              re: /\b(swiggy|zomato|zepto|blinkit|instamart|bigbasket|dmart|more supermarket|reliance fresh|star bazaar|grocer|grocery|groceries|restaurant|cafe|coffee|starbucks|ccd|chai|tea|bakery|pizza|dominos|kfc|mcdonald|burger|subway|biryani|dosa|thali|mess|canteen|food|sweet|milk|nandini|amul|fruit|vegetable|dine|lunch|dinner|breakfast|snacks)\b/i },
    { category: 'Transport',         re: /\b(uber|ola|rapido|namma yatri|blusmart|indrive|cab|taxi|auto|rickshaw|metro|bmrc|dmrc|bmtc|ksrtc|redbus|abhibus|irctc|rail|train|bus|indigo|air india|spicejet|vistara|flight|petrol|diesel|fuel|hpcl|bpcl|ioc|indian oil|shell|ev charge|parking|toll|transit|commute)\b/i },
    { category: 'Shopping',          re: /\b(amazon|flipkart|myntra|ajio|nykaa|meesho|tatacliq|reliance digital|croma|apple|decathlon|ikea|zudio|westside|max fashion|h&m|zara|uniqlo|mall|shop|shopping|store|mart|electronics|shoes|clothes|fashion|watch|bag|gift|stationery|bazaar)\b/i },
    { category: 'Entertainment',     re: /\b(bookmyshow|pvr|inox|cinepolis|cinema|movie|netflix|spotify|prime|amazon prime|hotstar|jiohotstar|disney|youtube|apple music|sony liv|zee5|steam|playstation|xbox|gaming|game|concert|event|club|trip|hotel|oyorooms|oyo|airbnb|makemytrip|goibibo|agoda|resort|travel)\b/i },
    { category: 'Health',            re: /\b(apollo|medplus|1mg|tata 1mg|pharmeasy|netmeds|pharmacy|medical|chemist|medicine|hospital|manipal|fortis|max health|clinic|doctor|diagnostic|lal path|thyrocare|lab|dentist|eye|optical|lenskart|gym|cult|cult\.fit|fitness|yoga|protein|supplement|therapy)\b/i },
    { category: 'Education',         re: /\b(college|university|school|tuition|semester|exam|fees|fee|udemy|coursera|edx|upgrad|scaler|byjus|unacademy|pw|physicswallah|allen|coaching|book|books|kindle|xerox|print|stationery|course|workshop|certification)\b/i },
  ];

  const INCOME_RULES = [
    { category: 'Salary & Stipend',        re: /\b(salary|stipend|payroll|paycheck|wage|neft.*sal|ach.*sal)\b/i },
    { category: 'Freelance & Business',    re: /\b(freelance|client|consult|invoice|settlement|merchant|razorpay|stripe|payout)\b/i },
    { category: 'Investments & Dividends', re: /\b(dividend|interest|zerodha|groww|upstox|kuvera|mf|mutual fund|redemption|yield|fd|sip refund)\b/i },
    { category: 'Refund & Cashback',       re: /\b(refund|cashback|reward|reversal|reversed|reimburse|claim|return)\b/i },
    { category: 'Gift & Bonus',            re: /\b(gift|bonus|pocket money|allowance|dad|mom|father|mother|parents)\b/i },
  ];

  const FAILED_RE = /\b(failed|declined|unsuccessful|cancelled|canceled|payment failed|transaction failed)\b/i;
  const PENDING_RE = /\b(pending|processing|in progress|awaiting)\b/i;
  const SELF_TRANSFER_RE = /\b(self transfer|transfer to self|to self|own account|between my accounts|self account)\b/i;
  const SAVINGS_RE = /\b(sip|mutual fund|zerodha|groww|upstox|kuvera|smallcase|etf|ppf|nps|rd|fd|fixed deposit|gold|sovereign gold|emergency fund|savings)\b/i;

  const DEBIT_HINTS = /\b(paid to|sent to|debit(?:ed)?|payment to|bill paid|paid for|purchased|charged|money sent|transferred to|\bDR\b|-\s*(?:₹|Rs\.?|INR))/i;
  const CREDIT_HINTS = /\b(received from|credited|credit(?:ed)? to|refund(?:ed)?|cashback|money received|deposited|\bCR\b|\+\s*(?:₹|Rs\.?|INR))/i;

  function pad2(n) { return String(n).padStart(2, '0'); }

  function isValidYMD(y, m, d) {
    if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return false;
    if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return false;
    const dt = new Date(y, m - 1, d);
    return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
  }

  function toISO(y, m, d) {
    return `${y}-${pad2(m)}-${pad2(d)}`;
  }

  /**
   * Parse strict Indian/UPI dates from a text line.
   * Returns { iso, inferredYear, raw } or null.
   */
  function parseDateFromText(text) {
    const s = String(text || '');
    const now = new Date();
    const curY = now.getFullYear();

    // 1. YYYY-MM-DD
    let m = s.match(/\b(20\d{2})[-/](0?[1-9]|1[0-2])[-/](0?[1-9]|[12]\d|3[01])\b/);
    if (m) {
      const y = +m[1], mo = +m[2], d = +m[3];
      if (isValidYMD(y, mo, d)) return { iso: toISO(y, mo, d), inferredYear: false, raw: m[0] };
    }

    // 2. "Dec 21, 2026" or "December 21 2026"
    m = s.match(/\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s*(20\d{2})\b/i);
    if (m) {
      const mo = MONTHS[m[1].toLowerCase()], d = +m[2], y = +m[3];
      if (isValidYMD(y, mo, d)) return { iso: toISO(y, mo, d), inferredYear: false, raw: m[0] };
    }

    // 3. "21 Dec 2026" or "21 Dec, 2026" or "21-Dec-26"
    m = s.match(/\b(\d{1,2})(?:st|nd|rd|th)?[\s\-]+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?,?[\s\-]+(20\d{2}|\d{2})\b/i);
    if (m) {
      const d = +m[1], mo = MONTHS[m[2].toLowerCase()];
      let y = +m[3];
      if (y < 100) y += 2000;
      if (isValidYMD(y, mo, d)) return { iso: toISO(y, mo, d), inferredYear: false, raw: m[0] };
    }

    // 4. DD/MM/YYYY or DD-MM-YYYY (Indian convention)
    m = s.match(/\b(\d{1,2})[\/\-](\d{1,2})[\/\-](20\d{2}|\d{2})\b/);
    if (m) {
      const d = +m[1], mo = +m[2];
      let y = +m[3];
      if (y < 100) y += 2000;
      if (isValidYMD(y, mo, d)) return { iso: toISO(y, mo, d), inferredYear: false, raw: m[0] };
    }

    // 5. "Today" / "Yesterday" on history screenshots
    if (/\btoday\b/i.test(s)) {
      return { iso: toISO(now.getFullYear(), now.getMonth() + 1, now.getDate()), inferredYear: false, raw: 'Today' };
    }
    if (/\byesterday\b/i.test(s)) {
      const yd = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
      return { iso: toISO(yd.getFullYear(), yd.getMonth() + 1, yd.getDate()), inferredYear: false, raw: 'Yesterday' };
    }

    // 6. "21 Dec" or "Dec 21" (without year — flag inferredYear so user can double check)
    m = s.match(/\b(\d{1,2})\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/i);
    if (m) {
      const d = +m[1], mo = MONTHS[m[2].toLowerCase()];
      if (isValidYMD(curY, mo, d)) return { iso: toISO(curY, mo, d), inferredYear: true, raw: m[0] };
    }
    m = s.match(/\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{1,2})\b/i);
    if (m) {
      const mo = MONTHS[m[1].toLowerCase()], d = +m[2];
      if (isValidYMD(curY, mo, d)) return { iso: toISO(curY, mo, d), inferredYear: true, raw: m[0] };
    }

    return null;
  }

  /**
   * Parse currency amounts strictly. Prefers explicit currency symbols (₹ / Rs / INR / $),
   * handles Indian lakh/crore grouping (e.g. ₹1,25,000.50), rejects UTR/phone numbers.
   */
  function parseAmountFromLine(line) {
    const s = String(line || '');
    // Zero-hallucination guard: reject currency amounts corrupted with OCR letters (e.g., ₹1O0.00)
    if (/(?:₹|Rs\.?|INR|â‚¹)\s*[0-9,]*[OoIl][0-9,OoIl]*(?:\.[0-9OoIl]{1,2})?(?=\s|$|\|)/i.test(s)) {
      return { amount: 0, sign: '', explicit: false, ocrAmbiguous: true, raw: s.trim() };
    }
    const explicitRe = /([+\-−])?\s*(?:₹|Rs\.?|INR|â‚¹)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)(?![A-Za-z0-9])\s*([+\-]|DR|CR)?/i;
    let m = s.match(explicitRe);
    if (m) {
      const val = parseFloat(m[2].replace(/,/g, ''));
      if (Number.isFinite(val) && val > 0 && val <= 100000000) {
        const sign = (m[1] === '-' || m[1] === '−' || m[3] === '-' || /^DR$/i.test(m[3] || '')) ? 'DR'
          : (m[1] === '+' || m[3] === '+' || /^CR$/i.test(m[3] || '')) ? 'CR' : '';
        return { amount: Math.round(val * 100) / 100, sign, explicit: true, raw: m[0].trim() };
      }
    }

    // OCR sometimes drops ₹ or reads it as "2" / "?" before a decimal amount right after DEBIT/CREDIT or "|"
    const colMatches = [...s.matchAll(/([+\-−])?\s*(?:[₹?]\s*)?(\d{1,3}(?:,\d{2,3})*\.\d{2}|\d+\.\d{2})\s*(DR|CR)?/gi)];
    for (const cm of colMatches) {
      const rawNum = cm[2].replace(/,/g, '');
      const val = parseFloat(rawNum);
      if (Number.isFinite(val) && val > 0 && val <= 100000000) {
        const sign = (cm[1] === '-' || cm[1] === '−' || /^DR$/i.test(cm[3] || '')) ? 'DR'
          : (cm[1] === '+' || /^CR$/i.test(cm[3] || '')) ? 'CR' : '';
        return { amount: Math.round(val * 100) / 100, sign, explicit: false, raw: cm[0].trim() };
      }
    }

    // Check for OCR typo where ₹ followed by O/o instead of 0
    if (/(?:₹|Rs\.?|INR)\s*[0-9,]*[Oo][0-9.,]*/i.test(s)) {
      return { amount: 0, sign: '', explicit: false, ocrAmbiguous: true, raw: s.trim() };
    }
    return null;
  }

  function detectSourceApp(fullText) {
    const t = String(fullText || '');
    const ppScore = (t.match(/\b(PhonePe|Transaction Statement|UTR No\.?|T2\d{18,22}|Debited from XX)\b/gi) || []).length;
    const gpScore = (t.match(/\b(Google Pay|GPay|UPI transaction ID|Google transaction ID|Transaction statement provided by Google)\b/gi) || []).length;
    if (ppScore > gpScore && ppScore >= 1) return 'PhonePe';
    if (gpScore >= 1) return 'Google Pay';
    if (/\b(UPI|UTR|IMPS|NEFT)\b/i.test(t)) return 'UPI Statement';
    return 'Statement';
  }

  function detectStatedTotals(fullText) {
    const t = String(fullText || '');
    let statedDebits = null;
    let statedCredits = null;
    const dRe = /(?:total\s+(?:debits?|debited|spent|sent|paid|outflow))\s*[:\-|]?\s*(?:₹|Rs\.?|INR)?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i;
    const cRe = /(?:total\s+(?:credits?|credited|received|inflow))\s*[:\-|]?\s*(?:₹|Rs\.?|INR)?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i;
    const dm = t.match(dRe);
    if (dm) statedDebits = parseFloat(dm[1].replace(/,/g, ''));
    const cm = t.match(cRe);
    if (cm) statedCredits = parseFloat(cm[1].replace(/,/g, ''));
    return {
      statedDebits: Number.isFinite(statedDebits) ? statedDebits : null,
      statedCredits: Number.isFinite(statedCredits) ? statedCredits : null,
    };
  }

  function classifyCategory(party, rawContext, isCredit) {
    const text = `${party || ''} ${rawContext || ''}`;
    if (isCredit) {
      for (const r of INCOME_RULES) if (r.re.test(text)) return r.category;
      return 'Other Income';
    }
    for (const r of CATEGORY_RULES) if (r.re.test(text)) return r.category;
    return 'Other';
  }

  function inferIntent(party, category, rawContext) {
    const s = `${party || ''} ${category || ''} ${rawContext || ''}`;
    if (SAVINGS_RE.test(s)) return 'Savings';
    if (['Bills & Utilities', 'Health', 'Education', 'Transport'].includes(category)) return 'Need';
    if (category === 'Food' && /\b(grocer|bigbasket|dmart|zepto|blinkit|instamart|milk|vegetable|fruit|mess)\b/i.test(s)) return 'Need';
    return 'Want';
  }

  function cleanParty(str) {
    return String(str || '')
      .replace(/^(?:paid to|sent to|received from|payment to|transfer to|money sent to|money received from|to:|from:|to\s+|from\s+)\s*/i, '')
      .replace(/\s*\|\s*.*$/, '')
      .replace(/\s*(?:UPI ID|UTR|Transaction ID|Debited from|Credited to|Ref\s*No\.?).*$/i, '')
      .replace(/\s{2,}/g, ' ')
      .replace(/^[:\-–—.,|]+|[:\-–—.,|]+$/g, '')
      .trim()
      .slice(0, 64);
  }

  function extractId(text, re) {
    const m = String(text || '').match(re);
    return m ? m[1].trim() : '';
  }

  function isNoiseLine(line) {
    const s = line.trim();
    if (!s || s.length < 2) return true;
    if (/^---\s*PAGE\s+\d+\s*---$/i.test(s)) return true;
    if (/^page\s+\d+\s+of\s+\d+$/i.test(s)) return true;
    if (/^(date\s*\|\s*transaction|transaction details\s*\||disclaimer:|this is a system generated|terms & conditions|powered by|customer support|help & support)/i.test(s)) return true;
    if (/^\d{1,2}:\d{2}\s*(?:am|pm)?$/i.test(s)) return true;
    return false;
  }

  function parseCsvIfStructured(fileObj) {
    const lines = (fileObj.lines || []).filter(Boolean);
    if (lines.length < 2) return null;
    const header = lines[0].toLowerCase();
    if (!header.includes(',') || !(header.includes('amount') || header.includes('debit') || header.includes('credit'))) return null;

    const splitCsv = (row) => {
      const out = [];
      let cur = '', inQ = false;
      for (let i = 0; i < row.length; i++) {
        const ch = row[i];
        if (ch === '"') {
          if (inQ && row[i + 1] === '"') { cur += '"'; i++; } else inQ = !inQ;
        } else if (ch === ',' && !inQ) {
          out.push(cur.trim()); cur = '';
        } else cur += ch;
      }
      out.push(cur.trim());
      return out;
    };

    const cols = splitCsv(lines[0]).map(c => c.toLowerCase());
    const idxDate = cols.findIndex(c => c.includes('date'));
    const idxAmt = cols.findIndex(c => c.includes('amount'));
    const idxDebit = cols.findIndex(c => c.includes('debit') || c.includes('withdraw'));
    const idxCredit = cols.findIndex(c => c.includes('credit') || c.includes('deposit'));
    const idxType = cols.findIndex(c => c.includes('type'));
    const idxParty = cols.findIndex(c => c.includes('detail') || c.includes('desc') || c.includes('note') || c.includes('merchant') || c.includes('party') || c.includes('narration'));
    const idxUtr = cols.findIndex(c => c.includes('utr') || c.includes('ref') || c.includes('transaction id'));

    if (idxDate === -1 || (idxAmt === -1 && idxDebit === -1 && idxCredit === -1)) return null;

    const items = [];
    for (let i = 1; i < lines.length; i++) {
      const r = splitCsv(lines[i]);
      if (r.length < 2) continue;
      const d = parseDateFromText(r[idxDate] || '');
      let amount = 0, isCredit = false;
      if (idxDebit !== -1 && idxCredit !== -1) {
        const dr = parseFloat((r[idxDebit] || '').replace(/[₹Rs.,\s]/gi, (m) => m === '.' ? '.' : ''));
        const cr = parseFloat((r[idxCredit] || '').replace(/[₹Rs.,\s]/gi, (m) => m === '.' ? '.' : ''));
        if (Number.isFinite(cr) && cr > 0) { amount = cr; isCredit = true; }
        else if (Number.isFinite(dr) && dr > 0) { amount = dr; isCredit = false; }
      } else if (idxAmt !== -1) {
        const rawA = r[idxAmt] || '';
        const pa = parseAmountFromLine(rawA) || { amount: parseFloat(rawA.replace(/[₹,\s]/g, '')) || 0, sign: '' };
        amount = pa.amount;
        const typeStr = idxType !== -1 ? (r[idxType] || '') : '';
        isCredit = pa.sign === 'CR' || /credit|income|cr\b/i.test(typeStr);
      }
      if (!amount || amount <= 0) continue;
      const party = cleanParty(idxParty !== -1 ? r[idxParty] : '') || (isCredit ? 'Received payment' : 'Payment');
      const rawLine = lines[i];
      const isFailed = FAILED_RE.test(rawLine);
      const isPending = !isFailed && PENDING_RE.test(rawLine);
      const isSelf = SELF_TRANSFER_RE.test(rawLine);
      const reasons = [];
      if (!d) reasons.push('Missing date');
      if (d && d.inferredYear) reasons.push('Year assumed from current year');
      items.push({
        id: `stmt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        date: d ? d.iso : '',
        amount: Math.round(amount * 100) / 100,
        type: isCredit ? 'income' : 'expense',
        party,
        category: classifyCategory(party, rawLine, isCredit),
        intent: isCredit ? 'Income' : inferIntent(party, classifyCategory(party, rawLine, isCredit), rawLine),
        utr: idxUtr !== -1 ? (r[idxUtr] || '').trim() : '',
        account: '',
        sourceApp: detectSourceApp(header + ' ' + rawLine),
        sourceFile: fileObj.name || 'statement.csv',
        sourceMethod: fileObj.method || 'csv',
        status: isFailed ? 'FAILED' : isPending ? 'PENDING' : isSelf ? 'SELF_TRANSFER' : 'SUCCESS',
        include: !(isFailed || isPending || isSelf),
        confidence: (!d || (d && d.inferredYear)) ? 'needs-review' : 'high',
        reviewReasons: reasons,
        evidence: rawLine,
      });
    }
    return items.length ? items : null;
  }

  /**
   * Core zero-hallucination block parser for PhonePe & Google Pay PDFs and Screenshots.
   */
  function parseLinesToTransactions(fileObj, defaultApp) {
    const rawLines = (fileObj.lines || []).map(l => String(l || '').trim()).filter(l => !isNoiseLine(l));
    const fullText = rawLines.join('\n');
    const sourceApp = defaultApp || detectSourceApp(fullText);

    // 1. Check structured CSV first
    if ((fileObj.name || '').toLowerCase().endsWith('.csv') || fileObj.kind === 'csv') {
      const csvRows = parseCsvIfStructured(fileObj);
      if (csvRows) return { transactions: csvRows, sourceApp, stated: detectStatedTotals(fullText), warnings: [] };
    }

    const transactions = [];
    const warnings = [];

    // 2. Check if this looks like a SINGLE-TRANSACTION success receipt screenshot
    const isSingleReceipt = (
      rawLines.length <= 28 &&
      /\b(payment successful|paid successfully|transaction successful|sent successfully|received successfully)\b/i.test(fullText) &&
      (fullText.match(/\b(paid to|received from|sent to)\b/gi) || []).length <= 2
    );
    if (isSingleReceipt) {
      const amtInfo = parseAmountFromLine(fullText);
      const dateInfo = parseDateFromText(fullText);
      if (amtInfo && amtInfo.amount > 0) {
        const isCredit = CREDIT_HINTS.test(fullText) && !/\bpaid to\b/i.test(fullText);
        const partyMatch = fullText.match(/(?:paid to|sent to|received from|to|from)\s+([^\n|]+)/i);
        const party = cleanParty(partyMatch ? partyMatch[1] : '') || (isCredit ? 'Sender' : 'Merchant');
        const utr = extractId(fullText, /(?:UTR(?:\s*No\.?)?|UPI\s*transaction\s*ID|Transaction\s*ID)\s*[:#\-]?\s*([A-Z0-9]{10,28})/i);
        const acct = extractId(fullText, /(?:debited from|credited to|paid using|bank)\s*[:#\-]?\s*([A-Za-z0-9\s*X]{4,24})/i);
        const isFailed = FAILED_RE.test(fullText);
        const isPending = !isFailed && PENDING_RE.test(fullText);
        const isSelf = SELF_TRANSFER_RE.test(fullText);
        const reasons = [];
        if (!dateInfo) reasons.push('Date not visible on receipt');
        if (dateInfo && dateInfo.inferredYear) reasons.push('Year assumed from current year');
        const cat = classifyCategory(party, fullText, isCredit);
        transactions.push({
          id: `stmt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          date: dateInfo ? dateInfo.iso : '',
          amount: amtInfo.amount,
          type: isCredit ? 'income' : 'expense',
          party,
          category: cat,
          intent: isCredit ? 'Income' : inferIntent(party, cat, fullText),
          utr,
          account: acct,
          sourceApp,
          sourceFile: fileObj.name || 'receipt',
          sourceMethod: fileObj.method || 'image-ocr',
          status: isFailed ? 'FAILED' : isPending ? 'PENDING' : isSelf ? 'SELF_TRANSFER' : 'SUCCESS',
          include: !(isFailed || isPending || isSelf),
          confidence: reasons.length ? 'needs-review' : 'high',
          reviewReasons: reasons,
          evidence: rawLines.slice(0, 8).join(' / '),
        });
        return { transactions, sourceApp, stated: detectStatedTotals(fullText), warnings };
      }
    }

    // 3. Segment multi-transaction statements & history screenshots into verbatim blocks
    const blocks = [];
    let current = [];
    const startTriggerRe = /^(?:paid to|received from|sent to|payment to|transfer to|self transfer|money sent|money received|refund from)/i;
    const footerSummaryRe = /^(?:total\s+(?:debits?|debited|credits?|credited|spent|received|sent|inflow|outflow)|opening balance|closing balance|statement summary|summary)\b/i;

    for (let i = 0; i < rawLines.length; i++) {
      const line = rawLines[i];
      if (footerSummaryRe.test(line)) {
        if (current.length) { blocks.push(current); current = []; }
        continue;
      }
      const hasDate = !!parseDateFromText(line);
      const hasAmt = !!parseAmountFromLine(line);
      const startsParty = startTriggerRe.test(line);

      // Single-line tabular transaction (GPay PDF or compact row containing both date + amount)
      if (hasDate && hasAmt && (line.includes('|') || line.length >= 24)) {
        if (current.length) { blocks.push(current); current = []; }
        blocks.push([line]);
        continue;
      }

      // Start new card block when a new date header arrives and current block already has an amount
      const currentHasAmt = current.some(l => !!parseAmountFromLine(l));
      const currentHasParty = current.some(l => startTriggerRe.test(l));
      if (hasDate && current.length >= 2 && (currentHasAmt || currentHasParty)) {
        blocks.push(current);
        current = [line];
        continue;
      }

      // Start new card block when a new "Paid to" / "Received from" appears and previous card already has an amount
      if (startsParty && currentHasAmt) {
        blocks.push(current);
        current = [line];
        continue;
      }

      current.push(line);
    }
    if (current.length) blocks.push(current);

    // 4. Parse each verbatim block strictly without guessing
    let carriedDate = null;
    for (const blk of blocks) {
      const blockText = blk.join(' \n ');
      // Skip pure header/summary blocks that mention "Total Debited" / "Statement Period"
      if (/\b(total\s+(?:debits?|debited|credits?|credited|spent|received|sent)|opening balance|closing balance|statement for|transaction statement for)\b/i.test(blockText) &&
          !startTriggerRe.test(blockText)) {
        continue;
      }

      // Find explicit amount(s) inside this block
      let amtInfo = null;
      for (const ln of blk) {
        const cand = parseAmountFromLine(ln);
        if (cand && (cand.amount > 0 || cand.ocrAmbiguous)) {
          // Prefer explicit currency-symbol match
          if (!amtInfo || (cand.explicit && !amtInfo.explicit)) amtInfo = cand;
        }
      }
      if (!amtInfo) continue;
      if (amtInfo.ocrAmbiguous) {
        warnings.push(`Skipped unreadable amount in line: "${amtInfo.raw}"`);
        continue;
      }

      // Find date inside block, or inherit only if immediately adjacent card in same screenshot
      let dateInfo = null;
      for (const ln of blk) {
        const d = parseDateFromText(ln);
        if (d) { dateInfo = d; break; }
      }
      let inheritedDate = false;
      if (!dateInfo && carriedDate && carriedDate.iso) {
        dateInfo = carriedDate;
        inheritedDate = true;
      } else if (dateInfo) {
        carriedDate = dateInfo;
      }

      // Direction: strict precedence (explicit DR/CR token > DEBIT/CREDIT word > Paid/Received verb)
      let isCredit = false;
      let directionClear = false;
      if (amtInfo.sign === 'CR') { isCredit = true; directionClear = true; }
      else if (amtInfo.sign === 'DR') { isCredit = false; directionClear = true; }
      else if (/\bCREDIT\b/i.test(blockText) && !/\bDEBIT\b/i.test(blockText)) { isCredit = true; directionClear = true; }
      else if (/\bDEBIT\b/i.test(blockText) && !/\bCREDIT\b/i.test(blockText)) { isCredit = false; directionClear = true; }
      else if (CREDIT_HINTS.test(blockText) && !/\bpaid to\b/i.test(blockText)) { isCredit = true; directionClear = true; }
      else if (DEBIT_HINTS.test(blockText)) { isCredit = false; directionClear = true; }

      // Extract exact party / merchant name
      let party = '';
      for (const ln of blk) {
        if (startTriggerRe.test(ln)) {
          party = cleanParty(ln);
          if (party) break;
        }
      }
      if (!party) {
        // Fallback: pick first non-date, non-meta, non-amount segment
        for (const ln of blk) {
          const segs = ln.split('|').map(x => x.trim()).filter(Boolean);
          for (const seg of segs) {
            if (parseDateFromText(seg)) continue;
            if (/^(DEBIT|CREDIT|SUCCESS|COMPLETED|FAILED|PENDING|UTR|Transaction ID|UPI|Debited from|Credited to)/i.test(seg)) continue;
            if (/^[+\-−]?\s*(?:₹|Rs\.?|INR)?\s*[\d,]+(?:\.\d{1,2})?$/i.test(seg)) continue;
            const c = cleanParty(seg);
            if (c.length >= 2 && /[A-Za-z]/.test(c)) { party = c; break; }
          }
          if (party) break;
        }
      }
      if (!party) party = isCredit ? 'Received payment' : 'Payment';

      const utr = extractId(blockText, /(?:UTR(?:\s*No\.?)?|UPI\s*transaction\s*ID|Google\s*transaction\s*ID|Ref(?:\s*No\.?)?)\s*[:#\-]?\s*([A-Z0-9]{10,28})/i)
        || extractId(blockText, /(?:Transaction\s*ID)\s*[:#\-]?\s*([A-Z0-9]{10,28})/i);
      const acct = extractId(blockText, /(?:Debited from|Credited to|Account|Bank)\s*[:#\-]?\s*([A-Za-z0-9\s*X]{3,24})/i);

      const isFailed = FAILED_RE.test(blockText);
      const isPending = !isFailed && PENDING_RE.test(blockText);
      const isSelf = SELF_TRANSFER_RE.test(blockText);

      const reasons = [];
      if (!dateInfo) reasons.push('Date missing — please enter');
      else if (dateInfo.inferredYear) reasons.push('Year assumed from current year');
      else if (inheritedDate) reasons.push('Date inherited from row above');
      if (!amtInfo.explicit) reasons.push('Currency symbol missing — verify amount');
      if (!directionClear) reasons.push('Debit/Credit ambiguous — verify type');

      const category = classifyCategory(party, blockText, isCredit);
      transactions.push({
        id: `stmt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        date: dateInfo ? dateInfo.iso : '',
        amount: amtInfo.amount,
        type: isCredit ? 'income' : 'expense',
        party,
        category,
        intent: isCredit ? 'Income' : inferIntent(party, category, blockText),
        utr,
        account: acct,
        sourceApp,
        sourceFile: fileObj.name || 'statement',
        sourceMethod: fileObj.method || 'text',
        status: isFailed ? 'FAILED' : isPending ? 'PENDING' : isSelf ? 'SELF_TRANSFER' : 'SUCCESS',
        include: !(isFailed || isPending || isSelf),
        confidence: reasons.length === 0 ? 'high' : (reasons.length === 1 && !reasons[0].includes('missing') && !reasons[0].includes('ambiguous') ? 'medium' : 'needs-review'),
        reviewReasons: reasons,
        evidence: blk.join(' | ').slice(0, 260),
      });
    }

    return { transactions, sourceApp, stated: detectStatedTotals(fullText), warnings };
  }

  /**
   * Analyze a full batch of extracted files (deduplicate overlapping screenshots,
   * exclude failed/pending/self-transfer rows from totals, reconcile stated totals).
   */
  function analyzeBatch(extractedFiles, existingLedger) {
    const allRows = [];
    const warnings = [];
    const sourceApps = new Set();
    let statedDebits = null;
    let statedCredits = null;
    const fileSummaries = [];

    for (const f of extractedFiles || []) {
      if (f.error) {
        warnings.push(`${f.name || 'File'}: ${f.error}`);
        fileSummaries.push({ name: f.name || 'file', method: f.method || 'error', pages: f.pages || 0, found: 0, error: f.error });
        continue;
      }
      const parsed = parseLinesToTransactions(f);
      sourceApps.add(parsed.sourceApp);
      if (parsed.stated.statedDebits !== null) statedDebits = parsed.stated.statedDebits;
      if (parsed.stated.statedCredits !== null) statedCredits = parsed.stated.statedCredits;
      warnings.push(...parsed.warnings);
      allRows.push(...parsed.transactions);
      fileSummaries.push({
        name: f.name || 'file',
        method: f.method || 'text',
        pages: f.pages || 1,
        found: parsed.transactions.length,
        sourceApp: parsed.sourceApp,
      });
    }

    // Deduplicate across overlapping screenshots AND detect matches already inside existing SpendTrack ledger
    const seenUtr = new Set();
    const seenKey = new Set();
    const existingKeys = new Set();
    for (const e of existingLedger || []) {
      if (!e || !e.date || !e.amount) continue;
      if (e.utr) existingKeys.add('UTR:' + String(e.utr).toUpperCase());
      existingKeys.add(`${e.date}|${Number(e.amount).toFixed(2)}|${e.type || 'expense'}|${String(e.note || '').toLowerCase().trim().slice(0, 20)}`);
    }

    let duplicatesSkipped = 0;
    const deduped = [];
    for (const row of allRows) {
      const utrKey = row.utr ? 'UTR:' + row.utr.toUpperCase() : '';
      const fpKey = `${row.date}|${row.amount.toFixed(2)}|${row.type}|${row.party.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 18)}`;

      if ((utrKey && seenUtr.has(utrKey)) || (row.date && seenKey.has(fpKey))) {
        duplicatesSkipped++;
        row.status = 'DUPLICATE';
        row.include = false;
        row.reviewReasons = [...(row.reviewReasons || []), 'Duplicate across uploaded files'];
        continue;
      }
      if (utrKey) seenUtr.add(utrKey);
      if (row.date) seenKey.add(fpKey);

      const existsInLedger = (utrKey && existingKeys.has(utrKey));
      if (existsInLedger) {
        row.include = false;
        row.reviewReasons = [...(row.reviewReasons || []), 'Already in your SpendTrack ledger'];
      }
      deduped.push(row);
    }

    // Sort newest first (undated rows pinned top for immediate review)
    deduped.sort((a, b) => {
      if (!a.date && b.date) return -1;
      if (a.date && !b.date) return 1;
      return b.date.localeCompare(a.date);
    });

    const summary = summarizeRows(deduped, { statedDebits, statedCredits, duplicatesSkipped });
    return {
      sourceApp: sourceApps.size === 1 ? [...sourceApps][0] : (sourceApps.size > 1 ? 'PhonePe & GPay' : 'Statement'),
      fileSummaries,
      warnings,
      transactions: deduped,
      summary,
      statedDebits,
      statedCredits,
      duplicatesSkipped,
    };
  }

  function summarizeRows(rows, meta = {}) {
    let totalExpense = 0;
    let totalIncome = 0;
    let debitCount = 0;
    let creditCount = 0;
    let failedCount = 0;
    let pendingCount = 0;
    let selfTransferCount = 0;
    let needsReviewCount = 0;
    let needsTotal = 0;
    let wantsTotal = 0;
    let savingsTxTotal = 0;

    const catMap = new Map();
    const merchantMap = new Map();
    const dayMap = new Map();
    const dates = [];

    for (const r of rows) {
      if (r.status === 'FAILED') failedCount++;
      if (r.status === 'PENDING') pendingCount++;
      if (r.status === 'SELF_TRANSFER') selfTransferCount++;
      if (r.confidence === 'needs-review') needsReviewCount++;
      if (!r.include) continue;

      if (r.date) dates.push(r.date);
      if (r.type === 'income') {
        totalIncome += r.amount;
        creditCount++;
      } else {
        totalExpense += r.amount;
        debitCount++;
        catMap.set(r.category, (catMap.get(r.category) || 0) + r.amount);
        const mk = r.party || 'Unknown';
        const prevM = merchantMap.get(mk) || { name: mk, total: 0, count: 0, category: r.category };
        prevM.total += r.amount;
        prevM.count += 1;
        merchantMap.set(mk, prevM);
        if (r.date) dayMap.set(r.date, (dayMap.get(r.date) || 0) + r.amount);

        if (r.intent === 'Savings') savingsTxTotal += r.amount;
        else if (r.intent === 'Need') needsTotal += r.amount;
        else wantsTotal += r.amount;
      }
    }

    dates.sort();
    const netSavings = totalIncome - totalExpense;
    const savingsRate = totalIncome > 0 ? Math.round(((totalIncome - totalExpense) / totalIncome) * 100) : null;
    const categories = [...catMap.entries()].map(([name, total]) => ({
      name,
      total: Math.round(total * 100) / 100,
      share: totalExpense > 0 ? (total / totalExpense) * 100 : 0,
    })).sort((a, b) => b.total - a.total);
    const topMerchants = [...merchantMap.values()].sort((a, b) => b.total - a.total).slice(0, 8);

    let peakDay = null;
    for (const [date, total] of dayMap.entries()) {
      if (!peakDay || total > peakDay.total) peakDay = { date, total };
    }

    const daySpan = dates.length >= 2
      ? Math.max(1, Math.round((new Date(dates[dates.length - 1]) - new Date(dates[0])) / 86400000) + 1)
      : Math.max(1, dayMap.size || 1);

    const debitDiff = meta.statedDebits != null ? Math.round((totalExpense - meta.statedDebits) * 100) / 100 : null;
    const creditDiff = meta.statedCredits != null ? Math.round((totalIncome - meta.statedCredits) * 100) / 100 : null;
    const reconciled = (debitDiff == null || Math.abs(debitDiff) < 0.05) && (creditDiff == null || Math.abs(creditDiff) < 0.05);

    return {
      totalExpense: Math.round(totalExpense * 100) / 100,
      totalIncome: Math.round(totalIncome * 100) / 100,
      netSavings: Math.round(netSavings * 100) / 100,
      savingsRate,
      debitCount,
      creditCount,
      includedCount: debitCount + creditCount,
      failedCount,
      pendingCount,
      selfTransferCount,
      needsReviewCount,
      duplicatesSkipped: meta.duplicatesSkipped || 0,
      needsTotal: Math.round(needsTotal * 100) / 100,
      wantsTotal: Math.round(wantsTotal * 100) / 100,
      savingsTxTotal: Math.round(savingsTxTotal * 100) / 100,
      dateFrom: dates[0] || '',
      dateTo: dates[dates.length - 1] || '',
      daySpan,
      avgDailySpend: Math.round((totalExpense / daySpan) * 100) / 100,
      peakDay,
      categories,
      topMerchants,
      statedDebits: meta.statedDebits ?? null,
      statedCredits: meta.statedCredits ?? null,
      debitDiff,
      creditDiff,
      reconciled,
    };
  }

  /**
   * Pure browser-side PDF FlateDecode text extractor fallback (for Web / standalone HTML).
   * Uses native DecompressionStream('deflate') when available; zero external dependencies.
   */
  async function extractPdfTextInBrowser(arrayBuffer) {
    const bytes = new Uint8Array(arrayBuffer);
    const latin = new TextDecoder('iso-8859-1').decode(bytes);
    if (!latin.slice(0, 1024).includes('%PDF')) {
      throw new Error('Selected file is not a valid PDF document.');
    }
    if (/\/Encrypt\s+\d+\s+\d+\s+R|\/Encrypt\s*<</.test(latin)) {
      throw new Error('This PDF is password-protected. Unlock it first or upload screenshots inside the Android app.');
    }

    const decodedStreams = [];
    let pos = 0;
    while (pos < latin.length) {
      const sStart = latin.indexOf('stream', pos);
      if (sStart === -1) break;
      if (sStart >= 3 && latin.slice(sStart - 3, sStart) === 'end') { pos = sStart + 6; continue; }
      let dStart = sStart + 6;
      if (latin[dStart] === '\r') dStart++;
      if (latin[dStart] === '\n') dStart++;
      const sEnd = latin.indexOf('endstream', dStart);
      if (sEnd === -1) break;
      let dEnd = sEnd;
      if (dEnd > dStart && latin[dEnd - 1] === '\n') dEnd--;
      if (dEnd > dStart && latin[dEnd - 1] === '\r') dEnd--;

      const dictWin = latin.slice(Math.max(0, sStart - 260), sStart);
      const slice = bytes.slice(dStart, Math.max(dStart, dEnd));
      if (dictWin.includes('/FlateDecode') && typeof DecompressionStream !== 'undefined') {
        try {
          const ds = new DecompressionStream('deflate');
          const writer = ds.writable.getWriter();
          writer.write(slice);
          writer.close();
          const buf = await new Response(ds.readable).arrayBuffer();
          decodedStreams.push(new TextDecoder('iso-8859-1').decode(buf));
        } catch (_e) {
          decodedStreams.push(new TextDecoder('iso-8859-1').decode(slice));
        }
      } else {
        decodedStreams.push(new TextDecoder('iso-8859-1').decode(slice));
      }
      pos = sEnd + 9;
    }

    const cmap = new Map();
    for (const st of decodedStreams) {
      if (st.includes('beginbfchar')) {
        for (const cb of st.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
          for (const m of cb[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
            cmap.set(parseInt(m[1], 16), String.fromCharCode(...(m[2].match(/.{1,4}/g) || []).map(h => parseInt(h, 16))));
          }
        }
      }
      if (st.includes('beginbfrange')) {
        for (const rb of st.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
          for (const m of rb[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
            const s = parseInt(m[1], 16), e = parseInt(m[2], 16);
            let dst = parseInt(m[3], 16);
            if (e - s <= 1024) for (let c = s; c <= e; c++) cmap.set(c, String.fromCharCode(dst++));
          }
        }
      }
    }

    const decodeHex = (hex) => {
      const clean = hex.replace(/\s+/g, '');
      const step = cmap.size && clean.length % 4 === 0 ? 4 : 2;
      let out = '';
      for (let i = 0; i + step <= clean.length; i += step) {
        const code = parseInt(clean.slice(i, i + step), 16);
        out += cmap.has(code) ? cmap.get(code) : (code >= 32 && code <= 126 ? String.fromCharCode(code) : '');
      }
      return out;
    };

    const lines = [];
    for (const st of decodedStreams) {
      if (!st.includes('BT') || !st.includes('ET')) continue;
      for (const bt of st.matchAll(/BT([\s\S]*?)ET/g)) {
        let line = '';
        for (const op of bt[1].matchAll(/(\((?:\\.|[^\\)])*\)|<[0-9A-Fa-f\s]+>|\[(?:\((?:\\.|[^\\)])*\)|<[0-9A-Fa-f\s]+>|-?\d+(?:\.\d+)?|\s)*\])\s*(Tj|TJ|'|" )|(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(Td|TD)|T\*/g)) {
          const oper = op[2];
          if (oper) {
            const tok = op[1].trim();
            if (tok.startsWith('(')) line += tok.slice(1, -1).replace(/\\([()\\])/g, '$1');
            else if (tok.startsWith('<')) line += decodeHex(tok.slice(1, -1));
            else if (tok.startsWith('[')) {
              for (const im of tok.slice(1, -1).matchAll(/\((?:\\.|[^\\)])*\)|<[0-9A-Fa-f\s]+>|-?\d+(?:\.\d+)?/g)) {
                const v = im[0];
                if (v.startsWith('(')) line += v.slice(1, -1).replace(/\\([()\\])/g, '$1');
                else if (v.startsWith('<')) line += decodeHex(v.slice(1, -1));
                else if (parseFloat(v) < -180 && line && !line.endsWith(' ')) line += ' ';
              }
            }
            if (oper.trim() === "'" || oper.trim() === '"') {
              if (line.trim()) lines.push(line.trim());
              line = '';
            }
          } else if (op[5]) {
            if (Math.abs(parseFloat(op[4])) > 2.5) {
              if (line.trim()) lines.push(line.trim());
              line = '';
            } else if (parseFloat(op[3]) > 8 && line && !line.endsWith(' ')) line += '  |  ';
          } else {
            if (line.trim()) lines.push(line.trim());
            line = '';
          }
        }
        if (line.trim()) lines.push(line.trim());
      }
    }
    return lines;
  }

  const API = {
    parseDateFromText,
    parseAmountFromLine,
    detectSourceApp,
    classifyCategory,
    parseLinesToTransactions,
    analyzeBatch,
    summarizeRows,
    extractPdfTextInBrowser,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  global.StatementParser = API;
})(typeof window !== 'undefined' ? window : globalThis);
