import {APPROVED_CARDS,cardKey} from "./payment-cards.mjs";

// Different historical labels remain independently selectable. Only spelling/case
// duplicates of the same label share a filter.
export function cardFilterOptions(cards){
  const groups=new Map(APPROVED_CARDS.map(name=>[cardKey(name),{key:cardKey(name),name,ids:[]}]));
  for(const card of cards){
    const name=String(card.name??"").trim();
    const key=cardKey(name);
    if(!key||!card.id)continue;
    if(!groups.has(key))groups.set(key,{key,name,ids:[]});
    const group=groups.get(key);
    if(!group.ids.includes(card.id))group.ids.push(card.id);
  }
  return [...groups.values()];
}

export function cardSpending(rows){
  const byCurrency=new Map();
  let totalTry=0;
  for(const job of rows){
    const cost=Number(job.cost)||0;
    const currency=job.currency||"TL";
    const rate=Number(job.exchange_rate)||1;
    byCurrency.set(currency,(byCurrency.get(currency)||0)+cost);
    totalTry+=cost*rate;
  }
  return {count:rows.length,totalTry,byCurrency:[...byCurrency.entries()]};
}

// Search/RPC-only sorts retain the existing server semantics. For the normal card
// view PostgREST sends only the matching card rows and small summary columns.
export function canReadCardDirectly(filters){
  return !filters.search && (!filters.sort||["created_desc","created_asc","checkin_asc","checkin_desc"].includes(filters.sort));
}

export async function collectCardRpcRows(filters,ids,fetchPage, pageSize=100){
  const matched=[],selected=new Set(ids),seen=new Set();
  for(let offset=0;;){
    const page=await fetchPage({...filters,limit:pageSize,offset});
    if(!page.items.length)break;
    for(const row of page.items){
      if(!seen.has(row.id)){
        seen.add(row.id);
        if(selected.has(row.payment_card_id))matched.push(row);
      }
    }
    offset+=page.items.length;
    if(offset>=page.total)break;
  }
  return matched;
}
