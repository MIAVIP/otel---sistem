import test from "node:test";
import assert from "node:assert/strict";
import {cardFilterOptions,cardSpending,canReadCardDirectly,collectCardRpcRows} from "./card-spending.mjs";
test("old names remain distinct, same normalized label includes all matching IDs, all five approved cards visible",()=>{
  const options=cardFilterOptions([{id:"a",name:"Garanti Bonus Şirket 7025"},{id:"b",name:"garanti bonus şirket 7025"},{id:"c",name:"Garanti eski 7025",deleted_at:"2026-11-01"}]);
  assert.equal(options.length,6);
  assert.deepEqual(options[0].ids,["a","b"]);
  assert.deepEqual(options.at(-1).ids,["c"]);
});
test("total uses costs, original currencies and saved exchange rates across every matching row",()=>{
  const result=cardSpending([{cost:100,sale:200,currency:"TL",exchange_rate:1},{cost:20,sale:40,currency:"EUR",exchange_rate:40},{cost:10,currency:"USD",exchange_rate:35},{cost:5,currency:"EUR",exchange_rate:42}]);
  assert.equal(result.count,4);
  assert.equal(result.totalTry,1460);
  assert.deepEqual(result.byCurrency,[["TL",100],["EUR",25],["USD",10]]);
});
test("fast path only supported filters/sorts; textual search and profit retain RPC",()=>{
  assert.equal(canReadCardDirectly({search:"",sort:"created_desc"}),true);
  assert.equal(canReadCardDirectly({search:"ABC",sort:"created_desc"}),false);
  assert.equal(canReadCardDirectly({search:"",sort:"profit_desc"}),false);
});
test("filtered RPC reads every page and selects actual card IDs, not merely currently visible rows",async()=>{
  const jobs=Array.from({length:1234},(_,i)=>({id:String(i),payment_card_id:i%3===0?"old":"other",cost:1,currency:"TL"}));
  const rows=await collectCardRpcRows({search:"Hotel"},["old"],async f=>({items:jobs.slice(f.offset,f.offset+Math.min(f.limit,37)),total:jobs.length}));
  assert.equal(rows.length,412);
  assert.equal(rows.at(-1).id,"1233");
  assert.equal(cardSpending(rows).totalTry,412);
});
