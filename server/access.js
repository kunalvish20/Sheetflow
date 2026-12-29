// What each person can open and do. The server, the admin page and the tests all read this one list.
// Order of decision: the person's own setting, then the role's setting, then the default below.
export const PAGES=['use_leads','use_campaigns','use_pipelines','use_contacts','use_chat','use_calls','use_meetings','use_tasks','use_collaboration','use_resources','use_reports'];
export const ACTIONS=['add_leads','import','export','bulk_actions','send_email','manage_lists','manage_campaigns','manage_pipelines','manage_resources','view_audit'];
export const PERMISSIONS=[...PAGES,...ACTIONS];
export const ROLES=['manager','sales','member'],SCOPES=['own','team','all'];
// On for every role until an admin turns them off. The database repeats this rule in sf_may().
export const OPEN=[...PAGES,'add_leads','send_email'];
const DEFAULTS={manager:[...OPEN,'manage_lists','manage_campaigns','import','export','bulk_actions','manage_resources'],sales:[...OPEN,'manage_lists','import','export','bulk_actions'],member:OPEN};
// Managing something needs the page it is on.
export const NEEDS={manage_lists:'use_leads',manage_campaigns:'use_campaigns',manage_pipelines:'use_pipelines',manage_resources:'use_resources'};
export const roleHas=(role,p,saved={})=>typeof saved?.[role]?.[p]==='boolean'?saved[role][p]:!!DEFAULTS[role]?.includes(p);
export const permsFor=(role,saved={},access={})=>{
 if(role==='admin')return PERMISSIONS;const has=p=>typeof access?.perms?.[p]==='boolean'?access.perms[p]:roleHas(role,p,saved);
 return PERMISSIONS.filter(p=>has(p)&&(!NEEDS[p]||has(NEEDS[p])));
};
const switches=v=>Object.fromEntries(PERMISSIONS.filter(p=>typeof v?.[p]==='boolean').map(p=>[p,v[p]]));
export const cleanAccess=v=>({perms:switches(v?.perms),...(SCOPES.includes(v?.scope)?{scope:v.scope}:{})});
export const cleanRoles=v=>Object.fromEntries(ROLES.map(r=>[r,switches(v?.[r])]));

// Any page that shows people from the lead base may open a lead.
export const LEAD_PAGES=['use_leads','use_campaigns','use_pipelines','use_contacts','use_calls','use_meetings','use_tasks','use_collaboration'];
const PATHS=[[/^\/leads\/[^/]+\/collaborators(\/|$)/,['use_collaboration']],[/^\/leads\/[^/]+/,LEAD_PAGES],[/^\/lists(\/|$)/,['use_leads']],[/^\/campaigns(\/|$)/,['use_campaigns']],[/^\/(pipelines|deals|layout)(\/|$)/,['use_pipelines']],[/^\/(contacts|companies)(\/|$)/,['use_contacts']],[/^\/meetings(\/|$)/,['use_meetings']],[/^\/tasks(\/|$)/,['use_tasks']],[/^\/(delegations|handover)(\/|$)/,['use_collaboration']],[/^\/resources\/?$/,['use_resources'],'GET']];
export const allowed=(perms,list)=>list.some(p=>perms.includes(p));
export const pathNeeds=(method,path)=>PATHS.find(([re,,m])=>re.test(path)&&(!m||m===method))?.[1];
export const OFF='Your admin has not turned this on for you.';
