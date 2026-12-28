import {parsePhoneNumberFromString} from 'libphonenumber-js/max';

const text=(v,max=500)=>String(v??'').replace(/[\u0000-\u001f\u007f]+/g,' ').replace(/\s+/g,' ').trim().slice(0,max);
// "9.87654E+11" means the spreadsheet already destroyed digits, so it is an error, not a number to repair.
const SCIENTIFIC=/^\d(?:[.,]\d+)?e\+?\d+$/i;

export function cleanPhone(value,country='IN'){
 const raw=text(value,60).replace(/^'/,'').replace(/\.0$/,'');
 if(!raw)return {phone:'',ok:true};
 if(SCIENTIFIC.test(raw))return {phone:raw,ok:false,reason:'Phone was saved in scientific notation; format the column as text and export again'};
 const digits=raw.replace(/\D/g,'');
 // National numbers use the default country. Numbers already carrying a country code never get +91 added.
 const tries=raw.startsWith('+')?[raw]:raw.startsWith('00')?['+'+digits.slice(2)]:digits.length>10?[raw,'+'+digits]:[raw];
 for(const [i,t] of tries.entries()){const p=parsePhoneNumberFromString(t,i===0?country:undefined);if(p?.isValid())return {phone:p.number,ok:true,country:p.country};}
 return {phone:raw,ok:false,reason:'Phone number is not valid'};
}
export function cleanEmail(value){
 const email=text(value,254).toLowerCase().replace(/^mailto:/,'');
 return {email,ok:!email||/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]{2,}$/.test(email)};
}
export function cleanNumber(value){
 const raw=text(value,60);if(!raw)return {value:null,ok:true};
 const n=raw.replace(/^(?:₹|rs\.?|inr|\$|usd)\s*/i,'').replace(/[,\s]/g,'');
 return /^\d+(\.\d+)?$/.test(n)&&Number(n)<1e12?{value:Number(n),ok:true}:{value:null,ok:false};
}
// Accepts ISO, DD/MM/YYYY (Indian order) and "5 Jan 2027". Returns YYYY-MM-DD.
export function cleanDate(value){
 const raw=text(value,60);if(!raw)return {value:'',ok:true};
 let y,m,d,x=raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/);
 if(x)[,y,m,d]=x;
 else if((x=raw.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/)))[,d,m,y]=x;
 else if((x=raw.match(/^(\d{1,2})[ -]([A-Za-z]{3})[a-z]*[ ,-]+(\d{4})$/))){d=x[1];y=x[3];m='janfebmaraprmayjunjulaugsepoctnovdec'.indexOf(x[2].toLowerCase())/3+1;}
 const t=new Date(Date.UTC(+y,+m-1,+d));
 return y&&t.getUTCMonth()===+m-1&&t.getUTCDate()===+d?{value:t.toISOString().slice(0,10),ok:true}:{value:raw,ok:false};
}
export function cleanRow(row,{country='IN',required=[],types={}}={}){
 const problems=[],out={row_no:Number(row.row_no),name:text(row.name,200),company:text(row.company,200),source:text(row.source,80)};
 const phone=cleanPhone(row.phone,country);out.phone=phone.phone;if(!phone.ok)problems.push(phone.reason);
 const email=cleanEmail(row.email);out.email=email.email;if(!email.ok)problems.push('Email is not valid');
 const value=cleanNumber(row.deal_value);out.deal_value=value.value;if(!value.ok)problems.push('Deal value is not a number');
 out.custom_fields={};
 for(const [k,v] of Object.entries(row.custom_fields||{}).slice(0,60)){
  const key=text(k,80),val=text(v,2000);if(!key||!val)continue;
  if(types[k]==='date'){const d=cleanDate(val);if(!d.ok)problems.push(`${key} is not a date`);out.custom_fields[key]=d.value;}
  else if(types[k]==='number'){const n=cleanNumber(val);if(!n.ok)problems.push(`${key} is not a number`);out.custom_fields[key]=n.ok?String(n.value):val;}
  else out.custom_fields[key]=val;
 }
 if(!out.phone&&!out.email)problems.push('Add a phone number or email');
 for(const f of required)if(!out[f]&&!out.custom_fields[f])problems.push(`${f} is missing`);
 if(problems.length)out.error=[...new Set(problems)].join('; ');
 return out;
}
