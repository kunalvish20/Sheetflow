import React,{createContext,useCallback,useContext,useEffect,useRef,useState} from 'react';
import {X,Inbox,AlertCircle,ChevronDown,Check} from 'lucide-react';
import {useAnchor} from './anchor.js';

export const Ctx=createContext(null);
export const useApp=()=>useContext(Ctx);
export const PRIORITY=[['hot','Hot','#c0452f'],['high','High','#d9822b'],['warm','Warm','#c9a227'],['normal','Normal','#8b978f'],['cold','Cold','#5275b7']];
const STATUS_LIST=[['new','New lead'],['contacted','Contacted'],['interested','Interested'],['qualified','Qualified'],['follow_up','Follow-up required'],['proposal','Proposal sent'],['negotiation','Negotiation'],['won','Won'],['lost','Lost']];
const COLORS={new:'#5275b7',contacted:'#9b752f',interested:'#6f659f',qualified:'#775db0',follow_up:'#aa683e',proposal:'#2c8d89',negotiation:'#5c79a0',won:'#41845a',lost:'#ac6664'};
export const STATUS_COLOR=COLORS,STATUS=STATUS_LIST.map(([id,name])=>[id,name,COLORS[id]]);
export const AVAILABILITY={available:'Available',busy:'Busy',on_leave:'On leave',unavailable:'Unavailable',custom:'Custom'};
export const nameOf=(list,id)=>list?.find(x=>x.id===id)?.name||'—';
export const money=v=>v===null||v===undefined||v===''?'—':new Intl.NumberFormat('en-IN',{style:'currency',currency:'INR',maximumFractionDigits:0}).format(Number(v));
export const compact=v=>new Intl.NumberFormat('en-IN',{style:'currency',currency:'INR',notation:'compact',maximumFractionDigits:1}).format(Number(v||0));
export const num=v=>new Intl.NumberFormat('en-IN').format(Number(v||0));
export const dateOnly=d=>d?new Date(d.length===10?d+'T00:00':d).toLocaleDateString('en-IN',{day:'numeric',month:'short',year:new Date(d).getFullYear()===new Date().getFullYear()?undefined:'numeric'}):'—';
export const time=d=>new Date(d).toLocaleTimeString('en-IN',{hour:'numeric',minute:'2-digit'});
export const dateTime=d=>d?dateOnly(d)+', '+time(d):'—';
export const localInput=d=>{const x=new Date(d);return new Date(x-x.getTimezoneOffset()*60000).toISOString().slice(0,16);};
export const newKey=()=>crypto.randomUUID?.()||Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('');
export const csvCell=v=>{let s=String(v??'');if(/^[=+\-@\t\r]/.test(s)&&!/^\+\d+$/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"';};
export function download(name,data,type='text/csv;charset=utf-8'){const a=document.createElement('a');a.href=URL.createObjectURL(new Blob(type.startsWith('text/csv')?['\ufeff',data]:[data],{type}));a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),2000);}
export async function exportTable(name,headers,rows,format){
 if(format==='xlsx'){const {default:Excel}=await import('exceljs');const wb=new Excel.Workbook(),ws=wb.addWorksheet('Data');ws.addRow(headers).font={bold:true};rows.forEach(r=>ws.addRow(r.map(v=>v??'')));ws.columns.forEach(c=>{c.width=20;});return download(name+'.xlsx',await wb.xlsx.writeBuffer(),'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');}
 download(name+'.csv',[headers,...rows].map(r=>r.map(csvCell).join(',')).join('\r\n'));
}

