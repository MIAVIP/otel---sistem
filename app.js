import { cardFilterOptions, cardSpending, canReadCardDirectly, collectCardRpcRows } from "./card-spending.mjs";
import { APPROVED_CARDS, cardOptions, originalCardChoice, paymentChoice } from "./payment-cards.mjs";
import { dashboardYear, dashboardYears, dashboardBounds, annualDashboardStats } from "./dashboard-year.mjs";

const SUPABASE_URL = "https://mpwspnccuaqyitwghqip.supabase.co";
const SUPABASE_KEY = "sb_publishable_lWeTQWJVlynCDmQWcdDSVQ_E0AfIJJX";
const PAGE_SIZE = 50;
const DOMESTIC_VAT_RATE = 0.11;
const db = supabase.createClient(SUPABASE_URL, SUPABASE_KEY);

const state = {
  user: null,
  companies: [],
  customers: [],
  customerCompanies: [],
  cards: [],
  allCards: [],
  cardsLoadedAt: 0,
  originalPayment: null,
  jobs: [],
  currentPage: 0,
  totalJobs: 0,
  invoicePage: 0,
  paymentPage: 0,
  trashPage: 0,
  invoiceTotal: 0,
  reportCompanies: {},
  activePage: "dashboard",
  dashboardYear: dashboardYear(),
  dashboardRequest: 0,
  searchTimer: null,
  invoiceSearchTimer: null
};

const $ = id => document.getElementById(id);
const value = id => $(id).value.trim();
const selectedValues = id => [...$(id).options].filter(option => option.selected).map(option => option.value);
const esc = input => String(input ?? "").replace(/[&<>'"]/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;","'":"&#39;",'"':"&quot;"}[c]));
const moneyFormats=new Map();
const money = (amount, currency = "TL") => {
  const code=currency==="TL"?"TRY":currency;
  if(!moneyFormats.has(code))moneyFormats.set(code,new Intl.NumberFormat("tr-TR",{style:"currency",currency:code,maximumFractionDigits:2}));
  return moneyFormats.get(code).format(Number(amount)||0);
};
const moneyTry = amount => money(amount, "TL");
const dateFormat=new Intl.DateTimeFormat("tr-TR");
const dateTimeFormat=new Intl.DateTimeFormat("tr-TR",{dateStyle:"short",timeStyle:"short"});
const dateTR = d => d ? dateFormat.format(new Date(`${d}T00:00:00`)) : "-";
const dateTimeTR = d => d ? dateTimeFormat.format(new Date(d)) : "-";
const exportScripts = {
  XLSX:"https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js",
  JSZip:"https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js"
};
const scriptLoads=new Map();
function loadExportScript(name){
  if(window[name])return Promise.resolve(window[name]);
  if(scriptLoads.has(name))return scriptLoads.get(name);
  const request=new Promise((resolve,reject)=>{
    const script=document.createElement("script");
    script.src=exportScripts[name];script.async=true;
    script.onload=()=>window[name]?resolve(window[name]):reject(new Error(name+" bileşeni yüklenemedi."));
    script.onerror=()=>{script.remove();reject(new Error(name+" bileşeni yüklenemedi. Tekrar deneyin."));};
    document.head.append(script);
  }).catch(error=>{scriptLoads.delete(name);throw error;});
  scriptLoads.set(name,request);return request;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const normalizePersonName = name => String(name||"").normalize("NFKC").trim().replace(/\s+/g," ").toLocaleLowerCase("tr-TR");
const parseMoneyInput = input => {
  const normalized=String(input??"").trim().replace(/\s/g,"").replace(/\./g,"").replace(",",".").replace(/[^0-9.-]/g,"");
  const amount=Number(normalized);
  return Number.isFinite(amount)?amount:0;
};
const formatMoneyValue = input => new Intl.NumberFormat("tr-TR",{minimumFractionDigits:2,maximumFractionDigits:2}).format(parseMoneyInput(input));

function formatMoneyWhileTyping(input){
  let raw=String(input.value||"").replace(/\s/g,"").replace(/[^0-9,.]/g,"");
  const commaIndex=raw.lastIndexOf(",");
  let hasDecimal=commaIndex>=0, integerPart="", decimalPart="";
  if(hasDecimal){
    integerPart=raw.slice(0,commaIndex).replace(/\D/g,"");
    decimalPart=raw.slice(commaIndex+1).replace(/\D/g,"").slice(0,2);
  }else{
    const dots=[...raw.matchAll(/\./g)];
    const lastDot=raw.lastIndexOf(".");
    const digitsAfter=lastDot>=0?raw.slice(lastDot+1).replace(/\D/g,""):"";
    hasDecimal=dots.length===1&&digitsAfter.length>0&&digitsAfter.length<=2;
    integerPart=(hasDecimal?raw.slice(0,lastDot):raw).replace(/\D/g,"");
    decimalPart=hasDecimal?digitsAfter.slice(0,2):"";
  }
  integerPart=(integerPart||"0").replace(/^0+(?=\d)/,"");
  const grouped=integerPart.replace(/\B(?=(\d{3})+(?!\d))/g,".");
  input.value=grouped+(hasDecimal?`,`+decimalPart:"");
}

function setMoneyField(id,amount){ $(id).value=formatMoneyValue(String(amount??0).replace(".",",")); }
function updateMoneyCurrencySymbols(){
  const symbol={TL:"₺",EUR:"€",USD:"$"}[value("currency")]||value("currency");
  $("costCurrencySymbol").textContent=symbol;$("saleCurrencySymbol").textContent=symbol;
}

function toast(message, type = "success") {
  const el = $("toast");
  el.textContent = message;
  el.className = `toast show ${type}`;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.className = "toast", 3500);
}

function setBusy(button, busy, text = "İşleniyor...") {
  if (!button) return;
  if (busy) {
    button.dataset.oldText = button.textContent;
    button.textContent = text;
    button.disabled = true;
  } else {
    button.textContent = button.dataset.oldText || button.textContent;
    button.disabled = false;
  }
}

// Daily reauthentication uses the Istanbul calendar, not the token refresh time.
const DAILY_LOGIN_KEY = "miavip-hotel-daily-login-v1";
const dailyDateFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Istanbul", year: "numeric", month: "2-digit", day: "2-digit"
});
let activeSession = null;
let expiringSession = false;

function istanbulDay(time = Date.now()) {
  return dailyDateFormatter.formatToParts(new Date(time))
    .filter(part => part.type !== "literal")
    .map(part => part.type + ":" + part.value).join("|");
}

function sessionClaims(session) {
  try {
    const encoded = session.access_token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(atob(encoded));
  } catch (_) { return {}; }
}

function rememberDailyLogin(session) {
  const id = sessionClaims(session).session_id;
  if (!id) return;
  try { localStorage.setItem(DAILY_LOGIN_KEY, JSON.stringify({id, day: istanbulDay()})); }
  catch (_) { /* The token's password authentication claim can still be used. */ }
}

function currentDailySession(session, now = Date.now()) {
  if (!session?.user) return false;
  const claims = sessionClaims(session);
  if (!claims.session_id) return false;
  const day = istanbulDay(now);
  const passwordTimes = (Array.isArray(claims.amr) ? claims.amr : [])
    .filter(entry => entry.method === "password" && Number.isFinite(entry.timestamp))
    .map(entry => entry.timestamp * 1000);
  if (passwordTimes.length) {
    const lastPasswordTime = Math.max(...passwordTimes);
    return lastPasswordTime <= now + 60000 && istanbulDay(lastPasswordTime) === day;
  }
  // Older tokens may omit AMR. Only an explicit successful password sign-in
  // on this browser can establish the fallback for this exact session.
  try {
    const saved = JSON.parse(localStorage.getItem(DAILY_LOGIN_KEY) || "null");
    return saved?.id === claims.session_id && saved.day === day;
  } catch (_) { return false; }
}

function showSignedOut(message = "") {
  closeInvoicePreview();
  activeSession = null;
  state.user = null;
  $("loginView").classList.remove("hidden");
  $("appView").classList.add("hidden");
  $("loginPassword").value = "";
  if (message) $("loginError").textContent = message;
}

async function expireDailySession() {
  if (expiringSession) return;
  expiringSession = true;
  const message = "Günlük oturum süresi doldu. Lütfen e-posta ve şifrenizle tekrar giriş yapın.";
  showSignedOut(message);
  const button = $("loginButton");
  button.disabled = true;
  try {
    await db.auth.signOut({scope: "local"});
  } catch (_) {
    // The old session remains blocked by the daily check even if offline.
  } finally {
    button.disabled = false;
    expiringSession = false;
    if (!state.user) $("loginError").textContent = message;
  }
}

function checkDailySession() {
  if (activeSession && !currentDailySession(activeSession)) void expireDailySession();
}

async function init() {
  bindEvents();
  const { data: { session } } = await db.auth.getSession();
  // Avoid waiting for other Supabase calls inside the auth callback.
  db.auth.onAuthStateChange((_event, newSession) => {
    setTimeout(() => { if (!expiringSession) void applySession(newSession); }, 0);
  });
  await applySession(session);
  window.setInterval(checkDailySession, 15000);
  window.addEventListener("focus", checkDailySession);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) checkDailySession();
  });
  window.addEventListener("pageshow", checkDailySession);
}

async function applySession(session) {
  if (!session?.user) { showSignedOut(); return; }
  if (!currentDailySession(session)) { await expireDailySession(); return; }
  const sameSession = state.user && sessionClaims(activeSession).session_id === sessionClaims(session).session_id;
  activeSession = session;
  if (sameSession) return;
  state.user = session.user;
  $("loginView").classList.add("hidden");
  $("appView").classList.remove("hidden");
  $("loginError").textContent = "";
  $("userEmail").textContent = state.user.email || "Yetkili kullanıcı";
  try {
    await loadLookups();
    await Promise.all([loadDashboard(), checkLegacyDocuments()]);
  } catch (error) {
    if (state.user) handleError(error, "Sistem verileri yüklenemedi");
  }
}

function bindEvents() {
  $("dashboardYearTabs").addEventListener("click", event => {
    const button=event.target.closest("button[data-dashboard-year]");
    if(!button)return;
    state.dashboardYear=Number(button.dataset.dashboardYear);
    void loadDashboard().catch(error=>handleError(error,"Dashboard yüklenemedi"));
  });
  $("loginForm").addEventListener("submit", login);
  $("logoutButton").addEventListener("click", () => db.auth.signOut({scope:"local"}));
  $("nav").addEventListener("click", e => {
    const page = e.target.closest("button")?.dataset.page;
    if (page) { if(page==="activity"){state.activityJob=null;state.activityCursor=null;} navigate(page); }
  });
  document.addEventListener("click", e => {
    const page = e.target.closest("[data-go]")?.dataset.go;
    if (page) navigate(page);
  });
  $("menuButton").addEventListener("click", () => document.querySelector(".sidebar").classList.toggle("open"));
  $("jobForm").addEventListener("submit", saveJob);
  $("cancelEditButton").addEventListener("click", resetJobForm);
  $("addCompanyButton").addEventListener("click", addCompanyFromForm);
  $("addCustomerButton").addEventListener("click", addCustomerFromForm);
  $("customerPageAdd").addEventListener("click", addCustomerFromPage);
  $("paymentMethod").addEventListener("change", toggleCardField);
  $("customerSearch").addEventListener("input", renderCustomerSearchResults);
  $("customerSearch").addEventListener("focus", renderCustomerSearchResults);
  $("customerCompanyOnly").addEventListener("change", renderCustomerSearchResults);
  $("companyId").addEventListener("change", renderCustomerSearchResults);
  $("customerListSearch").addEventListener("input", renderCustomers);
  $("customerListCompanyFilter").addEventListener("change", renderCustomers);
  $("exportFilteredJobsButton").addEventListener("click", exportFilteredJobs);
  $("invoiceKindTabs").addEventListener("click", event => {
    const button=event.target.closest("button[data-kind]"); if(!button)return;
    $("invoiceKind").value=button.dataset.kind;
    $("invoiceKindTabs").querySelectorAll("button").forEach(item=>item.classList.toggle("active",item===button));
    state.invoicePage=0; loadInvoiceArchive();
  });
  ["invoiceDateField","invoiceDateFrom","invoiceDateTo","invoiceCompanyId","invoiceJobType"]
    .forEach(id => $(id).addEventListener("change", () => {state.invoicePage=0; loadInvoiceArchive();}));
  $("invoiceSearch").addEventListener("input", () => {
    clearTimeout(state.invoiceSearchTimer);
    state.invoiceSearchTimer=setTimeout(()=>{state.invoicePage=0;loadInvoiceArchive();},350);
  });
  $("invoiceThisMonthButton").addEventListener("click", setInvoiceThisMonth);
  $("clearInvoiceFiltersButton").addEventListener("click", clearInvoiceFilters);
  $("downloadFilteredInvoicesButton").addEventListener("click", downloadFilteredInvoices);
  $("currency").addEventListener("change", async () => {
    if (value("currency") === "TL") $("exchangeRate").value = "1";
    else await fetchRate(value("currency"));
    updateMoneyCurrencySymbols();
  });
  ["cost","sale"].forEach(id=>{
    $(id).addEventListener("input",event=>formatMoneyWhileTyping(event.target));
    $(id).addEventListener("blur",event=>event.target.value=formatMoneyValue(event.target.value));
    $(id).addEventListener("focus",event=>event.target.select());
  });
  ["filterCompanyId","filterJobType","filterDateField","filterDateFrom","filterDateTo","filterCurrency","filterPaymentMethod","filterCard","filterHotelInvoice","filterCustomerInvoice","filterPayment","filterSort"]
    .forEach(id => $(id).addEventListener("change", () => {state.currentPage=0; invalidateCardResults(); loadJobs();}));
  $("searchInput").addEventListener("input", () => {
    clearTimeout(state.searchTimer);
    state.searchTimer = setTimeout(() => {state.currentPage=0; invalidateCardResults(); loadJobs();}, 350);
  });
  $("migrateDocumentsButton").addEventListener("click", migrateLegacyDocuments);
  $("downloadBackupButton").addEventListener("click", downloadFullBackup);
  $("clearJobFiltersButton").addEventListener("click", clearJobFilters);
}

