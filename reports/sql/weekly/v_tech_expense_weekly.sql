-- Weekly tech expense: SUM wrapper over v_tech_expense_daily (monthly-averaged daily -> weekly sum),
-- carrying total + every component column the module may surface.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_tech_expense_weekly` AS
SELECT
  DATE_TRUNC(istDate, WEEK(MONDAY)) AS weekStart,
  SUM(total_tech_expense) AS total_tech_expense,
  SUM(google_cloud)       AS google_cloud,
  SUM(customer_interakt)  AS customer_interakt,
  SUM(partner_interakt)   AS partner_interakt,
  SUM(otp_less)           AS otp_less,
  SUM(invincible)         AS invincible,
  SUM(cashfree)           AS cashfree,
  SUM(digital_ocean)      AS digital_ocean,
  SUM(claude)             AS claude,
  SUM(chatgpt)            AS chatgpt,
  SUM(slack)              AS slack,
  SUM(gemini)             AS gemini,
  SUM(whatsapp_tool)      AS whatsapp_tool,
  SUM(legality)           AS legality,
  SUM(godaddy)            AS godaddy,
  SUM(superfone)          AS superfone,
  SUM(hiring_portals)     AS hiring_portals,
  SUM(canva)              AS canva,
  SUM(kalakar_io)         AS kalakar_io
FROM `bwi-cabswalle.reporting.v_tech_expense_daily`
GROUP BY 1;
