-- GST base per IST day for the six taxable streams: subscription (gateway), booking, suvidha
-- (wallet-paid), suvidha (direct / gateway), subscription bought from wallet balance, and lead
-- purchases. Feeds service/gst-drive-export.js. Parameters: @from, @to.
--
-- THE ONE RULE. Every `*_base` below is a GST-INCLUSIVE amount actually earned. The sheet then
-- applies, per stream:
--     taxable value = base / 1.18          GST payable = base - taxable value
-- which is the same thing as base * 0.18/1.18. 18% on all six streams, confirmed 2026-09-16.
--
-- ⚠ WHAT COUNTS AS "BASE" IS NOT THE GROSS FIGURE. Each stream is reduced by what is not a taxable
-- supply, and every deduction is emitted as its own column so the walk from gross to base stays
-- visible on the Daily sheets (which, since the Reconciliation sheet was dropped on 2026-09-16, are
-- the only record of it):
--   1. REFUNDS — a refunded charge was never a supply. `Payments.refundedAmount` on the two Payments
--      streams; on the wallet side a refund is a separate credit row whose referenceId points at the
--      original debit's walletTxId, so the DEBIT is dropped at source (the same convention as
--      v_consumption_daily — netting the refund on the day it was ISSUED instead can push a
--      low-volume day negative).
--   2. TEST DRIVERS — businessDataset.TestingDriverId, the only such list in the warehouse. Written
--      NULL-safely: `driverId IN (subquery)` yields NULL, not FALSE, for a NULL driverId, and a bare
--      NOT IN would then silently discard every driver-less payment. Subscription has Rs 12,802 of
--      those in July 2026 alone (vendor money with no driver attached), and they ARE taxable.
--   3. GOVERNMENT TAX — suvidha only. See below.
--
-- ⚠ SUVIDHA IS THE SERVICE CHARGE ONLY, ON BOTH RAILS. A suvidha payment is two kinds of money in
-- one row: `suvidhaTax` is government tax collected on the driver's behalf and passed straight
-- through (border tax, state tax, a challan) — NOT cabswale's revenue and NOT taxable here — while
-- `suvidhaServiceCharge` is the fee cabswale earns. Only the latter is the base. Both columns exist
-- on BOTH source tables, so neither rail needs a join to the Suvidha request tables (and none would
-- work — see gst_suvidha_by_service.sql for why).
--
-- ⚠ THE TWO SUVIDHA RAILS DO NOT OVERLAP, verified 2026-09-16: 0 of 36,659 Payments suvidha rows
-- link to a suvidha wallet debit. A driver either pays by gateway (a Payments row) or from wallet
-- balance (a Wallet debit); the wallet TOP-UP that funded the latter is a separate Payments row
-- under category='wallet' and is not collection of a suvidha supply. So summing the two rails
-- cannot double-count.
--
-- ⚠ THE WALLET SPLIT COLUMNS ARE ONLY POPULATED FROM 2026-04-15. Before that, suvidhaServiceCharge
-- and suvidhaTax are NULL on 1,044 April wallet debits worth Rs 2,31,492, and those rows carry a
-- NULL referenceId too — so they cannot be resolved against SuvidhaBorderTax/StateTax/etc. either
-- (0 of 1,044 match). Their service charge is UNRECOVERABLE, so April's WALLET base is understated
-- by roughly Rs 32,000 of charge (~Rs 4,900 of GST). The query does not guess: it reports the
-- shortfall as `swal_unallocated` / `swal_unsplit_rows`. Do not impute it into the filing figure.
-- The DIRECT rail has no such hole — Payments.suvidhaServiceCharge is populated throughout.
--
-- ⚠ WALLET SUBSCRIPTION IS A FIFTH STREAM, added 2026-09-16. A membership can be bought with wallet
-- balance instead of a card, and that sale is a taxable supply exactly like a gateway one — but it
-- never touches Payments, so the subscription stream above misses it entirely (Rs 1,99,621 across
-- 429 August purchases, ~Rs 30,451 of GST).
--
-- It is read from reporting.v_membership_wallet_daily, NOT from businessDataset.Wallet, because a
-- membership debit is INDISTINGUISHABLE inside Wallet: it lands under category='others' with a NULL
-- subcategory and nothing that names it. The only identifier is the free-text `msg`, and Wallet has
-- no message column — production.driverWalletTransactions does. That view already excludes test
-- drivers and is already IST-bucketed (its createdAt is a DATE, not a timestamp), so no deduction
-- or timezone work is repeated here.
--
-- ⚠ It cannot double-count against anything else in this query. The debit sits in Wallet
-- category='others', which is not one of the categories read above; the wallet TOP-UP that funded it
-- was Payments category='wallet', also not read. Verified 2026-09-16: the flow is live from
-- 2026-08-25, so every month before August is legitimately zero, not missing.
--
-- ⚠ NO REFUND NETTING IS POSSIBLE on this stream — driverWalletTransactions carries no refund /
-- referenceId column, so a refunded membership would stay counted. There are none to date; if the
-- flow starts issuing them this has to move to a source that carries the link.
--
-- ⚠ LEADS ARE A SIXTH STREAM, added 2026-09-16. A trip nobody called is repriced as a lead and a
-- driver pays to unlock the customer's number — a taxable supply like any other. The money comes out
-- of the wallet, so like wallet subscription it never touches Payments.
--
-- Read from businessDataset.LeadPayments directly rather than reporting.v_lead_model_daily, for one
-- reason only: the view does not exclude test drivers (2 rows, Rs 90) and every other stream here
-- does. Definitions are otherwise identical — `paymentDetails_status = TRUE` is the success filter,
-- and rows bucket on `paymentDetails_at`, the day the payment actually went through.
--
-- ⚠ EVERY LEAD PURCHASE IS WALLET-FUNDED — 1,283 of 1,283 rows carry
-- paymentDetails_source = 'wallet' (verified 2026-09-16), so unlike suvidha there is no rail split
-- to make: lead_revenue and lead_wallet_spend are the same number. The filter is written anyway so a
-- gateway-funded purchase, if one ever appears, is visible rather than silently folded in.
--
-- ⚠ THE Rs 5,000 PANEL ADVANCE DEPOSITS ARE DELIBERATELY NOT HERE (owner's decision 2026-09-16). A
-- refundable security deposit is not consideration for a supply — GST would arise only when it is
-- forfeited or adjusted against a purchase. 108 deposits worth Rs 5,40,000 across Aug + Sep 2026,
-- about Rs 82,373 of GST, so this is not a rounding decision: revisit it with the CA if the panel's
-- deposit terms change. §31 and the Financials sheet treat them the same way.
--
-- ⚠ It cannot double-count. A lead debit lands in Wallet category='others' with a NULL subcategory,
-- which no other stream here reads, and LeadPayments.paymentDetails_ledgerId matches neither
-- Wallet.walletTxId nor Wallet.referenceId (0 of 110, both ways) — so `others` is a strict SUPERSET
-- of lead spend and LeadPayments is the only usable source. It does not overlap the wallet
-- subscription stream either: 0 shared ledger ids against driverWalletTransactions.
--
-- ⚠ NO REFUND NETTING — LeadPayments carries no refund column; `paymentDetails_status = TRUE` is the
-- only success signal. The panel launched 2026-08-11, so every month before August 2026 is
-- legitimately zero, not missing.
--
-- ⚠ BOOKING IS THE WALLET DEBIT, NOT businessDataset.TripsConfirmed. The two agree exactly in some
-- months and not others (38 of 122 days differ over FY 2025-26); the wallet debit is the money that
-- actually moved and is the basis the Financials sheet already uses.
WITH test AS (
  SELECT driverId FROM `bwi-cabswalle.businessDataset.TestingDriverId` WHERE driverId IS NOT NULL
),
days AS (
  SELECT d AS istDate FROM UNNEST(GENERATE_DATE_ARRAY(DATE(@from), DATE(@to))) d
),
-- Both Payments streams resolved once. `kept_factor` is the un-refunded share of the row: 1 for an
-- untouched payment, 0 for a fully refunded one.
--
-- ⚠ REFUNDS ON THESE TWO STREAMS ARE NETTED PRO RATA, not charged wholly to one component. A
-- Payments row records only HOW MUCH was refunded, never WHICH part, so when a suvidha payment of
-- Rs 1,586 (Rs 1,286 government tax + Rs 300 our fee) is refunded Rs 325 there is nothing saying
-- whether the fee came back or part of the tax did. Pro rata is the neutral reading and is exact for
-- a full refund. Immaterial either way: all 5 suvidha refunds and the 1 subscription refund in the
-- window are partial and total Rs 2,917, of which the fee share is ~Rs 300.
pay AS (
  SELECT
    DATE(createdAt, 'Asia/Kolkata')                                          AS istDate,
    category,
    amount,
    IFNULL(refundedAmount, 0)                                                AS refunded,
    1 - IFNULL(SAFE_DIVIDE(IFNULL(refundedAmount, 0), NULLIF(amount, 0)), 0)  AS kept_factor,
    IFNULL(suvidhaTax, 0)                                                    AS govt_tax,
    suvidhaServiceCharge                                                     AS service_charge,
    IFNULL(driverId IN (SELECT driverId FROM test), FALSE)                   AS is_test
  FROM `bwi-cabswalle.businessDataset.Payments`
  WHERE category IN ('subscription', 'suvidha')
    AND DATE(createdAt, 'Asia/Kolkata') BETWEEN DATE(@from) AND DATE(@to)
),
sub AS (
  SELECT
    istDate,
    SUM(amount)                                             AS gross,
    SUM(refunded)                                           AS refunded,
    SUM(IF(is_test, amount - refunded, 0))                  AS test_amt,
    SUM(IF(is_test, 0, amount - refunded))                  AS base
  FROM pay WHERE category = 'subscription' GROUP BY 1
),
-- Suvidha DIRECT: the gateway rail. Same shape as the wallet CTE below so the two Daily sheets read
-- identically. `kept` is every rupee still standing after refunds and test drivers; it splits into
-- government tax, our service charge, and whatever the split columns failed to record.
sdir AS (
  SELECT
    istDate,
    SUM(amount)                                                       AS gross,
    SUM(refunded)                                                     AS refunded,
    SUM(IF(is_test, amount - refunded, 0))                            AS test_amt,
    SUM(IF(is_test, 0, amount - refunded))                            AS kept,
    SUM(IF(is_test, 0, govt_tax * kept_factor))                       AS govt_tax,
    SUM(IF(is_test, 0, IFNULL(service_charge, 0) * kept_factor))      AS base,
    COUNTIF(NOT is_test AND service_charge IS NULL)                   AS unsplit_rows
  FROM pay WHERE category = 'suvidha' GROUP BY 1
),
-- Both wallet streams resolved once: whether the debit was refunded, and whether it belongs to a
-- test driver. EXISTS is evaluated per row here rather than twice further down.
wal AS (
  SELECT
    DATE(w.createdAt, 'Asia/Kolkata')                                        AS istDate,
    w.category,
    w.amount,
    IFNULL(w.suvidhaTax, 0)                                                  AS govt_tax,
    w.suvidhaServiceCharge                                                   AS service_charge,
    IFNULL(w.driverId IN (SELECT driverId FROM test), FALSE)                 AS is_test,
    EXISTS (
      SELECT 1 FROM `bwi-cabswalle.businessDataset.Wallet` r
      WHERE r.referenceId = w.walletTxId AND r.type = 'credit' AND r.refund = TRUE
    )                                                                        AS is_refunded
  FROM `bwi-cabswalle.businessDataset.Wallet` w
  WHERE w.type = 'debit'
    AND w.category IN ('booking', 'suvidha')
    AND DATE(w.createdAt, 'Asia/Kolkata') BETWEEN DATE(@from) AND DATE(@to)
),
book AS (
  SELECT
    istDate,
    SUM(amount)                                             AS gross,
    SUM(IF(is_refunded, amount, 0))                         AS refunded,
    SUM(IF(NOT is_refunded AND is_test, amount, 0))         AS test_amt,
    SUM(IF(NOT is_refunded AND NOT is_test, amount, 0))     AS base
  FROM wal WHERE category = 'booking' GROUP BY 1
),
-- Lead purchases. Wallet-funded in every row to date, so there is no rail dimension; the only
-- deduction is test drivers, and the Rs 5,000 panel deposits are a different table entirely
-- (LeadAdvanceDeposit) and are not read here at all.
lead AS (
  SELECT
    DATE(paymentDetails_at, 'Asia/Kolkata')                                  AS istDate,
    SUM(amount)                                                              AS gross,
    SUM(IF(IFNULL(driverDetails_id IN (SELECT driverId FROM test), FALSE), amount, 0)) AS test_amt,
    SUM(IF(IFNULL(driverDetails_id IN (SELECT driverId FROM test), FALSE), 0, amount)) AS base,
    COUNTIF(NOT IFNULL(driverDetails_id IN (SELECT driverId FROM test), FALSE))        AS purchases
  FROM `bwi-cabswalle.businessDataset.LeadPayments`
  WHERE paymentDetails_status = TRUE
    AND paymentDetails_at IS NOT NULL
    AND DATE(paymentDetails_at, 'Asia/Kolkata') BETWEEN DATE(@from) AND DATE(@to)
  GROUP BY 1
),
-- Subscription bought from wallet balance. Already test-driver-filtered and IST-bucketed by the
-- view, and no refund link exists, so gross and base are the same figure — there is nothing to
-- deduct. Kept as its own CTE rather than folded into `sub` so the sheet can show the two rails
-- separately, the way the two suvidha rails are shown.
-- Subscription bought from wallet balance. Reads reporting.v_membership_wallet_daily, which since
-- 2026-09-17 is the SINGLE definition of "a membership bought from wallet" and is shared with the
-- daily report's "Membership (part of Other)" card — previously the two deliberately differed, and
-- they no longer do. That view already excludes test drivers, already excludes the phone-number
-- transfers / bonus / reverse rows that are not a sale, and is already IST-bucketed (its createdAt
-- is a DATE, not a timestamp), so none of that work is repeated here.
--
-- ⚠ It cannot double-count against anything else in this query. The debit sits in Wallet
-- category='others', which is not one of the categories read above; the wallet TOP-UP that funded it
-- was Payments category='wallet', also not read. Against the SUBSCRIPTION stream it was checked row
-- by row: 19 of the 23 rows that share a driver-day with a Payments subscription row are
-- COMPLEMENTARY HALVES of one sale (wallet Rs 500 + scanner Rs 49 = the Rs 549 plan), so both
-- halves belong in the base; only 4 rows (Rs 1,498) are genuinely ambiguous.
--
-- ⚠ NO REFUND NETTING IS POSSIBLE on this stream — driverWalletTransactions carries no refund /
-- referenceId column, so a refunded membership would stay counted. There are none to date.
memb AS (
  SELECT
    istDate,
    SUM(amount)    AS base,
    SUM(purchases) AS purchases
  FROM `bwi-cabswalle.reporting.v_membership_wallet_daily`
  WHERE istDate BETWEEN DATE(@from) AND DATE(@to)
  GROUP BY 1
),
swal AS (
  SELECT
    istDate,
    SUM(amount)                                                      AS gross,
    SUM(IF(is_refunded, amount, 0))                                  AS refunded,
    SUM(IF(NOT is_refunded AND is_test, amount, 0))                  AS test_amt,
    SUM(IF(NOT is_refunded AND NOT is_test, amount, 0))              AS kept,
    SUM(IF(NOT is_refunded AND NOT is_test, govt_tax, 0))            AS govt_tax,
    SUM(IF(NOT is_refunded AND NOT is_test, IFNULL(service_charge, 0), 0)) AS base,
    COUNTIF(NOT is_refunded AND NOT is_test AND service_charge IS NULL)    AS unsplit_rows
  FROM wal WHERE category = 'suvidha' GROUP BY 1
)
SELECT
  CAST(d.istDate AS STRING)                                          AS istDate,

  IFNULL(sub.gross, 0)                                               AS sub_gross,
  IFNULL(sub.refunded, 0)                                            AS sub_refunded,
  IFNULL(sub.test_amt, 0)                                            AS sub_test,
  IFNULL(sub.base, 0)                                                AS sub_base,

  IFNULL(book.gross, 0)                                              AS booking_gross,
  IFNULL(book.refunded, 0)                                           AS booking_refunded,
  IFNULL(book.test_amt, 0)                                           AS booking_test,
  IFNULL(book.base, 0)                                               AS booking_base,

  -- suvidha, wallet-paid rail
  IFNULL(swal.gross, 0)                                              AS swal_gross,
  IFNULL(swal.refunded, 0)                                           AS swal_refunded,
  IFNULL(swal.test_amt, 0)                                           AS swal_test,
  IFNULL(swal.kept, 0)                                               AS swal_kept,
  IFNULL(swal.govt_tax, 0)                                           AS swal_govt_tax,
  IFNULL(swal.base, 0)                                               AS swal_base,
  -- exact by construction: kept - govt tax - service charge. Non-zero only where the split columns
  -- are missing (April 1-14) or disagree by rounding.
  IFNULL(swal.kept, 0) - IFNULL(swal.govt_tax, 0) - IFNULL(swal.base, 0) AS swal_unallocated,
  IFNULL(swal.unsplit_rows, 0)                                       AS swal_unsplit_rows,

  -- suvidha, direct / gateway rail
  IFNULL(sdir.gross, 0)                                              AS sdir_gross,
  IFNULL(sdir.refunded, 0)                                           AS sdir_refunded,
  IFNULL(sdir.test_amt, 0)                                           AS sdir_test,
  IFNULL(sdir.kept, 0)                                               AS sdir_kept,
  IFNULL(sdir.govt_tax, 0)                                           AS sdir_govt_tax,
  IFNULL(sdir.base, 0)                                               AS sdir_base,
  IFNULL(sdir.kept, 0) - IFNULL(sdir.govt_tax, 0) - IFNULL(sdir.base, 0) AS sdir_unallocated,
  IFNULL(sdir.unsplit_rows, 0)                                       AS sdir_unsplit_rows,

  -- subscription bought from wallet balance (nothing deductible — see the note above)
  IFNULL(memb.base, 0)                                               AS memb_base,
  IFNULL(memb.purchases, 0)                                          AS memb_purchases,

  -- lead purchases (test drivers the only deduction; panel deposits excluded entirely)
  IFNULL(lead.gross, 0)                                              AS lead_gross,
  IFNULL(lead.test_amt, 0)                                           AS lead_test,
  IFNULL(lead.base, 0)                                               AS lead_base,
  IFNULL(lead.purchases, 0)                                          AS lead_purchases
FROM days d
LEFT JOIN sub  ON sub.istDate  = d.istDate
LEFT JOIN book ON book.istDate = d.istDate
LEFT JOIN swal ON swal.istDate = d.istDate
LEFT JOIN sdir ON sdir.istDate = d.istDate
LEFT JOIN memb ON memb.istDate = d.istDate
LEFT JOIN lead ON lead.istDate = d.istDate
ORDER BY d.istDate
