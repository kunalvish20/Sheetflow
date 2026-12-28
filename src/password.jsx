import React,{useState} from 'react';
import {Check} from 'lucide-react';

export function SetPassword({supabase,email,done}){
 const [password,setPassword]=useState(''),[repeat,setRepeat]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const save=async e=>{e.preventDefault();setError('');if(password!==repeat){setError('Passwords do not match.');return;}setBusy(true);try{const {error}=await supabase.auth.updateUser({password});if(error)throw Error(error.message);done();}catch(e){setError(e.message);}finally{setBusy(false);}};
 return <div className="center"><h2>Set your password</h2><p>Use it with {email} the next time you sign in.</p><form className="crm-form set-password" onSubmit={save}><label>New password<input type="password" required minLength={12} autoComplete="new-password" value={password} onChange={e=>setPassword(e.target.value)}/></label><label>Repeat password<input type="password" required minLength={12} autoComplete="new-password" value={repeat} onChange={e=>setRepeat(e.target.value)}/></label><p className="muted small">At least 12 characters.</p>{error&&<div className="error" role="alert">{error}</div>}<button className="primary full" disabled={busy}>{busy?'Saving…':'Save password'}<Check size={16}/></button></form><button className="textbtn" onClick={()=>supabase.auth.signOut()}>Sign out</button></div>;
}
