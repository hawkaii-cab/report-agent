-- Report 9 (tech expenses) metric definition: daily tech expenses.
-- Source: expenses.techExp (native table).
-- All columns are monthly-averaged and displayed daily: sum(month) / days_in_month.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_tech_expense_daily` AS
WITH monthly_calc AS (
  SELECT
    Date_ AS istDate,
    SUM(IFNULL(Google_cloud, 0)) OVER(PARTITION BY DATE_TRUNC(Date_, MONTH)) AS month_google_cloud,
    SUM(IFNULL(customer_Interakt_, 0)) OVER(PARTITION BY DATE_TRUNC(Date_, MONTH)) AS month_customer_interakt,
    SUM(IFNULL(Partner_Interakt_, 0)) OVER(PARTITION BY DATE_TRUNC(Date_, MONTH)) AS month_partner_interakt,
    SUM(IFNULL(OTP_Less, 0)) OVER(PARTITION BY DATE_TRUNC(Date_, MONTH)) AS month_otp_less,
    SUM(IFNULL(Invinsible_, 0)) OVER(PARTITION BY DATE_TRUNC(Date_, MONTH)) AS month_invincible,
    SUM(IFNULL(Cashfree, 0)) OVER(PARTITION BY DATE_TRUNC(Date_, MONTH)) AS month_cashfree,
    SUM(IFNULL(Digital_ocean_, 0)) OVER(PARTITION BY DATE_TRUNC(Date_, MONTH)) AS month_digital_ocean,
    SUM(IFNULL(Claude, 0)) OVER(PARTITION BY DATE_TRUNC(Date_, MONTH)) AS month_claude,
    SUM(IFNULL(ChatGPT, 0)) OVER(PARTITION BY DATE_TRUNC(Date_, MONTH)) AS month_chatgpt,
    SUM(IFNULL(__Slack, 0)) OVER(PARTITION BY DATE_TRUNC(Date_, MONTH)) AS month_slack,
    SUM(IFNULL(___Gemini, 0)) OVER(PARTITION BY DATE_TRUNC(Date_, MONTH)) AS month_gemini,
    SUM(IFNULL(___Whatsapp_tool, 0)) OVER(PARTITION BY DATE_TRUNC(Date_, MONTH)) AS month_whatsapp_tool,
    SUM(IFNULL(___leegality, 0)) OVER(PARTITION BY DATE_TRUNC(Date_, MONTH)) AS month_legality,
    SUM(IFNULL(__Godaddy, 0)) OVER(PARTITION BY DATE_TRUNC(Date_, MONTH)) AS month_godaddy,
    SUM(IFNULL(__Superfone, 0)) OVER(PARTITION BY DATE_TRUNC(Date_, MONTH)) AS month_superfone,
    SUM(IFNULL(__Hiring_Portals, 0)) OVER(PARTITION BY DATE_TRUNC(Date_, MONTH)) AS month_hiring_portals,
    SUM(IFNULL(__Canva, 0)) OVER(PARTITION BY DATE_TRUNC(Date_, MONTH)) AS month_canva,
    SUM(IFNULL(kalakar_io, 0)) OVER(PARTITION BY DATE_TRUNC(Date_, MONTH)) AS month_kalakar_io,
    EXTRACT(DAY FROM LAST_DAY(Date_, MONTH)) AS month_days
  FROM `bwi-cabswalle.expenses.techExp`
)
SELECT
  istDate,
  SAFE_DIVIDE(month_google_cloud, month_days) AS google_cloud,
  SAFE_DIVIDE(month_customer_interakt, month_days) AS customer_interakt,
  SAFE_DIVIDE(month_partner_interakt, month_days) AS partner_interakt,
  SAFE_DIVIDE(month_otp_less, month_days) AS otp_less,
  SAFE_DIVIDE(month_invincible, month_days) AS invincible,
  SAFE_DIVIDE(month_cashfree, month_days) AS cashfree,
  SAFE_DIVIDE(month_digital_ocean, month_days) AS digital_ocean,
  SAFE_DIVIDE(month_claude, month_days) AS claude,
  SAFE_DIVIDE(month_chatgpt, month_days) AS chatgpt,
  SAFE_DIVIDE(month_slack, month_days) AS slack,
  SAFE_DIVIDE(month_gemini, month_days) AS gemini,
  SAFE_DIVIDE(month_whatsapp_tool, month_days) AS whatsapp_tool,
  SAFE_DIVIDE(month_legality, month_days) AS legality,
  SAFE_DIVIDE(month_godaddy, month_days) AS godaddy,
  SAFE_DIVIDE(month_superfone, month_days) AS superfone,
  SAFE_DIVIDE(month_hiring_portals, month_days) AS hiring_portals,
  SAFE_DIVIDE(month_canva, month_days) AS canva,
  SAFE_DIVIDE(month_kalakar_io, month_days) AS kalakar_io,
  (
    SAFE_DIVIDE(month_google_cloud, month_days) +
    SAFE_DIVIDE(month_customer_interakt, month_days) +
    SAFE_DIVIDE(month_partner_interakt, month_days) +
    SAFE_DIVIDE(month_otp_less, month_days) +
    SAFE_DIVIDE(month_invincible, month_days) +
    SAFE_DIVIDE(month_cashfree, month_days) +
    SAFE_DIVIDE(month_digital_ocean, month_days) +
    SAFE_DIVIDE(month_claude, month_days) +
    SAFE_DIVIDE(month_chatgpt, month_days) +
    SAFE_DIVIDE(month_slack, month_days) +
    SAFE_DIVIDE(month_gemini, month_days) +
    SAFE_DIVIDE(month_whatsapp_tool, month_days) +
    SAFE_DIVIDE(month_legality, month_days) +
    SAFE_DIVIDE(month_godaddy, month_days) +
    SAFE_DIVIDE(month_superfone, month_days) +
    SAFE_DIVIDE(month_hiring_portals, month_days) +
    SAFE_DIVIDE(month_canva, month_days) +
    SAFE_DIVIDE(month_kalakar_io, month_days)
  ) AS total_tech_expense
FROM monthly_calc;
