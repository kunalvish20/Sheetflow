import React,{useEffect,useRef,useState} from 'react';
import {CalendarDays,ChevronLeft,ChevronRight,X} from 'lucide-react';
import {useAnchor} from './anchor.js';

const pad=n=>String(n).padStart(2,'0'),dayKey=d=>`${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`,parse=v=>v?new Date(v.length===10?v+'T00:00':v):null;
const plus=(d,n)=>{const x=new Date(d);x.setDate(x.getDate()+n);return x;};
const clock=t=>{const [h,m]=t.split(':').map(Number);return `${h%12||12}:${pad(m)} ${h<12?'am':'pm'}`;};
export const sayDate=(v,time)=>{const d=parse(v);if(!d||isNaN(d))return '';const day=d.toLocaleDateString('en-IN',{weekday:'short',day:'numeric',month:'short',year:d.getFullYear()===new Date().getFullYear()?undefined:'numeric'});return time?`${day}, ${clock(v.slice(11,16))}`:day;};
const SLOTS=Array.from({length:96},(_,i)=>pad(Math.floor(i/4))+':'+pad(i%4*15));
const touch=()=>typeof matchMedia==='function'&&matchMedia('(pointer:coarse)').matches;
const soonest=()=>{const d=new Date(Date.now()+36e5);d.setMinutes(Math.ceil(d.getMinutes()/15)*15,0,0);return d;};

