// Renders the main screens on the server without a browser or network, to catch crashes early.
import React from 'react';
import {renderToString} from 'react-dom/server';
import {createServer} from 'vite';
globalThis.location={hash:'#/pipelines',origin:'http://localhost',host:'localhost'};globalThis.localStorage={getItem:()=>null,setItem(){}};
const vite=await createServer({optimizeDeps:{noDiscovery:true,include:[]},server:{middlewareMode:true,hmr:false},appType:'custom'});
try{
 const load=f=>vite.ssrLoadModule('/src/'+f),core=await load('v3/core.jsx'),crm=await load('crm.jsx'),{default:Composer}=await load('composer.jsx'),pages={};
 for(const f of ['lists','work','insights','admin','imports','pipelines','resources','calls','chat','hub-admin','employees','meeting-insights'])Object.assign(pages,Object.fromEntries(Object.entries(await load(`v3/${f}.jsx`)).filter(([k])=>k.endsWith('Page'))));
 const noop=()=>{},me='m1',members=[{id:me,name:'Demo Employee',email:'demo@example.test',role:'admin',leads:1,deals:1,tasks:0,followups:0,meetings:0,availability:'available'}],stages=[{id:'s1',name:'New lead',color:'#5275b7',category:'new',probability:5,required_fields:[]}];
 const boot={me,workspace:{brand:'demo',seat_limit:5,role_perms:{}},perms:['import','export','manage_lists','manage_campaigns','manage_pipelines','bulk_actions','manage_resources','view_audit'],members,scope:[me],teams:[],lists:[],campaigns:[],views:[],pipelines:[{id:'p1',name:'General',color:'#24563f',is_default:true,stages,fields:[],members:[]}],google:{configured:false,missing:[],scopes:[],status:'none'},email:false,hub:true,fathom:true,push_key:''};
 const actions={call:noop,dial:noop,email:noop,message:noop,whatsapp:noop,sms:noop,whatsappHref:()=>'https://wa.me/911234567890',smsHref:()=>'sms:+911234567890'},ctx={boot,me,member:members[0],members,isAdmin:true,can:()=>true,sees:()=>true,api:async()=>({}),notify:noop,refresh:noop,go:noop,openLead:noop,route:{page:'pipelines',params:{}},prefs:{},notifications:[],templates:[],config:{},team:[],actions,version:0,supabase:{}};
 const lead={id:'lead-1',owner_id:me,name:'Demo Customer',email:'demo@example.test',phone:'+911234567890',company:'Example',source:'Manual',stage:'new',priority:'hot',tags:['Interested'],created_at:new Date().toISOString(),custom_fields:{Budget:'35000'}};
 const cases=[...Object.entries(pages),['LeadDetail',crm.LeadDetail,{lead,people:members,uid:me,isAdmin:true,actions,close:noop,edit:noop}],['Composer',Composer,{modal:{type:'email',lead},leads:[lead],phones:[],config:{email:true,emailFrom:'a@example.test'},uid:me}]];
 for(const [name,C,props] of cases){const html=renderToString(React.createElement(core.Ctx.Provider,{value:ctx},React.createElement(C,props)));if(!html)throw Error(name+' rendered empty');if(name==='LeadDetail'&&(!html.includes('tel:+911234567890')||!html.includes('https://wa.me/911234567890')))throw Error('Direct contact links missing');}
 console.log(cases.length+' screens rendered');
}finally{await vite.close();}
