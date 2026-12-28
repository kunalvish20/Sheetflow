// Decides which meetings need an alert right now. Kept free of browser code so it can be tested.
export const LEAD_MS=5*60000,LATE_MS=5*60000;
export const alertKey=m=>`${m.id}:${new Date(m.starts_at).getTime()}`;
export function dueMeetings(meetings,me,now,dismissed={}){
 return (meetings||[]).filter(m=>{const start=new Date(m.starts_at).getTime();return m.status==='scheduled'&&m.attendee_id===me&&start-now<=LEAD_MS&&now-start<LATE_MS&&now<new Date(m.ends_at).getTime()&&!dismissed[alertKey(m)];}).sort((a,b)=>new Date(a.starts_at)-new Date(b.starts_at));
}
export function countdown(start,now){const min=Math.ceil((new Date(start).getTime()-now)/60000);return min>1?`Starts in ${min} minutes`:min===1?'Starts in 1 minute':min===0||min>-1?'Starting now':`Started ${-min} minute${min===-1?'':'s'} ago`;}