async function login(event) {
  event.preventDefault();
  const button = $("loginButton");
  setBusy(button, true, "Giriş yapılıyor...");
  $("loginError").textContent = "";
  try {
    const { data, error } = await db.auth.signInWithPassword({email:value("loginEmail"), password:$("loginPassword").value});
    if (error || !data.session) {
      $("loginError").textContent = "E-posta veya şifre hatalı.";
      return;
    }
    rememberDailyLogin(data.session);
    $("loginPassword").value = "";
    await applySession(data.session);
  } catch (_) {
    $("loginError").textContent = "Giriş yapılamadı. Lütfen tekrar deneyin.";
  } finally {
    setBusy(button, false);
  }
}

async function navigate(page, {trashJobId=null, jobResult=null}={}) {
  state.trashJobId=page==="trash"?trashJobId:null;
  state.activePage = page;
  document.querySelectorAll(".page").forEach(p => p.classList.remove("active"));
  $(`page-${page}`).classList.add("active");
  document.querySelectorAll("#nav button").forEach(b => b.classList.toggle("active", b.dataset.page === page));
  document.querySelector(".sidebar").classList.remove("open");
  if (page === "dashboard") await loadDashboard();
  if (page === "newJob" && !value("jobId")) resetJobForm(false);
  if (page === "jobs") {state.currentPage=0; invalidateCardResults(); await refreshCardFilterOptions().catch(console.warn); await loadJobs(jobResult);}
  if (page === "customers") renderCustomers();
  if (page === "invoices") {state.invoicePage=0; await loadInvoiceArchive();}
  if (page === "payments") {state.paymentPage=0; await loadSpecialJobs("payments");}
  if (page === "reports") await loadReports();
  if (page === "trash") {state.trashPage=0; await loadTrash(jobResult);}
  if (page === "activity") { if (!state.activityJob) state.activityCursor=null; await loadActivity(); }
  window.scrollTo({top:0, behavior:"smooth"});
}

async function loadLookups() {
  const [companies, customers, cards, customerCompanies] = await Promise.all([
    getAllRows("companies","id,name",q=>q.is("deleted_at",null).order("name").order("id")),
    getAllRows("customers","id,name",q=>q.is("deleted_at",null).order("name").order("id")),
    getAllRows("payment_cards","id,name,deleted_at",q=>q.order("name").order("id")),
    getAllRows("customer_companies","customer_id,company_id",q=>q.order("customer_id").order("company_id"))
  ]);
  Object.assign(state,{companies,customers,cards:cards.filter(card=>!card.deleted_at),allCards:cards,cardsLoadedAt:Date.now(),customerCompanies});
  fillSelect($("companyId"), state.companies, "Firma seç");
  fillSelect($("filterCompanyId"), state.companies, "Tüm firmalar");
  fillSelect($("customerListCompanyFilter"), state.companies, "Tüm firmalar");
  fillSelect($("invoiceCompanyId"), state.companies, "Tüm firmalar");
  fillSelect($("customerIds"), state.customers, null);
  renderPaymentCards();
  renderCardFilterOptions();
  renderCustomerPageCompanyChecks();
  renderSelectedCustomers();
}

function fillSelect(select, rows, placeholder) {
  const current = select.multiple ? selectedValues(select.id) : select.value;
  select.innerHTML = (placeholder !== null ? `<option value="">${esc(placeholder)}</option>` : "") + rows.map(row => `<option value="${esc(row.id)}">${esc(row.name)}</option>`).join("");
  if (select.multiple) [...select.options].forEach(o => o.selected = current.includes(o.value));
  else if (rows.some(r => r.id === current)) select.value = current;
}

let indexedLinks=null,indexedLinkCount=-1,customerCompanyIndex=new Map();
function getCustomerCompanyIds(customerId) {
  if(indexedLinks!==state.customerCompanies||indexedLinkCount!==state.customerCompanies.length){
    indexedLinks=state.customerCompanies;indexedLinkCount=indexedLinks.length;
    customerCompanyIndex=new Map();
    for(const link of indexedLinks){
      const ids=customerCompanyIndex.get(link.customer_id)||[];
      ids.push(link.company_id);customerCompanyIndex.set(link.customer_id,ids);
    }
  }
  return customerCompanyIndex.get(customerId)||[];
}

function getCustomerCompanyNames(customerId) {
  const ids = new Set(getCustomerCompanyIds(customerId));
  return state.companies.filter(company=>ids.has(company.id)).map(company=>company.name);
}

function renderCustomerPageCompanyChecks() {
  $("customerPageCompanyChecks").innerHTML = state.companies.map(company => `
    <div class="company-check">
      <label><input type="checkbox" value="${company.id}"><span>${esc(company.name)}</span></label>
      <button class="company-delete-button" type="button" title="Firmayı sil" aria-label="${esc(company.name)} firmasını sil" onclick="archiveCompany('${company.id}')">Sil</button>
    </div>`).join("");
}

function renderCustomerSearchResults() {
  const area = $("customerSearchResults");
  const query = value("customerSearch").toLocaleLowerCase("tr-TR");
  if (!query) {
    area.innerHTML = '<div class="customer-hint">Misafir bulmak için yukarıya isim yaz.</div>';
    return;
  }
  const selected = new Set(selectedValues("customerIds"));
  const selectedCompanyId = value("companyId");
  const companyOnly = $("customerCompanyOnly").checked && !!selectedCompanyId;
  const matches = state.customers
    .filter(customer => customer.name.toLocaleLowerCase("tr-TR").includes(query))
    .filter(customer => !companyOnly || getCustomerCompanyIds(customer.id).includes(selectedCompanyId))
    .sort((a,b) => {
      const aMatch=getCustomerCompanyIds(a.id).includes(selectedCompanyId)?1:0;
      const bMatch=getCustomerCompanyIds(b.id).includes(selectedCompanyId)?1:0;
      return bMatch-aMatch || a.name.localeCompare(b.name,"tr");
    })
    .slice(0, 12);
  area.innerHTML = matches.length ? matches.map(customer => `
    <button class="customer-result-button ${selected.has(customer.id)?"selected":""}" type="button" onclick="selectCustomer('${customer.id}')">
      <span><strong>${esc(customer.name)}</strong><small>${esc(getCustomerCompanyNames(customer.id).join(", ")||"Firma atanmamış")}</small></span>
      <small>${selected.has(customer.id)?"Seçildi":"Seç"}</small>
    </button>`).join("") : `<div class="customer-hint">${companyOnly?"Seçili firmada bu isimle müşteri bulunamadı. Tüm müşterileri görmek için kutunun işaretini kaldırabilirsin.":"Bu isimle kayıtlı misafir bulunamadı."}</div>`;
}

function renderSelectedCustomers() {
  const selected = new Set(selectedValues("customerIds"));
  $("selectedCustomers").innerHTML = state.customers
    .filter(customer => selected.has(customer.id))
    .map(customer => `<span class="selected-customer">${esc(customer.name)}<button type="button" aria-label="${esc(customer.name)} seçimini kaldır" onclick="removeSelectedCustomer('${customer.id}')">×</button></span>`)
    .join("");
}

function selectCustomer(id) {
  const option = [...$("customerIds").options].find(item => item.value === id);
  if (option) option.selected = true;
  $("customerSearch").value = "";
  renderSelectedCustomers();
  renderCustomerSearchResults();
  $("customerSearch").focus();
}

function removeSelectedCustomer(id) {
  const option = [...$("customerIds").options].find(item => item.value === id);
  if (option) option.selected = false;
  renderSelectedCustomers();
  renderCustomerSearchResults();
}
window.selectCustomer = selectCustomer;
window.removeSelectedCustomer = removeSelectedCustomer;

async function loadDashboard() {
  const year=state.dashboardYear;
  const request=++state.dashboardRequest;
  const {from,to}=dashboardBounds(year);
  $("dashboardYearTabs").innerHTML=dashboardYears().map(y=>`<button type="button" data-dashboard-year="${y}" class="secondary${y===year?" active":""}" aria-pressed="${y===year}">${y}</button>`).join("");
  $("dashboardYearLabel").textContent=`${year} · İlk kayıt tarihine göre`;
  $("stats").innerHTML='<div class="stat"><span>Veriler yükleniyor…</span><strong>—</strong></div>';
  $("recentJobs").innerHTML=empty("İşler yükleniyor…");
  try {
    const records=[];
    // Use the immutable job creation timestamp, not document or update timestamps.
    for(;;){
      const {data,error}=await db.from("jobs").select("id,created_at,cost,sale,exchange_rate,hotel_invoice_status,customer_invoice_status,payment_status").is("deleted_at",null).gte("created_at",from).lt("created_at",to).order("created_at",{ascending:false}).order("id").range(records.length,records.length+999);
      if(error)throw error;
      if(request!==state.dashboardRequest)return;
      if(!data?.length)break;
      records.push(...data);
    }
    const s=annualDashboardStats(records);
    const profitRate=s.total_sale_try?s.total_profit_try/s.total_sale_try*100:0;
    const cards=[
      ["Toplam İş",s.total_jobs,""], ["Toplam Maliyet",moneyTry(s.total_cost_try),""],
      ["Toplam Satış",moneyTry(s.total_sale_try),""], ["Toplam Kâr",moneyTry(s.total_profit_try),"good"],
      ["Kâr Oranı",`%${profitRate.toFixed(1)}`,"good"], ["Bekleyen Gelen Fatura (Otel)",s.pending_hotel_invoices,"warn"],
      ["Kesilmeyen Giden Fatura",s.pending_customer_invoices,"warn"], ["Bekleyen Ödeme",s.pending_payments,"warn"]
    ];
    if(request!==state.dashboardRequest)return;
    $("stats").innerHTML=cards.map(([label,val,cls])=>`<div class="stat ${cls}"><span>${esc(label)}</span><strong>${esc(val)}</strong></div>`).join("");
    // Exact-ID lookup retains the existing company, guest, invoice and activity details.
    const recent=await fetchDashboardJobCards(records.slice(0,5).map(job=>job.id));
    await attachLastChanges(recent);
    if(request!==state.dashboardRequest)return;
    $("recentJobs").innerHTML=recent.length?recent.map(jobCard).join(""):empty(`${year} yılına ait henüz iş kaydı bulunmuyor.`);
  } catch(error) {
    if(request!==state.dashboardRequest)return;
    $("stats").innerHTML=empty("Yıl verileri alınamadı.");
    $("recentJobs").innerHTML=empty("İşler alınamadı.");
    throw error;
  }
}

async function fetchDashboardJobCards(ids){
  if(!ids.length)return [];
  const [jobs,links,documents]=await Promise.all([
    getAllRows("jobs","*",q=>q.in("id",ids).is("deleted_at",null).order("id")),
    getAllRows("job_customers","job_id,customer_id",q=>q.in("job_id",ids).order("job_id").order("customer_id")),
    getAllRows("job_documents","id,job_id,kind,original_name,storage_path,mime_type,size_bytes,created_at",q=>q.in("job_id",ids).is("deleted_at",null).order("id"))
  ]);
  const companyIds=[...new Set(jobs.map(job=>job.company_id).filter(Boolean))];
  const customerIds=[...new Set(links.map(link=>link.customer_id))];
  async function names(table,ids){
    const out=[];
    for(let i=0;i<ids.length;i+=100)out.push(...await getAllRows(table,"id,name",q=>q.in("id",ids.slice(i,i+100)).order("id")));
    return new Map(out.map(row=>[row.id,row]));
  }
  const [companies,customers]=await Promise.all([names("companies",companyIds),names("customers",customerIds)]);
  const byId=new Map(jobs.map(job=>[job.id,job]));
  return ids.filter(id=>byId.has(id)).map(id=>{
    const job=byId.get(id);
    return {...job,company_name:companies.get(job.company_id)?.name||"-",card_name:state.allCards.find(c=>c.id===job.payment_card_id)?.name||"",customers:links.filter(link=>link.job_id===id).map(link=>customers.get(link.customer_id)).filter(Boolean),documents:documents.filter(doc=>doc.job_id===id)};
  });
}

