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
    // Transport / Travel checked BEFORE generic words so "Kalyana Karnataka Road Transport" NEVER falls into Education
    { category: 'Transport',         re: /\b(uber|uber india|ola|rapido|namma yatri|blusmart|indrive|cab|taxi|auto|rickshaw|metro|bmrc|bmrcl|madavara|peenya industry|visveshwaraya|dmrc|bmtc|ksrtc|kkrtc|kalyana karnataka|road transport|depot manager|redbus|abhibus|irctc|rail|train|bus|indigo|air india|spicejet|vistara|flight|petrol|diesel|fuel|hpcl|bpcl|ioc|indian oil|shell|ev charge|parking|toll|fastag|transit|commute)\b/i },
    { category: 'Education',         re: /\b(state project monitoring|spmu|unified and university|college|university|school|tuition|semester|exam|fees|fee|udemy|coursera|edx|upgrad|scaler|byjus|unacademy|pw|physicswallah|allen|coaching|book|books|kindle|xerox|print|stationery|course|workshop|certification)\b/i },
    { category: 'Health',            re: /\b(apollo|medplus|1mg|tata 1mg|pharmeasy|netmeds|pharmacy|medicals?|chemist|medicine|hospital|manipal|fortis|max health|clinic|doctor|diagnostic|lal path|thyrocare|lab|dentist|eye|optical|lenskart|gym|cult|cult\.fit|fitness|yoga|protein|supplement|therapy)\b/i },
    { category: 'Bills & Utilities', re: /\b(rent|pg|hostel|electric|electricity|bescom|msedcl|tata power|power|water|bwssb|gas|indane|hp gas|bharat gas|cylinder|broadband|act fibernet|airtel|jio|vi |vodafone|bsnl|wifi|internet|recharge|postpaid|prepaid|bill|insurance|lic|emi|loan|mortgage|maintenance|municipal|property tax)\b/i },
    { category: 'Food',              re: /\b(swiggy|zomato|zepto|blinkit|instamart|bigbasket|dmart|avenue supermarts?|more supermarket|reliance fresh|star bazaar|provision store|grocer|grocery|groceries|restaurant|cafe|coffee|starbucks|ccd|chai|tea|bakery|cake|cake mane|pizza|dominos|kfc|mcdonald|burger|subway|biryani|dosa|thali|darshini|tiffen|tiffin|vada pav|chats?|chaats?|pedha|smoky docky|vishnu grand|krishna vaibhava|guru krupa|veg|mess|canteen|food|sweets?|milk|nandini|amul|fruit|vegetable|dine|lunch|dinner|breakfast|snacks)\b/i },
    { category: 'Shopping',          re: /\b(amazon|flipkart|myntra|ajio|nykaa|meesho|tatacliq|reliance digital|croma|apple|decathlon|ikea|zudio|westside|max fashion|h&m|zara|uniqlo|mall|shop|shopping|store|mart|electronics|shoes|clothes|fashion|accessor(?:y|ies|ie)|watch|bag|gift|bazaar)\b/i },
    { category: 'Entertainment',     re: /\b(bookmyshow|pvr|inox|cinepolis|cinema|movie|netflix|spotify|prime|amazon prime|hotstar|jiohotstar|disney|youtube|apple music|sony liv|zee5|steam|playstation|xbox|gaming|game|concert|event|club|trip|hotel|oyorooms|oyo|airbnb|makemytrip|goibibo|agoda|resort|travel)\b/i },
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
  // Bank account / settlement metadata lines appearing INSIDE PhonePe and GPay blocks
  // (e.g. "Paid to Punjab National Bank 3266" inside a GPay Received block, or "Paid by XXXXXX3266" in PhonePe)
  const GREEN_MARKER_RE = /\s*\[GREEN_AMT\]\s*/g;
  const BANK_NAME_RE = /\b(?:bank|state bank|hdfc|icici|axis|kotak|pnb|punjab national|canara|baroda|union bank|indusind|yes bank|idfc|federal|indian bank|central bank|boi|sbi|rbl|uco|south indian|karnataka bank|au small|paytm payments|airtel payments)\b/i;
  const BANK_SETTLEMENT_RE = /^(?:paid\s+by|debited\s+from|credited\s+to)\s+|^(?:paid\s+to)\s+(?:[A-Za-z&.\s]+?\b(?:bank|state bank|hdfc|icici|axis|kotak|pnb|punjab national|canara|baroda|union bank|indusind|yes bank|idfc|federal|indian bank|central bank|boi|sbi|rbl|uco|south indian|karnataka bank|au small|paytm payments|airtel payments)\b[\sA-Z*X\-\d]{0,16}|[*Xx]{3,}\d{2,6})\s*$/i;
  const GPAY_CREDIT_BANK_RE = /^paid\s+to\s+[^\n]*\b(?:bank|state bank|hdfc|icici|axis|kotak|pnb|punjab national|canara|baroda|union bank|indusind|yes bank|idfc|federal|indian bank|central bank|boi|sbi|rbl|uco|south indian|karnataka bank|au small)\b/i;
  const GPAY_DEBIT_BANK_RE = /^paid\s+by\s+/i;
  const META_LINE_RE = /^(?:transaction\s*id|upi\s*transaction\s*id|google\s*transaction\s*id|utr(?:\s*no\.?)?|ref(?:\s*no\.?)?|paid\s+by|debited\s+from|credited\s+to)\b/i;

  function stripGreenTag(s) {
    return String(s || '').replace(GREEN_MARKER_RE, ' ').replace(/\s{2,}/g, ' ').trim();
  }
  function hasGreenTag(s) {
    return /\[GREEN_AMT\]/.test(String(s || ''));
  }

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
   * Parse currency amounts strictly. Prefers explicit currency symbols (₹ / Rs / INR),
   * handles Indian lakh/crore grouping (e.g. ₹1,25,000.50), recovers safe OCR-dropped ₹
   * on right-column / standalone amount cells, and rejects UTR/phone/account numbers.
   */
  function parseAmountFromLine(line, allowBare = false) {
    const rawWithTag = String(line || '');
    const isGreen = hasGreenTag(rawWithTag);
    const s = stripGreenTag(rawWithTag);

    // Zero-hallucination guard: reject currency amounts corrupted with OCR letters inside digits (e.g., ₹1O0.00)
    if (/(?:₹|Rs\.?|INR|â‚¹)\s*[0-9,]*[OoIl][0-9,OoIl]*(?:\.[0-9OoIl]{1,2})?(?=\s|$|\|)/i.test(s)) {
      return { amount: 0, sign: '', explicit: false, isGreen, ocrAmbiguous: true, raw: s.trim() };
    }

    // 1. Explicit currency symbol (₹ / Rs / INR / â‚¹ / € / £ / ¥)
    const explicitRe = /([+\-−])?\s*(?:₹|Rs\.?|INR|â‚¹|€|£|¥)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)(?![A-Za-z0-9])\s*([+\-]|DR|CR)?/i;
    let m = s.match(explicitRe);
    if (m) {
      const val = parseFloat(m[2].replace(/,/g, ''));
      if (Number.isFinite(val) && val > 0 && val <= 100000000) {
        const sign = (m[1] === '-' || m[1] === '−' || m[3] === '-' || /^DR$/i.test(m[3] || '')) ? 'DR'
          : (m[1] === '+' || m[3] === '+' || /^CR$/i.test(m[3] || '')) ? 'CR' : '';
        return { amount: Math.round(val * 100) / 100, sign, explicit: true, isGreen, raw: m[0].trim() };
      }
    }

    // 2. OCR-mangled ₹ prefix glued before digits on a right-side column OR standalone cell
    //    (Latin ML Kit commonly reads ₹ as "r", "R", "t", "F", "?", or drops it completely!)
    const segs = s.split('|').map(x => x.trim()).filter(Boolean);
    const tailSeg = segs.length ? segs[segs.length - 1] : s.trim();
    const mangledRe = /^([+\-−])?\s*(?:[?rRtF₹€£¥]|Re\.?)\s*(\d{1,3}(?:,\d{2,3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)\s*(DR|CR)?$/i;
    const mm = tailSeg.match(mangledRe);
    if (mm && (segs.length >= 2 || isGreen || allowBare)) {
      const val = parseFloat(mm[2].replace(/,/g, ''));
      if (Number.isFinite(val) && val > 0 && val <= 100000000) {
        const sign = (mm[1] === '-' || mm[1] === '−' || /^DR$/i.test(mm[3] || '')) ? 'DR'
          : (mm[1] === '+' || /^CR$/i.test(mm[3] || '')) ? 'CR' : '';
        return { amount: Math.round(val * 100) / 100, sign, explicit: false, ocrRupeeRecovered: true, isGreen, raw: tailSeg };
      }
    }

    // 3. Explicit decimal amount (e.g. 5,314.70 or 23.70) even without ₹ symbol
    const colMatches = [...s.matchAll(/([+\-−])?\s*(?:[₹?]\s*)?(\d{1,3}(?:,\d{2,3})*\.\d{2}|\d+\.\d{2})\s*(DR|CR)?/gi)];
    for (const cm of colMatches) {
      const rawNum = cm[2].replace(/,/g, '');
      const val = parseFloat(rawNum);
      if (Number.isFinite(val) && val > 0 && val <= 100000000) {
        const sign = (cm[1] === '-' || cm[1] === '−' || /^DR$/i.test(cm[3] || '')) ? 'DR'
          : (cm[1] === '+' || /^CR$/i.test(cm[3] || '')) ? 'CR' : '';
        return { amount: Math.round(val * 100) / 100, sign, explicit: false, isGreen, raw: cm[0].trim() };
      }
    }

    // 4. Immediately after DEBIT / CREDIT keyword ("DEBIT 300")
    const debitCreditAmt = s.match(/\b(DEBIT|CREDIT)\s+(?:[₹?rRtF€£¥]\s*)?(\d{1,3}(?:,\d{2,3})*(?:\.\d{1,2})?|\d{1,6}(?:\.\d{1,2})?)\s*$/i);
    if (debitCreditAmt) {
      const val = parseFloat(debitCreditAmt[2].replace(/,/g, ''));
      if (Number.isFinite(val) && val > 0 && val <= 10000000) {
        return {
          amount: Math.round(val * 100) / 100,
          sign: /^CREDIT$/i.test(debitCreditAmt[1]) ? 'CR' : 'DR',
          explicit: false,
          ocrRupeeRecovered: true,
          isGreen,
          raw: debitCreditAmt[0].trim(),
        };
      }
    }

    // 5. Bare integer/formatted amount ONLY in trusted amount positions:
    //    - Rightmost pipe-separated column (e.g. "02 Nov, 2026 | Received from ARJUN | 300")
    //    - Green-ink OCR cell ("300 [GREEN_AMT]")
    //    - Standalone line inside a transaction card when allowBare === true
    if ((segs.length >= 2 || isGreen || allowBare) &&
        !/^(?:page|transaction\s*id|upi\s*transaction\s*id|utr|ref|paid\s+by)/i.test(tailSeg)) {
      const bareRe = /^([+\-−])?\s*(\d{1,3}(?:,\d{2,3})*(?:\.\d{1,2})?|\d{1,6}(?:\.\d{1,2})?)\s*(DR|CR)?$/i;
      const bm = tailSeg.match(bareRe);
      if (bm && (segs.length >= 2 || isGreen || (allowBare && !META_LINE_RE.test(s) && !BANK_NAME_RE.test(s)))) {
        const cleanDigits = bm[2].replace(/,/g, '');
        const isBareYear = !bm[2].includes(',') && !bm[2].includes('.') && /^(?:20[0-4]\d)$/.test(cleanDigits);
        if (!isBareYear && cleanDigits.length <= 8 && !/^0\d{2,}$/.test(cleanDigits)) {
          const val = parseFloat(cleanDigits);
          if (Number.isFinite(val) && val > 0 && val <= 10000000) {
            const sign = (bm[1] === '-' || bm[1] === '−' || /^DR$/i.test(bm[3] || '')) ? 'DR'
              : (bm[1] === '+' || /^CR$/i.test(bm[3] || '')) ? 'CR' : '';
            return { amount: Math.round(val * 100) / 100, sign, explicit: false, ocrRupeeRecovered: true, isGreen, raw: tailSeg };
          }
        }
      }
    }

    // Check for OCR typo where ₹ followed by O/o instead of 0
    if (/(?:₹|Rs\.?|INR)\s*[0-9,]*[Oo][0-9.,]*/i.test(s)) {
      return { amount: 0, sign: '', explicit: false, isGreen, ocrAmbiguous: true, raw: s.trim() };
    }
    return null;
  }

  function detectSourceApp(fullText) {
    const t = String(fullText || '');
    const ppScore = (t.match(/\b(PhonePe|support\.phonepe\.com|Transaction Statement for|UTR No\.?|T2\d{18,22}|Debited from XX|Paid by X{3,}\d+)\b/gi) || []).length;
    const gpScore = (t.match(/\b(Google Pay|GPay|UPI transaction ID|Google transaction ID|Transaction statement period|Self transfer payments are not included|Transaction statement provided by Google)\b/gi) || []).length;
    if (ppScore > gpScore && ppScore >= 1) return 'PhonePe';
    if (gpScore >= 1) return 'Google Pay';
    if (/\b(UPI|UTR|IMPS|NEFT)\b/i.test(t)) return 'UPI Statement';
    return 'Statement';
  }

  function detectStatedTotals(fullText) {
    const t = String(fullText || '');
    let statedDebits = null;
    let statedCredits = null;
    // Standard summary labels (e.g. "Total Debits: ₹4,200.00")
    const dRe = /(?:total\s+(?:debits?|debited|spent|sent|paid|outflow))\s*[:\-|]?\s*(?:₹|Rs\.?|INR)?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i;
    const cRe = /(?:total\s+(?:credits?|credited|received|inflow))\s*[:\-|]?\s*(?:₹|Rs\.?|INR)?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i;
    const dm = t.match(dRe);
    if (dm) statedDebits = parseFloat(dm[1].replace(/,/g, ''));
    const cm = t.match(cRe);
    if (cm) statedCredits = parseFloat(cm[1].replace(/,/g, ''));

    // Google Pay PDF header summary blocks (handles dropped ₹ / pipe-separated OCR too):
    //   "Sent\n₹5,314.70"   or   "Sent  |  5,314.70"
    //   "Received\n₹11,630" or   "Received  |  11,630 [GREEN_AMT]"
    if (statedDebits == null) {
      const gpSent = t.match(/(?:^|\n)\s*Sent\s*(?:\n|\s*\|\s*|\s+)(?:₹|Rs\.?|INR|[?rRtF€£¥])?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i);
      if (gpSent) statedDebits = parseFloat(gpSent[1].replace(/,/g, ''));
    }
    if (statedCredits == null) {
      const gpRecv = t.match(/(?:^|\n)\s*Received\s*(?:\n|\s*\|\s*|\s+)(?:₹|Rs\.?|INR|[?rRtF€£¥])?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i);
      if (gpRecv) statedCredits = parseFloat(gpRecv[1].replace(/,/g, ''));
    }

    return {
      statedDebits: Number.isFinite(statedDebits) ? statedDebits : null,
      statedCredits: Number.isFinite(statedCredits) ? statedCredits : null,
    };
  }

  function parseTimeFromText(text) {
    const m = String(text || '').match(/\b(0?[1-9]|1[0-2]|2[0-3]|[01]\d):([0-5]\d)\s*(am|pm)?\b/i);
    if (!m) return '';
    let h = parseInt(m[1], 10);
    const min = m[2];
    const ap = (m[3] || '').toLowerCase();
    if (ap === 'pm' && h < 12) h += 12;
    else if (ap === 'am' && h === 12) h = 0;
    return `${pad2(h)}:${min}`;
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
    return stripGreenTag(str)
      .replace(/^(?:paid to|sent to|received from|payment to|transfer to|money sent to|money received from|refund from|to:|from:|to\s+|from\s+)\s*/i, '')
      .replace(/\s*\|\s*.*$/, '')
      .replace(/\s*\b(?:DEBIT|CREDIT)\b(?:\s*(?:₹|Rs\.?|INR|â‚¹|€|£|¥|[?rRtF])?\s*[0-9,]+(?:\.[0-9]{1,2})?)?\s*$/i, '')
      .replace(/\s*(?:₹|Rs\.?|INR|â‚¹|€|£|¥)\s*[0-9,]+(?:\.[0-9]{1,2})?\s*$/i, '')
      .replace(/\s*(?:UPI\s*(?:ID|Transaction\s*ID)|UTR(?:\s*No\.?)?|Transaction\s*ID|Debited from|Credited to|Ref\s*No\.?).*$/i, '')
      .replace(/\s{2,}/g, ' ')
      .replace(/^[:\-–—.,|]+|[:\-–—.,|]+$/g, '')
      .trim()
      .slice(0, 76);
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
    if (/^(date\s*\|\s*transaction|date\s*&?\s*time\s+transaction\s+details|date\s+transaction\s+details|transaction\s+details\s*\||transaction\s+statement\s*$|disclaimer\s*:|this\s+is\s+a\s+system\s+generated|this\s+is\s+an\s+automatically\s+generated|terms[- ]conditions|of\s+any\s+errors\s+in\s+the\s+statement|etc\.\s+through\s+sms|the\s+recipient\s+specified|https:\/\/support\.phonepe|note:\s*this\s+statement\s+reflects|received\.\s*any\s+payments\s+transactions|any\s+payments\s+transactions\s+and\s+activity\s+deleted|powered\s+by|customer\s+support|help\s*&\s*support)/i.test(s)) return true;
    if (/^\d{10}\s*,\s*[^\s@]+@[^\s@]+$/i.test(s)) return true;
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
    const stated = detectStatedTotals(fullText);
    const blocks = [];
    let current = [];
    const startTriggerRe = /^(?:paid to|received from|sent to|payment to|transfer to|self transfer|money sent|money received|refund from)/i;
    const footerSummaryRe = /^(?:total\s+(?:debits?|debited|credits?|credited|spent|received|sent|inflow|outflow)|opening balance|closing balance|statement summary|summary|transaction statement period)\b/i;

    const isTxPartyLine = (ln) => {
      const bare = stripGreenTag(ln);
      const segs = bare.split('|').map(x => x.trim()).filter(Boolean);
      return segs.some(seg => startTriggerRe.test(seg) && !BANK_SETTLEMENT_RE.test(seg));
    };
    const isStandaloneTime = (ln) => /^\d{1,2}:\d{2}\s*(?:am|pm)?$/i.test(stripGreenTag(ln).trim());
    const isHeaderSummaryLine = (ln) => /^(?:sent|received)$/i.test(stripGreenTag(ln).trim());

    for (let i = 0; i < rawLines.length; i++) {
      const line = rawLines[i];
      const cleanLine = stripGreenTag(line);

      if (footerSummaryRe.test(cleanLine)) {
        if (current.length) { blocks.push(current); current = []; }
        if (/^transaction statement period$/i.test(cleanLine)) {
          let skipped = 0;
          while (i + 1 < rawLines.length && skipped < 8) {
            const nxt = stripGreenTag(rawLines[i + 1]);
            const nxtIsRealTxStart = isTxPartyLine(nxt) || (
              !!parseDateFromText(nxt) &&
              !/\s[-–—]\s/.test(nxt) &&
              (nxt.match(/\b20\d{2}\b/g) || []).length <= 1
            );
            if (nxtIsRealTxStart) break;
            i++;
            skipped++;
          }
        }
        continue;
      }

      // Skip GPay header summary pair: "Sent" / "₹5,314.70" or "Received" / "₹11,630"
      if (isHeaderSummaryLine(cleanLine)) {
        if (i + 1 < rawLines.length && parseAmountFromLine(rawLines[i + 1], true)) {
          if (current.length) { blocks.push(current); current = []; }
          i++;
          continue;
        }
      }
      if (/^(?:sent|received)\s*(?:\|\s*)?(?:₹|Rs\.?|INR|[?rRtF€£¥])?\s*[0-9,]+(?:\.[0-9]{1,2})?$/i.test(cleanLine)) {
        if (current.length) { blocks.push(current); current = []; }
        continue;
      }

      const hasDate = !!parseDateFromText(cleanLine);
      const isDateRange = hasDate && /\s[-–—]\s/.test(cleanLine) && (cleanLine.match(/\b20\d{2}\b/g) || []).length >= 2;
      if (isDateRange) {
        if (current.length) { blocks.push(current); current = []; }
        continue;
      }
      const startsParty = isTxPartyLine(line);

      // Start new card block when a new date header arrives and current block already has an amount or party
      const currentHasAmt = current.some(l => !!parseAmountFromLine(l, true));
      const currentHasParty = current.some(l => isTxPartyLine(l));
      if (hasDate && !isStandaloneTime(cleanLine) && current.length >= 1 && (currentHasAmt || currentHasParty)) {
        blocks.push(current);
        current = [line];
        continue;
      }

      // Start new card block when a new real "Paid to" / "Received from" appears and previous card already has an amount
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
      const cleanBlk = blk.map(stripGreenTag);
      const blockText = cleanBlk.join(' \n ');
      const blockHasGreen = blk.some(hasGreenTag);

      // Skip pure header/summary blocks that mention "Total Debited" / "Statement for"
      if (/\b(total\s+(?:debits?|debited|credits?|credited|spent|received|sent)|opening balance|closing balance|statement for|transaction statement for|transaction statement period)\b/i.test(blockText) &&
          !blk.some(l => isTxPartyLine(l))) {
        continue;
      }

      // Find amount inside this block (prefer explicit ₹ match > decimal > OCR-recovered bare column amount)
      let amtInfo = null;
      for (const ln of blk) {
        const allowBare = blk.length >= 2 || blockHasGreen || ln.includes('|');
        const cand = parseAmountFromLine(ln, allowBare);
        if (cand && (cand.amount > 0 || cand.ocrAmbiguous)) {
          if (!amtInfo) amtInfo = cand;
          else if (cand.explicit && !amtInfo.explicit) amtInfo = cand;
          else if (cand.isGreen && !amtInfo.isGreen) amtInfo = cand;
        }
      }
      if (!amtInfo) continue;
      if (amtInfo.ocrAmbiguous) {
        warnings.push(`Skipped unreadable amount in line: "${amtInfo.raw}"`);
        continue;
      }

      // Find date and time inside block
      let dateInfo = null;
      let txTime = '';
      for (const ln of cleanBlk) {
        if (!dateInfo) {
          const d = parseDateFromText(ln);
          if (d) dateInfo = d;
        }
        if (!txTime) {
          const tm = parseTimeFromText(ln);
          if (tm) txTime = tm;
        }
      }
      let inheritedDate = false;
      if (!dateInfo && carriedDate && carriedDate.iso) {
        dateInfo = carriedDate;
        inheritedDate = true;
      } else if (dateInfo) {
        carriedDate = dateInfo;
      }

      // Identify the PRIMARY transaction party line (works even if pipe-joined with date & amount!)
      let partyLineIdx = -1;
      let partySeg = '';
      for (let bi = 0; bi < cleanBlk.length; bi++) {
        const segs = cleanBlk[bi].split('|').map(x => x.trim()).filter(Boolean);
        const hit = segs.find(seg => startTriggerRe.test(seg) && !BANK_SETTLEMENT_RE.test(seg));
        if (hit) { partyLineIdx = bi; partySeg = hit; break; }
      }

      // Check GPay bank-settlement direction lines independently (100% deterministic!)
      const hasBankCreditLine = cleanBlk.some(l => {
        const segs = l.split('|').map(x => x.trim()).filter(Boolean);
        return segs.some(seg => GPAY_CREDIT_BANK_RE.test(seg));
      });
      const hasBankDebitLine = cleanBlk.some(l => {
        const segs = l.split('|').map(x => x.trim()).filter(Boolean);
        return segs.some(seg => GPAY_DEBIT_BANK_RE.test(seg));
      });

      // Multi-signal Credit vs Debit voting (ZERO hallucination — auditable reason!)
      const nonBankText = cleanBlk.filter(l => !BANK_SETTLEMENT_RE.test(l.trim())).join(' \n ');
      let isCredit = false;
      let directionClear = false;
      let directionReason = '';

      if (amtInfo.sign === 'CR') {
        isCredit = true; directionClear = true; directionReason = 'Explicit + / CR sign';
      } else if (amtInfo.sign === 'DR') {
        isCredit = false; directionClear = true; directionReason = 'Explicit − / DR sign';
      } else if (/\bCREDIT\b/i.test(nonBankText) && !/\bDEBIT\b/i.test(nonBankText)) {
        isCredit = true; directionClear = true; directionReason = 'CREDIT label';
      } else if (/\bDEBIT\b/i.test(nonBankText) && !/\bCREDIT\b/i.test(nonBankText)) {
        isCredit = false; directionClear = true; directionReason = 'DEBIT label';
      } else if (amtInfo.isGreen || blockHasGreen) {
        isCredit = true; directionClear = true;
        directionReason = /^(?:received from|money received|refund from)/i.test(partySeg)
          ? 'Green ink + Received from'
          : (hasBankCreditLine ? 'Green ink + Credited to bank' : 'Green credit ink');
      } else if (/^(?:received from|money received|refund from)/i.test(partySeg)) {
        isCredit = true; directionClear = true;
        directionReason = hasBankCreditLine ? 'Received from + Bank credit' : 'Received from';
      } else if (/^(?:paid to|sent to|payment to|transfer to|money sent)/i.test(partySeg)) {
        isCredit = false; directionClear = true;
        directionReason = hasBankDebitLine ? 'Paid to + Paid by bank' : 'Paid to';
      } else if (hasBankCreditLine && !hasBankDebitLine) {
        isCredit = true; directionClear = true; directionReason = 'Credited to bank line';
      } else if (hasBankDebitLine && !hasBankCreditLine) {
        isCredit = false; directionClear = true; directionReason = 'Paid by bank line';
      } else if (CREDIT_HINTS.test(nonBankText) && !/\bpaid to\b/i.test(nonBankText)) {
        isCredit = true; directionClear = true; directionReason = 'Credit wording';
      } else if (DEBIT_HINTS.test(nonBankText)) {
        isCredit = false; directionClear = true; directionReason = 'Debit wording';
      }

      // Extract exact party / merchant name (including PhonePe & GPay multi-line wrapped names!)
      let party = '';
      if (partyLineIdx >= 0) {
        party = cleanParty(partySeg);
        if (!party) {
          const extraParts = [];
          for (let k = partyLineIdx + 1; k < cleanBlk.length; k++) {
            const nxt = cleanBlk[k].trim();
            if (!nxt) continue;
            if (META_LINE_RE.test(nxt) || BANK_SETTLEMENT_RE.test(nxt)) break;
            if (parseDateFromText(nxt) || isStandaloneTime(nxt)) continue;
            if (/^[+\-−]?\s*(?:₹|Rs\.?|INR|â‚¹|€|£|¥|[?rRtF])?\s*[\d,]+(?:\.\d{1,2})?$/i.test(nxt)) continue;
            if (/^(DEBIT|CREDIT|SUCCESS|COMPLETED|FAILED|PENDING)$/i.test(nxt)) continue;
            const cleaned = cleanParty(nxt);
            if (cleaned) extraParts.push(cleaned);
          }
          party = extraParts.join(' ').trim().slice(0, 76);
        }
      }
      if (!party) {
        for (const ln of cleanBlk) {
          if (BANK_SETTLEMENT_RE.test(ln.trim()) || META_LINE_RE.test(ln.trim()) || isStandaloneTime(ln)) continue;
          const segs = ln.split('|').map(x => x.trim()).filter(Boolean);
          for (const seg of segs) {
            if (parseDateFromText(seg)) continue;
            if (/^(DEBIT|CREDIT|SUCCESS|COMPLETED|FAILED|PENDING|UTR|Transaction ID|UPI|Debited from|Credited to|Paid by)/i.test(seg)) continue;
            if (/^[+\-−]?\s*(?:₹|Rs\.?|INR|â‚¹|€|£|¥|[?rRtF])?\s*[\d,]+(?:\.\d{1,2})?$/i.test(seg)) continue;
            const c = cleanParty(seg);
            if (c.length >= 2 && /[A-Za-z]/.test(c)) { party = c; break; }
          }
          if (party) break;
        }
      }
      if (!party) party = isCredit ? 'Received payment' : 'Payment';

      const utr = extractId(blockText, /(?:UTR(?:\s*No\.?)?|UPI\s*transaction\s*ID|Google\s*transaction\s*ID|Ref(?:\s*No\.?)?)\s*[:#\-]?\s*([A-Z0-9]{10,28})/i)
        || extractId(blockText, /(?:Transaction\s*ID)\s*[:#\-]?\s*([A-Z0-9]{10,28})/i);
      const acct = extractId(blockText, /(?:Debited from|Credited to|Paid by|Paid to(?=\s+[A-Za-z&\s]+Bank)|Account|Bank)\s*[:#\-]?\s*([A-Za-z0-9\s*X]{3,32})/i);

      const isFailed = FAILED_RE.test(nonBankText);
      const isPending = !isFailed && PENDING_RE.test(nonBankText);
      const isSelf = SELF_TRANSFER_RE.test(nonBankText);

      const reasons = [];
      if (!dateInfo) reasons.push('Date missing — please enter');
      else if (dateInfo.inferredYear) reasons.push('Year assumed from current year');
      else if (inheritedDate) reasons.push('Date inherited from row above');
      if (!amtInfo.explicit && !amtInfo.isGreen && !amtInfo.ocrRupeeRecovered) reasons.push('Currency symbol missing — verify amount');
      if (!directionClear) reasons.push('Debit/Credit ambiguous — verify type');

      const category = classifyCategory(party, nonBankText, isCredit);
      transactions.push({
        id: `stmt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        date: dateInfo ? dateInfo.iso : '',
        time: txTime,
        amount: amtInfo.amount,
        type: isCredit ? 'income' : 'expense',
        directionReason: directionReason || (isCredit ? 'Credit' : 'Debit'),
        party,
        category,
        intent: isCredit ? 'Income' : inferIntent(party, category, nonBankText),
        utr,
        account: acct,
        sourceApp,
        sourceFile: fileObj.name || 'statement',
        sourceMethod: fileObj.method || 'text',
        status: isFailed ? 'FAILED' : isPending ? 'PENDING' : isSelf ? 'SELF_TRANSFER' : 'SUCCESS',
        include: !(isFailed || isPending || isSelf),
        confidence: reasons.length === 0 ? 'high' : (reasons.length === 1 && !reasons[0].includes('missing') && !reasons[0].includes('ambiguous') ? 'medium' : 'needs-review'),
        reviewReasons: reasons,
        evidence: cleanBlk.join(' | ').slice(0, 280),
      });
    }

    return { transactions, sourceApp, stated, warnings };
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
    const fileReconciliations = [];

    for (const f of extractedFiles || []) {
      if (f.error) {
        warnings.push(`${f.name || 'File'}: ${f.error}`);
        fileSummaries.push({ name: f.name || 'file', method: f.method || 'error', pages: f.pages || 0, found: 0, error: f.error });
        continue;
      }
      const parsed = parseLinesToTransactions(f);
      sourceApps.add(parsed.sourceApp);
      warnings.push(...parsed.warnings);
      allRows.push(...parsed.transactions);

      // Compute per-file sums for accurate reconciliation when mixing PhonePe + GPay PDFs
      let fDr = 0, fCr = 0;
      for (const r of parsed.transactions) {
        if (!r.include) continue;
        if (r.type === 'income') fCr += r.amount; else fDr += r.amount;
      }
      fDr = Math.round(fDr * 100) / 100;
      fCr = Math.round(fCr * 100) / 100;
      const hasStated = parsed.stated.statedDebits !== null || parsed.stated.statedCredits !== null;
      if (hasStated) {
        const dDiff = parsed.stated.statedDebits != null ? Math.round((fDr - parsed.stated.statedDebits) * 100) / 100 : null;
        const cDiff = parsed.stated.statedCredits != null ? Math.round((fCr - parsed.stated.statedCredits) * 100) / 100 : null;
        fileReconciliations.push({
          name: f.name || 'file',
          sourceApp: parsed.sourceApp,
          statedDebits: parsed.stated.statedDebits,
          statedCredits: parsed.stated.statedCredits,
          parsedDebits: fDr,
          parsedCredits: fCr,
          debitDiff: dDiff,
          creditDiff: cDiff,
          reconciled: (dDiff == null || Math.abs(dDiff) < 0.05) && (cDiff == null || Math.abs(cDiff) < 0.05),
        });
      }

      fileSummaries.push({
        name: f.name || 'file',
        method: f.method || 'text',
        pages: f.pages || 1,
        found: parsed.transactions.length,
        sourceApp: parsed.sourceApp,
        debits: fDr,
        credits: fCr,
      });
    }

    // Only apply top-level stated total reconciliation when all valid files agree / single file uploaded
    const validFileCount = fileSummaries.filter(fs => !fs.error).length;
    if (fileReconciliations.length === 1 && validFileCount === 1) {
      statedDebits = fileReconciliations[0].statedDebits;
      statedCredits = fileReconciliations[0].statedCredits;
    } else if (fileReconciliations.length > 0 && fileReconciliations.length === validFileCount) {
      const hasD = fileReconciliations.every(r => r.statedDebits != null);
      const hasC = fileReconciliations.every(r => r.statedCredits != null);
      if (hasD) statedDebits = Math.round(fileReconciliations.reduce((s, r) => s + r.statedDebits, 0) * 100) / 100;
      if (hasC) statedCredits = Math.round(fileReconciliations.reduce((s, r) => s + r.statedCredits, 0) * 100) / 100;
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
      const timePart = row.time || '';
      const fpKey = `${row.date}|${row.amount.toFixed(2)}|${row.type}|${row.party.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 18)}${timePart ? '|' + timePart : ''}`;

      // Zero-false-dedup rule:
      // - If the row has a UTR/Transaction ID, two rows with DIFFERENT UTRs are ALWAYS
      //   distinct real payments (e.g., two BMTC ₹18 rides or two ₹10 shop payments on the same day).
      // - Only fall back to fingerprint matching when UTR is absent (e.g. cropped screenshot).
      const isDup = utrKey
        ? seenUtr.has(utrKey)
        : (row.date && seenKey.has(fpKey));

      if (isDup) {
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

    // Sort newest first by date + time (undated rows pinned top for immediate review)
    deduped.sort((a, b) => {
      if (!a.date && b.date) return -1;
      if (a.date && !b.date) return 1;
      const cmp = b.date.localeCompare(a.date);
      if (cmp !== 0) return cmp;
      return (b.time || '').localeCompare(a.time || '');
    });

    const summary = summarizeRows(deduped, { statedDebits, statedCredits, duplicatesSkipped, fileReconciliations });
    return {
      sourceApp: sourceApps.size === 1 ? [...sourceApps][0] : (sourceApps.size > 1 ? 'PhonePe & GPay' : 'Statement'),
      fileSummaries,
      fileReconciliations,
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
    const senderMap = new Map();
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
        const sk = r.party || 'Unknown sender';
        const prevS = senderMap.get(sk) || { name: sk, total: 0, count: 0, category: r.category };
        prevS.total += r.amount;
        prevS.count += 1;
        senderMap.set(sk, prevS);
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
    const topSenders = [...senderMap.values()].sort((a, b) => b.total - a.total).slice(0, 6);

    let peakDay = null;
    for (const [date, total] of dayMap.entries()) {
      if (!peakDay || total > peakDay.total) peakDay = { date, total };
    }

    const daySpan = dates.length >= 2
      ? Math.max(1, Math.round((new Date(dates[dates.length - 1]) - new Date(dates[0])) / 86400000) + 1)
      : Math.max(1, dayMap.size || 1);

    const debitDiff = meta.statedDebits != null ? Math.round((totalExpense - meta.statedDebits) * 100) / 100 : null;
    const creditDiff = meta.statedCredits != null ? Math.round((totalIncome - meta.statedCredits) * 100) / 100 : null;
    const fileRecs = meta.fileReconciliations || [];
    const reconciled = fileRecs.length > 0 && debitDiff == null && creditDiff == null
      ? fileRecs.every(fr => fr.reconciled)
      : (debitDiff == null || Math.abs(debitDiff) < 0.05) && (creditDiff == null || Math.abs(creditDiff) < 0.05);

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
      topSenders,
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
      const chunks = [];
      let hasCoords = false;
      for (const bt of st.matchAll(/BT([\s\S]*?)ET/g)) {
        let curX = 0, curY = 0, leading = 12;
        const opRe = /(\((?:\\.|[^\\)])*\)|<[0-9A-Fa-f\s]+>|\[(?:\((?:\\.|[^\\)])*\)|<[0-9A-Fa-f\s]+>|-?\d+(?:\.\d+)?|\s)*\])\s*(Tj|TJ|'|" )|(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(Td|TD)|-?\d+(?:\.\d+)?\s+-?\d+(?:\.\d+)?\s+-?\d+(?:\.\d+)?\s+-?\d+(?:\.\d+)?\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+Tm|T\*|(-?\d+(?:\.\d+)?)\s+TL/g;
        for (const op of bt[1].matchAll(opRe)) {
          const oper = op[2];
          if (op[8] !== undefined) {
            leading = parseFloat(op[8]) || 12;
          } else if (op[6] !== undefined && op[7] !== undefined) {
            curX = parseFloat(op[6]); curY = parseFloat(op[7]); hasCoords = true;
          } else if (op[5]) {
            const dx = parseFloat(op[3]), dy = parseFloat(op[4]);
            if (op[5] === 'TD') leading = -dy;
            curX += dx; curY += dy; hasCoords = true;
          } else if (oper) {
            if (oper.trim() === "'" || oper.trim() === '"') curY -= leading;
            const tok = op[1].trim();
            let txt = '';
            if (tok.startsWith('(')) txt = tok.slice(1, -1).replace(/\\([()\\])/g, '$1');
            else if (tok.startsWith('<')) txt = decodeHex(tok.slice(1, -1));
            else if (tok.startsWith('[')) {
              for (const im of tok.slice(1, -1).matchAll(/\((?:\\.|[^\\)])*\)|<[0-9A-Fa-f\s]+>|-?\d+(?:\.\d+)?/g)) {
                const v = im[0];
                if (v.startsWith('(')) txt += v.slice(1, -1).replace(/\\([()\\])/g, '$1');
                else if (v.startsWith('<')) txt += decodeHex(v.slice(1, -1));
                else if (parseFloat(v) < -180 && txt && !txt.endsWith(' ')) txt += ' ';
              }
            }
            txt = txt.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim();
            if (txt) chunks.push({ x: curX, y: curY, text: txt });
          } else {
            curY -= leading;
          }
        }
      }
      if (!chunks.length) continue;
      if (hasCoords) {
        chunks.sort((a, b) => (Math.abs(b.y - a.y) > 3.8 ? b.y - a.y : a.x - b.x));
        const rows = [];
        for (const ch of chunks) {
          const last = rows[rows.length - 1];
          if (last && Math.abs(ch.y - last[0].y) <= 3.8) last.push(ch);
          else rows.push([ch]);
        }
        for (const r of rows) {
          r.sort((a, b) => a.x - b.x);
          let out = '';
          for (let i = 0; i < r.length; i++) {
            if (i > 0) {
              const dx = r[i].x - r[i - 1].x;
              const est = r[i - 1].text.length * 4.2;
              out += (dx - est > 16) ? '  |  ' : ' ';
            }
            out += r[i].text;
          }
          if (out.trim()) lines.push(out.trim());
        }
      } else {
        for (const ch of chunks) lines.push(ch.text);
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
