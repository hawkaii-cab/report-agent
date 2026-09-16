-- Suvidha service charge broken out per RAIL per service per IST month — the per-service working
-- behind the two Suvidha columns of the GST summary sheet.
-- Feeds service/gst-drive-export.js. Parameters: @from, @to.
--
-- Two rails, unioned with a `rail` column rather than summed:
--   Wallet — businessDataset.Wallet debits, category='suvidha' (paid from wallet balance)
--   Direct — businessDataset.Payments, category='suvidha' (paid by gateway: razorpay / upi)
-- They do NOT overlap: 0 of 36,659 Payments suvidha rows link to a suvidha wallet debit (verified
-- 2026-09-16). A driver pays one way or the other; the wallet top-up that funded the wallet rail is
-- a separate Payments row under category='wallet' and is not collection of a suvidha supply.
--
-- Same base as gst_daily.sql — refunds out, test drivers out, service charge only (`suvidhaTax` is
-- a government pass-through, not revenue) — just keeping the `subcategory` dimension. Summing
-- `service_charge` per rail reproduces that query's `swal_base` / `sdir_base` month for month.
--
-- ⚠ THE SERVICE NAME COMES FROM THE `subcategory` COLUMN ON THE MONEY ROW, NOT from the Suvidha
-- request tables. That is deliberate and it is the only workable choice:
--   · reporting.v_suvidha_per_service_daily covers six services and omits AITP and RC Mobile
--     Update entirely (Rs 61,999 and Rs 1,805 of wallet spend in Apr-Aug 2026).
--   · it buckets on COMPLETION, and completedAt is only populated from 2026-05-13 for four of the
--     six, so April would read near zero there.
--   · its `payment_source` column cannot identify the wallet-paid subset reliably — it is NULL on
--     every StateTaxCheck row, and SuvidhaBorderTax reports 4,217 wallet requests against 6,269
--     actual wallet debits.
-- Both money tables carry `subcategory` with the same vocabulary, so one union covers both rails.
-- The direct rail additionally shows `challanRequestsV2`, which the wallet rail never sees.
--
-- ⚠ `challanRequests` ON THE WALLET RAIL IS THE CHALLAN *CHECK*, NOT A FULL CHALLAN. Drivers can
-- only pay the lookup fee from the wallet, so its charge equals the whole debit (govt tax is 0 on a
-- lookup) and its ratio reads 100% while border tax reads ~13%. On the DIRECT rail the same
-- subcategory is a real challan settlement, with government money inside it. Same label, two
-- different things — which is exactly why the rails are kept apart rather than summed.
--
-- ⚠ `unallocated` ON THE WALLET RAIL IS THE APRIL 1-14 HOLE, not a rounding artefact.
-- suvidhaServiceCharge and suvidhaTax are NULL before 2026-04-15 and those rows have no referenceId
-- to resolve against a request table, so their charge is unrecoverable. It is reported, never
-- imputed — see gst_daily.sql. The direct rail has no such hole.
WITH test AS (
  SELECT driverId FROM `bwi-cabswalle.businessDataset.TestingDriverId` WHERE driverId IS NOT NULL
),
-- Wallet rail. A refunded debit is dropped at source (its refund credit then ignored), matching
-- v_consumption_daily.
wallet_rail AS (
  SELECT
    'Wallet'                                                                 AS rail,
    FORMAT_DATE('%Y-%m', DATE(w.createdAt, 'Asia/Kolkata'))                  AS month,
    w.subcategory,
    w.amount                                                                 AS gross,
    IFNULL(w.suvidhaTax, 0)                                                  AS govt_tax,
    w.suvidhaServiceCharge                                                   AS service_charge,
    1.0                                                                      AS kept_factor
  FROM `bwi-cabswalle.businessDataset.Wallet` w
  WHERE w.type = 'debit'
    AND w.category = 'suvidha'
    AND DATE(w.createdAt, 'Asia/Kolkata') BETWEEN DATE(@from) AND DATE(@to)
    AND IFNULL(w.driverId IN (SELECT driverId FROM test), FALSE) = FALSE
    AND NOT EXISTS (
      SELECT 1 FROM `bwi-cabswalle.businessDataset.Wallet` r
      WHERE r.referenceId = w.walletTxId AND r.type = 'credit' AND r.refund = TRUE
    )
),
-- Direct rail. A Payments row records how much was refunded but not which component, so the refund
-- is netted pro rata via kept_factor — see gst_daily.sql for why that is the neutral reading.
direct_rail AS (
  SELECT
    'Direct'                                                                 AS rail,
    FORMAT_DATE('%Y-%m', DATE(createdAt, 'Asia/Kolkata'))                    AS month,
    subcategory,
    amount - IFNULL(refundedAmount, 0)                                       AS gross,
    IFNULL(suvidhaTax, 0)                                                    AS govt_tax,
    suvidhaServiceCharge                                                     AS service_charge,
    1 - IFNULL(SAFE_DIVIDE(IFNULL(refundedAmount, 0), NULLIF(amount, 0)), 0) AS kept_factor
  FROM `bwi-cabswalle.businessDataset.Payments`
  WHERE category = 'suvidha'
    AND DATE(createdAt, 'Asia/Kolkata') BETWEEN DATE(@from) AND DATE(@to)
    AND IFNULL(driverId IN (SELECT driverId FROM test), FALSE) = FALSE
),
both AS (
  SELECT * FROM wallet_rail
  UNION ALL
  SELECT * FROM direct_rail
)
SELECT
  month,
  rail,
  IFNULL(subcategory, '(unlabelled)')                            AS service,
  COUNT(*)                                                       AS payments,
  SUM(gross)                                                     AS gross_collected,
  SUM(govt_tax * kept_factor)                                    AS govt_tax,
  SUM(IFNULL(service_charge, 0) * kept_factor)                   AS service_charge,
  SUM(gross) - SUM(govt_tax * kept_factor)
    - SUM(IFNULL(service_charge, 0) * kept_factor)               AS unallocated,
  COUNTIF(service_charge IS NULL)                                AS unsplit_rows
FROM both
GROUP BY 1, 2, 3
ORDER BY month, rail, service_charge DESC
