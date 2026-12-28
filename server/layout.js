import {createHash} from 'node:crypto';
// Pipeline layouts live in sf_views under reserved names, so no database change is needed.
export const TEAM='__team__',MINE='__mine__',isLayout=v=>v.name===TEAM||v.name===MINE;
// One fixed id per person and pipeline: saving twice at once can never create two layouts.
export const layoutId=(pipeline,owner)=>{const h=createHash('sha256').update(`layout:${pipeline}:${owner||'team'}`).digest('hex');return `${h.slice(0,8)}-${h.slice(8,12)}-4${h.slice(13,16)}-a${h.slice(17,20)}-${h.slice(20,32)}`;};
const VIEWS=['board','table','list','chart','calendar','timeline'];
const ids=(v,max=60)=>[...new Set((Array.isArray(v)?v:[]).filter(x=>typeof x==='string'&&/^[\w:.-]{1,64}$/.test(x)))].slice(0,max);
export function cleanLayout(c={}){
 const out={};
 if('views' in c){out.views=ids(c.views).filter(v=>VIEWS.includes(v));if(!out.views.length)delete out.views;}
 if(VIEWS.includes(c.view))out.view=c.view;
 for(const k of ['columns','list','card','hide_stages'])if(k in c)out[k]=ids(c[k]);
 for(const k of ['columns','list'])if(out[k]&&out[k][0]!=='title')out[k]=['title',...out[k].filter(x=>x!=='title')];
 if(['compact','normal','roomy'].includes(c.density))out.density=c.density;
 if('hide_empty' in c)out.hide_empty=c.hide_empty===true;
 if(typeof c.group==='string'&&/^\w{0,40}$/.test(c.group))out.group=c.group;
 if(Array.isArray(c.sort))out.sort=c.sort.filter(s=>s&&/^\w{1,40}$/.test(s.field)).slice(0,4).map(s=>({field:s.field,dir:s.dir==='asc'?'asc':'desc'}));
 const map=(v,ok)=>Object.fromEntries(Object.entries(v&&typeof v==='object'&&!Array.isArray(v)?v:{}).filter(([k,x])=>/^[\w:.-]{1,64}$/.test(k)&&k!=='__proto__'&&ok(x)).slice(0,80));
 if('labels' in c)out.labels=Object.fromEntries(Object.entries(map(c.labels,x=>typeof x==='string'&&x.trim())).map(([k,x])=>[k,x.trim().slice(0,40)]));
 if('widths' in c)out.widths=Object.fromEntries(Object.entries(map(c.widths,x=>Number.isFinite(x))).map(([k,x])=>[k,Math.max(60,Math.min(700,Math.round(x)))]));
 return out;
}
