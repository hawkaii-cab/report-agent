-- Report 5 (users) metric definition: newly-onboarded drivers per IST day.
-- (premium_users is a current-state count, computed directly in the module — no history.)
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_users_daily` AS
SELECT
  DATE(onboardedAt, 'Asia/Kolkata') AS istDate,
  COUNT(*)                          AS onboarded_users
FROM `bwi-cabswalle.businessDataset.drivers`
WHERE onboardedAt IS NOT NULL
GROUP BY 1;
