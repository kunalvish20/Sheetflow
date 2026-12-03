import React from 'react';
import {renderToString} from 'react-dom/server';
import {createServer} from 'vite';
const vite=await createServer({optimizeDeps:{noDiscovery:true,include:[]},server:{middlewareMode:true},appType:'custom'});
try{
 const crm=await vite.ssrLoadModule('/src/crm.jsx');
 const {default:Composer}=await vite.ssrLoadModule('/src/composer.jsx');
 const {PipelineBoard}=await vite.ssrLoadModule('/src/pipeline.jsx');
 const lead={id:'lead-1',owner_id:'member-1',name:'Demo Customer',email:'demo@example.test',phone:'+911234567890',company:'Example',source:'Manual',stage:'new',priority:'hot',tags:['Interested'],created_at:new Date().toISOString(),custom_fields:{Budget:'35000'}};
 const people=[{id:'member-1',name:'Demo Employee',email:'demo@example.test',role:'sales',status:'active'}];
 const activities=[{id:'activity-1',lead_id:lead.id,owner_id:'member-1',kind:'email',status:'accepted',detail:'Test subject',metadata:{body:'Hello',to:lead.email},created_at:new Date().toISOString()}];
 const notes=[{id:'note-1',lead_id:lead.id,author_id:'member-1',body:'**Important** note',pinned:true,created_at:new Date().toISOString(),updated_at:new Date().toISOString()}];
 const followups=[{id:'follow-1',lead_id:lead.id,owner_id:'member-1',title:'Call back',channel:'call',status:'pending',due_at:new Date().toISOString()}];
 const noop=()=>{};
 const actions={call:noop,dial:noop,email:noop,message:noop,whatsapp:noop,sms:noop,whatsappHref:()=>`https://wa.me/911234567890`,smsHref:()=>`sms:+911234567890`,isMobile:true};
 const cases=[
  [crm.LeadCard,{lead,activities,notes,followups,people,open:noop,actions}],
  [crm.LeadDetail,{lead,activities,notes,followups,people,uid:'member-1',actions,close:noop,edit:noop,move:noop,assign:noop,update:noop,saveNote:noop,deleteNote:noop,saveFollowup:noop,changeFollowup:noop}],
  [crm.ActivityTimeline,{items:activities,people}],
  [crm.OverviewInsights,{leads:[lead],activities,followups,people,open:noop}],
  [crm.FollowupBoard,{followups,leads:[lead],complete:noop,open:noop}],
  [crm.TeamPerformance,{people,leads:[lead],activities,followups}],
  [crm.AdvancedLeadTable,{leads:[lead],people,prefs:{},save:noop,open:noop,actions}],
  [crm.SavedViews,{prefs:{},save:noop,apply:noop,current:{}}],
  [crm.NotificationCenter,{items:[],leads:[lead],reload:noop,open:noop}],
  [PipelineBoard,{stages:crm.CRM_STAGES.map(([id,name,color])=>({id,name,color})),leads:[lead],allLeads:[lead],activities,notes,followups,people,actions,open:noop,move:noop,search:'',setSearch:noop,isAdmin:false,assignee:'all',setAssignee:noop,team:[]}],
  [Composer,{modal:{type:'email',lead},leads:[lead],phones:[],deviceId:'device-1',config:{email:true,emailFrom:'sender@example.test'},templates:[],employee:'Demo Employee',activities,busy:false,setBusy:noop,notify:noop,queueCall:noop,launchMessage:noop,run:noop,log:noop,uid:'member-1',onDeleted:noop}]
 ];
 for(const [Component,props] of cases){const output=renderToString(React.createElement(Component,props));if(!output)throw Error(Component.name+' rendered empty');if(['LeadCard','LeadDetail','AdvancedLeadTable','PipelineBoard'].includes(Component.name)&&(!output.includes('tel:+911234567890')||!output.includes('https://wa.me/911234567890')))throw Error(Component.name+' direct contact links missing');if(Component.name==='PipelineBoard'&&(!output.includes('Move Demo Customer to stage')||!output.includes('Pipeline stages')))throw Error('Pipeline controls missing');}
 console.log(cases.length+' CRM components rendered');
}finally{await vite.close();}
