-- Report 9 (tech expenses) metric definition: daily tech expenses.
-- Source: expenses.techExp (native table).
-- Google Cloud, Interakt, OTPless, and Cashfree are monthly-averaged and displayed daily: sum(month) / mtd.
-- All other columns are monthly-averaged and displayed daily: sum(month) / days_in_month.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_tech_expense_daily` AS
WITH raw_daily AS (
  SELECT
    Date_ AS istDate,
    SUM(IFNULL(Google_cloud, 0)) AS google_cloud,
    SUM(IFNULL(customer_Interakt_, 0)) AS customer_interakt,
    SUM(IFNULL(Partner_Interakt_, 0)) AS partner_interakt,
    SUM(IFNULL(OTP_Less, 0)) AS otp_less,
    SUM(IFNULL(Invinsible_, 0)) AS invincible,
    SUM(IFNULL(Cashfree, 0)) AS cashfree,
    SUM(IFNULL(Digital_ocean_, 0)) AS digital_ocean,
    SUM(IFNULL(Claude, 0)) AS claude,
    SUM(IFNULL(ChatGPT, 0)) AS chatgpt,
    SUM(IFNULL(__Slack, 0)) AS slack,
    SUM(IFNULL(___Gemini, 0)) AS gemini,
    SUM(IFNULL(___Whatsapp_tool, 0)) AS whatsapp_tool,
    SUM(IFNULL(___leegality, 0)) AS legality,
    SUM(IFNULL(__Godaddy, 0)) AS godaddy,
    SUM(IFNULL(__Superfone, 0)) AS superfone,
    SUM(IFNULL(__Hiring_Portals, 0)) AS hiring_portals,
    SUM(IFNULL(__Canva, 0)) AS canva,
    SUM(IFNULL(kalakar_io, 0)) AS kalakar_io
  FROM `bwi-cabswalle.expenses.techExp`
  GROUP BY istDate
),
calendar AS (
  SELECT d AS istDate
  FROM UNNEST(GENERATE_DATE_ARRAY(
    (SELECT MIN(Date_) FROM `bwi-cabswalle.expenses.techExp`), 
    CURRENT_DATE('Asia/Kolkata')
  )) AS d
),
monthly_calc AS (
  SELECT
    c.istDate,
    SUM(IFNULL(r.google_cloud, 0)) OVER(PARTITION BY DATE_TRUNC(c.istDate, MONTH) ORDER BY c.istDate ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS month_google_cloud,
    SUM(IFNULL(r.customer_interakt, 0)) OVER(PARTITION BY DATE_TRUNC(c.istDate, MONTH) ORDER BY c.istDate ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS month_customer_interakt,
    SUM(IFNULL(r.partner_interakt, 0)) OVER(PARTITION BY DATE_TRUNC(c.istDate, MONTH) ORDER BY c.istDate ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS month_partner_interakt,
    SUM(IFNULL(r.otp_less, 0)) OVER(PARTITION BY DATE_TRUNC(c.istDate, MONTH) ORDER BY c.istDate ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS month_otp_less,
    SUM(IFNULL(r.invincible, 0)) OVER(PARTITION BY DATE_TRUNC(c.istDate, MONTH)) AS month_invincible,
    SUM(IFNULL(r.cashfree, 0)) OVER(PARTITION BY DATE_TRUNC(c.istDate, MONTH) ORDER BY c.istDate ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS month_cashfree,
    SUM(IFNULL(r.digital_ocean, 0)) OVER(PARTITION BY DATE_TRUNC(c.istDate, MONTH)) AS month_digital_ocean,
    SUM(IFNULL(r.claude, 0)) OVER(PARTITION BY DATE_TRUNC(c.istDate, MONTH)) AS month_claude,
    SUM(IFNULL(r.chatgpt, 0)) OVER(PARTITION BY DATE_TRUNC(c.istDate, MONTH)) AS month_chatgpt,
    SUM(IFNULL(r.slack, 0)) OVER(PARTITION BY DATE_TRUNC(c.istDate, MONTH)) AS month_slack,
    SUM(IFNULL(r.gemini, 0)) OVER(PARTITION BY DATE_TRUNC(c.istDate, MONTH)) AS month_gemini,
    SUM(IFNULL(r.whatsapp_tool, 0)) OVER(PARTITION BY DATE_TRUNC(c.istDate, MONTH)) AS month_whatsapp_tool,
    SUM(IFNULL(r.legality, 0)) OVER(PARTITION BY DATE_TRUNC(c.istDate, MONTH)) AS month_legality,
    SUM(IFNULL(r.godaddy, 0)) OVER(PARTITION BY DATE_TRUNC(c.istDate, MONTH)) AS month_godaddy,
    (
      SELECT SUM(IFNULL(t.__Superfone, 0))
      FROM `bwi-cabswalle.expenses.techExp` t
      WHERE t.Date_ BETWEEN DATE_SUB(c.istDate, INTERVAL 365 DAY) AND c.istDate
    ) AS active_superfone_sum,
    SUM(IFNULL(r.hiring_portals, 0)) OVER(PARTITION BY DATE_TRUNC(c.istDate, MONTH)) AS month_hiring_portals,
    SUM(IFNULL(r.canva, 0)) OVER(PARTITION BY DATE_TRUNC(c.istDate, MONTH)) AS month_canva,
    SUM(IFNULL(r.kalakar_io, 0)) OVER(PARTITION BY DATE_TRUNC(c.istDate, MONTH)) AS month_kalakar_io,
    EXTRACT(DAY FROM c.istDate) AS mtd,
    EXTRACT(DAY FROM LAST_DAY(c.istDate, MONTH)) AS month_days
  FROM calendar c
  LEFT JOIN raw_daily r ON c.istDate = r.istDate
)
SELECT
  istDate,
  -- For Google Cloud, Interakt, OTPless, Cashfree: use monthly_sum / mtd
  SAFE_DIVIDE(month_google_cloud, mtd) AS google_cloud,
  SAFE_DIVIDE(month_customer_interakt, mtd) AS customer_interakt,
  SAFE_DIVIDE(month_partner_interakt, mtd) AS partner_interakt,
  SAFE_DIVIDE(month_otp_less, mtd) AS otp_less,
  SAFE_DIVIDE(month_cashfree, mtd) AS cashfree,
  
  -- The rest use monthly_sum / month_days
  SAFE_DIVIDE(month_invincible, month_days) AS invincible,
  SAFE_DIVIDE(month_digital_ocean, month_days) AS digital_ocean,
  SAFE_DIVIDE(month_claude, month_days) AS claude,
  SAFE_DIVIDE(month_chatgpt, month_days) AS chatgpt,
  SAFE_DIVIDE(month_slack, month_days) AS slack,
  SAFE_DIVIDE(month_gemini, month_days) AS gemini,
  SAFE_DIVIDE(month_whatsapp_tool, month_days) AS whatsapp_tool,
  SAFE_DIVIDE(month_legality, month_days) AS legality,
  SAFE_DIVIDE(month_godaddy, month_days) AS godaddy,
  SAFE_DIVIDE(active_superfone_sum, 365) AS superfone,
  SAFE_DIVIDE(month_hiring_portals, month_days) AS hiring_portals,
  SAFE_DIVIDE(month_canva, month_days) AS canva,
  SAFE_DIVIDE(month_kalakar_io, month_days) AS kalakar_io,
  (
    SAFE_DIVIDE(month_google_cloud, mtd) +
    SAFE_DIVIDE(month_customer_interakt, mtd) +
    SAFE_DIVIDE(month_partner_interakt, mtd) +
    SAFE_DIVIDE(month_otp_less, mtd) +
    SAFE_DIVIDE(month_invincible, month_days) +
    SAFE_DIVIDE(month_cashfree, mtd) +
    SAFE_DIVIDE(month_digital_ocean, month_days) +
    SAFE_DIVIDE(month_claude, month_days) +
    SAFE_DIVIDE(month_chatgpt, month_days) +
    SAFE_DIVIDE(month_slack, month_days) +
    SAFE_DIVIDE(month_gemini, month_days) +
    SAFE_DIVIDE(month_whatsapp_tool, month_days) +
    SAFE_DIVIDE(month_legality, month_days) +
    SAFE_DIVIDE(month_godaddy, month_days) +
    SAFE_DIVIDE(active_superfone_sum, 365) +
    SAFE_DIVIDE(month_hiring_portals, month_days) +
    SAFE_DIVIDE(month_canva, month_days) +
    SAFE_DIVIDE(month_kalakar_io, month_days)
  ) AS total_tech_expense
FROM monthly_calc;
