-- One row per B2C CUSTOMER (not driver), with how they arrived and the campaign that brought them.
-- Feeds service/customer-data-sheet.js -> the "customerData" Google Sheet.
--
-- Source is production.users, the customer-side registration table. Do NOT confuse it with
-- production.drivers (the partner app) or businessDataset.Customers (a mirror, 324,406 rows vs
-- 324,142 here — the mirror lags the live table and is not the signup source of truth).
--
-- `id` is the customer's push id and is the join handle to trips (production.trips.customerId).
-- Verified unique: 324,142 rows, 324,142 distinct ids, zero NULL/empty ids and zero NULL createdAt,
-- so no de-duplication step is needed and every row carries a usable date.
--
-- ⚠ createdAt is converted to IST HERE, in SQL, and handed out as a DATETIME. service/sheet-export.js
-- turns it into a Sheets date serial by parsing naive wall-clock components — it applies NO timezone
-- conversion of its own, so a UTC timestamp passed through would land in the sheet 5.5 hours early.
--
-- ⚠ THE FIVE UTM COLUMNS ARE RAW, UNPARSED USER/REFERRER INPUT and are exported verbatim.
-- About 8 rows carry an entire unparsed query string inside utm_source alone, e.g.
--   'googleads&utm_medium=cpc&utm_campaign=22864246038&...&gclid=Cj0KCQ...'
-- because the web capture failed to split the query string on those hits. They are left as-is: this
-- is an export of what the table holds, and silently rewriting source values would make the sheet
-- disagree with the warehouse. Filter them out downstream if you are grouping by source.
--
-- ⚠ Attribution coverage is partial BY NATURE, not by defect: 245,996 of 324,142 users (75.9%) carry
-- any UTM at all, and essentially all of those are utm_source='googleads'. The other ~78k arrived
-- organically or through a channel that sets no UTM, so a NULL here means "no campaign recorded",
-- never "data missing". onboardingAccessMethod is separately populated on 322,572 rows (99.5%) and
-- takes only website / mobile-app / whatsapp.
--
-- Bounded at @to (yesterday IST) so today's still-accumulating signups never enter the sheet — the
-- same cutoff every other export in this repo uses. Newest first.
SELECT
  id                                    AS customer_id,
  DATETIME(createdAt, 'Asia/Kolkata')   AS created_at,
  onboardingAccessMethod                AS onboarding_access_method,
  utm_source,
  utm_medium,
  utm_campaign,
  utm_content,
  utm_term
FROM `bwi-cabswalle.production.users`
WHERE DATE(createdAt, 'Asia/Kolkata') <= DATE(@to)
ORDER BY createdAt DESC
