import React,{useEffect,useRef,useState} from 'react';
import {Check,Search} from 'lucide-react';
import {useAnchor} from './anchor.js';

// Browsers draw their own list for <select> and their own error bubbles. This one layer replaces both everywhere,
// so every current and future form gets the same look. The real <select> stays in place: values, forms and
// change events work exactly as before. Phones keep their own picker, which is better to use with a thumb.
const touch=()=>matchMedia('(pointer:coarse)').matches;
const readOptions=select=>[...select.options].filter(o=>!o.hidden).map(o=>({node:o,value:o.value,text:o.text,off:o.disabled||o.parentElement.disabled,group:o.parentElement.tagName==='OPTGROUP'?o.parentElement.label:'',color:o.dataset.color,person:o.dataset.person,muted:o.value===''}));
const initials=n=>n.trim().split(/\s+/).slice(0,2).map(x=>x[0]?.toUpperCase()).join('');
const hue=n=>[...n].reduce((a,c)=>a+c.charCodeAt(0)*7,0)%360;

function List({select,close}){
 const [typed,setTyped]=useState(''),[anchor,pop,style]=useAnchor(true),all=readOptions(select),low=typed.toLowerCase(),starts=o=>o.text.toLowerCase().startsWith(low),shown=typed?all.filter(o=>o.text.toLowerCase().includes(low)).sort((a,b)=>starts(b)-starts(a)):all;anchor.current=select;
 const [at,setAt]=useState(()=>Math.max(0,all.findIndex(o=>o.node.selected))),state=useRef({}),width=select.getBoundingClientRect().width;
 const choose=o=>{if(!o||o.off)return;close();if(o.value!==select.value||!o.node.selected){Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(select,o.value);select.dispatchEvent(new Event('input',{bubbles:true}));select.dispatchEvent(new Event('change',{bubbles:true}));}};
 state.current={shown,at,typed,choose};
 useEffect(()=>{
  const step=(from,d)=>{const l=state.current.shown;let i=from;for(let n=0;n<l.length;n++){i=(i+d+l.length)%l.length;if(!l[i].off)return i;}return from;};
  const key=e=>{const s=state.current,stop=()=>{e.preventDefault();e.stopPropagation();};
   if(e.key==='Escape'){stop();close();}else if(e.key==='Tab')close();
   else if(e.key==='ArrowDown'){stop();setAt(step(s.at,1));}else if(e.key==='ArrowUp'){stop();setAt(step(s.at,-1));}else if(e.key==='Home'){stop();setAt(step(-1,1));}else if(e.key==='End'){stop();setAt(step(0,-1));}
   else if(e.key==='Enter'||(e.key===' '&&!s.typed)){stop();s.choose(s.shown[s.at]);}
   else if(e.key==='Backspace'){stop();s.typed=s.typed.slice(0,-1);setTyped(s.typed);setAt(0);}
   else if(e.key.length===1&&!e.ctrlKey&&!e.metaKey&&!e.altKey){stop();s.typed+=e.key;setTyped(s.typed);setAt(0);}else stop();};
  const out=e=>{if(!pop.current?.contains(e.target)&&e.target!==select)close();},keep=e=>{e.preventDefault();e.stopPropagation();};
  // Menus and dialogs behind the list must not treat a click in it as a click outside them.
  const box=pop.current;box?.addEventListener('mousedown',keep);box?.addEventListener('pointerdown',e=>e.stopPropagation());
  addEventListener('keydown',key,true);addEventListener('mousedown',out,true);addEventListener('blur',close);select.setAttribute('aria-expanded','true');select.classList.add('x-open');
  const gone=new MutationObserver(()=>{if(!select.isConnected||select.disabled)close();});gone.observe(document.body,{childList:true,subtree:true});
  return()=>{box?.removeEventListener('mousedown',keep);removeEventListener('keydown',key,true);removeEventListener('mousedown',out,true);removeEventListener('blur',close);select.removeAttribute('aria-expanded');select.classList.remove('x-open');gone.disconnect();};
 },[]);
 useEffect(()=>{const el=pop.current?.querySelector('[data-at=true]');if(el){const b=pop.current;if(el.offsetTop<b.scrollTop+30)b.scrollTop=el.offsetTop-34;else if(el.offsetTop+el.offsetHeight>b.scrollTop+b.clientHeight)b.scrollTop=el.offsetTop+el.offsetHeight-b.clientHeight+6;}},[at,typed,style.visibility]);
 return <div ref={pop} className="x-pop x-select" style={{...style,minWidth:Math.max(130,Math.round(width))}} role="listbox" aria-label={select.getAttribute('aria-label')||select.closest('label')?.firstElementChild?.textContent||'Options'}>
  {(typed||all.length>9)&&<div className={'x-typed'+(typed?' on':'')}><Search size={13}/>{typed||'Type to search'}</div>}
  {!shown.length&&<p>Nothing matches “{typed}”</p>}
  {shown.map((o,i)=><React.Fragment key={i+o.value}>{!typed&&o.group&&o.group!==shown[i-1]?.group&&<h4>{o.group}</h4>}<div role="option" aria-selected={o.node.selected} aria-disabled={o.off||undefined} data-at={i===at} className={(i===at?'at ':'')+(o.muted?'muted':'')} onMouseMove={()=>i!==at&&!o.off&&setAt(i)} onClick={e=>{e.stopPropagation();choose(o);}}>{o.color&&<i style={{background:o.color}}/>}{o.person&&<span className="x-avatar small" style={{'--h':hue(o.person)}}>{initials(o.person)}</span>}<span>{o.text}{typed&&o.group&&<small> {o.group}</small>}</span>{o.node.selected&&<Check size={14}/>}</div></React.Fragment>)}
  <span className="x-hidden" role="status">{shown[at]?.text}</span></div>;
}
const problem=el=>{const v=el.validity,name=(el.closest('label,.x-field')?.querySelector('span,label')?.textContent||'').toLowerCase();
 if(v.valueMissing)return el.type==='checkbox'?'Tick this to continue':el.tagName==='SELECT'?'Choose an option':el.classList.contains('x-datecheck')?'Choose a date':el.type==='file'?'Choose a file':'This cannot be empty';
 if(v.typeMismatch)return el.type==='email'?'Enter a full email, like name@company.com':'Enter a full link that starts with https://';
 if(v.tooShort)return `Use at least ${el.minLength} characters`;if(v.rangeUnderflow)return `Must be ${el.min} or more`;if(v.rangeOverflow)return `Must be ${el.max} or less`;if(v.badInput)return 'Enter a number';return el.validationMessage||`Check ${name||'this'}`;};
