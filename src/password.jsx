import React,{useEffect,useRef,useState} from 'react';
import {Check,Eye,EyeOff} from 'lucide-react';

// Hidden again on submit, so a shown password is not left on screen or saved by the browser as plain text.
export function PasswordInput(props){
 const [shown,setShown]=useState(false),ref=useRef();
 useEffect(()=>{const f=ref.current?.form,hide=()=>setShown(false);f?.addEventListener('submit',hide);return()=>f?.removeEventListener('submit',hide);},[]);
 const flip=()=>{const i=ref.current,at=i.selectionStart;setShown(!shown);requestAnimationFrame(()=>{i.focus();try{i.setSelectionRange(at,at);}catch{/* some browsers do not allow this */}});};
 return <span className="password-field"><input {...props} ref={ref} type={shown?'text':'password'} autoCapitalize="none" autoCorrect="off" spellCheck={false}/><button type="button" aria-label={shown?'Hide password':'Show password'} title={shown?'Hide password':'Show password'} aria-pressed={shown} onMouseDown={e=>e.preventDefault()} onClick={flip}>{shown?<EyeOff size={18}/>:<Eye size={18}/>}</button></span>;
}

export function JoinScreen({supabase,join,current,start,done}){
 const [error,setError]=useState(''),[busy,setBusy]=useState(false);
 const go=async()=>{setBusy(true);setError('');try{if(current)await supabase.auth.signOut({scope:'local'});start();const {error}=await supabase.auth.verifyOtp({token_hash:join.code,type:join.type});if(error)throw error;done(true);}catch(e){setError(/expired|invalid/i.test(e.message)?'This link was already used or has expired. Ask your admin for a new one.':e.message);setBusy(false);}};
 return <div className="center"><h2>{join.type==='invite'?'Welcome to SheetFlow':'Sign in to SheetFlow'}</h2><p>{current?`This browser is signed in as ${current}. Continuing signs that account out here.`:'Choose your password and your workspace opens.'}</p>{error?<div className="error" role="alert">{error}</div>:<button className="primary" disabled={busy} onClick={go}>{busy?'Opening…':'Choose my password'}</button>}<button className="textbtn" onClick={()=>done(false)}>{error?'Go to sign in':'Not now'}</button></div>;
}

export function SetPassword({supabase,email,done}){
 const [password,setPassword]=useState(''),[repeat,setRepeat]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const save=async e=>{e.preventDefault();setError('');if(password!==repeat){setError('Passwords do not match.');return;}setBusy(true);try{const {error}=await supabase.auth.updateUser({password});if(error)throw Error(error.message);done();}catch(e){setError(e.message);}finally{setBusy(false);}};
 return <div className="center"><h2>Set your password</h2><p>Use it with {email} the next time you sign in.</p><form className="crm-form set-password" onSubmit={save}><label>New password<PasswordInput required minLength={12} autoComplete="new-password" value={password} onChange={e=>setPassword(e.target.value)}/></label><label>Repeat password<PasswordInput required minLength={12} autoComplete="new-password" value={repeat} onChange={e=>setRepeat(e.target.value)}/></label><p className="muted small">At least 12 characters.</p>{error&&<div className="error" role="alert">{error}</div>}<button className="primary full" disabled={busy}>{busy?'Saving…':'Save password'}<Check size={16}/></button></form><button className="textbtn" onClick={()=>supabase.auth.signOut()}>Sign out</button></div>;
}
