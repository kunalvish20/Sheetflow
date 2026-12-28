// Decides who gets which lead. Nothing is saved here: the result is shown as a preview first.
export function planAssignments({leads,members,mode='single',includeAway=false}){
 const available=members.filter(m=>includeAway||!m.away),skipped=members.filter(m=>!includeAway&&m.away).map(m=>m.id);
 if(!available.length)throw Object.assign(Error(members.length?'Everyone you selected is away. Choose someone else or include people on leave.':'Choose at least one team member.'),{status:400});
 const load=new Map(available.map(m=>[m.id,m.leads||0])),n=available.length;
 const items=leads.map((lead,i)=>{
  let to;
  if(mode==='single')to=available[0].id;
  else if(mode==='equal')to=available[Math.floor(i*n/leads.length)].id;
  else if(mode==='round_robin')to=available[i%n].id;
  else if(mode==='workload'){to=[...load].sort((a,b)=>a[1]-b[1])[0][0];load.set(to,load.get(to)+(lead.owner_id===to||lead.closed?0:1));}
  else throw Object.assign(Error('Unknown assignment method'),{status:400});
  return {lead:lead.id,member:to,owner:lead.owner_id};
 });
 const summary=available.map(m=>{const mine=items.filter(i=>i.member===m.id),moved=items.filter((i,n)=>i.owner!==i.member&&!leads[n].closed);return {member:m.id,total:mine.length,new:mine.filter(i=>i.owner!==m.id).length,before:m.leads||0,after:(m.leads||0)+moved.filter(i=>i.member===m.id).length-moved.filter(i=>i.owner===m.id).length};});
 return {items,summary,skipped};
}
