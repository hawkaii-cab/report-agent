-- Report 7 (consumption) — MEMBERSHIP purchases funded from the driver wallet, IST day.
--
-- Source is `production.driverWalletTransactions`, NOT `businessDataset.Wallet`, for the same
-- reason `lead_wallet_consumption` reads the lead view (see v_lead_model_daily / §5.1 of
-- BUSINESS_REPORT_LOGIC.md): a membership debit is INDISTINGUISHABLE inside `Wallet` — it lands
-- under `category = 'others'` with a NULL `subcategory` and nothing that names it. The only
-- thing that identifies it is the free-text `msg`, and `businessDataset.Wallet` has no message
-- column at all. `production.driverWalletTransactions.msg` does.
--
-- ⚠ THIS IS A NAMED SUB-PART OF `others_consumption`, not a fourth sibling of
-- booking / suvidha / others. Verified by joining transactionId -> Wallet.walletTxId: every
-- membership debit that has reached `Wallet` is there under `category='others'` (38 of 38
-- matched rows on 2026-08-27). So it must NOT be added to Wallet Consumption — it is already
-- inside it, and `others` carries non-membership spend too and stays the larger number.
--
-- ⚠ THE NEW FLOW'S OWN LOGIC, ADDED 2026-09-18. The membership-from-wallet flow now writes a FIXED
-- message, in one of three shapes, and nothing else:
--     'Membership purchase (27 days)'   a pro-rata plan — the day count varies
--     'Membership purchase'             the plain full-plan message
--     'membership'                      the bare one
-- They are matched as their own branch below, by an anchored regex over the WHOLE message, so the
-- flow's output is recognised on its own terms and can never be dropped by one of the free-text
-- exclusions written for hand-typed notes. The regex takes any day count and either case, so a new
-- pro-rata plan needs no code change; only a genuinely new WORDING would.
--
-- The handover is visible in the data: the last hand-typed agent note is 2026-09-15, the first
-- '(N days)' and bare 'membership' rows are 2026-09-16. So the second branch below is now history —
-- it is kept because the numbers before 2026-09-16 depend on it, not because it still catches
-- anything. A free-text row appearing after the handover means an agent went around the flow.
--
-- ⚠ WIDENED 2026-09-17 FROM `msg = 'Membership purchase'` TO EVERY MEMBERSHIP DEBIT. This view is
-- now the SINGLE definition of "a membership bought from wallet" and is read by all three
-- consumers — the daily report's "Membership (part of Other)" card (previous-day, month-to-date
-- AND financial-year), the GST sheet's Wallet Subscription stream (§39), and, by a duplicated
-- copy of this predicate, service/campaign-sheet.js. One number everywhere, on the owner's
-- decision.
--
-- WHY IT CHANGED. The exact match only ever saw the in-app button. It missed two whole classes:
--   1. the SAME in-app flow emitting a pro-rata plan — 'Membership purchase (27 days)' and
--      friends, live from 2026-09-16. A literal match would have to be extended by hand for every
--      new day-count; branch (a) below takes any of them.
--   2. back-office conversions, where an agent moves a driver's idle wallet balance into a
--      membership and types the note themselves ('for membership', 'convert into membership
--      plan', 'charge for membership', ~40 spellings). Those are real memberships sold and paid
--      for from wallet. Across FY 2026-27 to 17 Sep they are Rs 67,747 of the Rs 2,69,865 total.
--
-- ⚠ A RULE, NOT A LIST, AND THE TWO WERE PROVEN EQUIVALENT (2026-09-17): this predicate returns
-- exactly the 689 rows / Rs 3,31,795 that the owner's explicit 43-string list returns, and unlike
-- the list it cannot silently miss a new spelling or a new '(N days)' variant. Do not replace it
-- with a literal IN (...) list.
--
-- ⚠ THE THREE EXCLUSIONS ARE THE WHOLE POINT OF THE RULE — they are the membership debits that are
-- NOT a sale. Together Rs 7,846:
--   · a membership+wallet MOVED TO ANOTHER PHONE NUMBER (17 rows) — identified by a '+91' or a
--     'this no' / 'this number' / 'another number' in the note. The membership was already sold
--     and counted once; counting the move would count it twice.
--   · 'transfer from membership' — money coming back OUT of a membership, the reverse direction.
--   · 'monthly Membership Bonus cab coins' — a bonus grant, no consideration.
--
-- ⚠ NOT A DOUBLE-COUNT AGAINST THE SUBSCRIPTION STREAM, checked row by row 2026-09-17. 23 of these
-- rows have a subscription `Payments` row for the same driver within ±1 day, but 19 of the 23 are
-- COMPLEMENTARY HALVES of one sale, not duplicates — wallet Rs 500 + scanner Rs 49 = the Rs 549
-- plan, which the agent notes say outright ('...and difference amount charged on scanner'). Both
-- halves are consideration and both belong in the base. Only 4 rows (Rs 1,498, Rs 229 of GST) are
-- genuinely ambiguous, where the Payments row alone already equals a full plan price.
--
-- ⚠ NO CUTOFF DATE, by the owner's decision, and none is needed now: the new flow landed on
-- 2026-09-16, its logic is branch (a), and the back-office spellings stopped appearing the day
-- before. Branch (b) goes quiet by itself rather than needing a date nobody would remember to set.
--
-- `createdAt` is a DATE column here and is ALREADY IST-bucketed — verified against
-- businessDataset.Wallet, where a txn whose UTC date is 08-26 but IST date is 08-27 carries
-- createdAt = 2026-08-27 in this table. So there is no DATE(x, 'Asia/Kolkata') call to make.
--
-- ⚠ NO REFUND NETTING. This table has no `refund` / `referenceId` columns, so the drop-the-
-- refunded-debit rule that v_consumption_daily applies cannot be applied here. A refunded
-- membership purchase therefore stays counted. There are no membership refunds to date; if the
-- flow starts issuing them, this view has to move to a source that carries the link.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_membership_wallet_daily` AS
SELECT
  t.createdAt                    AS istDate,
  SUM(t.amount)                  AS amount,     -- Rs. of wallet money spent on membership
  COUNT(*)                       AS purchases,  -- membership purchases paid from the wallet
  COUNT(DISTINCT t.partnerId)    AS drivers     -- distinct drivers who bought (unused today)
FROM `bwi-cabswalle.production.driverWalletTransactions` t
WHERE t.type = 'debit'
  AND (
    -- (a) THE NEW FLOW (from 2026-09-16): its fixed message, whole-string, any day count, either
    -- case. 'Membership purchase' · 'Membership purchase (27 days)' · 'membership'.
    REGEXP_CONTAINS(TRIM(t.msg), r'(?i)^membership(\s+purchase)?(\s+\(\s*\d+\s*days?\s*\))?$')
    -- (b) HISTORY (to 2026-09-15): free-text agent notes, minus the three exclusions above — a move
    -- between phone numbers, the reverse direction, a bonus. These need the loose match; (a) does
    -- not, which is why the exclusions apply to this branch alone.
    OR (
      LOWER(t.msg) LIKE '%member%'
      AND STRPOS(t.msg, '+91') = 0
      AND LOWER(t.msg) NOT LIKE '%another number%'
      AND LOWER(t.msg) NOT LIKE '%this no%'
      AND LOWER(t.msg) NOT LIKE '%this number%'
      AND LOWER(t.msg) NOT LIKE '%transfer from membership%'
      AND LOWER(t.msg) NOT LIKE '%bonus%'
    )
  )
  AND t.partnerId NOT IN (
    SELECT driverId FROM `bwi-cabswalle.businessDataset.TestingDriverId` WHERE driverId IS NOT NULL
  )
GROUP BY 1;
