import React from 'react';
export const handleOf=m=>(m?.email||'').split('@')[0].toLowerCase();
export const EMOJI=['👍','❤️','😂','🎉','🙏','👏','🔥','✅','😀','😊','😍','🤝','💪','🚀','⭐','💯','👀','🤔','😮','😢','😅','😎','🙌','👌','📞','📈','💰','🎯','⏰','📌','❌','⚠️','☕','🍕','🌟','🥳'];
export const COMMANDS=[['resources','Find a resource','/resources onboarding'],['resource','Share a resource in this chat','/resource price list'],['help','See all commands and shortcuts','/help']];
// What the message box is asking for right now: a command, a resource search or a person.
export function readComposer(text,caret=text.length){
 let m;if((m=/^\/([a-z]*)$/i.exec(text)))return {kind:'command',q:m[1].toLowerCase()};
 if((m=/^\/(resources?)\s+([\s\S]*)$/i.exec(text)))return {kind:'resource',share:m[1].toLowerCase()==='resource',q:m[2].trim().toLowerCase()};
 if((m=/(^|[\s(])@([a-z0-9._+-]*)$/i.exec(text.slice(0,caret))))return {kind:'mention',q:m[2].toLowerCase(),from:caret-m[2].length-1};return null;
}
export const findResources=(list,q)=>{const words=q.split(/\s+/).filter(Boolean);return (list||[]).filter(r=>r.status!=='draft'&&!r.archived_at&&r.access!=='private').map(r=>[r,[r.title,r.description,r.category,r.category_name,r.keywords,...(r.tags||[])].join(' ').toLowerCase()]).filter(([,t])=>words.every(w=>t.includes(w))).sort((a,b)=>(b[0].title.toLowerCase().includes(q)-a[0].title.toLowerCase().includes(q))||(b[0].featured===true)-(a[0].featured===true)).map(x=>x[0]);};
// Text becomes React nodes, never HTML. Only plain web links and known names get special treatment.
const PART=/(https?:\/\/[^\s<>"']+|@[a-z0-9][a-z0-9._+-]*)/gi;
export function RichText({text,members,me}){
 return text.split(PART).map((s,i)=>{if(i%2===0)return s;
  if(s[0]==='@'){const raw=s.slice(1).toLowerCase(),name=raw.replace(/[._+-]+$/,'');if(/[a-z0-9._%+-]$/i.test(text.split(PART)[i-1]||''))return s;if(name==='everyone')return <mark key={i} className="me">{s}</mark>;const p=members.find(m=>handleOf(m)===raw||handleOf(m)===name);if(!p)return s;const shown=handleOf(p)===raw?s:'@'+name;return <React.Fragment key={i}><mark className={p.id===me?'me':''} title={p.name}>{shown}</mark>{s.slice(shown.length)}</React.Fragment>;}
  const url=s.replace(/[.,;:!?)\]]+$/,'');return <React.Fragment key={i}><a href={url} target="_blank" rel="noopener noreferrer nofollow">{url}</a>{s.slice(url.length)}</React.Fragment>;});
}
