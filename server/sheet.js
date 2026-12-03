import {createHash} from 'node:crypto';
export const fields=['id','name','email','phone','company'];
const aliases={id:['leadid','id','enquiryid','submissionid','responseid'],name:['fullname','name','leadname','customername','contactname','yourname','firstname'],email:['email','emailaddress','mail','emailid','youremail'],phone:['phone','phonenumber','mobile','mobilenumber','contactnumber','whatsappnumber','whatsapp','number','yourphone'],company:['company','companyname','business','businessname','organization']};
const norm=s=>String(s??'').toLowerCase().replace(/[^a-z0-9]/g,'');
const clean=v=>String(v??'').trim();
export const phoneKey=v=>clean(v).replace(/\D/g,'');
export function parseSheet(values,mapping={},namespace='sheet'){
 const headers=(values[0]||[]).map(clean); if(!headers.length||headers.every(h=>!h)) throw Error('Sheet must have a header row.');
 const seen=new Set(); for(const h of headers.filter(Boolean)){if(seen.has(h))throw Error(`Duplicate header: ${h}. Rename it in Google Sheets.`);seen.add(h);}
 const resolved={}; for(const f of fields){if(mapping[f] === '__none__')resolved[f]='';else if(mapping[f]){if(!headers.includes(mapping[f]))throw Error(`Mapped column "${mapping[f]}" is missing. Update Settings > Column mapping.`);resolved[f]=mapping[f];}else resolved[f]=aliases[f].map(a=>headers.find(h=>norm(h)===a)).find(Boolean)||'';}
 const unique=new Map(); let skipped=0,duplicates=0;
 for(const row of values.slice(1)){
  const all=Object.fromEntries(headers.map((h,i)=>[h,clean(row[i])]).filter(([h])=>h));if(!Object.values(all).some(Boolean))continue;
  const get=f=>all[resolved[f]]||'';const identity=get('id')?'id:'+get('id'):get('email')?'email:'+get('email').toLowerCase():phoneKey(get('phone'))?'phone:'+phoneKey(get('phone')):'';
  if(!identity){skipped++;continue;}
  const key=createHash('sha256').update(namespace+'|'+identity).digest('hex');
  if(unique.has(key)){duplicates++;continue;}
  const custom_fields=Object.fromEntries(Object.entries(all).filter(([h])=>!Object.values(resolved).filter(Boolean).includes(h)));
  unique.set(key,{source_key:key,name:get('name'),email:get('email'),phone:get('phone'),company:get('company'),source:'Google Sheets',custom_fields});
 }
 return {headers,resolved,rows:[...unique.values()],skipped,duplicates};
}
