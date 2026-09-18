// GST working papers into Drive: the filing summary plus every number behind it.
//
//   npm run sheet:gst                          April-August 2026 (FY 2026-27 to date)
//   GST_FROM=2026-04-01 GST_TO=2026-09-30 npm run sheet:gst     an explicit IST window
//   GST_DRY=true npm run sheet:gst             print the summary and the deductions, write nothing
//   GST_FOLDER_ID=<id>                         retarget the parent folder
//
// Layout, inside the "Cabswale" Drive folder (1RmWNjRqGlR97rm7L6cwqizNcvIBH-Wkg, owned by
// htvanj@gmail.com):
//
//   Cabswale / GST data / GST Summary FY 2026-27
//                       / Calculations / Subscription Daily
//                                      / Booking Daily
//                                      / Suvidha Wallet Daily
//                                      / Suvidha Direct Daily
//                                      / Wallet Subscription Daily
//                                      / Lead Daily
//                                      / Suvidha by Service
//
// The summary is the filing figure; Calculations is the working, so every cell in the summary can
// be walked back to a day and a source table without opening this repo.
//
// SUMMARY SHAPE (set by the owner 2026-09-16): six streams x (revenue, GST), then three closing
// totals —
//   Month | Subscription Rev/GST | Booking Rev/GST | Suvidha Wallet Rev/GST |
//   Suvidha Direct Rev/GST | Wallet Subscription Rev/GST | Lead Rev/GST |
//   Total Gross Revenue | Total Revenue | Total GST
//
// THE RULE, on all six streams (18%, confirmed 2026-09-16):
//     revenue (net) = base / 1.18        GST = base - revenue (net)
// Identical to the `base / 1.18 * 0.18` the Financials sheet and service/finance-fy-export.js use.
// GST is therefore exactly 15.25% of the revenue beside it on every row — a one-glance check.
//
// ⚠ NAMING, AND IT IS DELIBERATELY ODD. The per-stream "Revenue" columns are GROSS — GST-INCLUSIVE —
// while the closing "Total Revenue" is NET. Read the last three as a chain: Total Gross Revenue (the
// five stream columns added up) / 1.18 = Total Revenue, and the difference is Total GST. So
// Total Gross Revenue = Total Revenue + Total GST, exactly, on every row.
// This CLASHES with the rest of the company's reporting, where "Revenue" means the EX-GST figure
// (BUSINESS_REPORT_LOGIC §3 and §31, the Financials sheet): "Subscription Revenue" here is 1.18x the
// one there. The two are meant to differ — do not "fix" either to match the other.
//
// ⚠ THE SIX STREAMS:
//   Subscription        Payments category='subscription'
//   Booking             Wallet debit category='booking'   (NOT TripsConfirmed — see gst_daily.sql)
//   Suvidha Wallet      Wallet debit category='suvidha'   — paid out of wallet balance
//   Suvidha Direct      Payments category='suvidha'       — paid by gateway (razorpay / upi)
//   Wallet Subscription reporting.v_membership_wallet_daily — a membership bought with wallet balance
//   Lead                businessDataset.LeadPayments      — a driver unlocking a customer's number
//
// Lead purchases are 100% WALLET-funded (1,283 of 1,283), so unlike suvidha there is no rail split to
// make. They cannot double-count: a lead debit lands in Wallet category='others' with a NULL
// subcategory, which no other stream reads, and LeadPayments.paymentDetails_ledgerId matches neither
// Wallet.walletTxId nor Wallet.referenceId — nor any driverWalletTransactions row (0 shared ids), so
// it does not collide with Wallet Subscription either.
//
// ⚠ THE Rs 5,000 LEAD PANEL ADVANCE DEPOSITS ARE EXCLUDED (owner, 2026-09-16). A refundable security
// deposit is not consideration for a supply; GST would arise only when one is forfeited or adjusted
// against a purchase. 108 deposits worth Rs 5,40,000 across Aug + Sep 2026, ~Rs 82,373 of GST, so
// this is a decision to revisit with the CA if the panel's deposit terms change — not a rounding.
//
// The two suvidha rails DO NOT OVERLAP: 0 of 36,659 Payments suvidha rows link to a suvidha wallet
// debit, and the wallet top-up funding the other rail is booked separately under category='wallet'.
// They are kept apart rather than summed because the same subcategory means different things on each
// — `challanRequests` is a challan CHECK on the wallet rail (a lookup fee, entirely ours) but a real
// challan settlement on the direct rail. Wallet Subscription likewise cannot double-count: its debit
// sits in Wallet category='others', which no other stream reads.
//
// ⚠ BOTH SUVIDHA REVENUE COLUMNS ARE THE SERVICE CHARGE ALONE, not the full amount the driver paid.
// The government tax bundled into a suvidha payment (border tax, state tax, a challan) is passed
// straight through and is not ours to be taxed on — about Rs 17 lakh a month, Rs 97.6 lakh across
// Apr-Aug. TOTAL GROSS REVENUE excludes it too, which is what makes the closing three reconcile.
//
// ⚠ THE BASE IS NOT THE GROSS. Refunded charges and test drivers come out before the division —
// neither is a taxable supply — so these figures sit slightly BELOW the Financials sheet's
// Collection rows, which are raw. Over Apr-Aug 2026 that is about Rs 24,600 of booking and Rs 250 of
// subscription. NOT a discrepancy to reconcile away. The four Daily sheets that have deductions
// carry them as their own columns, so the walk from gross to base is visible per day.
//
// ⚠ THERE IS NO Reconciliation SHEET. It aggregated that walk per month per stream and was dropped
// on the owner's instruction 2026-09-16 (they trashed it; this export re-created it on the next run,
// which is what prompted the decision). Do not reinstate it without asking — but note the Daily
// sheets are now the only record of the deductions, which is why DEDUCTION_NOTE is appended to their
// banners.
//
// ⚠ APRIL 2026 SUVIDHA **WALLET** IS UNDERSTATED AND CANNOT BE FIXED. Wallet.suvidhaServiceCharge is
// NULL before 2026-04-15 (1,044 debits, Rs 2,31,492) and those rows carry no referenceId, so nothing
// resolves them back to a request. The shortfall is reported as "Unallocated" on Suvidha Wallet
// Daily rather than imputed into the filing figure — roughly Rs 32,000 of charge (~Rs 4,900 of GST)
// at the ratio the rest of April ran at. The DIRECT rail has no such hole.
//
// ⚠ WALLET SUBSCRIPTION IS ZERO BEFORE AUGUST 2026 and that is correct — the in-app "pay for
// membership from wallet" flow went live 2026-08-25. LEAD IS ZERO BEFORE AUGUST 2026 for the same
// kind of reason — the lead panel launched 2026-08-11.
require("dotenv").config({ path: require("path").join(__dirname, "..", ".env"), quiet: true });
const fs = require("fs");
const path = require("path");
const { query } = require("../reports/lib");
const {
  clients,
  scalar,
  openOrCreate,
  writeGrid,
  sheetUrl,
  MONEY_FMT,
  COUNT_FMT,
  DATE_FMT,
} = require("./sheet-export");

