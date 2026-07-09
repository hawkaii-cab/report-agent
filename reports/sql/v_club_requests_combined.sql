-- L3 view for the Club Analytics section (source: businessDataset.ClubRequests).
-- One row per IST created-day. Every column is a plain COUNTIF, so the report module
-- can roll a day/week/month total by simply SUMming these daily counts over a date
-- range (each request has exactly one created day, so summing never double-counts).
--
-- status enum: paymentInitiated | pending | started | completed | cancelled | refunded
--   Payment Initiated -> created, payment not completed
--   Pending           -> booking confirmed, customer not checked in
--   Started           -> customer checked in
--   Completed         -> customer checked out
--   Cancelled         -> cancelled + refunded combined (refunded is never shown on its own)
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_club_requests_combined` AS
SELECT
  DATE(createdAt, 'Asia/Kolkata') AS created_at,

  -- Request bifurcation (member vs non-member). isMember TRUE -> member; anything else -> non-member,
  -- so member + nonmember always equals the total request count for the day.
  COUNTIF(partnerDetails_isMember IS TRUE)     AS member,
  COUNTIF(partnerDetails_isMember IS NOT TRUE) AS nonmember,

  -- Funnel stages (one discrete count per current status).
  COUNTIF(status = 'paymentInitiated')                   AS payment_initiated,
  COUNTIF(status = 'pending')                            AS pending,
  COUNTIF(status = 'started')                            AS started,
  COUNTIF(status = 'completed')                          AS completed,
  COUNTIF(status IN ('cancelled', 'refunded'))           AS cancelled,

  -- Plan name bifurcation — a request counts toward its plan only while it is an active/successful
  -- booking (pending, started or completed); paymentInitiated (unpaid) and cancelled/refunded are excluded.
  COUNTIF(plan_duration = 12 AND plan_durationType = 'hours'
          AND status IN ('pending', 'started', 'completed')) AS plan_12h,
  COUNTIF(plan_duration = 24 AND plan_durationType = 'hours'
          AND status IN ('pending', 'started', 'completed')) AS plan_24h

FROM `bwi-cabswalle.businessDataset.ClubRequests`
GROUP BY created_at;