async function fetchJobs({search="", hotelInvoice="", customerInvoice="", payment="", companyId="", jobType="", dateField="check_in", dateFrom="", dateTo="", currency="", paymentMethod="", sort="created_desc", includeDeleted=false, onlyDeleted=false, limit=PAGE_SIZE, offset=0}={}) {
  // A pasted activity record ID is an exact lookup, independent of other filters.
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(search.trim())) {
    let q=db.from("jobs").select("*").eq("id",search.trim());
    if(onlyDeleted)q=q.not("deleted_at","is",null);
    else if(!includeDeleted)q=q.is("deleted_at",null);
    const {data:job,error}=await q.maybeSingle();
    if(error)throw error;
    if(!job)return {items:[],total:0};
    if(offset>0)return {items:[],total:1};
    const [company,links,docs]=await Promise.all([
      db.from("companies").select("name").eq("id",job.company_id).maybeSingle(),
      db.from("job_customers").select("customer_id").eq("job_id",job.id),
      db.from("job_documents").select("id,kind,original_name,storage_path,mime_type,size_bytes,created_at").eq("job_id",job.id).is("deleted_at",null)
    ]);
    for(const r of [company,links,docs])if(r.error)throw r.error;
    const customerIds=(links.data||[]).map(l=>l.customer_id);
    let customers=[];
    if(customerIds.length){
      const r=await db.from("customers").select("id,name").in("id",customerIds);
      if(r.error)throw r.error;
      customers=r.data||[];
    }
    return {items:[{...job,company_name:company.data?.name||"-",card_name:state.allCards.find(c=>c.id===job.payment_card_id)?.name||"",customers,documents:docs.data||[]}],total:1};
  }
  const {data,error} = await db.rpc("search_jobs_v3", {
    p_search:search, p_hotel_invoice_status:hotelInvoice, p_customer_invoice_status:customerInvoice,
    p_payment_status:payment, p_company_id:companyId||null, p_job_type:jobType,
    p_date_field:dateField||"check_in", p_date_from:dateFrom||null, p_date_to:dateTo||null, p_currency:currency,
    p_payment_method:paymentMethod, p_sort:sort, p_include_deleted:includeDeleted,
    p_only_deleted:onlyDeleted, p_limit:limit, p_offset:offset
  });
  if (error) throw error;
  const items = (data || []).map(row => ({...row.job, company_name:row.company_name, card_name:row.card_name, customers:row.customers||[], documents:row.documents||[]}));
  return {items, total:Number(data?.[0]?.total_count || 0)};
}

function isJobRecordId(value){return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(value||"").trim());}

// Exact lookup must include both active and soft-deleted jobs.
// If row-level visibility differs between REST and the existing trash RPC,
// look through the authorized trash result pages as a fallback.
async function lookupJobByRecordId(id){
  let directError=null;
  try{
    const result=await fetchJobs({search:id,includeDeleted:true});
    if(result.items.length)return result;
  }catch(error){directError=error;}
  const size=100;
  for(let offset=0;;offset+=size){
    const page=await fetchJobs({onlyDeleted:true,limit:size,offset});
    const match=page.items.find(j=>String(j.id).toLowerCase()===String(id).toLowerCase());
    if(match)return {items:[match],total:1};
    if(!page.items.length||offset+page.items.length>=page.total)break;
  }
  if(directError)throw directError;
  return {items:[],total:0};
}

let cardResultCache=null;
function invalidateCardResults(){cardResultCache=null;}
function renderCardFilterOptions(){
  const select=$("filterCard"),current=select.value;
  select.replaceChildren(new Option("Tüm kartlar",""));
  for(const option of cardFilterOptions(state.allCards))select.add(new Option(option.name,option.key));
  select.value=current;
  if(select.selectedIndex<0)select.value="";
}
async function refreshCardFilterOptions(){
  if(Date.now()-state.cardsLoadedAt<60000)return;
  const cards=await getAllRows("payment_cards","id,name,deleted_at",q=>q.order("name").order("id"));
  state.allCards=cards;state.cards=cards.filter(card=>!card.deleted_at);state.cardsLoadedAt=Date.now();
  renderCardFilterOptions();
}
function selectedCard(filters){return cardFilterOptions(state.allCards).find(card=>card.key===filters.card);}
function showCardSummary(filters,rows,exactId=false){
  const target=$("cardSpendingSummary"),card=selectedCard(filters);
  if(!card||exactId){target.classList.add("hidden");target.innerHTML="";return;}
  target.classList.remove("hidden");
  if(!rows){target.innerHTML='<span>Kart harcaması hesaplanıyor…</span>';return;}
  const stats=cardSpending(rows);
  target.innerHTML=`<div><span>Seçili kart · ${esc(card.name)}</span><strong>${moneyTry(stats.totalTry)}</strong><small>${stats.count.toLocaleString("tr-TR")} iş · Toplam maliyet (KDV dahil, kayıtlı kurla TL)</small><small>Banka ekstresi değil, sistemdeki iş maliyetleri.</small></div><div class="card-spending-currencies">${stats.byCurrency.map(([currency,total])=>`<span>${esc(currency)} <b>${money(total,currency)}</b></span>`).join("")}</div>`;
}
async function readCardRows(filters){
  const card=selectedCard(filters);
  if(!card?.ids.length)return {rows:[],hydrated:false};
  if(!canReadCardDirectly(filters)){
    const rows=await collectCardRpcRows(filters,card.ids,fetchJobs);
    return {rows,hydrated:true};
  }
  const rows=[];
  // Batch duplicate IDs for equivalent labels to keep request URLs bounded.
  for(let i=0;i<card.ids.length;i+=100){
    const ids=card.ids.slice(i,i+100);
    const page=await getAllRows("jobs","id,cost,currency,exchange_rate,payment_card_id,created_at,check_in",q=>{
      q=q.is("deleted_at",null).in("payment_card_id",ids);
      for(const [column,val] of [["company_id",filters.companyId],["job_type",filters.jobType],["currency",filters.currency],["payment_method",filters.paymentMethod],["hotel_invoice_status",filters.hotelInvoice],["customer_invoice_status",filters.customerInvoice],["payment_status",filters.payment]]){
        if(val)q=q.eq(column,val);
      }
      // created_at is a timestamp; match the selected calendar days in Istanbul.
      if(filters.dateField==="created_at"){
        if(filters.dateFrom)q=q.gte("created_at",filters.dateFrom+"T00:00:00+03:00");
        if(filters.dateTo){const next=new Date(filters.dateTo+"T00:00:00Z");next.setUTCDate(next.getUTCDate()+1);q=q.lt("created_at",next.toISOString().slice(0,10)+"T00:00:00+03:00");}
      }else{
        if(filters.dateFrom)q=q.gte("check_in",filters.dateFrom);
        if(filters.dateTo)q=q.lte("check_in",filters.dateTo);
      }
      return q.order("id");
    });
    rows.push(...page);
  }
  const field=filters.sort.startsWith("checkin_")?"check_in":"created_at",ascending=filters.sort.endsWith("_asc");
  rows.sort((a,b)=>{
    const av=a[field],bv=b[field];
    if(!av||!bv)return av? -1:bv?1:String(a.id).localeCompare(String(b.id));
    const order=field==="created_at"?Date.parse(av)-Date.parse(bv):String(av).localeCompare(String(bv));
    return (ascending?order:-order)||String(a.id).localeCompare(String(b.id));
  });
  return {rows,hydrated:false};
}
async function getCardRows(filters){
  const key=JSON.stringify(filters);
  if(cardResultCache?.key===key)return cardResultCache.promise;
  const promise=readCardRows(filters);
  cardResultCache={key,promise};
  try{return await promise;}catch(error){if(cardResultCache?.promise===promise)invalidateCardResults();throw error;}
}
async function fetchCardJobPage(filters,offset=0,limit=PAGE_SIZE){
  const {rows,hydrated}=await getCardRows(filters);
  const page=rows.slice(offset,offset+limit);
  const items=hydrated?page:await fetchDashboardJobCards(page.map(row=>row.id));
  return {items,total:rows.length,cardRows:rows};
}

let jobsRequest=0;
async function loadJobs(preloaded=null) {
  const request=++jobsRequest;
  $("cardSpendingSummary").classList.add("hidden");
  $("jobsList").innerHTML = empty("Kayıtlar yükleniyor...");
  try {
    const filters = getCurrentJobFilters();
    const exactId=isJobRecordId(filters.search);
    if (!exactId && filters.dateFrom && filters.dateTo && filters.dateFrom > filters.dateTo) {
      $("jobsList").innerHTML = empty("Başlangıç tarihi bitiş tarihinden sonra olamaz.");
      $("filterResultSummary").textContent = "Tarih aralığını düzelt";
      $("pagination").innerHTML="";
      return;
    }
    showCardSummary(filters,null,exactId);
    const result = preloaded || (exactId ? await lookupJobByRecordId(filters.search) : filters.card ? await fetchCardJobPage(filters,state.currentPage*PAGE_SIZE) : await fetchJobs({...filters, offset:state.currentPage*PAGE_SIZE}));
    if(request!==jobsRequest||state.activePage!=="jobs")return;
    if (exactId && (state.activePage!=="jobs" || value("searchInput")!==filters.search)) return;
    if (exactId && result.items[0]?.deleted_at) {
      $("searchInput").value="";
      await navigate("trash",{trashJobId:result.items[0].id,jobResult:result});
      return;
    }
    if(!exactId&&!result.items.length&&state.currentPage>0){state.currentPage=0;return loadJobs();}
    state.jobs = result.items; state.totalJobs = result.total;
    showCardSummary(filters,result.cardRows||[],exactId);
    $("filterResultSummary").textContent = `${result.total.toLocaleString("tr-TR")} iş bulundu`;
    await attachLastChanges(result.items);
    if(request!==jobsRequest||state.activePage!=="jobs")return;
    $("jobsList").innerHTML = result.items.length ? result.items.map(jobCard).join("") : empty("Filtreye uygun kayıt bulunamadı.");
    renderPagination();
  } catch (error) { if(request===jobsRequest){ $("cardSpendingSummary").classList.add("hidden"); $("jobsList").innerHTML=empty("İşler yüklenemedi. Tekrar deneyin."); handleError(error,"İşler yüklenemedi");} }
}

function getCurrentJobFilters() {
  return {
    search:value("searchInput"), companyId:value("filterCompanyId"), jobType:value("filterJobType"), dateField:value("filterDateField")||"check_in",
    dateFrom:value("filterDateFrom"), dateTo:value("filterDateTo"), currency:value("filterCurrency"),
    paymentMethod:value("filterPaymentMethod"), card:value("filterCard"), hotelInvoice:value("filterHotelInvoice"),
    customerInvoice:value("filterCustomerInvoice"), payment:value("filterPayment"), sort:value("filterSort")||"created_desc"
  };
}

function clearJobFilters() {
  ["searchInput","filterCompanyId","filterJobType","filterDateFrom","filterDateTo","filterCurrency","filterPaymentMethod","filterCard","filterHotelInvoice","filterCustomerInvoice","filterPayment"]
    .forEach(id => $(id).value="");
  $("filterDateField").value="check_in";
  $("filterSort").value="created_desc";
  state.currentPage=0;
  invalidateCardResults();loadJobs();
}

function jobCard(job, options={}) {
  const names = (job.customers||[]).map(c=>c.name).join(", ") || "-";
  const profit = (Number(job.sale)-Number(job.cost));
  const deleted = !!job.deleted_at;
  const saleMissing = Number(job.sale) === 0;
  return `<article class="job-card">
    <div class="job-top"><div class="job-title"><h3>${esc(job.hotel_name)}</h3><p>${esc(job.company_name)} · ${esc(names)}</p></div><div class="job-sale ${saleMissing?"sale-missing":""}" ${saleMissing?'title="Satış tutarı girilmemiş"':""}><span>Satış${saleMissing?" · Girilmedi":""}</span><strong>${money(job.sale,job.currency)}</strong></div></div>
    <div class="badges">
      ${badge(`Gelen Fatura: ${job.hotel_invoice_status}`,job.hotel_invoice_status!=="Bekliyor")}
      ${badge(`Giden Fatura: ${job.customer_invoice_status}`,job.customer_invoice_status==="Kesildi")}
      ${badge(`Ödeme: ${job.payment_status}`,job.payment_status==="Alındı")}
    </div>
    <div class="job-grid">
      <div><span>İşin Girildiği Tarih</span><b>${dateTimeTR(job.created_at)}</b></div>
      <div><span>Tarih</span><b>${dateTR(job.check_in)} – ${dateTR(job.check_out)}</b></div>
      <div><span>Oda</span><b>${esc(job.room_count)} · ${esc(job.room_type||"-")}</b></div>
      <div class="job-payment-card"><span>Ödeme yöntemi / Kart</span><b>${esc(job.payment_method||"-")}${job.payment_card_id?` · ${esc(job.card_name||state.allCards.find(c=>c.id===job.payment_card_id)?.name||"Eski kayıtlı kart")}`:""}</b></div>
      <div><span>Maliyet</span><b>${money(job.cost,job.currency)}</b></div>
      <div class="${saleMissing?"sale-missing":""}" ${saleMissing?'title="Satış tutarı girilmemiş"':""}><span>Satış${saleMissing?" · Girilmedi":""}</span><b>${money(job.sale,job.currency)}</b></div>
      <div><span>Kâr</span><b>${money(profit,job.currency)}</b></div>
    </div>
    <div class="activity-last"><span>Son değiştiren</span><b>${esc(job.lastChange ? (job.lastChange.actor_email || "Sistem / SQL") : (job.activityUnavailable ? "Geçmiş kullanılamıyor" : "Henüz kayıt yok"))}</b>${job.lastChange?`<small>${esc(activityDate(job.lastChange.occurred_at))}</small>`:""}</div>
    <div class="job-actions">
      <button class="secondary" onclick="openJobActivity(this.dataset.job)" data-job="${esc(job.id)}">İşlem geçmişi</button>
      ${(job.documents||[]).map((d,index)=>`<button class="secondary" title="${esc(d.original_name)}" onclick="openDocument('${d.id}')">${d.kind==="outgoing"?"Giden":"Gelen"} fatura${job.documents.length>1?` ${index+1}`:""}</button>`).join("")}
      ${deleted ? `<button class="primary" onclick="restoreJob('${job.id}',${job.version})">Geri yükle</button><button class="danger" onclick="permanentlyDeleteJob('${job.id}',${job.version},this)">Kalıcı sil</button>` : `<button class="secondary" onclick="editJob('${job.id}')">Düzenle</button><button class="danger" onclick="deleteJob('${job.id}',${job.version})">Çöpe taşı</button>`}
    </div>
  </article>`;
}

