const { lastCompleteMonthEnd, lastCompleteWeekEnd } = require('../reports/lib');
console.log("Month end for 2026-10-01:", lastCompleteMonthEnd("2026-10-01"));
console.log("Week end for 2026-10-01:", lastCompleteWeekEnd("2026-10-01"));