export function NativeLayer(){
 const [open,setOpen]=useState(null),now=useRef(null);now.current=open;
 useEffect(()=>{
  const show=s=>{if(s.disabled||s.multiple||touch())return false;s.focus({preventScroll:true});setOpen(s);return true;};
  const down=e=>{const s=e.target.closest?.('select');if(!s||e.button!==0)return;if(now.current===s){e.preventDefault();setOpen(null);return;}if(show(s))e.preventDefault();};
  const key=e=>{const s=e.target;if(s.tagName!=='SELECT'||now.current)return;if([' ','Enter','ArrowDown','ArrowUp','F4'].includes(e.key)&&!e.ctrlKey&&!e.metaKey&&show(s)){e.preventDefault();e.stopPropagation();}};
  const ask=e=>{if(e.target.tagName==='SELECT')show(e.target);};
  let first=null;
  const invalid=e=>{e.preventDefault();const el=e.target,box=el.closest('.x-field')||el.closest('label')||el.parentElement;box.dataset.error=problem(el);el.setAttribute('aria-invalid','true');if(!first){first=el;setTimeout(()=>{const date=first.classList.contains('x-datecheck')&&first.parentElement.querySelector('button');(date||first).focus();first.closest('[data-error]')?.scrollIntoView({block:'nearest'});first=null;},0);}};
  const fixed=e=>{const box=e.target.closest?.('[data-error]');if(box){delete box.dataset.error;box.querySelectorAll('[aria-invalid]').forEach(x=>x.removeAttribute('aria-invalid'));}};
  // A chosen date does not fire a typing event, so clear its message after any click inside the field.
  const picked=e=>{const box=e.target.closest?.('[data-error]');if(box)setTimeout(()=>{if([...box.querySelectorAll('input,select,textarea')].every(x=>x.validity.valid))delete box.dataset.error;},60);};
  document.addEventListener('mousedown',down,true);document.addEventListener('keydown',key,true);document.addEventListener('sf-open',ask);document.addEventListener('invalid',invalid,true);document.addEventListener('input',fixed,true);document.addEventListener('change',fixed,true);document.addEventListener('click',picked,true);
  return()=>{document.removeEventListener('mousedown',down,true);document.removeEventListener('keydown',key,true);document.removeEventListener('sf-open',ask);document.removeEventListener('invalid',invalid,true);document.removeEventListener('input',fixed,true);document.removeEventListener('change',fixed,true);document.removeEventListener('click',picked,true);};
 },[]);
 return open?<List key={open.name+open.options.length} select={open} close={()=>{setOpen(null);setTimeout(()=>open.dispatchEvent(new Event('sf-close')),0);}}/>:null;
}