const activityDate = d => d ? new Intl.DateTimeFormat("tr-TR",{dateStyle:"short",timeStyle:"short",timeZone:"Europe/Istanbul"}).format(new Date(d)) : "-";
let activityRequest=0;
async function attachLastChanges(jobs){
  if(!jobs.length)return;
  try{
    const {data,error}=await db.rpc("miavip_job_last_changes",{p_job_ids:jobs.map(j=>String(j.id))});
    if(error){jobs.forEach(j=>j.activityUnavailable=true);return;}
    const byId=new Map((data||[]).map(r=>[r.job_id,r]));
    jobs.forEach(j=>j.lastChange=byId.get(String(j.id)));
  }catch(e){jobs.forEach(j=>j.activityUnavailable=true);console.warn("İşlem geçmişi yüklenemedi",e);}
}
window.copyActivityId=async button=>{
  try { await navigator.clipboard.writeText(button.dataset.copyId); toast("Kayıt ID kopyalandı."); }
  catch(e){toast("Kopyalanamadı. ID metnini seçerek kopyalayabilirsin.","error");}
};
window.findActivityJob=async button=>{
  const id=button.dataset.jobId;
  button.disabled=true;
  try{
    const result=await lookupJobByRecordId(id);
    const job=result.items[0];
    if(!job){toast("İş artık bulunamıyor; kalıcı olarak silinmiş olabilir.","error");return;}
    if(job.deleted_at){
      $("searchInput").value="";
      await navigate("trash",{trashJobId:job.id,jobResult:result});
      return;
    }
    $("searchInput").value=id;
    ["filterCompanyId","filterJobType","filterDateFrom","filterDateTo","filterCurrency","filterPaymentMethod","filterCard","filterHotelInvoice","filterCustomerInvoice","filterPayment"].forEach(k=>$(k).value="");
    await navigate("jobs",{jobResult:result});
  }catch(error){handleError(error,"İş bulunamadı");}
  finally{button.disabled=false;}
};
window.showAllTrash=()=>navigate("trash");
window.openJobActivity=id=>{state.activityJob=id;state.activityCursor=null;navigate("activity");};
window.resetActivity=()=>{state.activityJob=null;state.activityCursor=null;loadActivity();};
window.refreshActivity=()=>{state.activityCursor=null;loadActivity();};
window.nextActivity=()=>{if(state.activityNext){state.activityCursor=state.activityNext;loadActivity();}};
function activityValue(v){if(v===null||v===undefined||v==="")return "—";return typeof v==="number"?v.toLocaleString("tr-TR",{maximumFractionDigits:6}):String(v);}
async function loadActivity(){
  const request=++activityRequest;
  const target=$("activityRows");
  $("activityFilter").textContent=state.activityJob?"Seçili işe ait işlemler":"Tüm kayıtlar";
  $("activityReset").classList.toggle("hidden",!state.activityJob);
  $("activityNext").disabled=true;
  target.innerHTML=empty("İşlemler yükleniyor...");
  try{
    let q=db.from("miavip_activity_log").select("id,occurred_at,actor_email,record_id,job_id,record_label,action,changes").not("action","in",'("Misafir bağlantısı eklendi","Misafir bağlantısı kaldırıldı","Misafir bağlantısı güncellendi")').order("id",{ascending:false}).limit(51);
    if(state.activityJob)q=q.eq("job_id",state.activityJob);
    if(state.activityCursor)q=q.lt("id",state.activityCursor);
    const {data,error}=await q;
    if(request!==activityRequest)return;
    if(error)throw error;
    const rows=(data||[]).slice(0,50);
    state.activityNext=data?.length>50?rows[rows.length-1].id:null;
    $("activityNext").disabled=!state.activityNext;
    target.innerHTML=rows.length?'<div class="activity-scroll"><table class="activity-table"><thead><tr><th>İşlem tarihi</th><th>Kullanıcı</th><th>Kayıt</th><th>Kayıt ID</th><th>Yapılan işlem</th></tr></thead><tbody>'+rows.map(r=>`<tr><td>${esc(activityDate(r.occurred_at))}</td><td>${esc(r.actor_email||"Sistem / SQL")}</td><td>${esc(r.record_label)}</td><td>${r.job_id||r.record_id?`<div style="display:flex;flex-wrap:wrap;align-items:center;gap:5px"><code style="overflow-wrap:anywhere;user-select:all;font-size:11px">${esc(r.job_id||r.record_id)}</code><button class="secondary" type="button" style="padding:4px 8px;font-size:11px" data-copy-id="${esc(r.job_id||r.record_id)}" onclick="copyActivityId(this)">Kopyala</button>${r.job_id?`<button class="secondary" type="button" style="padding:4px 8px;font-size:11px" data-job-id="${esc(r.job_id)}" onclick="findActivityJob(this)">İşi bul</button>`:""}</div>`:"—"}</td><td><b>${esc(r.action)}</b>${(Array.isArray(r.changes)?r.changes:[]).map(c=>`<div class="activity-change">${esc(c.label)}${Object.hasOwn(c,"before")?`: ${esc(activityValue(c.before))} → ${esc(activityValue(c.after))}`:" değişti"}</div>`).join("")}</td></tr>`).join("")+'</tbody></table></div>':empty("Bu filtreye ait henüz işlem kaydı yok.");
  }catch(e){
    if(request!==activityRequest)return;
    target.innerHTML=empty("İşlem geçmişi yüklenemedi. Veritabanı kurulumu ve erişim izinlerini kontrol edin.");
    console.warn(e);
  }
}
function badge(text, done) { return `<span class="badge ${done?"done":"pending"}">${esc(text)}</span>`; }
function empty(text) { return `<div class="empty">${esc(text)}</div>`; }

function renderPagination() {
  const pages = Math.ceil(state.totalJobs/PAGE_SIZE);
  $("pagination").innerHTML = pages <= 1 ? "" : `<button class="secondary" ${state.currentPage===0?"disabled":""} onclick="changePage(-1)">← Önceki</button><span>${state.currentPage+1} / ${pages}</span><button class="secondary" ${state.currentPage>=pages-1?"disabled":""} onclick="changePage(1)">Sonraki →</button>`;
}
window.changePage = async delta => {state.currentPage+=delta; await loadJobs(); window.scrollTo({top:0,behavior:"smooth"});};

async function exportFilteredJobs() {
  const button = $("exportFilteredJobsButton");
  setBusy(button, true, "Excel hazırlanıyor...");
  try {
    await loadExportScript("XLSX");
    const filters = getCurrentJobFilters();
    if (filters.dateFrom && filters.dateTo && filters.dateFrom > filters.dateTo) return toast("Tarih aralığını düzeltmelisin.", "error");
    const cardFiltered=filters.card&&!isJobRecordId(filters.search);
    const first = cardFiltered?await fetchCardJobPage(filters,0,100):await fetchJobs({...filters, limit:100, offset:0});
    const jobs = [...first.items];
    for (let offset=100; offset<first.total; offset+=100) {
      button.textContent = `Kayıtlar alınıyor (${Math.min(offset,first.total)}/${first.total})...`;
      const page = cardFiltered?await fetchCardJobPage(filters,offset,100):await fetchJobs({...filters, limit:100, offset});
      jobs.push(...page.items);
    }
    if (!jobs.length) return toast("Excel'e aktarılacak iş bulunamadı.", "error");

    const rows = jobs.map(job => {
      const rate = job.job_type === "YURT DIŞI" ? 0 : DOMESTIC_VAT_RATE;
      const cost = Number(job.cost)||0, sale = Number(job.sale)||0, exchange = Number(job.exchange_rate)||1;
      const costNet = cost/(1+rate), saleNet = sale/(1+rate);
      const profit = sale-cost, profitNet = saleNet-costNet;
      const nights = calculateNights(job.check_in, job.check_out);
      return {
        "Firma":job.company_name||"", "Otel":job.hotel_name||"",
        "Misafirler":(job.customers||[]).map(customer=>customer.name).join(", "),
        "İşin Girildiği Tarih":job.created_at?new Date(job.created_at).toLocaleString("tr-TR"):"",
        "Oda Sayısı":Number(job.room_count)||0, "Oda Tipi":job.room_type||"",
        "Check-in":job.check_in||"", "Check-out":job.check_out||"", "Geceleme":nights,
        "Oda Gece":nights*(Number(job.room_count)||0), "Talep Eden":job.requester||"",
        "Talep Kanalı":job.request_channel||"", "İş Tipi":job.job_type||"",
        "Para Birimi":job.currency||"TL", "Kur":exchange, "KDV Oranı (%)":rate*100,
        "Maliyet KDV Hariç":round2(costNet), "Maliyet KDV":round2(cost-costNet),
        "Maliyet KDV Dahil":cost, "Satış KDV Hariç":round2(saleNet),
        "Satış KDV":round2(sale-saleNet), "Satış KDV Dahil":sale,
        "Kâr KDV Hariç":round2(profitNet), "Kâr KDV Dahil":round2(profit),
        "Kâr Yüzdesi (%)":costNet ? round2((profitNet/costNet)*100) : 0,
        "Maliyet TL":round2(cost*exchange), "Satış TL":round2(sale*exchange),
        "Kâr TL":round2(profit*exchange), "Ödeme Yöntemi":job.payment_method||"",
        "Kart":job.card_name||state.allCards.find(card=>card.id===job.payment_card_id)?.name||"", "Gelen Fatura Durumu":job.hotel_invoice_status||"",
        "Giden Fatura Durumu":job.customer_invoice_status||"", "Ödeme":job.payment_status||"",
        "Gelen Fatura Sayısı":(job.documents||[]).filter(document=>document.kind!=="outgoing").length,
        "Giden Fatura Sayısı":(job.documents||[]).filter(document=>document.kind==="outgoing").length, "Ekstralar":job.extras||"",
        "Notlar":job.notes||"", "Kayıt ID":job.id
      };
    });
    const sheet = XLSX.utils.json_to_sheet(rows);
    sheet["!autofilter"] = {ref:sheet["!ref"]};
    sheet["!cols"] = Object.keys(rows[0]).map(key => ({wch:Math.min(Math.max(key.length+2, 13), key.includes("Not")||key.includes("Misafir")||key.includes("Otel")?38:22)}));
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, sheet, "İşler");
    const companyName = state.companies.find(company=>company.id===filters.companyId)?.name || "";
    const filterSheet = XLSX.utils.aoa_to_sheet([
      ["Uygulanan Filtre", "Değer"], ["Genel arama", filters.search||"Tümü"], ["Firma", companyName||"Tümü"],
      ["İş tipi", filters.jobType||"Tümü"], ["Tarih ölçütü", filters.dateField==="created_at"?"İşin girildiği tarih":"Check-in tarihi"],
      ["Tarih başlangıç", filters.dateFrom||"Tümü"], ["Tarih bitiş", filters.dateTo||"Tümü"], ["Para birimi", filters.currency||"Tümü"],
      ["Ödeme yöntemi", filters.paymentMethod||"Tümü"], ["Kart",selectedCard(filters)?.name||"Tümü"], ["Gelen fatura durumu", filters.hotelInvoice||"Tümü"],
      ["Giden fatura durumu", filters.customerInvoice||"Tümü"], ["Ödeme durumu", filters.payment||"Tümü"],
      ["Sıralama", $("filterSort").selectedOptions[0]?.textContent||"En son eklenen"],
      ["Dışa aktarma tarihi", new Date().toLocaleString("tr-TR")], ["Toplam iş", jobs.length]
    ]);
    filterSheet["!cols"]=[{wch:24},{wch:42}];
    XLSX.utils.book_append_sheet(workbook, filterSheet, "Filtreler");
    const searchLabel = filters.search || selectedCard(filters)?.name || companyName || filters.jobType || "Tum_Isler";
    const safeLabel = searchLabel.normalize("NFKD").replace(/[^a-zA-Z0-9_-]/g,"_").replace(/_+/g,"_").slice(0,45);
    XLSX.writeFile(workbook, `MIA_${safeLabel}_${new Date().toISOString().slice(0,10)}.xlsx`, {compression:true});
    toast(`${jobs.length} iş Excel olarak indirildi.`);
  } catch (error) {
    handleError(error, "Excel oluşturulamadı");
  } finally {
    setBusy(button, false);
  }
}

function calculateNights(checkIn, checkOut) {
  if (!checkIn || !checkOut) return 0;
  const difference = (new Date(`${checkOut}T00:00:00`) - new Date(`${checkIn}T00:00:00`))/86400000;
  return Math.max(Number.isFinite(difference)?difference:0, 0);
}
function round2(number) { return Math.round((Number(number)+Number.EPSILON)*100)/100; }

