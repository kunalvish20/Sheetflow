import React,{useState} from 'react';
import {Search,GripVertical,ArrowRight} from 'lucide-react';
import {LeadCard} from './crm.jsx';

export function PipelineBoard({stages,leads,allLeads,activities,notes,followups,people,actions,open,move,search,setSearch,isAdmin,assignee,setAssignee,team}){
 const [selectedStage,setSelectedStage]=useState(stages[0]?.id);
 const [draggedId,setDraggedId]=useState(null);
 const [dropStage,setDropStage]=useState(null);
 const counts=Object.fromEntries(stages.map(stage=>[stage.id,leads.filter(lead=>lead.stage===stage.id)]));
 const resetDrag=()=>{setDraggedId(null);setDropStage(null);};
 const moveTo=(lead,stage)=>{if(lead.stage!==stage)move(lead,stage);};
 const hasFilters=Boolean(search.trim())||assignee!=='all';
 return <section className="pipeline-page" aria-label="Sales pipeline">
  <div className="pipeline-toolbar">
   <div className="pipeline-intro"><strong>{leads.length} {leads.length===1?'lead':'leads'} in view</strong><span>Track leads by stage. Drag cards on desktop or use Move to stage on any device.</span></div>
   <div className="pipeline-filters"><label className="search" aria-label="Search pipeline"><Search size={18}/><input type="search" placeholder="Search names, phone or company" value={search} onChange={event=>setSearch(event.target.value)}/></label>{isAdmin&&<select aria-label="Filter pipeline by owner" value={assignee} onChange={event=>setAssignee(event.target.value)}><option value="all">All owners</option>{team.map(member=><option key={member.id} value={member.id}>{member.name||member.email}</option>)}</select>}</div>
  </div>
  <nav className="pipeline-stage-tabs" aria-label="Pipeline stages">{stages.map(stage=><button type="button" key={stage.id} className={selectedStage===stage.id?'active':''} aria-current={selectedStage===stage.id?'step':undefined} onClick={()=>setSelectedStage(stage.id)}><i style={{background:stage.color}}/><span>{stage.name}</span><b>{counts[stage.id].length}</b></button>)}</nav>
  {allLeads.length===0?<div className="pipeline-main-empty"><h2>No leads in your pipeline yet</h2><p>Add a lead or sync a sheet to start tracking its progress.</p></div>:leads.length===0?<div className="pipeline-main-empty"><h2>No leads match this view</h2><p>Try another search or owner.</p>{hasFilters&&<button className="secondary" onClick={()=>{setSearch('');setAssignee('all');}}>Clear filters</button>}</div>:<div className="pipeline-board" role="group" aria-label="Pipeline board">{stages.map(stage=><section className={'pipeline-column '+(dropStage===stage.id?'drop-target':'')+(selectedStage===stage.id?' selected':'')} key={stage.id} aria-label={`${stage.name}, ${counts[stage.id].length} leads`} onDragOver={event=>{if(draggedId){event.preventDefault();event.dataTransfer.dropEffect='move';setDropStage(stage.id);}}} onDragLeave={event=>{if(!event.currentTarget.contains(event.relatedTarget))setDropStage(null);}} onDrop={event=>{event.preventDefault();const lead=allLeads.find(item=>item.id===(draggedId||event.dataTransfer.getData('text/plain')));resetDrag();if(lead)moveTo(lead,stage.id);}}>
   <header className="pipeline-column-head"><div><i style={{background:stage.color}}/><h2>{stage.name}</h2></div><span>{counts[stage.id].length}</span></header>
   <div className="pipeline-column-body">{counts[stage.id].length===0?<div className="pipeline-empty">No leads here yet</div>:counts[stage.id].map(lead=><div className="pipeline-card-wrap" key={lead.id} draggable onDragStart={event=>{event.dataTransfer.setData('text/plain',lead.id);event.dataTransfer.effectAllowed='move';setDraggedId(lead.id);}} onDragEnd={resetDrag}><LeadCard lead={lead} activities={activities} notes={notes} followups={followups} people={people} open={open} actions={actions} compact/><div className="pipeline-move"><span><GripVertical size={14} aria-hidden="true"/> Move to stage <ArrowRight size={13} aria-hidden="true"/></span><select aria-label={`Move ${lead.name||'lead'} to stage`} value={lead.stage} onClick={event=>event.stopPropagation()} onKeyDown={event=>event.stopPropagation()} onChange={event=>moveTo(lead,event.target.value)}>{stages.map(option=><option key={option.id} value={option.id}>{option.name}</option>)}</select></div></div>)}</div>
  </section>)}</div>}
 </section>;
}
