-- Report 5 (users) metric definition: newly-onboarded drivers per IST day, plus
-- the subset that is CURRENTLY flagged premium (premium is read at query time,
-- so older onboarding days have had more conversion runway than recent ones —
-- this is a cohort-quality view, not a pure same-day flow).
-- (Stock premium_users is a current-state count, computed directly in the module.)
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_users_daily` AS
SELECT
  DATE(onboardedAt, 'Asia/Kolkata') AS istDate,
  COUNT(*)                          AS onboarded_users,
  COUNTIF(premium = TRUE)           AS premium_onboarded
FROM `bwi-cabswalle.businessDataset.drivers`
WHERE onboardedAt IS NOT NULL
GROUP BY 1;