async function saveJob(event) {
  event.preventDefault();
  if (value("checkIn") && value("checkOut") && value("checkOut") < value("checkIn")) return toast("Check-out tarihi check-in tarihinden önce olamaz.","error");
  if (!value("companyId") || !value("hotelName")) return toast("Firma ve otel zorunludur.","error");
  const button = $("saveJobButton"); setBusy(button,true,"Kaydediliyor...");
  try {
    const paymentMethod=value("paymentMethod");
    const paymentCardId=await resolvePaymentCard(paymentMethod,value("paymentCardId"));
    const payload = {
      company_id:value("companyId"), hotel_name:value("hotelName"), room_count:Number(value("roomCount")||1),
      room_type:value("roomType"), check_in:value("checkIn"), check_out:value("checkOut"), requester:value("requester"),
      request_channel:value("requestChannel"), job_type:value("jobType"), cost:parseMoneyInput(value("cost")), sale:parseMoneyInput(value("sale")),
      currency:value("currency"), exchange_rate:Number(value("exchangeRate")||1), payment_method:paymentMethod,
      payment_card_id:paymentCardId, hotel_invoice_status:value("hotelInvoiceStatus"),
      customer_invoice_status:value("customerInvoiceStatus"), payment_status:value("paymentStatus"), extras:value("extras"), notes:value("notes")
    };
    const customerIds=selectedValues("customerIds");
    const {data:saved,error} = await db.rpc("save_job", {
      p_job_id:value("jobId")||null, p_expected_version:Number(value("jobVersion")||0), p_job:payload, p_customer_ids:customerIds
    });
    if (error) throw error;
    customerIds.forEach(customerId=>{
      if(!state.customerCompanies.some(link=>link.customer_id===customerId&&link.company_id===payload.company_id))
        state.customerCompanies.push({customer_id:customerId,company_id:payload.company_id});
    });
    const incomingFiles=[...$("incomingInvoiceFiles").files];
    const outgoingFiles=[...$("outgoingInvoiceFiles").files];
    for (let i=0;i<incomingFiles.length;i++) {
      button.textContent=`Gelen fatura yükleniyor (${i+1}/${incomingFiles.length})...`;
      await uploadDocument(saved.id,incomingFiles[i],"incoming");
    }
    if(incomingFiles.length){
      const {error:statusError}=await db.from("jobs").update({hotel_invoice_status:"Geldi"}).eq("id",saved.id);
      if(statusError)throw statusError;
    }
    for (let i=0;i<outgoingFiles.length;i++) {
      button.textContent=`Giden fatura yükleniyor (${i+1}/${outgoingFiles.length})...`;
      await uploadDocument(saved.id,outgoingFiles[i],"outgoing");
    }
    if(outgoingFiles.length){
      const {error:statusError}=await db.from("jobs").update({customer_invoice_status:"Kesildi"}).eq("id",saved.id);
      if(statusError)throw statusError;
    }
    toast("İş güvenle kaydedildi.");
    invalidateCardResults();
    resetJobForm();
    void checkLegacyDocuments().catch(console.warn);
    await navigate("jobs");
  } catch (error) {
    if (String(error.message).includes("KAYIT_BASKA_YERDE_GUNCELLENDI")) toast("Bu kayıt başka bir ekranda değiştirilmiş. Sayfayı yenileyip tekrar dene.","error");
    else handleError(error,"İş kaydedilemedi");
  } finally {setBusy(button,false);}
}

async function uploadDocument(jobId,file,kind) {
  if (file.size > 20*1024*1024) throw new Error(`${file.name}: Dosya 20 MB sınırını aşıyor.`);
  if(!["application/pdf","image/jpeg","image/png","image/webp"].includes(file.type))throw new Error(`${file.name}: Yalnızca PDF, JPG, PNG veya WEBP yüklenebilir.`);
  if(!["incoming","outgoing"].includes(kind))throw new Error("Fatura türü geçersiz.");
  const safeName = file.name.normalize("NFKD").replace(/[^a-zA-Z0-9._-]/g,"_").slice(-140);
  const path = `${jobId}/${kind}/${crypto.randomUUID()}-${safeName}`;
  const {error:uploadError} = await db.storage.from("invoices").upload(path,file,{contentType:file.type||"application/octet-stream",upsert:false});
  if (uploadError) throw uploadError;
  const {error:metaError} = await db.from("job_documents").insert({job_id:jobId,kind,original_name:file.name,storage_path:path,mime_type:file.type,size_bytes:file.size,uploaded_by:state.user.id});
  if (metaError) {await db.storage.from("invoices").remove([path]); throw metaError;}
}

window.editJob = async id => {
  try {
    const {data,error}=await db.from("jobs").select("*").eq("id",id).single(); if(error) throw error;
    const [{data:company},{data:links},{data:docs}] = await Promise.all([
      db.from("companies").select("name").eq("id",data.company_id).single(), db.from("job_customers").select("customer_id").eq("job_id",id),
      db.from("job_documents").select("id,kind,original_name,storage_path,mime_type,size_bytes,legacy_data_url,created_at").eq("job_id",id).is("deleted_at",null)
    ]);
    const job={...data,company_name:company?.name,customers:(links||[]).map(l=>state.customers.find(c=>c.id===l.customer_id)).filter(Boolean),documents:(docs||[]).map(d=>({...d,is_legacy:!!d.legacy_data_url}))};
    fillJobForm(job); navigate("newJob");
  } catch(error){handleError(error,"Kayıt açılamadı");}
};

function fillJobForm(job) {
  $("jobFormTitle").textContent="İşi Düzenle"; $("saveJobButton").textContent="Değişiklikleri kaydet"; $("cancelEditButton").classList.remove("hidden");
  state.originalPayment={method:job.payment_method,cardId:job.payment_card_id||""};
  renderPaymentMethods();
  renderPaymentCards(originalCardChoice(state.cards,state.originalPayment));
  const map={jobId:job.id,jobVersion:job.version,companyId:job.company_id,hotelName:job.hotel_name,roomCount:job.room_count,roomType:job.room_type||"",checkIn:job.check_in||"",checkOut:job.check_out||"",requester:job.requester||"",requestChannel:job.request_channel,jobType:job.job_type,cost:job.cost,sale:job.sale,currency:job.currency,exchangeRate:job.exchange_rate,paymentMethod:job.payment_method,hotelInvoiceStatus:job.hotel_invoice_status,customerInvoiceStatus:job.customer_invoice_status,paymentStatus:job.payment_status,extras:job.extras||"",notes:job.notes||""};
  Object.entries(map).forEach(([id,val])=>$(id).value=val);
  setMoneyField("cost",job.cost);setMoneyField("sale",job.sale);
  updateMoneyCurrencySymbols();
  $("jobCreatedAt").value=dateTimeTR(job.created_at);$("jobCreatedAtField").classList.remove("hidden");
  const customerIds=(job.customers||[]).map(c=>c.id); [...$("customerIds").options].forEach(o=>o.selected=customerIds.includes(o.value));
  $("customerSearch").value=""; renderSelectedCustomers(); renderCustomerSearchResults();
  renderExistingDocuments(job.documents||[],"incoming","existingIncomingDocuments");
  renderExistingDocuments(job.documents||[],"outgoing","existingOutgoingDocuments");
  toggleCardField();
}

function renderExistingDocuments(documents,kind,targetId){
  const rows=documents.filter(document=>(document.kind==="outgoing"?"outgoing":"incoming")===kind);
  $(targetId).innerHTML=rows.map(document=>`<div class="document-item"><span><span class="document-kind ${kind}">${kind==="incoming"?"GELEN":"GİDEN"}</span> ${esc(document.original_name)}</span><button type="button" class="secondary" onclick="openDocument('${document.id}')">Aç</button></div>`).join("");
}

function resetJobForm(go=true) {
  state.originalPayment=null;
  renderPaymentMethods(); renderPaymentCards("");
  $("jobForm").reset(); $("jobId").value=""; $("jobVersion").value=""; $("roomCount").value="1"; $("exchangeRate").value="1"; setMoneyField("cost",0); setMoneyField("sale",0);
  $("jobCreatedAt").value="";$("jobCreatedAtField").classList.add("hidden");
  [...$("customerIds").options].forEach(o=>o.selected=false); $("customerSearch").value=""; renderSelectedCustomers(); renderCustomerSearchResults();
  $("jobFormTitle").textContent="Yeni İş"; $("saveJobButton").textContent="İşi kaydet"; $("cancelEditButton").classList.add("hidden"); $("existingIncomingDocuments").innerHTML=""; $("existingOutgoingDocuments").innerHTML=""; toggleCardField();
  updateMoneyCurrencySymbols();
  if(go) navigate("jobs");
}

window.deleteJob = async (id,version) => {
  if(!confirm("Bu iş çöp kutusuna taşınsın mı? Kayıt daha sonra geri alınabilir.")) return;
  const {data,error}=await db.from("jobs").update({deleted_at:new Date().toISOString()}).eq("id",id).eq("version",version).select("id");
  if(error || !data?.length) return toast("Kayıt başka bir yerde değişmiş olabilir. Sayfayı yenile.","error");
  toast("İş çöp kutusuna taşındı.");
  invalidateCardResults();
  if(state.activePage==="dashboard")await loadDashboard();
  else if(state.activePage==="payments")await loadSpecialJobs("payments");
  else if(state.activePage==="jobs")await loadJobs();
};
window.restoreJob = async (id,version) => {
  const {data,error}=await db.from("jobs").update({deleted_at:null}).eq("id",id).eq("version",version).select("id");
  if(error || !data?.length) return toast("Kayıt geri yüklenemedi.","error");
  invalidateCardResults();
  toast("İş geri yüklendi."); state.trashJobId=null; await loadTrash();
};

async function removeStorageObjects(paths){
  const failures=[];
  for(let index=0;index<paths.length;index+=100){
    const batch=paths.slice(index,index+100);
    let lastError=null;
    for(let attempt=0;attempt<3;attempt++){
      const {error}=await db.storage.from("invoices").remove(batch);
      lastError=error||null;
      if(!lastError)break;
      await sleep(350*(attempt+1));
    }
    if(lastError){console.error("Storage cleanup failed",lastError);failures.push(...batch);}
  }
  return failures;
}

window.permanentlyDeleteJob = async (id,version,button) => {
  if(!confirm("Bu iş kalıcı olarak silinsin mi? İş kaydı, müşteri bağlantıları ve faturaları geri alınamaz."))return;
  if(!confirm("SON ONAY: Bu işlem geri alınamaz. Kalıcı silmeye devam edilsin mi?"))return;
  setBusy(button,true,"Kalıcı siliniyor...");
  try{
    const {data,error}=await db.rpc("purge_trashed_job_v1",{p_job_id:id,p_expected_version:version});
    if(error)throw error;
    if(!data?.ok)return toast(data?.message||"İş kalıcı olarak silinemedi.","error");
    const paths=Array.isArray(data.storage_paths)?data.storage_paths.filter(Boolean):[];
    const failures=await removeStorageObjects(paths);
    state.trashJobId=null; await loadTrash();
    if(failures.length)toast(`İş kalıcı silindi; ${failures.length} fatura dosyası temizlenirken uyarı oluştu.`,"error");
    else toast("İş ve bağlı fatura dosyaları kalıcı olarak silindi.");
  }catch(error){handleError(error,"İş kalıcı olarak silinemedi");}
  finally{setBusy(button,false);}
};

let invoicePreviewRevision=0;
let invoicePreviewUrl=null;
let invoicePreviewId=null;

function resetInvoicePreview(){
  invoicePreviewRevision++;
  $("invoicePreviewFrame").removeAttribute("src");
  $("invoicePreviewImage").removeAttribute("src");
  $("invoicePreviewDownload").removeAttribute("href");
  $("invoicePreviewFrame").classList.add("hidden");
  $("invoicePreviewImage").classList.add("hidden");
  $("invoicePreviewDownload").classList.add("hidden");
  $("invoicePreviewRetry").classList.add("hidden");
  if(invoicePreviewUrl){URL.revokeObjectURL(invoicePreviewUrl);invoicePreviewUrl=null;}
  invoicePreviewId=null;
}

function closeInvoicePreview(){
  const dialog=$("invoiceOpenDialog");
  if(!dialog)return;
  resetInvoicePreview();
  if(dialog.open)dialog.close();
}
window.closeInvoicePreview=closeInvoicePreview;
window.retryInvoicePreview=()=>{if(invoicePreviewId)void window.openDocument(invoicePreviewId);};

// Only known document/image formats are rendered inline, never arbitrary HTML.
async function detectInvoiceMime(blob){
  const b=new Uint8Array(await blob.slice(0,1024).arrayBuffer());
  const header=new TextDecoder().decode(b);
  if(header.includes("%PDF-"))return "application/pdf";
  if(b[0]===0xff&&b[1]===0xd8&&b[2]===0xff)return "image/jpeg";
  if(b[0]===0x89&&b[1]===0x50&&b[2]===0x4e&&b[3]===0x47&&b[4]===0x0d&&b[5]===0x0a&&b[6]===0x1a&&b[7]===0x0a)return "image/png";
  if(header.startsWith("RIFF")&&header.slice(8,12)==="WEBP")return "image/webp";
  return null;
}

window.openDocument = async id => {
  const dialog=$("invoiceOpenDialog");
  resetInvoicePreview();
  invoicePreviewId=id;
  const request=invoicePreviewRevision;
  $("invoiceOpenName").textContent="";
  const status=$("invoicePreviewStatus");
  status.textContent="Fatura yükleniyor...";
  status.classList.remove("hidden");
  dialog.onclose=()=>{if(!dialog.open)resetInvoicePreview();};
  if(!dialog.open)dialog.showModal();
  try{
    const {data,error}=await db.from("job_documents").select("storage_path,legacy_data_url,original_name").eq("id",id).single();
    if(error)throw error;
    if(!data)throw new Error("Fatura kaydı bulunamadı.");
    let blob;
    if(data.storage_path){
      const {data:file,error:fileError}=await db.storage.from("invoices").download(data.storage_path);
      if(fileError)throw fileError;
      blob=file;
    }else if(data.legacy_data_url){
      blob=dataUrlToBlob(data.legacy_data_url);
    }
    if(!blob?.size)throw new Error("Fatura dosyası bulunamadı veya boş.");
    const mime=await detectInvoiceMime(blob);
    if(request!==invoicePreviewRevision||!dialog.open)return;
    const safeType=mime||"application/octet-stream";
    if(blob.type!==safeType)blob=new Blob([blob],{type:safeType});
    invoicePreviewUrl=URL.createObjectURL(blob);
    const name=data.original_name||"Fatura";
    $("invoiceOpenName").textContent=name;
    const link=$("invoicePreviewDownload");
    link.href=invoicePreviewUrl;
    link.download=name;
    link.classList.remove("hidden");
    if(mime==="application/pdf"){
      const frame=$("invoicePreviewFrame");
      frame.src=invoicePreviewUrl;
      frame.classList.remove("hidden");
      status.classList.add("hidden");
    }else if(mime?.startsWith("image/")){
      const image=$("invoicePreviewImage");
      image.src=invoicePreviewUrl;
      image.classList.remove("hidden");
      status.classList.add("hidden");
    }else{
      status.textContent="Bu dosyanın önizlemesi desteklenmiyor. Dosyayı indirebilirsin.";
    }
  }catch(error){
    if(request!==invoicePreviewRevision||!dialog.open)return;
    status.textContent="Fatura görüntülenemedi: "+(error?.message||"Dosya alınamadı.");
    $("invoicePreviewRetry").classList.remove("hidden");
  }
};

