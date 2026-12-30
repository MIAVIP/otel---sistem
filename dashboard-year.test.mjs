import test from "node:test";
import assert from "node:assert/strict";
import { dashboardYear,dashboardYears,dashboardBounds,annualDashboardStats } from "./dashboard-year.mjs";

test("Istanbul local new year, not UTC midnight",()=>{
  assert.equal(dashboardYear(new Date("2026-12-31T20:59:59.999Z")),2026);
  assert.equal(dashboardYear(new Date("2026-12-31T21:00:00.000Z")),2027);
  assert.deepEqual(dashboardBounds(2027),{from:"2026-12-31T21:00:00.000Z",to:"2027-12-31T21:00:00.000Z"});
  assert.deepEqual(dashboardYears(new Date("2026-12-30T12:00:00Z")),[2026,2027]);
});
test("old job stays in original year after invoice/payment update; new jobs only in new year",()=>{
  const jobs=[
    {created_at:"2026-12-30T12:00:00Z",updated_at:"2027-01-05T09:00:00Z",cost:100,sale:120,exchange_rate:40,hotel_invoice_status:"Geldi",customer_invoice_status:"Kesildi",payment_status:"Alındı"},
    {created_at:"2026-12-31T21:00:00Z",cost:500,sale:700,exchange_rate:1,hotel_invoice_status:"Bekliyor",customer_invoice_status:"Kesilmedi",payment_status:"Kısmi"},
  ];
  const inYear=year=>jobs.filter(j=>Date.parse(j.created_at)>=Date.parse(dashboardBounds(year).from)&&Date.parse(j.created_at)<Date.parse(dashboardBounds(year).to));
  assert.deepEqual(annualDashboardStats(inYear(2026)),{total_jobs:1,total_cost_try:4000,total_sale_try:4800,total_profit_try:800,pending_hotel_invoices:0,pending_customer_invoices:0,pending_payments:0});
  assert.deepEqual(annualDashboardStats(inYear(2027)),{total_jobs:1,total_cost_try:500,total_sale_try:700,total_profit_try:200,pending_hotel_invoices:1,pending_customer_invoices:1,pending_payments:1});
  assert.equal(annualDashboardStats([]).total_jobs,0);
});
