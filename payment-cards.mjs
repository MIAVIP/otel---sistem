// The approved list is deliberately independent of previously entered card names.
export const PAYMENT_METHODS = Object.freeze(["Havale","Kredi Kartı","Nakit","Cari"]);
export const APPROVED_CARDS = Object.freeze([
  "Garanti Bonus Şirket 7025",
  "Akbank Şirket 3012",
  "Halkbank Şirket 3491",
  "Vakıfbank Şirket 7619",
  "Başka bir kişinin kartıyla borcuna istinaden ödeme yapıldı"
]);

export const cardKey = name => String(name??"").normalize("NFC").trim().replace(/\s+/g," ").toLocaleLowerCase("tr-TR");
export function approvedCardName(name) {
  return APPROVED_CARDS.find(card => cardKey(card)===cardKey(name)) || "";
}
export function cardOptions(cards, original) {
  const options=APPROVED_CARDS.map(name=>({value:name,label:name}));
  if(original?.cardId && !approvedCardName(cards.find(card=>card.id===original.cardId)?.name)){
    const name=cards.find(card=>card.id===original.cardId)?.name||"Eski kayıtlı kart";
    options.push({value:"legacy:"+original.cardId,label:name+" (eski kayıt)",legacy:true});
  }
  return options;
}
export function originalCardChoice(cards, original) {
  if(!original?.cardId)return "";
  return approvedCardName(cards.find(card=>card.id===original.cardId)?.name)||"legacy:"+original.cardId;
}
export function paymentChoice({method,choice,original,cards}) {
  const oldChoice=originalCardChoice(cards,original);
  if(original && method===original.method && choice===oldChoice){
    return {cardId:original.cardId||"",name:""};
  }
  if(!PAYMENT_METHODS.includes(method))throw new Error("Geçerli bir ödeme yöntemi seçin.");
  if(method!=="Kredi Kartı")return {cardId:"",name:""};
  if(!APPROVED_CARDS.includes(choice))throw new Error("Listeden bir kredi kartı seçin.");
  const card=cards.find(row=>cardKey(row.name)===cardKey(choice));
  return {cardId:card?.id||"",name:card?"":choice};
}