async function addCompanyFromForm() {
  const name=value("newCompanyName"); if(!name)return toast("Firma adını yaz.","error");
  const {data,error}=await db.from("companies").insert({name}).select("id,name").single();
  if(error)return handleError(error,"Firma eklenemedi");
  state.companies.push(data); state.companies.sort((a,b)=>a.name.localeCompare(b.name,"tr"));
  fillSelect($("companyId"),state.companies,"Firma seç"); fillSelect($("filterCompanyId"),state.companies,"Tüm firmalar");
  fillSelect($("customerListCompanyFilter"),state.companies,"Tüm firmalar"); fillSelect($("invoiceCompanyId"),state.companies,"Tüm firmalar"); renderCustomerPageCompanyChecks();
  $("companyId").value=data.id; $("newCompanyName").value=""; toast("Firma eklendi.");
}
async function addCustomer(name, companyIds=[]) {
  const normalizedName=normalizePersonName(name);
  const duplicates=state.customers.filter(customer=>normalizePersonName(customer.name)===normalizedName)
    .filter(customer=>companyIds.some(companyId=>getCustomerCompanyIds(customer.id).includes(companyId)));
  if(duplicates.length){
    const error=new Error("Bu müşteri seçili firmada zaten kayıtlı.");
    error.code="DUPLICATE_CUSTOMER";error.customer=duplicates[0];throw error;
  }
  const {data,error}=await db.from("customers").insert({name}).select("id,name").single();
  if(error)throw error;
  if(companyIds.length){
    const links=companyIds.map(companyId=>({customer_id:data.id,company_id:companyId,created_by:state.user.id}));
    const {error:linkError}=await db.from("customer_companies").insert(links);
    if(linkError){await db.from("customers").delete().eq("id",data.id);throw linkError;}
    state.customerCompanies.push(...links.map(({customer_id,company_id})=>({customer_id,company_id})));
  }
  state.customers.push(data); state.customers.sort((a,b)=>a.name.localeCompare(b.name,"tr"));
  fillSelect($("customerIds"),state.customers,null); return data;
}
async function addCustomerFromForm(){
  const name=value("newCustomerName"), companyId=value("companyId");
  if(!name)return toast("Müşteri adını yaz.","error");
  if(!companyId)return toast("Yeni müşteriyi bağlamak için önce işin firmasını seç.","error");
  try{const data=await addCustomer(name,[companyId]);selectCustomer(data.id);$("newCustomerName").value="";toast("Müşteri firmaya bağlandı ve seçildi.");}catch(e){
    if(e.code==="DUPLICATE_CUSTOMER"){selectCustomer(e.customer.id);$("newCustomerName").value="";toast("Bu müşteri firmada zaten kayıtlıydı; mevcut kayıt seçildi.");}
    else handleError(e,"Müşteri eklenemedi");
  }
}
async function addCustomerFromPage(){
  const name=value("customerPageName");
  const companyIds=[...document.querySelectorAll("#customerPageCompanyChecks input:checked")].map(input=>input.value);
  if(!name)return toast("Müşteri adını yaz.","error");
  if(!companyIds.length)return toast("En az bir firma seç.","error");
  try{await addCustomer(name,companyIds);$("customerPageName").value="";document.querySelectorAll("#customerPageCompanyChecks input").forEach(input=>input.checked=false);renderCustomers();toast("Müşteri seçili firmalara eklendi.");}catch(e){handleError(e,"Müşteri eklenemedi");}
}


function renderCustomers(){
  const query=value("customerListSearch").toLocaleLowerCase("tr-TR"), companyFilter=value("customerListCompanyFilter");
  const filtered=state.customers.filter(customer=>customer.name.toLocaleLowerCase("tr-TR").includes(query))
    .filter(customer=>!companyFilter||getCustomerCompanyIds(customer.id).includes(companyFilter));
  $("customerListSummary").textContent=`${filtered.length.toLocaleString("tr-TR")} müşteri`;
  const groups=[];
  const companies=companyFilter?state.companies.filter(company=>company.id===companyFilter):state.companies;
  companies.forEach(company=>{
    const customers=filtered.filter(customer=>getCustomerCompanyIds(customer.id).includes(company.id));
    if(customers.length)groups.push(renderCustomerGroup(company.name,customers));
  });
  if(!companyFilter){
    const unassigned=filtered.filter(customer=>getCustomerCompanyIds(customer.id).length===0);
    if(unassigned.length)groups.push(renderCustomerGroup("Firma atanmamış",unassigned));
  }
  $("customersList").innerHTML=groups.join("")||empty("Filtreye uygun müşteri bulunamadı.");
}

function renderCustomerGroup(companyName,customers){
  return `<section class="customer-group"><div class="customer-group-header"><h3>${esc(companyName)}</h3><span>${customers.length} müşteri</span></div>${customers.map(renderCustomerRecord).join("")}</section>`;
}

function renderCustomerRecord(customer){
  const linkedIds=new Set(getCustomerCompanyIds(customer.id));
  const linked=state.companies.filter(company=>linkedIds.has(company.id));
  const available=state.companies.filter(company=>!linkedIds.has(company.id));
  const companyEditor=available.length?`<div class="customer-company-editor"><select>${available.map(company=>`<option value="${company.id}">${esc(company.name)}</option>`).join("")}</select><button class="secondary" type="button" onclick="addCustomerCompany('${customer.id}', this.previousElementSibling.value)">Firma ekle</button></div>`:'<span class="muted">Tüm firmalara bağlı</span>';
  return `<div class="customer-record"><div class="customer-record-main"><div><h4>${esc(customer.name)}</h4><div class="company-tags">${linked.length?linked.map(company=>`<span class="company-tag">${esc(company.name)}<button type="button" title="Firma bağlantısını kaldır" onclick="removeCustomerCompany('${customer.id}','${company.id}')">×</button></span>`).join(""):'<span class="muted">Firma atanmamış</span>'}</div></div><div class="customer-record-actions">${companyEditor}<button class="danger customer-delete-button" type="button" onclick="archiveCustomer('${customer.id}')">Müşteriyi sil</button></div></div></div>`;
}

function linkedRecordMessage(result, label){
  const active=Number(result?.active_job_count)||0, trashed=Number(result?.trashed_job_count)||0, total=Number(result?.job_count)||0;
  const detail=[active?`${active} aktif`:"",trashed?`${trashed} çöp kutusunda`:""].filter(Boolean).join(", ");
  return `${label} silinmedi: ${total} işe bağlı${detail?` (${detail})`:""}. Önce ilgili iş kayıtlarındaki bağlantıyı değiştir.`;
}

async function archiveCompany(companyId){
  const company=state.companies.find(item=>item.id===companyId); if(!company)return;
  if(!confirm(`"${company.name}" firması silinsin mi?\n\nMüşteriler silinmez; yalnızca bu firmayla bağlantıları kaldırılır.`))return;
  try{
    const {data,error}=await db.rpc("archive_company_v1",{p_company_id:companyId}); if(error)throw error;
    if(!data?.ok)return toast(data?.code==="IN_USE"?linkedRecordMessage(data,"Firma"):(data?.message||"Firma silinemedi."),"error");
    await loadLookups(); renderCustomers(); toast(`${company.name} firması silindi.`);
  }catch(error){handleError(error,"Firma silinemedi");}
}

async function archiveCustomer(customerId){
  const customer=state.customers.find(item=>item.id===customerId); if(!customer)return;
  if(!confirm(`"${customer.name}" adlı müşteri silinsin mi?\n\nBağlı olduğu tüm firma bağlantıları da kaldırılır.`))return;
  try{
    const {data,error}=await db.rpc("archive_customer_v1",{p_customer_id:customerId}); if(error)throw error;
    if(!data?.ok)return toast(data?.code==="IN_USE"?linkedRecordMessage(data,"Müşteri"):(data?.message||"Müşteri silinemedi."),"error");
    await loadLookups(); renderCustomers(); toast(`${customer.name} adlı müşteri silindi.`);
  }catch(error){handleError(error,"Müşteri silinemedi");}
}

async function addCustomerCompany(customerId,companyId){
  if(!companyId)return;
  const {error}=await db.from("customer_companies").insert({customer_id:customerId,company_id:companyId,created_by:state.user.id});
  if(error)return handleError(error,"Firma bağlantısı eklenemedi");
  state.customerCompanies.push({customer_id:customerId,company_id:companyId}); renderCustomers(); renderCustomerSearchResults(); toast("Müşteri firmaya bağlandı.");
}

async function removeCustomerCompany(customerId,companyId){
  if(!confirm("Bu müşterinin firma bağlantısı kaldırılsın mı? Geçmiş işler etkilenmez."))return;
  const {error}=await db.from("customer_companies").delete().eq("customer_id",customerId).eq("company_id",companyId);
  if(error)return handleError(error,"Firma bağlantısı kaldırılamadı");
  state.customerCompanies=state.customerCompanies.filter(link=>!(link.customer_id===customerId&&link.company_id===companyId)); renderCustomers(); renderCustomerSearchResults(); toast("Firma bağlantısı kaldırıldı.");
}
window.addCustomerCompany=addCustomerCompany;
window.removeCustomerCompany=removeCustomerCompany;
window.archiveCompany=archiveCompany;
window.archiveCustomer=archiveCustomer;

function renderPaymentMethods(){
  const select=$("paymentMethod");
  select.querySelectorAll("[data-legacy]").forEach(option=>option.remove());
  if(state.originalPayment?.method==="Sanal Kart"){
    const option=new Option("Sanal Kart (eski kayıt)","Sanal Kart");
    option.hidden=true;option.disabled=true;option.dataset.legacy="1";
    select.add(option);
  }
}
function renderPaymentCards(choice=value("paymentCardId")){
  const select=$("paymentCardId");
  select.replaceChildren(new Option("Kart seç",""));
  for(const card of cardOptions(state.cards,state.originalPayment)){
    const option=new Option(card.label,card.value);
    if(card.legacy){option.hidden=true;option.disabled=true;}
    select.add(option);
  }
  select.value=choice;
  if(select.selectedIndex<0)select.value="";
}
function toggleCardField(){
  const method=value("paymentMethod"),show=["Kredi Kartı","Sanal Kart"].includes(method);
  $("cardField").classList.toggle("hidden",!show);
  // Historical values can be kept, but no new virtual card or unapproved card can be chosen.
  if(!show)$("paymentCardId").value="";
  if(method!=="Sanal Kart"&&$("paymentCardId").value.startsWith("legacy:")&&state.originalPayment?.method!==method)$("paymentCardId").value="";
}
async function resolvePaymentCard(method,choice){
  const result=paymentChoice({method,choice,original:state.originalPayment,cards:state.cards});
  if(!result.name)return result.cardId;
  // Use the existing card table and foreign key rather than putting a label into a UUID field.
  // Create only the fixed, approved name when it has not yet been registered.
  if(!APPROVED_CARDS.includes(result.name))throw new Error("Kart seçimi geçersiz.");
  async function find(){
    const {data,error}=await db.from("payment_cards").select("id,name").eq("name",result.name).is("deleted_at",null).order("id").limit(1);
    if(error)throw error;
    return data?.[0];
  }
  let card=await find();
  if(!card){
    const {data,error}=await db.from("payment_cards").insert({name:result.name}).select("id,name").single();
    if(error){card=await find();if(!card)throw error;}
    else card=data;
  }
  if(!card?.id)throw new Error("Kart kaydedilemedi. Tekrar deneyin.");
  if(!state.cards.some(existing=>existing.id===card.id))state.cards.push(card);
  if(!state.allCards.some(existing=>existing.id===card.id))state.allCards.push(card);
  renderCardFilterOptions();invalidateCardResults();
  return card.id;
}
async function fetchRate(currency){try{const response=await fetch(`https://open.er-api.com/v6/latest/${currency}`);const data=await response.json();if(data?.rates?.TRY)$("exchangeRate").value=Number(data.rates.TRY).toFixed(6);else throw new Error();}catch{toast("Kur alınamadı; elle yazabilirsin.","error");}}

function getInvoiceFilters(){
  return {
    search:value("invoiceSearch"), kind:value("invoiceKind"), companyId:value("invoiceCompanyId"),
    jobType:value("invoiceJobType"), dateFrom:value("invoiceDateFrom"), dateTo:value("invoiceDateTo"),
    dateField:value("invoiceDateField")||"check_in"
  };
}

