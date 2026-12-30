const yearFormatter = new Intl.DateTimeFormat("en", {year:"numeric",timeZone:"Europe/Istanbul"});

export function dashboardYear(date = new Date()) {
  return Number(yearFormatter.format(date));
}

export function dashboardYears(date = new Date()) {
  return Array.from({length:Math.max(2027,dashboardYear(date))-2026+1},(_,i)=>2026+i);
}

export function dashboardBounds(year) {
  // Turkey uses UTC+03:00 throughout 2026 and later.
  return {
    from:new Date(`${year}-01-01T00:00:00+03:00`).toISOString(),
    to:new Date(`${year+1}-01-01T00:00:00+03:00`).toISOString()
  };
}

export function annualDashboardStats(jobs) {
  return jobs.reduce((s,job)=>{
    const exchange=Number(job.exchange_rate)||1;
    const cost=(Number(job.cost)||0)*exchange;
    const sale=(Number(job.sale)||0)*exchange;
    s.total_jobs++;
    s.total_cost_try+=cost;
    s.total_sale_try+=sale;
    s.total_profit_try+=sale-cost;
    if(job.hotel_invoice_status==="Bekliyor")s.pending_hotel_invoices++;
    if(job.customer_invoice_status==="Kesilmedi")s.pending_customer_invoices++;
    if(job.payment_status==="Bekliyor"||job.payment_status==="Kısmi")s.pending_payments++;
    return s;
  },{total_jobs:0,total_cost_try:0,total_sale_try:0,total_profit_try:0,pending_hotel_invoices:0,pending_customer_invoices:0,pending_payments:0});
}
