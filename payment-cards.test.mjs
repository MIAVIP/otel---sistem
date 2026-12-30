import test from "node:test";
import assert from "node:assert/strict";
import {APPROVED_CARDS,PAYMENT_METHODS,cardOptions,originalCardChoice,paymentChoice} from "./payment-cards.mjs";
const cards=[{id:"1",name:"Garanti Bonus Şirket 7025"},{id:"2",name:"Önceki kart"},{id:"3",name:"garanti bonus şirket 7025"}];
test("only approved cards and no new virtual card method",()=>{
  assert.equal(APPROVED_CARDS.length,5);
  assert.equal(PAYMENT_METHODS.includes("Sanal Kart"),false);
  assert.deepEqual(cardOptions(cards,null).map(c=>c.label),APPROVED_CARDS);
});
test("missing fixed card is resolved by exact approved name; available card uses database ID",()=>{
  assert.deepEqual(paymentChoice({method:"Kredi Kartı",choice:APPROVED_CARDS[1],cards}),{cardId:"",name:APPROVED_CARDS[1]});
  assert.deepEqual(paymentChoice({method:"Kredi Kartı",choice:APPROVED_CARDS[0],cards}),{cardId:"1",name:""});
});
test("rejects unauthorized input and missing card for a new card payment",()=>{
  for(const choice of ["", "Önceki kart","legacy:2"])assert.throws(()=>paymentChoice({method:"Kredi Kartı",choice,cards}));
  assert.throws(()=>paymentChoice({method:"Sanal Kart",choice:APPROVED_CARDS[0],cards}));
});
test("existing virtual and existing unlisted card remain unchanged when editing other details",()=>{
  const original={method:"Sanal Kart",cardId:"2"};
  assert.equal(originalCardChoice(cards,original),"legacy:2");
  assert.equal(cardOptions(cards,original).at(-1).legacy,true);
  assert.deepEqual(paymentChoice({method:"Sanal Kart",choice:"legacy:2",cards,original}),{cardId:"2",name:""});
  assert.throws(()=>paymentChoice({method:"Kredi Kartı",choice:"legacy:2",cards,original}));
  assert.deepEqual(paymentChoice({method:"Havale",choice:"",cards,original}),{cardId:"",name:""});
});
test("preserves exact card ID even if historical duplicate or missing from active list",()=>{
  for(const cardId of ["3","deleted-card"]){
    const original={method:"Kredi Kartı",cardId};
    assert.deepEqual(paymentChoice({method:original.method,choice:originalCardChoice(cards,original),cards,original}),{cardId,name:""});
  }
});