// Location lives in the URL hash, so refresh, back and shared links keep the same page and filters.
export function readRoute(){const m=/^#\/([a-z-]+)(?:\?(.*))?$/.exec(location.hash);return {page:m?.[1]||'overview',params:Object.fromEntries(new URLSearchParams(m?.[2]||''))};}
export const href=(page,params={})=>{const q=new URLSearchParams(Object.entries(params).filter(([,v])=>v!==null&&v!==undefined&&v!=='')).toString();return '#/'+page+(q?'?'+q:'');};
export function useRoute(){const [route,set]=useState(readRoute);useEffect(()=>{const f=()=>set(readRoute());addEventListener('hashchange',f);return()=>removeEventListener('hashchange',f);},[]);return route;}

// Pages show the last known data at once and refresh it in the background.
const inflight=new Map(),cache=new Map(),STORE='sf-pages',FRESH=20000;
const keyOf=(path,body)=>path+(body?JSON.stringify(body):'');
const put=(key,data)=>{cache.delete(key);cache.set(key,{data,at:Date.now()});if(cache.size>150)cache.delete(cache.keys().next().value);};
export const clearCache=()=>{cache.clear();inflight.clear();localStorage.removeItem(STORE);sessionStorage.removeItem('sf-boot2');};
const fetchData=(api,path,body)=>{const key=keyOf(path,body);let p=inflight.get(key);if(!p){p=api(path,body?{method:'POST',body:JSON.stringify(body)}:{}).then(d=>{put(key,d);return d;}).finally(()=>inflight.delete(key));inflight.set(key,p);}return p;};
export const prefetch=(api,path,body)=>{const c=cache.get(keyOf(path,body));return c&&Date.now()-c.at<FRESH?Promise.resolve():fetchData(api,path,body).catch(()=>{});};
// Remembers which requests each page makes, so its data can be ready before the page is opened. No results are stored.
const pages=()=>{try{return JSON.parse(localStorage.getItem(STORE))||{};}catch{return {};}};
function remember(page,path,body){if(body?.q?.search||/^v3\/(leads|search)/.test(path)||/lead=/.test(path))return;const all=pages(),list=all[page]||[],kind=path.split('?')[0]+(body?.entity||''),same=x=>x.path.split('?')[0]+(x.body?.entity||'')===kind;if(list.some(x=>keyOf(x.path,x.body)===keyOf(path,body)))return;all[page]=[...list.filter(x=>!same(x)),{path,body}].slice(-6);try{localStorage.setItem(STORE,JSON.stringify(all));}catch{/* storage full: only skips the head start */}}
export const prefetchPage=(api,page,first={})=>Promise.all((pages()[page]||first[page]||[]).map(x=>prefetch(api,x.path,x.body)));
export function useData(path,body){
 const {api,version,route}=useApp(),key=path?keyOf(path,body):null,[state,set]=useState({data:null,error:null,loading:!!path,key:null}),latest=useRef(key);latest.current=key;
 const load=useCallback(async()=>{if(!key)return;try{const data=await fetchData(api,path,body);if(latest.current===key)set(s=>s.key===key&&!s.error&&s.data===data?s:{data,error:null,loading:false,key});}catch(e){if(latest.current===key)set(s=>({...s,error:e.message,loading:false}));}},[key]);
 useEffect(()=>{if(key){remember(route.page,path,body);set(s=>({...s,loading:true,error:null}));}load();},[load,version]);
 useEffect(()=>{const t=setInterval(()=>{if(document.visibilityState==='visible')load();},45000);return()=>clearInterval(t);},[load]);
 const hit=key&&state.key!==key&&cache.get(key),now=hit?{...state,data:hit.data,key,error:null}:state;
 return {...now,fresh:now.key===key,reload:load};
}
export const useDebounced=(value,ms=300)=>{const [v,set]=useState(value);useEffect(()=>{const t=setTimeout(()=>set(value),ms);return()=>clearTimeout(t);},[value,ms]);return v;};
// Runs a change, reports the result and refreshes every open view.
export function useAction(){
 const {api,notify,refresh}=useApp(),[busy,setBusy]=useState(false);
 const run=async(method,path,body,message)=>{setBusy(true);try{const r=await api(path,{method,...(body?{body:JSON.stringify(body)}:{})});if(message)notify(typeof message==='function'?message(r):message);refresh();return r||true;}catch(e){notify(e.message,true);return null;}finally{setBusy(false);}};
 return [run,busy];
}

export const Avatar=({name,small})=>{const s=String(name||'?');return <span className={'x-avatar'+(small?' small':'')} aria-hidden="true" style={{'--h':[...s].reduce((a,c)=>a+c.charCodeAt(0)*7,0)%360}}>{s.trim().split(/\s+/).slice(0,2).map(x=>x[0]?.toUpperCase()).join('')}</span>;};
export const Person=({id})=>{const {members}=useApp(),m=members.find(x=>x.id===id);return <span className="x-person"><Avatar small name={m?.name}/>{m?.name||'Former member'}</span>;};
export const Tag=({color,children})=><span className="x-tag" style={color?{'--c':color}:undefined}>{color&&<i/>}{children}</span>;
export const Empty=({icon:I=Inbox,title,text,children})=><div className="x-empty"><I size={22}/><h3>{title}</h3>{text&&<p>{text}</p>}{children}</div>;
export const Skeleton=({rows=6})=><div className="x-skeleton" role="status" aria-label="Loading">{Array.from({length:rows},(_,i)=><i key={i} style={{width:95-(i*13)%40+'%'}}/>)}</div>;
export const ErrorNote=({error,retry})=>error?<div className="x-error" role="alert"><AlertCircle size={16}/><span>{error}</span>{retry&&<button className="x-link" onClick={retry}>Try again</button>}</div>:null;
export const Loadable=({q,children,rows})=>q.data?<>{q.error&&<ErrorNote error={q.error} retry={q.reload}/>}{children(q.data)}</>:q.error?<ErrorNote error={q.error} retry={q.reload}/>:<Skeleton rows={rows}/>;
export const PageHead=({title,text,children})=><header className="x-head"><div><h1>{title}</h1>{text&&<p>{text}</p>}</div><div className="x-actions">{children}</div></header>;
export const Switch=({checked,onChange,label,disabled})=><input type="checkbox" role="switch" className="x-switch" aria-label={label} checked={checked} disabled={disabled} onChange={e=>onChange(e.target.checked)}/>;
export const Tabs=({value,onChange,items,label})=><div className="x-tabs" role="tablist" aria-label={label}>{items.map(([id,name,count])=><button key={id} role="tab" aria-selected={value===id} onClick={()=>onChange(id)}>{name}{count!==undefined&&<small>{count}</small>}</button>)}</div>;

function useEscape(close,box){const ref=useRef(close);ref.current=close;useEffect(()=>{const f=e=>{/* with two dialogs open, Escape closes the one on top */if(box&&[...document.querySelectorAll('.x-modal')].at(-1)!==box.current)return;if(e.key==='Escape'&&!e.defaultPrevented){e.preventDefault();ref.current();}};addEventListener('keydown',f);return()=>removeEventListener('keydown',f);},[]);}
export function Modal({title,text,close,children,footer,wide,onSubmit}){
 const box=useRef(),dirty=useRef(false),[asking,setAsking]=useState(false),leave=()=>onSubmit&&dirty.current?setAsking(true):close();useEscape(()=>asking?setAsking(false):leave(),box);
 useEffect(()=>{const before=document.activeElement;(box.current.querySelector('[autofocus],input:not([type=hidden]):not(.x-datecheck):not([type=checkbox]):not([type=radio]):not([type=color]),select,textarea')||box.current).focus();return()=>before?.focus?.();},[]);
 const trap=e=>{if(e.key!=='Tab')return;const f=[...box.current.querySelectorAll('button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),a[href]')];if(!f.length)return;if(e.shiftKey&&document.activeElement===f[0]){e.preventDefault();f.at(-1).focus();}else if(!e.shiftKey&&document.activeElement===f.at(-1)){e.preventDefault();f[0].focus();}};
 const T=onSubmit?'form':'div';
 return <div className="x-overlay" onMouseDown={e=>e.target===e.currentTarget&&leave()}><T ref={box} onInput={()=>{dirty.current=true;}} tabIndex={-1} className={'x-modal'+(wide?' wide':'')} role="dialog" aria-modal="true" aria-label={title} onKeyDown={trap} onSubmit={onSubmit?e=>{e.preventDefault();onSubmit();}:undefined}><header><div><h2>{title}</h2>{text&&<p>{text}</p>}</div><button type="button" className="x-icon" aria-label="Close" onClick={leave}><X size={18}/></button></header><div className="x-modal-body">{children}</div>{asking?<footer className="x-asking" role="alert"><strong>Close without saving?</strong><span className="x-spacer"/><button type="button" className="x-btn" autoFocus onClick={()=>setAsking(false)}>Keep editing</button><button type="button" className="x-btn danger" onClick={close}>Discard</button></footer>:footer&&<footer>{footer}</footer>}</T></div>;
}
export function Menu({label,icon:I,children,className='x-btn',align='left',title,plain,badge}){
 const [open,setOpen]=useState(false),[ref,pop,style]=useAnchor(open,align);
 useEffect(()=>{if(!open)return;const out=e=>{if(!ref.current?.contains(e.target))setOpen(false);},esc=e=>{/* an open dropdown list inside this menu closes first */if(e.key==='Escape'&&!document.querySelector('.x-select')){e.preventDefault();e.stopPropagation();setOpen(false);ref.current?.querySelector('button')?.focus();}};addEventListener('mousedown',out);addEventListener('keydown',esc,true);return()=>{removeEventListener('mousedown',out);removeEventListener('keydown',esc,true);};},[open]);
 return <div className="x-menu" ref={ref}><button type="button" className={className} title={title} aria-label={title} aria-expanded={open} aria-haspopup="true" onClick={e=>{e.stopPropagation();setOpen(!open);}}>{I&&<I size={15}/>}{label}{label&&!plain&&<ChevronDown size={13}/>}{badge>0&&<b>{badge}</b>}</button>{open&&<div ref={pop} style={style} className="x-pop" onClick={e=>e.stopPropagation()}>{typeof children==='function'?children(()=>setOpen(false)):children}</div>}</div>;
}
export const Item=({icon:I,children,onClick,danger,checked})=><button type="button" className={'x-item'+(danger?' danger':'')} onClick={onClick}>{I&&<I size={15}/>}<span>{children}</span>{checked&&<Check size={14}/>}</button>;
export const Field=({label,hint,children,span})=><label className={'x-field'+(span?' span':'')}><span>{label}</span>{children}{hint&&<small>{hint}</small>}</label>;
export const Options=({items,empty})=><>{empty!==undefined&&<option value="">{empty}</option>}{items.map(x=>Array.isArray(x)?<option key={x[0]} value={x[0]} data-color={x[2]}>{x[1]}</option>:<option key={x.id} value={x.id} data-color={x.color}>{x.name}</option>)}</>;
export const MemberOptions=({empty,skip})=>{const {members}=useApp();return <>{empty!==undefined&&<option value="">{empty}</option>}{members.filter(m=>m.id!==skip).map(m=><option key={m.id} value={m.id} data-person={m.name}>{m.name}{m.away?' (on leave)':m.availability==='busy'?' (busy)':''}</option>)}</>;};
export function Confirm({title,text,action='Confirm',danger,close,onConfirm,busy}){return <Modal title={title} close={close} footer={<><button className="x-btn" onClick={close}>Cancel</button><button className={'x-btn '+(danger?'danger':'primary')} disabled={busy} onClick={onConfirm}>{action}</button></>}><p>{text}</p></Modal>;}
const SWATCHES=['#2f6b4f','#41845a','#2c8d89','#3f7cac','#5275b7','#5b5bd6','#775db0','#a4508b','#ac4a5c','#c0452f','#b0642f','#c9962c','#9b752f','#78877c','#4a5550'];
export function ColorInput({value,onChange,'aria-label':label='Color'}){return <Menu className="x-colorbtn" title={label} plain icon={()=><i style={{background:value}}/>}>{close=><div className="x-swatches" role="group" aria-label={label}>{(SWATCHES.includes(value)?SWATCHES:[value,...SWATCHES]).map(c=><button type="button" key={c} aria-label={c} aria-pressed={c===value} style={{background:c}} onClick={()=>{onChange({target:{value:c}});close();}}>{c===value&&<Check size={13}/>}</button>)}</div>}</Menu>;}
export const useForm=initial=>{const [form,set]=useState(initial);return [form,(k,v)=>set(f=>typeof k==='object'?{...f,...k}:{...f,[k]:v}),k=>({value:form[k]??'',onChange:e=>{const v=e.target.type==='checkbox'?e.target.checked:e.target.value;set(f=>({...f,[k]:v}));}})];};
export const MultiPick=({value=[],onChange,items,label})=><fieldset className="x-picks"><legend>{label}</legend>{items.map(i=><label key={i.id}><input type="checkbox" checked={value.includes(i.id)} onChange={()=>onChange(value.includes(i.id)?value.filter(x=>x!==i.id):[...value,i.id])}/><span>{i.name}</span>{i.note&&<small>{i.note}</small>}</label>)}</fieldset>;

// Magnitude bars use one hue. Hover, keyboard focus and the table view all give exact values.
export function Bars({title,text,rows,format=num,onPick,empty='No data in this period',extra}){
 const [table,setTable]=useState(false),max=Math.max(1,...rows.map(r=>Number(r.value)||0));
 return <section className="x-panel"><header><div><h2>{title}</h2>{text&&<p>{text}</p>}</div>{rows.length>0&&<button className="x-link" aria-pressed={table} onClick={()=>setTable(!table)}>{table?'Chart':'Table'}</button>}</header>
 {!rows.length?<p className="x-muted pad">{empty}</p>:table?<div className="x-scroll"><table className="x-simple"><thead><tr><th>{title}</th><th>Value</th>{extra&&<th>{extra}</th>}</tr></thead><tbody>{rows.map(r=><tr key={r.id||r.name}><td>{r.name}</td><td>{format(r.value)}</td>{extra&&<td>{r.note}</td>}</tr>)}</tbody></table></div>
 :<ul className="x-bars">{rows.map(r=>{const T=onPick?'button':'div';return <li key={r.id||r.name}><T {...(onPick?{onClick:()=>onPick(r)}:{tabIndex:0})} aria-label={`${r.name}: ${format(r.value)}${r.note?', '+r.note:''}`}><span title={r.name}>{r.name}</span><span className="x-bar"><i style={{width:Math.max(r.value?1.5:0,Number(r.value)/max*100)+'%'}}/></span><b>{format(r.value)}</b><em className="x-tip" role="presentation">{r.name}: {format(r.value)}{r.note?' · '+r.note:''}</em></T></li>;})}</ul>}</section>;
}
