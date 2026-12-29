// Tries one recording with the real services, without touching the CRM or its database:  npm run test:call
// Keys come from .env.call-test on this computer. The newest audio file in call-tests/ is used, or give a path.
// The recording goes to Sarvam and its text to Claude, and both charge the account the keys belong to.
import {config} from 'dotenv';
import {readFileSync,readdirSync,statSync,writeFileSync,mkdirSync} from 'node:fs';
import {join,extname,basename,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {makeCallAI,transcriptText} from '../server/call-ai.js';

const TYPES=['mp3','mpeg','mpga','m4a','mp4','aac','amr','ogg','opus','wav','3gp','3gpp','flac','webm'],INTEREST={hot:'Bahut interested',warm:'Interested',cold:'Kam interested',unclear:'Saaf nahi'};
const bullets=(title,items)=>items.length?`\n## ${title}\n${items.map(x=>'- '+x).join('\n')}\n`:'';
export const report=(name,t,s)=>`# ${s?.headline||'Call'}\n\nFile: ${name} · Bhasha: ${t.language||'pata nahi'}\n${s?`\n${s.summary}\n\n**Interest:** ${INTEREST[s.interest]||s.interest}\n${s.next_step?`\n**Agla step:** ${s.next_step}\n`:''}${bullets('Customer ko kya chahiye',s.needs)}${bullets('Kis baat par atka',s.objections)}${bullets('Kya tay hua',s.agreed)}${bullets('Salesperson ke liye tips',s.coaching)}`:''}\n## Poora transcript\n\n${transcriptText(t).split('\n').join('  \n')}\n`;
export async function testCall({ai,audio,ext,language='hinglish',wait=5000,limit=600000,say=()=>{}}){
 say('Recording Sarvam ko bhej raha hoon…');const job=await ai.startTranscript(audio,ext),end=Date.now()+limit;let t;
 while(!(t=await ai.readTranscript(job))){if(Date.now()>end)throw Error('Sarvam ne 10 minute me text nahi diya. Thodi der baad dobara chalayein.');say('Text ban raha hai…');await new Promise(r=>setTimeout(r,wait));}
 if(!t.lines.length)throw Error('Is recording me koi awaaz samajh nahi aayi.');if(!ai.claudeReady())return {transcript:t,summary:null};
 say('Claude summary likh raha hai…');
 // A summary that fails must not lose the transcript that was already paid for.
 try{return {transcript:t,summary:await ai.summarize({direction:'out',started_at:new Date(),duration:t.lines.at(-1).at+5,member_name:'unknown'},t,language)};}catch(e){return {transcript:t,summary:null,error:e.status===401?'Claude ki key sahi nahi hai.':'Claude: '+String(e.message).slice(0,200)};}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)try{
 config({path:'.env.call-test',quiet:true});const ai=makeCallAI({env:process.env});mkdirSync('call-tests',{recursive:true});
 if(!ai.speechReady())throw Error('.env.call-test me SARVAM_API_KEY daalein.');
 const usable=f=>TYPES.includes(extname(f).slice(1).toLowerCase()),file=process.argv[2]||readdirSync('call-tests').filter(usable).map(f=>join('call-tests',f)).sort((a,b)=>statSync(b).mtimeMs-statSync(a).mtimeMs)[0];
 if(!file)throw Error('call-tests folder me ek audio file rakhein (MP3, M4A, AMR, OGG, WAV).');if(!usable(file))throw Error('Yeh audio file nahi lagti: '+basename(file));if(statSync(file).size>50*1024*1024)throw Error('File 50 MB se badi hai.');
 console.log('File: '+basename(file));const r=await testCall({ai,audio:readFileSync(file),ext:extname(file).slice(1).toLowerCase().replace(/^mp(eg|ga)$/,'mp3'),say:x=>console.log(x)}),out=join('call-tests',basename(file,extname(file))+'-result.md');
 writeFileSync(out,report(basename(file),r.transcript,r.summary));if(r.error)console.log(r.error);else if(!r.summary)console.log('ANTHROPIC_API_KEY nahi hai, isliye sirf text bana.');console.log('Ho gaya: '+out);
}catch(e){console.error('Nahi hua: '+e.message);process.exitCode=1;}