async function fetchInvoiceDocuments(filters={}){
  const {data,error}=await db.rpc("search_invoice_documents_v1",{
    p_search:filters.search||"", p_kind:filters.kind||"", p_company_id:filters.companyId||null,
    p_job_type:filters.jobType||"", p_date_from:filters.dateFrom||null, p_date_to:filters.dateTo||null,
    p_date_field:filters.dateField||"check_in", p_limit:filters.limit||PAGE_SIZE,
    p_offset:filters.offset??state.invoicePage*PAGE_SIZE
  });
  if(error)throw error;
  return {items:data||[],total:Number(data?.[0]?.total_count||0)};
}

let invoiceRequest=0;
async function loadInvoiceArchive(){
  const request=++invoiceRequest;
  const target=$("invoiceArchiveList"),filters=getInvoiceFilters();
  if(filters.dateFrom&&filters.dateTo&&filters.dateFrom>filters.dateTo){
    target.innerHTML=empty("Başlangıç tarihi bitiş tarihinden sonra olamaz."); $("invoicePagination").innerHTML=""; $("invoiceResultSummary").textContent="Tarih aralığını düzelt"; return;
  }
  target.innerHTML=empty("Faturalar yükleniyor...");
  try{
    const [current,incoming,outgoing]=await Promise.all([
      fetchInvoiceDocuments(filters),
      fetchInvoiceDocuments({...filters,kind:"incoming",limit:1,offset:0}),
      fetchInvoiceDocuments({...filters,kind:"outgoing",limit:1,offset:0})
    ]);
    if(request!==invoiceRequest||state.activePage!=="invoices")return;
    if(!current.items.length&&state.invoicePage>0){state.invoicePage=0;return loadInvoiceArchive();}
    state.invoiceTotal=current.total;
    $("invoiceIncomingCount").textContent=incoming.total.toLocaleString("tr-TR");
    $("invoiceOutgoingCount").textContent=outgoing.total.toLocaleString("tr-TR");
    $("invoiceTotalCount").textContent=current.total.toLocaleString("tr-TR");
    $("invoiceResultSummary").textContent=`${current.total.toLocaleString("tr-TR")} fatura bulundu`;
    target.innerHTML=current.items.length?current.items.map(invoiceDocumentRow).join(""):empty("Bu filtrelere uygun yüklenmiş fatura bulunamadı.");
    renderInvoicePagination();
  }catch(error){
    if(request!==invoiceRequest)return;
    target.innerHTML=empty("Faturalar yüklenemedi.");
    handleError(error,"Fatura arşivi yüklenemedi");
  }
}

function invoiceDocumentRow(document){
  const outgoing=document.kind==="outgoing",kind=outgoing?"outgoing":"incoming";
  const kindLabel=outgoing?"GİDEN":"GELEN";
  const uploaded=document.uploaded_at?new Intl.DateTimeFormat("tr-TR",{dateStyle:"short",timeStyle:"short"}).format(new Date(document.uploaded_at)):"-";
  return `<article class="invoice-document-row">
    <div class="invoice-type-mark ${kind}">${kindLabel}<br>FATURA</div>
    <div class="invoice-document-main">
      <h3 title="${esc(document.original_name)}">${esc(document.original_name)}</h3>
      <p>${esc(document.company_name)} · ${esc(document.hotel_name)}</p>
      <div class="invoice-document-meta">
        <span>Check-in: <b>${dateTR(document.check_in)}</b></span>
        <span>${esc(document.job_type)}</span>
        <span>Yüklenme: ${esc(uploaded)}</span>
        <span>${formatBytes(document.size_bytes)}</span>
        ${document.customer_names?`<span>Misafir: ${esc(document.customer_names)}</span>`:""}
      </div>
    </div>
    <div class="invoice-document-actions">
      <button class="secondary" type="button" onclick="openDocument('${document.document_id}')">Aç</button>
      <button class="primary" type="button" onclick="downloadInvoiceDocument('${document.document_id}')">İndir</button>
    </div>
  </article>`;
}

function formatBytes(bytes){
  const number=Number(bytes)||0;if(!number)return "Boyut bilinmiyor";
  if(number<1024)return `${number} B`;if(number<1048576)return `${(number/1024).toFixed(1)} KB`;
  return `${(number/1048576).toFixed(1)} MB`;
}

function renderInvoicePagination(){
  const pages=Math.ceil(state.invoiceTotal/PAGE_SIZE);
  $("invoicePagination").innerHTML=pages<=1?"":`<button class="secondary" ${state.invoicePage===0?"disabled":""} onclick="changeInvoicePage(-1)">← Önceki</button><span>${state.invoicePage+1} / ${pages}</span><button class="secondary" ${state.invoicePage>=pages-1?"disabled":""} onclick="changeInvoicePage(1)">Sonraki →</button>`;
}
window.changeInvoicePage=async delta=>{state.invoicePage+=delta;await loadInvoiceArchive();window.scrollTo({top:0,behavior:"smooth"});};

function setInvoiceThisMonth(){
  const today=new Date(),year=today.getFullYear(),month=today.getMonth()+1,lastDay=new Date(year,month,0).getDate();
  $("invoiceDateFrom").value=`${year}-${String(month).padStart(2,"0")}-01`;
  $("invoiceDateTo").value=`${year}-${String(month).padStart(2,"0")}-${String(lastDay).padStart(2,"0")}`;
  state.invoicePage=0;loadInvoiceArchive();
}

function clearInvoiceFilters(){
  $("invoiceSearch").value="";$("invoiceKind").value="";$("invoiceDateField").value="check_in";
  $("invoiceDateFrom").value="";$("invoiceDateTo").value="";$("invoiceCompanyId").value="";$("invoiceJobType").value="";
  $("invoiceKindTabs").querySelectorAll("button").forEach(button=>button.classList.toggle("active",button.dataset.kind===""));
  $("invoiceDownloadProgress").textContent="";state.invoicePage=0;loadInvoiceArchive();
}

async function getDocumentBlob(document){
  if(document.storage_path){
    const {data,error}=await db.storage.from("invoices").download(document.storage_path);if(error)throw error;return data;
  }
  const {data,error}=await db.from("job_documents").select("legacy_data_url").eq("id",document.document_id||document.id).single();
  if(error)throw error;if(!data?.legacy_data_url)throw new Error("Fatura dosyası bulunamadı");return dataUrlToBlob(data.legacy_data_url);
}

window.downloadInvoiceDocument=async id=>{
  try{
    const {data,error}=await db.from("job_documents").select("id,original_name,storage_path,legacy_data_url").eq("id",id).single();if(error)throw error;
    const blob=await getDocumentBlob({...data,document_id:data.id});downloadBlob(blob,data.original_name);
  }catch(error){handleError(error,"Fatura indirilemedi");}
};

function safeFilePart(text,max=70){return String(text||"").normalize("NFKD").replace(/[^a-zA-Z0-9._-]/g,"_").replace(/_+/g,"_").replace(/^_+|_+$/g,"").slice(0,max)||"Kayit";}

async function downloadFilteredInvoices(){
  const button=$("downloadFilteredInvoicesButton"),progress=$("invoiceDownloadProgress"),filters=getInvoiceFilters();
  if(filters.dateFrom&&filters.dateTo&&filters.dateFrom>filters.dateTo)return toast("Tarih aralığını düzeltmelisin.","error");
  setBusy(button,true,"Faturalar hazırlanıyor...");
  try{
    await Promise.all([loadExportScript("JSZip"),loadExportScript("XLSX")]);
    const first=await fetchInvoiceDocuments({...filters,limit:100,offset:0}),documents=[...first.items];
    for(let offset=100;offset<first.total;offset+=100){
      progress.textContent=`Fatura kayıtları alınıyor: ${Math.min(offset,first.total)}/${first.total}`;
      const page=await fetchInvoiceDocuments({...filters,limit:100,offset});documents.push(...page.items);
    }
    if(!documents.length)return toast("İndirilecek fatura bulunamadı.","error");
    const zip=new JSZip(),failures=[],manifest=[];
    for(let i=0;i<documents.length;i++){
      const document=documents[i],outgoing=document.kind==="outgoing";
      progress.textContent=`Faturalar ekleniyor: ${i+1}/${documents.length} · ${document.original_name}`;
      let status="İndirildi";
      try{
        const blob=await getDocumentBlob(document);
        const folder=outgoing?"Giden_Faturalar":"Gelen_Faturalar";
        const name=[document.check_in||"Tarihsiz",safeFilePart(document.company_name,35),safeFilePart(document.hotel_name,45),document.document_id.slice(0,8),safeFilePart(document.original_name,100)].join("_");
        zip.file(`${folder}/${name}`,blob);
      }catch(error){status="İndirilemedi";failures.push(`${document.original_name}: ${error?.message||"Bilinmeyen hata"}`);}
      manifest.push({
        "Fatura Türü":outgoing?"Giden Fatura":"Gelen Fatura","Firma":document.company_name||"","Otel":document.hotel_name||"",
        "Misafirler":document.customer_names||"","İş Tipi":document.job_type||"","Check-in":document.check_in||"","Check-out":document.check_out||"",
        "Fatura Yüklenme Tarihi":document.uploaded_at?new Date(document.uploaded_at).toLocaleString("tr-TR"):"","Dosya Adı":document.original_name||"",
        "Dosya Boyutu":formatBytes(document.size_bytes),"İndirme Durumu":status,"İş ID":document.job_id,"Belge ID":document.document_id
      });
    }
    const workbook=XLSX.utils.book_new(),sheet=XLSX.utils.json_to_sheet(manifest);
    sheet["!autofilter"]={ref:sheet["!ref"]};sheet["!cols"]=[22,28,35,35,15,14,14,22,40,16,18,38,38].map(wch=>({wch}));
    XLSX.utils.book_append_sheet(workbook,sheet,"Fatura Listesi");
    const companyName=state.companies.find(company=>company.id===filters.companyId)?.name||"Tüm firmalar";
    const filterSheet=XLSX.utils.aoa_to_sheet([
      ["Uygulanan Filtre","Değer"],["Fatura türü",filters.kind==="incoming"?"Gelen":filters.kind==="outgoing"?"Giden":"Tümü"],
      ["Tarih ölçütü",filters.dateField==="uploaded_at"?"Yüklenme tarihi":"İş check-in tarihi"],["Başlangıç",filters.dateFrom||"Tümü"],
      ["Bitiş",filters.dateTo||"Tümü"],["İş tipi",filters.jobType||"Tümü"],["Firma",companyName],["Arama",filters.search||"Yok"],
      ["Oluşturulma",new Date().toLocaleString("tr-TR")],["Toplam fatura",documents.length],["Başarısız dosya",failures.length]
    ]);filterSheet["!cols"]=[{wch:24},{wch:42}];XLSX.utils.book_append_sheet(workbook,filterSheet,"Filtreler");
    zip.file("Fatura_Listesi.xlsx",XLSX.write(workbook,{bookType:"xlsx",type:"array"}));
    if(failures.length)zip.file("Indirilemeyen_Faturalar.txt",failures.join("\n"));
    progress.textContent="ZIP dosyası oluşturuluyor...";
    const result=await zip.generateAsync({type:"blob",compression:"DEFLATE",compressionOptions:{level:6}},metadata=>{progress.textContent=`ZIP oluşturuluyor: %${Math.round(metadata.percent)}`;});
    const typeName=filters.kind==="incoming"?"Gelen":filters.kind==="outgoing"?"Giden":"Tum";
    const jobTypeName=filters.jobType==="YURT İÇİ"?"Yurtici":filters.jobType==="YURT DIŞI"?"Yurtdisi":"Tum_Isler";
    const dateName=filters.dateFrom||filters.dateTo?`${filters.dateFrom||"Baslangic"}_${filters.dateTo||"Bugun"}`:"Tum_Tarihler";
    downloadBlob(result,`MIA_Faturalar_${typeName}_${jobTypeName}_${dateName}.zip`);
    progress.textContent=`${documents.length-failures.length}/${documents.length} fatura ZIP dosyasına eklendi.`;
    toast(failures.length?`ZIP hazır; ${failures.length} dosya indirilemedi.`:`${documents.length} fatura ZIP olarak indirildi.`,failures.length?"error":"success");
  }catch(error){handleError(error,"Faturalar indirilemedi");}
  finally{setBusy(button,false);}
}

let paymentRequest=0,trashRequest=0;
function specialPagination(id,page,total,handler){
  const pages=Math.ceil(total/PAGE_SIZE);
  $(id).innerHTML=pages<=1?"":`<button class="secondary" ${page===0?"disabled":""} onclick="${handler}(-1)">← Önceki</button><span>${page+1} / ${pages} · ${total} iş</span><button class="secondary" ${page>=pages-1?"disabled":""} onclick="${handler}(1)">Sonraki →</button>`;
}
async function loadSpecialJobs(kind){
  const request=++paymentRequest;
  const target=$("paymentJobs");target.innerHTML=empty("Yükleniyor...");
  $("paymentPagination").innerHTML="";
  try{
    const [waiting,partial]=await Promise.all([fetchJobs({payment:"Bekliyor",limit:PAGE_SIZE}),fetchJobs({payment:"Kısmi",limit:PAGE_SIZE})]);
    if(request!==paymentRequest||state.activePage!=="payments")return;
    const total=waiting.total+partial.total;
    state.paymentPage=Math.min(state.paymentPage,Math.max(0,Math.ceil(total/PAGE_SIZE)-1));
    const offset=state.paymentPage*PAGE_SIZE;
    const waitingOffset=Math.min(offset,waiting.total);
    const waitingCount=Math.min(PAGE_SIZE,waiting.total-waitingOffset);
    const partialOffset=Math.max(0,offset-waiting.total);
    const partialCount=Math.min(PAGE_SIZE-waitingCount,Math.max(0,partial.total-partialOffset));
    const [first,second]=await Promise.all([
      waitingCount?(waitingOffset===0?waiting.items.slice(0,waitingCount):fetchJobs({payment:"Bekliyor",limit:waitingCount,offset:waitingOffset}).then(r=>r.items)):[],
      partialCount?(partialOffset===0?partial.items.slice(0,partialCount):fetchJobs({payment:"Kısmi",limit:partialCount,offset:partialOffset}).then(r=>r.items)):[]
    ]);
    const jobs=[...first,...second];await attachLastChanges(jobs);
    if(request!==paymentRequest||state.activePage!=="payments")return;
    target.innerHTML=jobs.length?jobs.map(jobCard).join(""):empty("Bekleyen ödeme yok.");
    specialPagination("paymentPagination",state.paymentPage,total,"changePaymentPage");
  }catch(e){if(request===paymentRequest)handleError(e,"Kayıtlar yüklenemedi");}
}
window.changePaymentPage=delta=>{state.paymentPage=Math.max(0,state.paymentPage+delta);void loadSpecialJobs("payments");};
window.changeTrashPage=delta=>{state.trashPage=Math.max(0,state.trashPage+delta);void loadTrash();};