// Same values and change events as a native date input. Phones keep their own picker, which works better there.
export function DateInput({value='',onChange,time=false,min='',required,autoOpen,onClose,className='','aria-label':label,placeholder}){
 const [open,setOpen]=useState(!!autoOpen),[focus,setFocus]=useState(()=>parse(value)||new Date()),[anchor,pop,style]=useAnchor(open),grid=useRef(),list=useRef();
 const emit=v=>onChange({target:{value:v,type:'text'}}),close=back=>{setOpen(false);if(back)anchor.current?.querySelector('button')?.focus();onClose?.();};
 useEffect(()=>{if(!open)return;const start=parse(value)||(min&&parse(min)>new Date()?parse(min):new Date());setFocus(start);const out=e=>{if(!anchor.current?.contains(e.target)&&!pop.current?.contains(e.target))close();},esc=e=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();close(true);}};addEventListener('mousedown',out);addEventListener('keydown',esc,true);
  const t=setTimeout(()=>{grid.current?.querySelector('[tabindex="0"]')?.focus({preventScroll:true});const on=list.current?.querySelector('[aria-selected=true]')||list.current?.querySelector('[data-t="09:00"]');if(on)list.current.scrollTop=on.offsetTop-list.current.clientHeight/2+16;},20);return()=>{clearTimeout(t);removeEventListener('mousedown',out);removeEventListener('keydown',esc,true);};},[open]);
 if(touch())return <input type={time?'datetime-local':'date'} aria-label={label} required={required} min={min||undefined} value={value} onChange={onChange}/>;
 const picked=value.slice(0,10),at=value.slice(11,16),minDay=min.slice(0,10),minTime=min.slice(11,16),today=dayKey(new Date());
 const first=new Date(focus.getFullYear(),focus.getMonth(),1),start=plus(first,-((first.getDay()+6)%7)),days=Array.from({length:42},(_,i)=>plus(start,i)),blocked=k=>!!minDay&&k<minDay,late=t=>!!minTime&&picked===minDay&&t<minTime;
 const pickDay=d=>{const k=dayKey(d);if(blocked(k))return;setFocus(d);if(!time){emit(k);close(true);return;}let t=at||'10:00';const now=soonest();if(!at&&k===today&&t<pad(now.getHours())+':'+pad(now.getMinutes()))t=dayKey(now)===k?pad(now.getHours())+':'+pad(now.getMinutes()):'23:45';if(minTime&&k===minDay&&t<minTime)t=SLOTS.find(s=>s>=minTime)||minTime;emit(k+'T'+t);setTimeout(()=>{const on=list.current?.querySelector('[aria-selected=true]');if(on)list.current.scrollTop=on.offsetTop-list.current.clientHeight/2+16;},20);};
 const pickTime=t=>{emit((picked||(blocked(dayKey(focus))?minDay:dayKey(focus)))+'T'+t);close(true);};
 const move=n=>{const d=plus(focus,n);setFocus(d);setTimeout(()=>grid.current?.querySelector('[tabindex="0"]')?.focus(),0);},month=n=>setFocus(new Date(focus.getFullYear(),focus.getMonth()+n,1));
 const keys=e=>{const n={ArrowLeft:-1,ArrowRight:1,ArrowUp:-7,ArrowDown:7}[e.key];if(n){e.preventDefault();move(n);}else if(e.key==='PageUp'||e.key==='PageDown'){e.preventDefault();month(e.key==='PageUp'?-1:1);}};
 const monday=plus(new Date(),((8-new Date().getDay())%7)||7),hour=soonest(),quick=time?[['In 1 hour',dayKey(hour)+'T'+pad(hour.getHours())+':'+pad(hour.getMinutes())],['Tomorrow 10 am',dayKey(plus(new Date(),1))+'T10:00'],['Monday 10 am',dayKey(monday)+'T10:00']]:[['Today',today],['Tomorrow',dayKey(plus(new Date(),1))],['Next week',dayKey(plus(new Date(),7))]];
 const slots=at&&!SLOTS.includes(at)?[...SLOTS,at].sort():SLOTS;
 return <span className={'x-date '+className} ref={anchor}><button type="button" className={value?'':'unset'} aria-label={label?`${label}: ${sayDate(value,time)||'not set'}`:undefined} aria-haspopup="dialog" aria-expanded={open} onClick={()=>open?close():setOpen(true)}><CalendarDays size={15}/><span>{sayDate(value,time)||placeholder||(time?'Choose date and time':'Choose date')}</span></button>{value&&!required&&<button type="button" className="x-dateclear" aria-label="Clear date" onClick={()=>emit('')}><X size={13}/></button>}
 {required&&<input className="x-datecheck" tabIndex={-1} aria-hidden="true" required value={value} onChange={()=>{}} onFocus={()=>setOpen(true)}/>}
 {open&&<div ref={pop} style={style} className={'x-pop x-picker-date'+(time?' time':'')} role="dialog" aria-label={time?'Choose date and time':'Choose date'} onClick={e=>{e.preventDefault();e.stopPropagation();}}>
  <div className="x-dquick">{quick.map(([n,v])=><button type="button" key={n} disabled={!!min&&v<min.slice(0,v.length)} onClick={()=>{emit(v);close(true);}}>{n}</button>)}</div>
  <div className="x-dbody"><div><header><button type="button" className="x-icon" aria-label="Previous month" onClick={()=>month(-1)}><ChevronLeft size={16}/></button><strong aria-live="polite">{focus.toLocaleDateString('en-IN',{month:'long',year:'numeric'})}</strong><button type="button" className="x-icon" aria-label="Next month" onClick={()=>month(1)}><ChevronRight size={16}/></button></header>
  <div className="x-dgrid" ref={grid} onKeyDown={keys}>{['Mo','Tu','We','Th','Fr','Sa','Su'].map(d=><b key={d}>{d}</b>)}{days.map(d=>{const k=dayKey(d);return <button type="button" key={k} tabIndex={k===dayKey(focus)?0:-1} disabled={blocked(k)} aria-label={d.toLocaleDateString('en-IN',{dateStyle:'full'})} aria-pressed={k===picked} className={(d.getMonth()!==focus.getMonth()?'out ':'')+(k===today?'today':'')} onClick={()=>pickDay(d)}>{d.getDate()}</button>;})}</div></div>
  {time&&<div className="x-times" ref={list} role="listbox" aria-label="Time" onKeyDown={e=>{const s={ArrowDown:'nextElementSibling',ArrowUp:'previousElementSibling'}[e.key];if(s){e.preventDefault();e.target[s]?.focus();}}}>{slots.map(t=><button type="button" key={t} data-t={t} role="option" aria-selected={t===at} disabled={late(t)} onClick={()=>pickTime(t)}>{clock(t)}</button>)}</div>}</div></div>}</span>;
}