const DRY = process.env.GST_DRY === "true";
// The "Cabswale" root — the same folder the Finance, Suvidha and weekly exports already live in.
const PARENT_FOLDER = process.env.GST_FOLDER_ID || "1RmWNjRqGlR97rm7L6cwqizNcvIBH-Wkg";
const GST_FOLDER_NAME = "GST data";
const CALC_FOLDER_NAME = "Calculations";

const DAILY_SQL = fs.readFileSync(
  path.join(__dirname, "..", "reports", "sql", "analysis", "gst_daily.sql"), "utf8");
const SERVICE_SQL = fs.readFileSync(
  path.join(__dirname, "..", "reports", "sql", "analysis", "gst_suvidha_by_service.sql"), "utf8");

// 18% on every stream. Kept as one constant so a rate change is a one-line edit and cannot be
// applied to two streams and missed on the third.
const GST_RATE = 0.18;
const DIVISOR = 1 + GST_RATE;
const taxableOf = (base) => base / DIVISOR;
const gstOf = (base) => base - base / DIVISOR;

const MONTH_NAMES = ["January","February","March","April","May","June","July","August","September","October","November","December"];
const monthLabel = (m) => `${MONTH_NAMES[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
const num = (v) => {
  const n = Number(scalar(v));
  return Number.isFinite(n) ? n : 0;
};
const r2 = (n) => Number(Number(n).toFixed(2));
const istToday = () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
const istYesterday = () => new Date(Date.now() + 5.5 * 3600 * 1000 - 86400000).toISOString().slice(0, 10);

// Indian financial year: 1 April to 31 March, named for the year it STARTS in, so Jan-Mar belong to
// the FY that began the previous April. Same rule as fyOf() in service/suvidha-drive-export.js.
const fyOf = (dateStr) => {
  const [y, m] = dateStr.split("-").map(Number);
  return m >= 4 ? y : y - 1;
};

// ⚠ THE WINDOW MOVES ON ITS OWN — this is what makes the weekly refresh work. It runs from the start
// of the current financial year to YESTERDAY IST, so a new month appears as a new row the first time
// the job runs inside it (September 2026 showed up on its own once the window passed 1 Sep) and the
// current month's row is rewritten every run as the month fills.
//
// Never today: today is still accumulating, so including it would make figures fall as often as they
// rise — the same rule the finance and suvidha Drive exports follow.
//
// GST_FROM / GST_TO still override, for rebuilding an earlier FY by hand. The FY is derived from
// FROM, not from today, so `GST_FROM=2025-04-01 GST_TO=2026-03-31` writes FY 2025-26's own sheet
// rather than overwriting this year's.
const FROM = process.env.GST_FROM || `${fyOf(istToday())}-04-01`;
const TO_REQUESTED = process.env.GST_TO || istYesterday();
const TO = TO_REQUESTED > istYesterday() ? istYesterday() : TO_REQUESTED;

const FY = fyOf(FROM);
const FY_LABEL = `FY ${FY}-${String(FY + 1).slice(2)}`;   // "FY 2026-27"

// ⚠ THE SUMMARY IS NAMED FOR ITS FY, AND THAT IS LOAD-BEARING. openOrCreate() matches on name, so a
// title that did not carry the year would be REWRITTEN on 1 April with nothing but April's row and
// the whole of the previous FY would be gone. With the year in the name, 1 April 2027 simply creates
// "GST Summary FY 2027-28" beside the finished one. The spelling matches the sheet that already
// exists, so this change orphans nothing.
const TITLE_SUMMARY = process.env.GST_SUMMARY_TITLE || `GST Summary ${FY_LABEL}`;

// ── grids ───────────────────────────────────────────────────────────────────────────────────────
// Column order is the sheet's column order. `kind` drives the value conversion under the RAW write
// (see toCell in sheet-export.js — a date handed over as a string stays TEXT forever); `fmt` is the
// number format painted on afterwards.
// Six streams x (revenue, GST), then the three closing month totals. Shape and naming set by the
// owner 2026-09-16: "there is no collection, there is only the revenue".
//
// ⚠ THE PER-STREAM "Revenue" COLUMNS ARE GROSS — GST-INCLUSIVE — WHILE "Total Revenue" IS NET.
// That reads oddly beside itself and is deliberate, on the owner's naming. Read the closing three as
// a chain: Total Gross Revenue (the five stream columns added up, GST included) -> Total Revenue
// (that / 1.18, GST stripped out) -> Total GST (the difference). So
// Total Gross Revenue = Total Revenue + Total GST, exactly, on every row.
//
// ⚠ THIS CLASHES WITH THE REST OF THE COMPANY'S REPORTING, which uses "Revenue" for the EX-GST
// figure (BUSINESS_REPORT_LOGIC §3 and §31, the Financials sheet). "Subscription Revenue" here is
// therefore 1.18x the "Subscription Revenue" on the Financials sheet — the two are meant to differ;
// do not "fix" either to match the other. The banner spells this out for anyone reading the sheet.
//
// ⚠ BOTH SUVIDHA REVENUE COLUMNS ARE THE SERVICE CHARGE ALONE, not the full amount the driver paid.
// The government tax bundled into a suvidha payment is passed straight through and is not ours to be
// taxed on — including it would put ~Rs 17 lakh a month of other people's money into a GST sheet and
// make the GST read ~2% of it. Because every stream is on the same footing, GST is exactly 15.25%
// (0.18/1.18) of the revenue beside it in all six — a one-glance check on any row.
const SUMMARY_COLUMNS = [
  { key: "month", header: "Month", kind: "text" },
  { key: "sub_base", header: "Subscription Revenue", kind: "num", fmt: MONEY_FMT },
  { key: "sub_gst", header: "Subscription GST", kind: "num", fmt: MONEY_FMT },
  { key: "booking_base", header: "Booking Revenue", kind: "num", fmt: MONEY_FMT },
  { key: "booking_gst", header: "Booking GST", kind: "num", fmt: MONEY_FMT },
  { key: "swal_base", header: "Suvidha Wallet Revenue", kind: "num", fmt: MONEY_FMT },
  { key: "swal_gst", header: "Suvidha Wallet GST", kind: "num", fmt: MONEY_FMT },
  { key: "sdir_base", header: "Suvidha Direct Revenue", kind: "num", fmt: MONEY_FMT },
  { key: "sdir_gst", header: "Suvidha Direct GST", kind: "num", fmt: MONEY_FMT },
  { key: "memb_base", header: "Wallet Subscription Revenue", kind: "num", fmt: MONEY_FMT },
  { key: "memb_gst", header: "Wallet Subscription GST", kind: "num", fmt: MONEY_FMT },
  { key: "lead_base", header: "Lead Revenue", kind: "num", fmt: MONEY_FMT },
  { key: "lead_gst", header: "Lead GST", kind: "num", fmt: MONEY_FMT },
  { key: "total_base", header: "Total Gross Revenue", kind: "num", fmt: MONEY_FMT },
  { key: "total_revenue", header: "Total Revenue", kind: "num", fmt: MONEY_FMT },
  { key: "total_gst", header: "Total GST", kind: "num", fmt: MONEY_FMT },
];

// Built per run so the window and the "still filling" warning are always the ones actually used.
const SUMMARY_BANNER = () =>
  `GST payable per month, ${FY_LABEL} (${FROM} to ${TO}). Every stream is taxed at 18%. ` +
  "\u26a0 REFRESHED WEEKLY (Monday 05:30 IST) AND THE LAST ROW IS ALWAYS PARTIAL: data runs to YESTERDAY IST, never " +
  "today, so the current month's figures are month-to-date and will keep rising until the month ends. Only a month that has " +
  "fully passed is final. A new month appears as a new row on its own, the first run inside it. " +
  "\u26a0 READ THE NAMES CAREFULLY: each stream's 'Revenue' column is GROSS - GST INCLUSIVE - while 'Total Revenue' at the end " +
  "is NET of GST. The closing three columns are a chain: Total Gross Revenue (the five stream columns added up) / 1.18 = " +
  "Total Revenue, and the difference is Total GST. So Total Gross Revenue = Total Revenue + Total GST, exactly, on every row. " +
  "\u26a0 This differs from the Financials sheet and the daily report, where 'Revenue' means the EX-GST figure - so " +
  "'Subscription Revenue' here is 1.18x the one there. The two are meant to differ; do not 'fix' either to match the other. " +
  "Subscription = businessDataset.Payments category='subscription'. " +
  "Booking = businessDataset.Wallet debit category='booking'. " +
  "Lead = a driver paying to unlock a customer's number on the lead panel (businessDataset.LeadPayments, " +
  "paymentDetails_status=TRUE, bucketed on paymentDetails_at). Every lead purchase to date is WALLET-funded " +
  "(1,283 of 1,283), so there is no rail split. The panel launched 2026-08-11, so months before August 2026 are " +
  "legitimately zero. " +
  "\u26a0 THE Rs 5,000 PANEL ADVANCE DEPOSITS ARE NOT INCLUDED - a refundable security deposit is not consideration for a " +
  "supply, so GST would arise only when one is forfeited or adjusted against a purchase. 108 deposits worth Rs 5,40,000 " +
  "across Aug + Sep 2026 sit outside this sheet by decision, not by oversight. " +
  "Wallet Subscription = a membership bought with WALLET BALANCE rather than a card " +
  "(reporting.v_membership_wallet_daily <- production.driverWalletTransactions, type='debit' and the membership-message " +
  "rule). It never touches " +
  "Payments, so the Subscription column above misses it entirely. The flow went live 2026-08-25, so every month before " +
  "August 2026 is legitimately zero, not missing. " +
  "Suvidha Wallet = suvidha paid from wallet balance (businessDataset.Wallet debits). " +
  "Suvidha Direct = suvidha paid by gateway, razorpay / upi (businessDataset.Payments category='suvidha'). " +
  "The two suvidha rails do NOT overlap: 0 of 36,659 Payments suvidha rows link to a wallet debit, and the top-up that funded " +
  "the wallet rail is booked separately under category='wallet', so adding them cannot double-count. " +
  "BOTH SUVIDHA COLLECTIONS ARE THE SERVICE CHARGE ONLY, not the full amount the driver paid: the government tax bundled into " +
  "a suvidha payment (border tax, state tax, a challan) is passed straight through and is not ours to be taxed on. " +
  "Every column is therefore on the same footing - GST is exactly 15.25% of the collection beside it in all four streams. " +
  "TOTAL COLLECTION is the four taxable collections added up, so it EXCLUDES that government pass-through (~Rs 17 lakh a month). " +
  "Total Revenue = Total Collection / 1.18 and Total GST = the difference, so Collection = Revenue + GST exactly. " +
  "Each figure is computed on collections NET of refunded charges and test drivers, so it lands slightly below 18/118 of the " +
  "Financials sheet's raw Collection rows - the Calculations folder's Subscription / Booking / Suvidha Daily sheets carry the " +
  "day-by-day collections behind each month and show both deductions as their own columns. " +
  "April 2026 suvidha is UNDERSTATED: Wallet.suvidhaServiceCharge is empty before 2026-04-15 and those rows cannot be resolved, " +
  "so roughly Rs 32,000 of service charge (~Rs 4,900 of GST) is missing and is reported as Unallocated rather than estimated.";

const SUB_DAILY_COLUMNS = [
  { key: "date", header: "Date (IST)", kind: "date", fmt: DATE_FMT },
  { key: "month", header: "Month", kind: "text" },
  { key: "gross", header: "Gross Collected", kind: "num", fmt: MONEY_FMT },
  { key: "refunded", header: "less: Refunded", kind: "num", fmt: MONEY_FMT },
  { key: "test", header: "less: Test Drivers", kind: "num", fmt: MONEY_FMT },
  { key: "base", header: "= Taxable Collection", kind: "num", fmt: MONEY_FMT },
  { key: "taxable", header: "Taxable Value (/1.18)", kind: "num", fmt: MONEY_FMT },
  { key: "gst", header: "GST Payable", kind: "num", fmt: MONEY_FMT },
];

// The deduction note every daily sheet carries. It used to live on the Reconciliation sheet, which
// was dropped on 2026-09-16 — so these three sheets are now the ONLY record of why the taxable base
// is lower than the gross, and the note has to travel with them.
const DEDUCTION_NOTE =
  "The two 'less:' columns are what comes out before the /1.18, because neither is a taxable supply. " +
  "Refunded = a charge later refunded (subscription: Payments.refundedAmount; wallet: a refund credit whose referenceId points " +
  "at the original debit - the DEBIT is dropped, so the pair nets to zero on the day the money was actually spent). " +
  "Test Drivers = the 30 driver ids in businessDataset.TestingDriverId, applied to ALL THREE streams. " +
  "⚠ A 0.00 in the Test Drivers column means those drivers had no activity that day, NOT that the filter is missing: across " +
  "Apr-Aug 2026 they account for Rs 2.00 of subscription (May, 2 payments) and nothing at all in booking or suvidha. " +
  "businessDataset.TestingDriverId is the only such list - there is no testing-driver table in the production dataset, and the " +
  "only isTest flags in the warehouse sit on guaranteed trips, which is not one of these streams. " +
  "Because of these deductions these figures sit slightly below the Financials sheet's raw Collection rows " +
  "(Rs 24,363 of booking and Rs 251 of subscription over Apr-Aug 2026). That is by design, not a discrepancy to reconcile away.";

const SUB_DAILY_BANNER =
  "Subscription GST base, one row per IST day. Source: businessDataset.Payments where category='subscription', " +
  "bucketed on DATE(createdAt,'Asia/Kolkata'). Driver-less subscription payments (vendor money, driverId NULL) ARE included - " +
  "they are taxable revenue - so this is deliberately wider than the daily report's Subscription Revenue, which excludes them. " +
  "Amounts are gross of GST until the last two columns. " + DEDUCTION_NOTE;

const BOOK_DAILY_COLUMNS = SUB_DAILY_COLUMNS;
const BOOK_DAILY_BANNER =
  "Booking GST base, one row per IST day. Source: businessDataset.Wallet debits where category='booking', " +
  "bucketed on DATE(createdAt,'Asia/Kolkata') - the booking-confirmation fee taken out of the driver's wallet. " +
  "NOT businessDataset.TripsConfirmed: the two agree in some months and not others, and the wallet debit is the money that " +
  "actually moved. Amounts are gross of GST until the last two columns. " + DEDUCTION_NOTE;

// The two suvidha rails share one column SHAPE so the sheets can be read side by side, but the two
// rail-specific headers are worded differently: the wallet rail moves "debits", the direct rail
// takes "payments". One builder, two labels — handing the direct sheet a column headed "Wallet
// Debits" would be quietly wrong on all 153 of its rows.
const suvDailyColumns = (grossHeader, countHeader) => [
  { key: "date", header: "Date (IST)", kind: "date", fmt: DATE_FMT },
  { key: "month", header: "Month", kind: "text" },
  { key: "gross", header: grossHeader, kind: "num", fmt: MONEY_FMT },
  { key: "refunded", header: "less: Refunded", kind: "num", fmt: MONEY_FMT },
  { key: "test", header: "less: Test Drivers", kind: "num", fmt: MONEY_FMT },
  { key: "govt_tax", header: "less: Govt Tax (pass-through)", kind: "num", fmt: MONEY_FMT },
  { key: "unallocated", header: "less: Unallocated (split not recorded)", kind: "num", fmt: MONEY_FMT },
  { key: "base", header: "= Service Charge (taxable)", kind: "num", fmt: MONEY_FMT },
  { key: "taxable", header: "Taxable Value (/1.18)", kind: "num", fmt: MONEY_FMT },
  { key: "gst", header: "GST Payable", kind: "num", fmt: MONEY_FMT },
  { key: "unsplit_rows", header: countHeader, kind: "num", fmt: COUNT_FMT },
];

// Subscription bought from wallet balance. Nothing is deductible on this stream — the view already
// drops test drivers, and no refund link exists — so there is no walk to show: gross revenue IS the
// base. The purchase count is carried instead, since it is the only other fact about the stream.
const MEMB_DAILY_COLUMNS = [
  { key: "date", header: "Date (IST)", kind: "date", fmt: DATE_FMT },
  { key: "month", header: "Month", kind: "text" },
  { key: "purchases", header: "Memberships Bought", kind: "num", fmt: COUNT_FMT },
  { key: "base", header: "Gross Revenue", kind: "num", fmt: MONEY_FMT },
  { key: "taxable", header: "Revenue (/1.18)", kind: "num", fmt: MONEY_FMT },
  { key: "gst", header: "GST Payable", kind: "num", fmt: MONEY_FMT },
];

const MEMB_DAILY_BANNER =
  "Subscription bought with WALLET BALANCE rather than a card, one row per IST day. " +
  "Source: reporting.v_membership_wallet_daily <- production.driverWalletTransactions, type='debit' and the " +
  "membership-message rule: the new flow's own fixed message ('Membership purchase', 'Membership purchase (N days)' for a " +
  "pro-rata plan, or the bare 'membership' - fixed since 2026-09-16), OR, for the days before it, a support agent's " +
  "free-text note that names a membership, minus three that are not a sale (a membership moved to another phone number, " +
  "'transfer from membership' which is the reverse direction, and a membership bonus). " +
  "\u26a0 Read from that view, NOT from businessDataset.Wallet, because a membership debit is indistinguishable inside Wallet: " +
  "it lands under category='others' with a NULL subcategory and nothing that names it. The only identifier is the free-text " +
  "msg, and Wallet has no message column. " +
  "This cannot double-count against the Subscription column, which reads Payments only, nor against the wallet top-up that " +
  "funded it, which is Payments category='wallet' - neither is this row. " +
  "\u26a0 THE FLOW WENT LIVE 2026-08-25, so April to July are legitimately zero here, not missing data. " +
  "\u26a0 Test drivers are already excluded by the view, and NO refund netting is possible - driverWalletTransactions carries no " +
  "refund or referenceId column, so a refunded membership would stay counted. There are none to date; if the flow starts " +
  "issuing refunds this has to move to a source that carries the link. That is why this sheet has no deduction columns.";

// Lead purchases. Test drivers are the only deduction — LeadPayments has no refund column, and the
// Rs 5,000 panel deposits live in a different table that this export does not read at all.
const LEAD_DAILY_COLUMNS = [
  { key: "date", header: "Date (IST)", kind: "date", fmt: DATE_FMT },
  { key: "month", header: "Month", kind: "text" },
  { key: "purchases", header: "Leads Bought", kind: "num", fmt: COUNT_FMT },
  { key: "gross", header: "Gross Collected", kind: "num", fmt: MONEY_FMT },
  { key: "test", header: "less: Test Drivers", kind: "num", fmt: MONEY_FMT },
  { key: "base", header: "= Taxable Revenue", kind: "num", fmt: MONEY_FMT },
  { key: "taxable", header: "Revenue (/1.18)", kind: "num", fmt: MONEY_FMT },
  { key: "gst", header: "GST Payable", kind: "num", fmt: MONEY_FMT },
];

const LEAD_DAILY_BANNER =
  "Lead purchases, one row per IST day - a driver paying to unlock a customer's number on the lead panel. " +
  "Source: businessDataset.LeadPayments where paymentDetails_status=TRUE, bucketed on paymentDetails_at (the day the payment " +
  "went through). " +
  "\u26a0 EVERY LEAD PURCHASE IS WALLET-FUNDED - 1,283 of 1,283 rows carry paymentDetails_source='wallet' - so unlike suvidha " +
  "there is no wallet-vs-gateway split to make here. " +
  "\u26a0 THE Rs 5,000 PANEL ADVANCE DEPOSITS ARE NOT IN THIS SHEET. They live in businessDataset.LeadAdvanceDeposit, which this " +
  "export does not read: a refundable security deposit is not consideration for a supply, so GST would arise only when one is " +
  "forfeited or adjusted against a purchase. 108 deposits worth Rs 5,40,000 across Aug + Sep 2026 are excluded by decision " +
  "(owner, 2026-09-16), not by oversight. Revisit with the CA if the panel's deposit terms change. " +
  "\u26a0 Read from LeadPayments directly rather than reporting.v_lead_model_daily, which does not exclude test drivers (2 rows, " +
  "Rs 90) while every other stream in this folder does. " +
  "\u26a0 NO refund netting is possible - LeadPayments carries no refund column. THE PANEL LAUNCHED 2026-08-11, so April to " +
  "July are legitimately zero, not missing data.";

const SWAL_DAILY_COLUMNS = suvDailyColumns("Wallet Debits (gross)", "Debits With No Split Recorded");
const SDIR_DAILY_COLUMNS = suvDailyColumns("Gateway Payments (gross)", "Payments With No Split Recorded");

// Shared by both rails: the thing that makes suvidha different from the other two streams.
const SUVIDHA_SPLIT_NOTE =
  "A suvidha payment is two kinds of money in one row: suvidhaTax is government tax passed straight through (border tax, " +
  "state tax, a challan) and is NOT taxable here, while suvidhaServiceCharge is the fee cabswale earns and IS. Only the charge " +
  "is taxed, which is why '= Service Charge (taxable)' is far smaller than the gross. ";

const SWAL_DAILY_BANNER =
  "Suvidha WALLET rail - suvidha paid out of wallet balance. One row per IST day. " +
  "Source: businessDataset.Wallet debits where category='suvidha'. " + SUVIDHA_SPLIT_NOTE +
  "The last column counts debits whose split was never written: ALL of them fall before 2026-04-15, they carry no referenceId, " +
  "and their charge is unrecoverable - their whole amount sits in Unallocated instead of being guessed at, so April's figure " +
  "here is a FLOOR, short by roughly Rs 32,000 of charge (~Rs 4,900 of GST). The Direct rail has no such hole. " +
  DEDUCTION_NOTE;

const SDIR_DAILY_BANNER =
  "Suvidha DIRECT rail - suvidha paid by gateway (razorpay / upi), not from wallet balance. One row per IST day. " +
  "Source: businessDataset.Payments where category='suvidha'. " + SUVIDHA_SPLIT_NOTE +
  "This rail does NOT overlap the wallet one: 0 of 36,659 rows link to a suvidha wallet debit, and the wallet top-up that funds " +
  "the other rail is booked separately under category='wallet'. So the two add without double-counting. " +
  "suvidhaServiceCharge is populated throughout here, so unlike the wallet rail there is no April gap. " +
  "A refund is netted PRO RATA: a Payments row records how much came back but never which component, so a Rs 325 refund on a " +
  "Rs 1,586 payment reduces both the tax and the charge by 20.5%. Immaterial - 5 refunds totalling Rs 2,668 in Apr-Aug, of " +
  "which the charge share is about Rs 300. " + DEDUCTION_NOTE;

// ⚠ Govt Tax, Unallocated and the unsplit-row count were dropped from THIS SHEET on the owner's
// instruction (2026-09-16). buildGrids() still computes all three — the two Suvidha Daily sheets
// show them and are now the only record of the April hole — so putting a column back here is one
// line.
//
// ⚠ CONSEQUENCE: on this sheet alone, Gross Collected minus Service Charge no longer explains
// itself. For April on the WALLET rail the difference is govt tax AND the unrecorded split, and
// nothing here separates them. The banner says so; do not let someone "correct" an April row to
// make it add up.
//
// ⚠ ONE ROW PER (MONTH, RAIL, SERVICE) — never sum across rails without the Rail column in view.
// `challanRequests` means two different things: on Wallet it is the challan CHECK (a lookup fee,
// entirely ours), on Direct it is a real challan settlement (mostly government money).
const SUV_SERVICE_COLUMNS = [
  { key: "month", header: "Month", kind: "text" },
  { key: "rail", header: "Rail", kind: "text" },
  { key: "service", header: "Service", kind: "text" },
  { key: "payments", header: "Payments", kind: "num", fmt: COUNT_FMT },
  { key: "gross_collected", header: "Gross Collected", kind: "num", fmt: MONEY_FMT },
  { key: "service_charge", header: "Service Charge (taxable)", kind: "num", fmt: MONEY_FMT },
  { key: "taxable", header: "Taxable Value (/1.18)", kind: "num", fmt: MONEY_FMT },
  { key: "gst", header: "GST Payable", kind: "num", fmt: MONEY_FMT },
];

const SUV_SERVICE_BANNER =
  "The same suvidha base as the two Suvidha Daily sheets, broken out per RAIL per service per month - filter Rail to Wallet or " +
  "Direct and the Service Charge column sums to that sheet's month total exactly. " +
  "Rail = how the driver paid: Wallet (out of wallet balance) or Direct (gateway, razorpay / upi). The two never overlap. " +
  "⚠ Do not add across rails without the Rail column in view: 'challanRequests' means the challan CHECK on the Wallet rail " +
  "(a lookup fee, entirely ours) but a real challan settlement on the Direct rail (mostly government money). " +
  "A suvidha payment bundles two kinds of money: government tax we collect and hand on (border tax, state tax, a challan), and " +
  "the fee cabswale earns. Wallet Debits is both together; Service Charge is our fee alone, and only it is taxable. That is why " +
  "Service Charge is far smaller than Wallet Debits on tax-bearing services, and equal to it on PUC and challanRequests, which " +
  "carry no government component at all. " +
  "GROSS COLLECTED MINUS SERVICE CHARGE IS NOT BROKEN DOWN HERE. The government-tax, unallocated and unsplit-count columns " +
  "were removed from this sheet by request; the two Suvidha Daily sheets still carry all three. For APRIL 2026 on the WALLET " +
  "rail that gap is government tax PLUS Rs 2,31,492 whose split was never recorded (Wallet.suvidhaServiceCharge is NULL before " +
  "2026-04-15 and those rows carry no referenceId, so it is unrecoverable) - so an April Wallet Service Charge is a FLOOR, not " +
  "a complete figure, and April's wallet GST is understated by roughly Rs 4,900. Do not 'correct' an April row to make it add " +
  "up. The Direct rail has no such hole. " +
  "The service name is the subcategory column on the money row itself, not the Suvidha request tables: those omit AITP and RC " +
  "Mobile Update entirely, " +
  "bucket on a completedAt that is only populated from 2026-05-13, and cannot identify the wallet-paid subset reliably. " +
  "challanRequests here is the challan CHECK (the lookup fee), not a full challan settlement - only the check can be paid from " +
  "the wallet, which is why its service charge equals its whole debit while border tax runs at roughly 13%.";

// ── build ───────────────────────────────────────────────────────────────────────────────────────

// One pass over the daily rows -> every grid the export writes. Each sheet is derived from the SAME
// row set rather than its own query, so the summary and its working can never drift apart.
function buildGrids(dailyRows, serviceRows) {
  const subDaily = [];
  const bookDaily = [];
  const swalDaily = [];
  const sdirDaily = [];
  const membDaily = [];
  const leadDaily = [];
  const months = new Map();

  // Every key here is SUMMED across the month, so only additive quantities belong in it. The four
  // `*_base` figures are what the summary divides by 1.18; everything else is the deduction walk
  // the Daily sheets show.
  const blankMonth = () => ({
    sub_gross: 0, sub_refunded: 0, sub_test: 0, sub_base: 0,
    booking_gross: 0, booking_refunded: 0, booking_test: 0, booking_base: 0,
    swal_gross: 0, swal_refunded: 0, swal_test: 0,
    swal_kept: 0, swal_govt_tax: 0, swal_unallocated: 0, swal_base: 0, swal_unsplit_rows: 0,
    sdir_gross: 0, sdir_refunded: 0, sdir_test: 0,
    sdir_kept: 0, sdir_govt_tax: 0, sdir_unallocated: 0, sdir_base: 0, sdir_unsplit_rows: 0,
    memb_base: 0, memb_purchases: 0,
    lead_gross: 0, lead_test: 0, lead_base: 0, lead_purchases: 0,
  });

  // The two suvidha rails have identical shapes, so one row builder serves both Daily sheets.
  const suvRow = (row, date, label, pfx) => {
    const base = num(row[pfx + "_base"]);
    return {
      date, month: label,
      gross: r2(num(row[pfx + "_gross"])), refunded: r2(num(row[pfx + "_refunded"])),
      test: r2(num(row[pfx + "_test"])), govt_tax: r2(num(row[pfx + "_govt_tax"])),
      unallocated: r2(num(row[pfx + "_unallocated"])),
      base: r2(base), taxable: r2(taxableOf(base)), gst: r2(gstOf(base)),
      unsplit_rows: num(row[pfx + "_unsplit_rows"]),
    };
  };

  for (const row of dailyRows) {
    const date = String(scalar(row.istDate));
    const month = date.slice(0, 7);
    const label = monthLabel(month);
    if (!months.has(month)) months.set(month, blankMonth());
    const acc = months.get(month);
    for (const k of Object.keys(acc)) acc[k] += num(row[k]);

    const subBase = num(row.sub_base);
    subDaily.push({
      date, month: label,
      gross: r2(num(row.sub_gross)), refunded: r2(num(row.sub_refunded)), test: r2(num(row.sub_test)),
      base: r2(subBase), taxable: r2(taxableOf(subBase)), gst: r2(gstOf(subBase)),
    });

    const bookBase = num(row.booking_base);
    bookDaily.push({
      date, month: label,
      gross: r2(num(row.booking_gross)), refunded: r2(num(row.booking_refunded)), test: r2(num(row.booking_test)),
      base: r2(bookBase), taxable: r2(taxableOf(bookBase)), gst: r2(gstOf(bookBase)),
    });

    swalDaily.push(suvRow(row, date, label, "swal"));
    sdirDaily.push(suvRow(row, date, label, "sdir"));

    const membBase = num(row.memb_base);
    membDaily.push({
      date, month: label,
      purchases: num(row.memb_purchases),
      base: r2(membBase), taxable: r2(taxableOf(membBase)), gst: r2(gstOf(membBase)),
    });

    const leadBase = num(row.lead_base);
    leadDaily.push({
      date, month: label,
      purchases: num(row.lead_purchases),
      gross: r2(num(row.lead_gross)), test: r2(num(row.lead_test)),
      base: r2(leadBase), taxable: r2(taxableOf(leadBase)), gst: r2(gstOf(leadBase)),
    });
  }

  const ordered = [...months.keys()].sort();
  const summary = [];
  const totals = { ...blankMonth() };

  for (const m of ordered) {
    const a = months.get(m);
    for (const k of Object.keys(totals)) totals[k] += a[k];
    summary.push(summaryRow(monthLabel(m), a));
  }
  if (ordered.length > 1) {
    summary.push(summaryRow("TOTAL", totals));
  }

  const serviceGrid = serviceRows.map((r) => {
    const sc = num(r.service_charge);
    return {
      month: monthLabel(String(scalar(r.month))),
      rail: String(scalar(r.rail)),
      service: String(scalar(r.service)),
      payments: num(r.payments),
      gross_collected: r2(num(r.gross_collected)),
      govt_tax: r2(num(r.govt_tax)),
      unallocated: r2(num(r.unallocated)),
      service_charge: r2(sc),
      taxable: r2(taxableOf(sc)),
      gst: r2(gstOf(sc)),
      unsplit_rows: num(r.unsplit_rows),
    };
  });

  return { summary, subDaily, bookDaily, swalDaily, sdirDaily, membDaily, leadDaily, serviceGrid, totals, months: ordered };
}

// One month (or the grand TOTAL) as a summary row.
//
// ⚠ TOTAL GROSS REVENUE IS THE SUM OF THE SIX TAXABLE BASES, NOT OF ALL MONEY RECEIVED. The
// suvidha government tax that passed through us — roughly Rs 17 lakh a month — is deliberately NOT
// in it, because it is not ours and carries no GST liability for us. That is what makes the three
// closing columns reconcile exactly: Total Gross Revenue = Total Revenue + Total GST.
function summaryRow(label, a) {
  const total = a.sub_base + a.booking_base + a.swal_base + a.sdir_base + a.memb_base + a.lead_base;
  return {
    month: label,
    sub_base: r2(a.sub_base), sub_gst: r2(gstOf(a.sub_base)),
    booking_base: r2(a.booking_base), booking_gst: r2(gstOf(a.booking_base)),
    swal_base: r2(a.swal_base), swal_gst: r2(gstOf(a.swal_base)),
    sdir_base: r2(a.sdir_base), sdir_gst: r2(gstOf(a.sdir_base)),
    memb_base: r2(a.memb_base), memb_gst: r2(gstOf(a.memb_base)),
    lead_base: r2(a.lead_base), lead_gst: r2(gstOf(a.lead_base)),
    total_base: r2(total), total_revenue: r2(taxableOf(total)), total_gst: r2(gstOf(total)),
  };
}

// ── Drive ───────────────────────────────────────────────────────────────────────────────────────

async function ensureFolder(drive, parentId, name) {
  const found = await drive.files.list({
    q: `'${parentId}' in parents and name = '${name.replace(/'/g, "\\'")}' ` +
       `and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
    fields: "files(id)", pageSize: 5, supportsAllDrives: true, includeItemsFromAllDrives: true,
  });
  const id = (found.data.files || [])[0]?.id;
  if (id) return { id, created: false };
  const made = await drive.files.create({
    requestBody: { name, parents: [parentId], mimeType: "application/vnd.google-apps.folder" },
    fields: "id", supportsAllDrives: true,
  });
  return { id: made.data.id, created: true };
}

// writeGrid lays out banner (row 1) + header (row 2) + data, so the closing TOTAL row of the
// summary is the last data row. Bold it afterwards — it is a different kind of number from the
// months above it and should not read as just another row.
async function boldLastRow(sheets, id, sheetId, rowCount) {
  await sheets.spreadsheets.batchUpdate({
    spreadsheetId: id,
    requestBody: {
      requests: [{
        repeatCell: {
          range: { sheetId, startRowIndex: rowCount + 1, endRowIndex: rowCount + 2 },
          cell: { userEnteredFormat: { textFormat: { bold: true } } },
          fields: "userEnteredFormat.textFormat.bold",
        },
      }],
    },
  });
}

// Trash a sheet this export no longer writes, so a rename cannot leave a stale twin behind under
// the old name. Same pattern as trashLegacyCsv() in service/suvidha-drive-export.js. Trash, never
// files.delete: the writer does not own every file in these folders, and the bin is recoverable.
async function trashLegacy(drive, folderId, title) {
  const found = await drive.files.list({
    q: `'${folderId}' in parents and name = '${title.replace(/'/g, "\\'")}' and trashed = false`,
    fields: "files(id)", pageSize: 5, supportsAllDrives: true, includeItemsFromAllDrives: true,
  });
  for (const f of found.data.files || []) {
    await drive.files.update({ fileId: f.id, requestBody: { trashed: true }, supportsAllDrives: true });
    console.log(`    trashed legacy "${title}" (${f.id})`);
  }
}