async function loadReports(){const {data,error}=await db.rpc("company_report");if(error)return handleError(error,"Rapor yüklenemedi");state.reportCompanies=Object.fromEntries((data||[]).map(r=>[r.company_id,r.company_name]));$("companyReports").innerHTML=(data||[]).map(r=>`<div class="report-card"><h3>${esc(r.company_name)}</h3><div class="report-numbers"><div><span>İş</span><b>${r.job_count}</b></div><div><span>Satış</span><b>${moneyTry(r.sale_try)}</b></div><div><span>Kâr</span><b>${moneyTry(r.profit_try)}</b></div></div><button class="secondary" onclick="downloadCompanyCsv('${r.company_id}')">CSV indir</button></div>`).join("")||empty("Raporlanacak veri yok.");}
window.downloadCompanyCsv=async id=>{try{const name=state.reportCompanies[id]||"Firma";const rows=await getAllRows("jobs","*",q=>q.eq("company_id",id).is("deleted_at",null));const headers=["Otel","Check-in","Check-out","Oda","Maliyet","Satış","Para","Ödeme","Gelen Fatura Durumu","Giden Fatura Durumu","Notlar"];const lines=[headers,...rows.map(j=>[j.hotel_name,j.check_in,j.check_out,j.room_count,j.cost,j.sale,j.currency,j.payment_status,j.hotel_invoice_status,j.customer_invoice_status,j.notes||""])];downloadBlob(new Blob(["\uFEFF"+lines.map(row=>row.map(v=>`"${String(v??"").replace(/"/g,'""')}"`).join(";")).join("\n")],{type:"text/csv;charset=utf-8"}),`${name.replace(/[^a-z0-9]/gi,"_")}_hizmet_dokumu.csv`);}catch(e){handleError(e,"CSV oluşturulamadı");}};

async function loadTrash(preloaded=null){
  const request=++trashRequest;
  const selected=state.trashJobId;
  const target=$("trashJobs");
  $("trashPagination").innerHTML="";
  target.innerHTML=empty("Kayıtlar yükleniyor...");
  try{
    const r=preloaded || (selected ? await lookupJobByRecordId(selected) : await fetchJobs({onlyDeleted:true,limit:PAGE_SIZE,offset:state.trashPage*PAGE_SIZE}));
    if(request!==trashRequest)return;
    if(!selected&&!r.items.length&&state.trashPage>0){state.trashPage=0;return loadTrash();}
    if(selected)r.items=r.items.filter(j=>j.deleted_at);
    await attachLastChanges(r.items);
    if(request!==trashRequest||state.activePage!=="trash"||state.trashJobId!==selected)return;
    const toolbar=selected?'<div class="panel panel-head"><h2>Seçili silinen iş</h2><button class="secondary" type="button" onclick="showAllTrash()">Tüm çöp kutusunu göster</button></div>':"";
    target.innerHTML=toolbar+(r.items.length?r.items.map(jobCard).join(""):empty(selected?"Bu iş artık çöp kutusunda bulunmuyor.":"Çöp kutusu boş."));
    if(!selected)specialPagination("trashPagination",state.trashPage,r.total,"changeTrashPage");
  }catch(e){if(request===trashRequest)handleError(e,"Çöp kutusu yüklenemedi");}
}

async function checkLegacyDocuments(){const {count,error}=await db.from("job_documents").select("id",{count:"exact",head:true}).not("legacy_data_url","is",null);if(error)return;$("migrationBanner").classList.toggle("hidden",!count);$("migrationText").textContent=count?`${count} eski fatura sırayla taşınacak; işlem sırasında sayfayı kapatma.`:"";}
async function migrateLegacyDocuments(){const button=$("migrateDocumentsButton");setBusy(button,true,"Hazırlanıyor...");try{const {data,error}=await db.from("job_documents").select("id,job_id,original_name,legacy_data_url").not("legacy_data_url","is",null);if(error)throw error;for(let i=0;i<data.length;i++){button.textContent=`Taşınıyor ${i+1}/${data.length}`;const d=data[i];const blob=dataUrlToBlob(d.legacy_data_url);const file=new File([blob],d.original_name,{type:blob.type});const safe=file.name.normalize("NFKD").replace(/[^a-zA-Z0-9._-]/g,"_").slice(-140);const path=`${d.job_id}/${crypto.randomUUID()}-${safe}`;const {error:up}=await db.storage.from("invoices").upload(path,file,{contentType:blob.type,upsert:false});if(up)throw up;const {error:upd}=await db.from("job_documents").update({storage_path:path,mime_type:blob.type,size_bytes:blob.size,legacy_data_url:null,uploaded_by:state.user.id}).eq("id",d.id);if(upd){await db.storage.from("invoices").remove([path]);throw upd;}}toast("Bütün eski faturalar güvenli dosya alanına taşındı.");await checkLegacyDocuments();}catch(e){handleError(e,"Fatura taşıma yarıda kaldı; tekrar deneyebilirsin");}finally{setBusy(button,false);}}
function dataUrlToBlob(dataUrl){const [head,body]=dataUrl.split(",");const mime=head.match(/data:(.*?);/)?.[1]||"application/octet-stream";const bytes=atob(body);const arr=new Uint8Array(bytes.length);for(let i=0;i<bytes.length;i++)arr[i]=bytes.charCodeAt(i);return new Blob([arr],{type:mime});}

async function getAllRows(table,columns="*",modify=q=>q){const out=[];for(;;){let query=db.from(table).select(columns).range(out.length,out.length+999);query=modify(query);const {data,error}=await query;if(error)throw error;if(!data?.length)break;out.push(...data);}return out;}
async function downloadFullBackup(){const button=$("downloadBackupButton");setBusy(button,true,"Yedek hazırlanıyor...");try{await loadExportScript("JSZip");const progress=$("backupProgress");progress.textContent="Veritabanı kayıtları alınıyor...";const tables=["companies","customers","customer_companies","payment_cards","jobs","job_customers","job_documents","audit_logs","app_settings"];const backup={version:4,created_at:new Date().toISOString(),tables:{}};for(const table of tables){backup.tables[table]=await getAllRows(table,table==="job_documents"?"id,job_id,kind,original_name,storage_path,mime_type,size_bytes,uploaded_by,created_at,deleted_at":"*");}try{backup.tables.miavip_activity_log=await getAllRows("miavip_activity_log","*",q=>q.order("id"));}catch(e){if(!["42P01","PGRST205"].includes(e.code))throw e;}const zip=new JSZip();zip.file("veritabani-yedegi.json",JSON.stringify(backup,null,2));const docs=backup.tables.job_documents.filter(d=>!d.deleted_at);for(let i=0;i<docs.length;i++){const d=docs[i];progress.textContent=`Faturalar ekleniyor: ${i+1}/${docs.length}`;let blob;if(d.storage_path){const {data,error}=await db.storage.from("invoices").download(d.storage_path);if(error)throw error;blob=data;}else{const {data,error}=await db.from("job_documents").select("legacy_data_url").eq("id",d.id).single();if(error)throw error;blob=dataUrlToBlob(data.legacy_data_url);}const folder=d.kind==="outgoing"?"Giden_Faturalar":"Gelen_Faturalar";zip.file(`faturalar/${folder}/${d.job_id}/${d.original_name}`,blob);}progress.textContent="ZIP dosyası oluşturuluyor...";const result=await zip.generateAsync({type:"blob",compression:"DEFLATE",compressionOptions:{level:6}});downloadBlob(result,`MIA_Otel_Sistem_Yedek_${new Date().toISOString().slice(0,10)}.zip`);progress.textContent="Yedek başarıyla indirildi.";toast("Tam sistem yedeği hazırlandı.");}catch(e){handleError(e,"Yedek oluşturulamadı");}finally{setBusy(button,false);}}
function downloadBlob(blob,name){const url=URL.createObjectURL(blob);const a=document.createElement("a");a.href=url;a.download=name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}

function handleError(error, fallback) { console.error(error); toast(`${fallback}: ${error?.message || "Bilinmeyen hata"}`, "error"); }
// Yanlış yüklenen faturaları silme desteği
function renderExistingDocumentsWithDelete(documents,kind,targetId){
  const rows=documents.filter(document=>(document.kind==="outgoing"?"outgoing":"incoming")===kind);
  $(targetId).innerHTML=rows.map(document=>`<div class="document-item"><span><span class="document-kind ${kind}">${kind==="incoming"?"GELEN":"GİDEN"}</span> ${esc(document.original_name)}</span><div style="display:flex;gap:8px;align-items:center"><button type="button" class="secondary" onclick="openDocument('${document.id}')">Aç</button><button type="button" class="danger" onclick="deleteInvoiceDocument('${document.id}',this)">Faturayı sil</button></div></div>`).join("");
}

window.deleteInvoiceDocument=async(id,button)=>{
  if(!confirm("Bu fatura silinsin mi? Yanlış yüklenen dosya kayıttan ve depolamadan kaldırılacak. Bu işlem geri alınamaz."))return;
  setBusy(button,true,"Siliniyor...");
  try{
    const {data:document,error}=await db.from("job_documents").select("id,job_id,kind,storage_path,original_name").eq("id",id).is("deleted_at",null).single();
    if(error)throw error;
    const {data:updated,error:updateError}=await db.from("job_documents").update({deleted_at:new Date().toISOString()}).eq("id",id).is("deleted_at",null).select("id");
    if(updateError)throw updateError;
    if(!updated?.length)throw new Error("Fatura daha önce silinmiş veya değişmiş.");
    const kind=document.kind==="outgoing"?"outgoing":"incoming";
    const {count,error:countError}=await db.from("job_documents").select("id",{count:"exact",head:true}).eq("job_id",document.job_id).eq("kind",kind).is("deleted_at",null);
    if(countError)throw countError;
    if(!count){
      const statusPatch=kind==="outgoing"?{customer_invoice_status:"Kesilmedi"}:{hotel_invoice_status:"Bekliyor"};
      const {error:statusError}=await db.from("jobs").update(statusPatch).eq("id",document.job_id);
      if(statusError)throw statusError;
    }
    let storageWarning=false;
    if(document.storage_path){
      const failures=await removeStorageObjects([document.storage_path]);
      storageWarning=failures.length>0;
    }
    invalidateCardResults();
    if(state.activePage==="invoices")await loadInvoiceArchive();
    else if(state.activePage==="newJob"&&value("jobId")===document.job_id)await window.editJob(document.job_id);
    else if(state.activePage==="jobs")await loadJobs();
    else if(state.activePage==="dashboard")await loadDashboard().catch(console.warn);
    else if(state.activePage==="payments")await loadSpecialJobs("payments");
    if(storageWarning)toast("Fatura kayıttan silindi; depolama dosyası temizlenirken uyarı oluştu.","error");
    else toast("Fatura silindi.");
  }catch(error){handleError(error,"Fatura silinemedi");if(button)setBusy(button,false);}
};

function invoiceDocumentRowWithDelete(document){
  const outgoing=document.kind==="outgoing",kind=outgoing?"outgoing":"incoming";
  const kindLabel=outgoing?"GİDEN":"GELEN";
  const uploaded=document.uploaded_at?new Intl.DateTimeFormat("tr-TR",{dateStyle:"short",timeStyle:"short"}).format(new Date(document.uploaded_at)):"-";
  return `<article class="invoice-document-row"><div class="invoice-type-mark ${kind}">${kindLabel}<br>FATURA</div><div class="invoice-document-main"><h3 title="${esc(document.original_name)}">${esc(document.original_name)}</h3><p>${esc(document.company_name)} · ${esc(document.hotel_name)}</p><div class="invoice-document-meta"><span>Check-in: <b>${dateTR(document.check_in)}</b></span><span>${esc(document.job_type)}</span><span>Yüklenme: ${esc(uploaded)}</span><span>${formatBytes(document.size_bytes)}</span>${document.customer_names?`<span>Misafir: ${esc(document.customer_names)}</span>`:""}</div></div><div class="invoice-document-actions"><button class="secondary" type="button" onclick="openDocument('${document.document_id}')">Aç</button><button class="primary" type="button" onclick="downloadInvoiceDocument('${document.document_id}')">İndir</button><button class="danger" type="button" onclick="deleteInvoiceDocument('${document.document_id}',this)">Faturayı sil</button></div></article>`;
}


renderExistingDocuments = renderExistingDocumentsWithDelete;
invoiceDocumentRow = invoiceDocumentRowWithDelete;

init();
