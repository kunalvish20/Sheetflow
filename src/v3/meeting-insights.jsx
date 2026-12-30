import React,{useEffect,useRef,useState} from 'react';
import {Video,RefreshCw,Link2,ExternalLink,Plus,EyeOff,Eye,Sparkles,RotateCw,Zap} from 'lucide-react';
import {useApp,useData,useAction,PageHead,Tabs,Loadable,Empty,Modal,Tag,Skeleton,ErrorNote,num,dateTime,href} from './core.jsx';
import {LeadPicker} from './work.jsx';

const INTEREST={hot:['Hot','#c0452f'],warm:['Warm','#c9a227'],cold:['Cold','#5275b7']},BY={link:'Matched by the meeting link',guest:'Matched by the invited guest',email:'Matched by email address',person:'Chosen by hand'};
const length=m=>{const n=Math.round((new Date(m.ended_at)-new Date(m.started_at))/6e4);return m.ended_at&&n>0?(n<60?n+' min':`${Math.floor(n/60)} h ${n%60} min`):'';};
const clock=s=>(s>=3600?Math.floor(s/3600)+':':'')+String(Math.floor(s%3600/60)).padStart(2,'0')+':'+String(s%60).padStart(2,'0');
const at=(url,s)=>url?url+(url.includes('?')?'&':'?')+'timestamp='+s:undefined;
const step=m=>m.insights?.headline||(m.ai_status==='queued'?'Making the insights…':m.ai_status==='failed'?'The insights could not be made':'');
// Fathom writes its summary with simple marks. They are shown as text; nothing in it is treated as HTML.
const plain=s=>s.replace(/\[([^\]]+)\]\([^)]*\)/g,'$1').replaceAll('**','').replaceAll('__','');
export function Notes({text}){const out=[];let items=[];const flush=()=>{if(items.length)out.push(<ul key={out.length}>{items.map((x,i)=><li key={i}>{x}</li>)}</ul>);items=[];};
 for(const raw of String(text||'').split('\n')){const l=raw.trim(),h=/^#{1,6}\s+(.*)/.exec(l),b=/^(?:[-*•]|\d+\.)\s+(.*)/.exec(l);if(b){items.push(plain(b[1]));continue;}flush();if(h)out.push(<h4 key={out.length}>{plain(h[1])}</h4>);else if(l)out.push(<p key={out.length}>{plain(l)}</p>);}flush();return <div className="x-md">{out}</div>;}
const List=({title,items})=>items?.length?<div><h4>{title}</h4><ul>{items.map((x,i)=><li key={i}>{x}</li>)}</ul></div>:null;

export function MeetingRow({m,open,showLead=true}){
 const {members}=useApp(),who=m.people.map(id=>members.find(x=>x.id===id)?.name).filter(Boolean).join(', ')||m.recorded_by,note=step(m);
 return <button className="x-call" onClick={()=>open(m.id)}><Video size={16} aria-hidden="true"/><div><strong>{showLead&&m.lead?(m.lead.name||m.lead.email||m.lead.phone)+(m.lead.company?' · '+m.lead.company:''):m.title}</strong><small>{[showLead&&m.lead&&m.title,length(m),who].filter(Boolean).join(' · ')}</small>{note&&<p>{note}</p>}</div><span>{!m.lead_id&&<b className="x-late">Choose a lead</b>}{INTEREST[m.insights?.interest]&&<Tag color={INTEREST[m.insights.interest][1]}>{INTEREST[m.insights.interest][0]}</Tag>}<small>{dateTime(m.started_at)}</small></span></button>;
}
export function MeetingDetail({id,close}){
 const app=useApp(),q=useData('v3/fathom/'+id),[run,busy]=useAction(),[tab,setTab]=useState('insights'),[linking,setLinking]=useState(false),[added,setAdded]=useState(new Set()),m=q.fresh?q.data:null,i=m?.insights;
 useWaiting(m?.ai_status==='queued',q.reload);
 const patch=async(b,msg)=>{if(await run('PATCH','v3/fathom/'+id,b,msg)){setLinking(false);await q.reload();return true;}};
 const task=(title,key)=>{setAdded(s=>new Set(s).add(key));app.addTask({lead:m.lead,title:title.slice(0,200),...(m.meeting_id?{meeting_id:m.meeting_id}:{})});},canTask=app.can('use_tasks');
 const Task=({title,who,k})=><li className="m-task"><span>{title}{who&&<small>{who}</small>}</span>{canTask&&<button className="x-link" onClick={()=>task(title,k)}><Plus size={13}/>{added.has(k)?'Add again':'Add as task'}</button>}</li>;
 return <Modal wide title={m?.title||'Meeting'} text={m?[dateTime(m.started_at),length(m),m.invitees.filter(x=>x.external).map(x=>x.name||x.email).join(', ')].filter(Boolean).join(' · '):undefined} close={close} footer={m&&<>{<button className="x-btn" disabled={busy} onClick={async()=>{if(await patch({hidden:!m.hidden_at},m.hidden_at?'Meeting is back in the list':'Hidden from the list'))close();}}>{m.hidden_at?<Eye size={14}/>:<EyeOff size={14}/>}{m.hidden_at?'Show again':'Not a customer meeting'}</button>}<span className="x-spacer"/>{m.url&&<a className="x-btn" href={m.url} target="_blank" rel="noopener noreferrer"><ExternalLink size={14}/>Watch in Fathom</a>}<button className="x-btn primary" onClick={close}>Close</button></>}>
 {!m?(q.error?<ErrorNote error={q.error} retry={q.reload}/>:<Skeleton/>):<div className="x-calldetail">
  {linking||!m.lead?<div className="m-link"><LeadPicker value={null} onChange={l=>l&&patch({lead_id:l.id},'Meeting linked to '+(l.name||l.phone||'the lead'))} label="Which lead was this meeting with?"/>{linking&&<button className="x-link" onClick={()=>setLinking(false)}>Keep the current lead</button>}</div>
  :<div className="m-lead"><div><strong>{m.lead.name||m.lead.email||m.lead.phone}{m.lead.company?' · '+m.lead.company:''}</strong><small>{BY[m.linked_by]}</small></div><button className="x-btn" onClick={()=>{close();app.openLead(m.lead.id);}}>Open lead</button><button className="x-link" onClick={()=>setLinking(true)}>Change</button></div>}
  <Tabs label="Meeting" value={tab} onChange={setTab} items={[['insights','Insights'],['summary','Fathom summary'],['transcript','Transcript']]}/>
  {tab==='insights'?i?<section className="x-callsum"><h3>{i.headline}</h3><p>{i.summary}</p>{i.next_step&&<p><b>Next step:</b> {i.next_step}</p>}{i.budget&&<p><b>Budget:</b> {i.budget}</p>}<div className="x-grid2"><List title="Customer needs" items={i.needs}/><List title="Objections" items={i.objections}/><List title="Decided" items={i.decisions}/><List title="Tips for next time" items={i.coaching}/></div>{i.tasks.length>0&&<div className="m-tasks"><h4>To do</h4><ul>{i.tasks.map((t,n)=><Task key={n} k={'i'+n} title={t.task} who={t.who}/>)}</ul></div>}<small>Written by Claude from Fathom's transcript. Check important details in the video.</small></section>
   :m.ai_status==='queued'?<p className="x-note" role="status">{m.ai_error?m.ai_error+'. Trying again soon.':'Claude is reading the meeting. This usually takes a minute.'}</p>
   :<div className="x-callnote"><span className={m.ai_status==='failed'?'x-late':''}>{m.ai_status==='failed'?m.ai_error:!m.transcript?'Fathom has not sent the transcript yet.':'No insights yet.'}</span>{m.transcript&&<button className="x-btn" disabled={busy} onClick={async()=>{if(await run('POST',`v3/fathom/${id}/insights`,null,'Insights started'))q.reload();}}>{m.ai_status==='failed'?<RotateCw size={14}/>:<Sparkles size={14}/>}{m.ai_status==='failed'?'Try again':'Make insights'}</button>}</div>
  :tab==='summary'?<>{m.summary?<Notes text={m.summary}/>:<p className="x-muted">Fathom has not sent a summary for this meeting.</p>}{m.action_items.length>0&&<div className="m-tasks"><h4>Action items from Fathom</h4><ul>{m.action_items.map((a,n)=><Task key={n} k={'f'+n} title={a.text} who={a.who}/>)}</ul></div>}</>
  :m.transcript?<ol className="x-transcript m-transcript">{m.transcript.map((l,n)=><li key={n}><a href={at(m.url,l.at)} target="_blank" rel="noopener noreferrer" aria-label={'Watch from '+clock(l.at)}>{clock(l.at)}</a><b>{l.speaker}</b><span>{l.text}</span></li>)}</ol>:<p className="x-muted">Fathom has not sent the transcript yet.</p>}
 </div>}</Modal>;
}
function useWaiting(on,reload){const {api}=useApp(),again=useRef(reload);again.current=reload;useEffect(()=>{if(!on)return;let stop=false;const go=async()=>{await api('v3/fathom/process',{method:'POST'}).catch(()=>{});if(!stop)again.current();};go();const t=setInterval(go,12000);return()=>{stop=true;clearInterval(t);};},[on]);}
// On the lead: only the meetings this person may see.
export function LeadMeetings({lead}){
 const app=useApp(),q=useData(app.boot.fathom?'v3/fathom?lead='+lead.id:null),[open,setOpen]=useState(null);if(!q.data?.rows.length)return null;
 return <section className="drawer-section x-sec"><div className="section-title"><h3>Recorded meetings</h3></div>{q.data.rows.slice(0,10).map(m=><MeetingRow key={m.id} m={m} showLead={false} open={setOpen}/>)}{open&&<MeetingDetail id={open} close={()=>setOpen(null)}/>}</section>;
}
// On the Overview page: the newest recordings, each with its video one click away.
export function RecentMeetings({mine}){
 const {go,me}=useApp(),q=useData('v3/fathom'),rows=(q.data?.rows||[]).filter(m=>!mine||m.people.includes(me)).slice(0,5);if(q.error&&!q.data)return null;
 return <section className="x-panel"><header><h2>Recorded meetings</h2><a className="x-link" href="#/meeting-insights">All recordings</a></header>{!q.data?<Skeleton rows={3}/>:!rows.length?<p className="x-muted pad">No recorded meetings yet.</p>:rows.map(m=><div className="x-mini" key={m.id}><div><button className="x-link m-title" onClick={()=>go('meeting-insights',{item:m.id})}>{m.lead?(m.lead.name||m.lead.email||m.lead.phone)+(m.lead.company?' · '+m.lead.company:''):m.title}</button><small>{[dateTime(m.started_at),length(m),step(m)].filter(Boolean).join(' · ')}</small></div>{m.url&&<a className="x-btn" href={m.url} target="_blank" rel="noopener noreferrer" aria-label={'Watch '+m.title+' in Fathom'}><Video size={14}/>Watch</a>}</div>)}</section>;
}
const Steps=()=><ol className="m-steps"><li>In Fathom, open User Settings, then API Access, and create a key.</li><li>In Vercel, open Settings, then Environment Variables. Add it as <code>FATHOM_API_KEY</code> and redeploy. Do not send the key in chat.</li><li>Come back here and choose Connect Fathom.</li></ol>;
export function MeetingInsightsPage(){
 const app=useApp(),{route,go,isAdmin,api}=app,tab=route.params.tab||'all',{item,...rest}=route.params,[offset,setOffset]=useState(0),q=useData('v3/fathom?'+new URLSearchParams({tab,offset})),[run,busy]=useAction(),d=q.data,on=d?.connected;
 useEffect(()=>{if(!on)return;let stop=false;api('v3/fathom/process',{method:'POST'}).then(r=>{if(!stop&&(r.added||r.insights))q.reload();}).catch(()=>{});return()=>{stop=true;};},[on]);useWaiting(!!d?.rows.some(m=>m.ai_status==='queued'),q.reload);
 const connect=async()=>{const r=await run('POST','v3/fathom/connect',null,r=>`${r.added} new meeting${r.added===1?'':'s'}${r.more?', more are coming':''}`);if(r?.warning)app.notify(r.warning,true);if(r)q.reload();};
 if(q.error&&/fathom_meetings\.sql/.test(q.error))return <><PageHead title="Meeting insights"/><Empty icon={Video} title="One database step is left" text={isAdmin?'Open Supabase, then SQL Editor, and run supabase/migrations/20270101_fathom_meetings.sql.':'Your admin is setting this up. Try again later.'}/></>;
 return <><PageHead title="Meeting insights" text="Meetings recorded by Fathom: what the customer needs, what was decided and what to do next.">{on&&d.live&&<span className="x-rec"><Zap size={13}/>New meetings arrive on their own</span>}{isAdmin&&on&&<button className={'x-btn'+(d.live?'':' primary')} disabled={busy} onClick={connect}>{d.live?<RefreshCw size={15}/>:<Link2 size={15}/>}{busy?'Getting meetings…':d.live?'Get new meetings':'Connect Fathom'}</button>}</PageHead>
 {d?.error&&<ErrorNote error={d.error}/>}
 <Loadable q={q}>{d=>!d.connected&&!d.total?<Empty icon={Video} title="Fathom is not connected yet" text={isAdmin?undefined:'Your admin can connect it. Your recorded meetings then appear here.'}>{isAdmin&&<Steps/>}</Empty>:<>
  <Tabs label="Meetings" value={tab} onChange={t=>{setOffset(0);go('meeting-insights',{tab:t});}} items={[['all','All'],['unlinked','Needs a lead'],['hidden','Hidden']]}/>{!d.claude&&isAdmin&&<p className="x-note">Transcripts and Fathom's summary work already. For insights in Hinglish, add ANTHROPIC_API_KEY in Vercel.</p>}
  {!d.rows.length?<Empty icon={Video} title={tab==='unlinked'?'Every meeting has a lead':tab==='hidden'?'Nothing is hidden':'No recorded meetings yet'} text={tab==='all'?'Record a meeting with Fathom. It appears here a few minutes after it ends.':undefined}/>:<section className="x-panel full">{d.rows.map(m=><MeetingRow key={m.id} m={m} open={id=>go('meeting-insights',{...rest,item:id})}/>)}{d.total>50&&<footer className="x-pager"><button className="x-btn" disabled={!offset} onClick={()=>setOffset(offset-50)}>Newer</button><span>{offset+1}–{Math.min(offset+50,d.total)} of {num(d.total)}</span><button className="x-btn" disabled={offset+50>=d.total} onClick={()=>setOffset(offset+50)}>Older</button></footer>}</section>}</>}</Loadable>
 {item&&<MeetingDetail key={item} id={item} close={()=>{location.hash=href('meeting-insights',rest);}}/>}</>;
}