async function writeSheet(drive, sheets, folderId, title, tab, columns, rows, banner) {
  const { id, sheetId, created } = await openOrCreate(drive, sheets, folderId, title, tab);
  await writeGrid(sheets, id, sheetId, tab, columns, rows, banner);
  console.log(`    ${created ? "created" : "updated"}  ${title.padEnd(22)} ${rows.length} row(s)  ${sheetUrl(id)}`);
  return { id, sheetId, created };
}

// ── run ─────────────────────────────────────────────────────────────────────────────────────────

async function run() {
  if (TO < FROM) throw new Error(`empty window: ${FROM} .. ${TO} (nothing has settled yet)`);
  if (TO !== TO_REQUESTED)
    console.log(`note: window trimmed to ${TO} — data never goes past yesterday IST (today is ${istToday()})`);
  console.log(`GST export — ${FY_LABEL}, ${FROM} .. ${TO} (to yesterday IST)${DRY ? "  [DRY]" : ""}`);

  const [dailyRows, serviceRows] = await Promise.all([
    query(DAILY_SQL, { from: FROM, to: TO }),
    query(SERVICE_SQL, { from: FROM, to: TO }),
  ]);
  const g = buildGrids(dailyRows, serviceRows);

  const inr = (v) => Number(v).toLocaleString("en-IN", { maximumFractionDigits: 0 }).padStart(11);
  console.log("\n  GST payable");
  console.log("  month              subscript.     booking   suv wallet   suv direct   wallet sub        lead        TOTAL");
  for (const row of g.summary) {
    console.log(`  ${row.month.padEnd(16)} ${inr(row.sub_gst)} ${inr(row.booking_gst)} ` +
      `${inr(row.swal_gst)} ${inr(row.sdir_gst)} ${inr(row.memb_gst)} ${inr(row.lead_gst)} ${inr(row.total_gst)}`);
  }
  const last = g.summary[g.summary.length - 1];
  console.log(`\n  window totals: gross revenue ${inr(last.total_base)}  revenue ${inr(last.total_revenue)}` +
    `  gst ${inr(last.total_gst)}   (gross = revenue + gst)`);

  // Deductions printed explicitly. The test-driver column is 0.00 on nearly every row, which reads
  // like a missing filter rather than an empty one — so the run states the totals outright.
  console.log(`\n  deducted before the /1.18, across the window:`);
  console.log(`    refunded      sub ${inr(g.totals.sub_refunded)}  book ${inr(g.totals.booking_refunded)}` +
    `  suvWallet ${inr(g.totals.swal_refunded)}  suvDirect ${inr(g.totals.sdir_refunded)}`);
  console.log(`    test drivers  sub ${inr(g.totals.sub_test)}  book ${inr(g.totals.booking_test)}` +
    `  suvWallet ${inr(g.totals.swal_test)}  suvDirect ${inr(g.totals.sdir_test)}   (businessDataset.TestingDriverId)`);
  console.log(`    govt tax                  suvWallet ${inr(g.totals.swal_govt_tax)}` +
    `  suvDirect ${inr(g.totals.sdir_govt_tax)}   (pass-through, never ours)`);

  if (g.totals.swal_unsplit_rows)
    console.log(`\n  ⚠ ${g.totals.swal_unsplit_rows} suvidha WALLET debit(s) worth ₹${g.totals.swal_unallocated.toFixed(0)} carry no ` +
      `service-charge split (all before 2026-04-15) — reported as Unallocated, never imputed.`);
  if (g.totals.sdir_unsplit_rows)
    console.log(`  ⚠ ${g.totals.sdir_unsplit_rows} suvidha DIRECT payment(s) worth ₹${g.totals.sdir_unallocated.toFixed(0)} carry no split.`);

  if (DRY) {
    console.log("\n  [DRY] nothing written.");
    return g;
  }

  const { drive, sheets } = clients();
  const gstFolder = await ensureFolder(drive, PARENT_FOLDER, GST_FOLDER_NAME);
  console.log(`\n  ${gstFolder.created ? "created" : "found"} folder "${GST_FOLDER_NAME}" (${gstFolder.id})`);
  const calcRoot = await ensureFolder(drive, gstFolder.id, CALC_FOLDER_NAME);
  console.log(`  ${calcRoot.created ? "created" : "found"} folder "${CALC_FOLDER_NAME}" (${calcRoot.id})`);
  // ⚠ The working is filed PER FY for the same reason the summary is named per FY: these sheets are
  // rewritten in full every run, so if every FY shared one set, 1 April would overwrite the previous
  // year's working papers with a nearly empty April. Nested, FY 2027-28 gets its own set and the
  // finished year stays intact. Mirrors the Finance and Suvidha Drive folder layout.
  const calcFolder = await ensureFolder(drive, calcRoot.id, FY_LABEL);
  console.log(`  ${calcFolder.created ? "created" : "found"} folder "${CALC_FOLDER_NAME}/${FY_LABEL}" (${calcFolder.id})`);

  const summary = await writeSheet(drive, sheets, gstFolder.id, TITLE_SUMMARY, "GST Summary",
    SUMMARY_COLUMNS, g.summary, SUMMARY_BANNER());
  if (g.months.length > 1) await boldLastRow(sheets, summary.id, summary.sheetId, g.summary.length);

  await writeSheet(drive, sheets, calcFolder.id, "Subscription Daily", "Subscription",
    SUB_DAILY_COLUMNS, g.subDaily, SUB_DAILY_BANNER);
  await writeSheet(drive, sheets, calcFolder.id, "Booking Daily", "Booking",
    BOOK_DAILY_COLUMNS, g.bookDaily, BOOK_DAILY_BANNER);
  await writeSheet(drive, sheets, calcFolder.id, "Suvidha Wallet Daily", "Suvidha Wallet",
    SWAL_DAILY_COLUMNS, g.swalDaily, SWAL_DAILY_BANNER);
  await writeSheet(drive, sheets, calcFolder.id, "Suvidha Direct Daily", "Suvidha Direct",
    SDIR_DAILY_COLUMNS, g.sdirDaily, SDIR_DAILY_BANNER);
  await writeSheet(drive, sheets, calcFolder.id, "Wallet Subscription Daily", "Wallet Subscription",
    MEMB_DAILY_COLUMNS, g.membDaily, MEMB_DAILY_BANNER);
  await writeSheet(drive, sheets, calcFolder.id, "Lead Daily", "Lead",
    LEAD_DAILY_COLUMNS, g.leadDaily, LEAD_DAILY_BANNER);
  await writeSheet(drive, sheets, calcFolder.id, "Suvidha by Service", "By Service",
    SUV_SERVICE_COLUMNS, g.serviceGrid, SUV_SERVICE_BANNER);

  // One-time migrations, each a no-op on every later run.
  //
  // "Suvidha Daily" was the single wallet-only sheet before the Direct rail was added on 2026-09-16.
  // openOrCreate() matches on NAME, so the renamed pair above would otherwise leave the old file
  // sitting beside them holding stale, wallet-only numbers under a name that now reads as "both
  // rails".
  await trashLegacy(drive, calcFolder.id, "Suvidha Daily");
  // The six working sheets used to sit directly in Calculations/, before the per-FY nesting above.
  // Left alone they would be a frozen copy of this same data one level up, drifting a little further
  // out of date every week.
  for (const stale of ["Subscription Daily", "Booking Daily", "Suvidha Daily", "Suvidha Wallet Daily",
                       "Suvidha Direct Daily", "Wallet Subscription Daily", "Suvidha by Service"])
    await trashLegacy(drive, calcRoot.id, stale);

  console.log(`\ndone — folder https://drive.google.com/drive/folders/${gstFolder.id}`);
  return g;
}

if (require.main === module) {
  run().catch((e) => { console.error("FATAL:", e.stack || e.message || e); process.exit(1); });
}

// `syncGstSheets` is the name service/weekly-sheets.js imports — every other child export in that
// job is a sync*Sheets function, and a bare `run` would read as the weekly runner's own.
module.exports = {
  run,
  syncGstSheets: run,
  buildGrids,
  taxableOf,
  gstOf,
  GST_RATE,
  SUMMARY_COLUMNS,
  fyOf,
};
