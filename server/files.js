// File types people can upload, and the check that a file really is what its name says.
export const FILES={pdf:'application/pdf',png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp',gif:'image/gif',mp4:'video/mp4',webm:'video/webm',mov:'video/quicktime',txt:'text/plain',csv:'text/csv',doc:'application/msword',docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',xls:'application/vnd.ms-excel',xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',ppt:'application/vnd.ms-powerpoint',pptx:'application/vnd.openxmlformats-officedocument.presentationml.presentation'};
const MB=1024*1024;
export const extOf=name=>String(name||'').split('.').pop().toLowerCase();
export const maxSize=ext=>FILES[ext]?.startsWith('video/')?50*MB:25*MB;
// The first bytes must match the file extension, so a renamed file is rejected.
export function contentMatches(ext,b){
 const hex=b.subarray(0,8).toString('hex');
 if(ext==='pdf')return b.subarray(0,5).toString()==='%PDF-';if(ext==='png')return hex.startsWith('89504e47');if(['jpg','jpeg'].includes(ext))return hex.startsWith('ffd8ff');if(ext==='gif')return b.subarray(0,4).toString()==='GIF8';
 if(ext==='webp')return b.subarray(8,12).toString()==='WEBP';if(ext==='mp4')return b.subarray(4,8).toString()==='ftyp';if(ext==='mov')return ['ftyp','moov','mdat','wide','free'].includes(b.subarray(4,8).toString());if(ext==='webm')return hex.startsWith('1a45dfa3');
 if(['docx','xlsx','pptx'].includes(ext))return hex.startsWith('504b0304');if(['doc','xls','ppt'].includes(ext))return hex.startsWith('d0cf11e0');
 return ['txt','csv'].includes(ext)&&!b.includes(0);
}
export function makeUploads({service,bucket,check,fail}){
 const store=()=>service.storage.from(bucket);
 const type=(name,size)=>{const ext=extOf(name);if(!FILES[ext])throw fail(400,'Use PDF, Word, Excel, PowerPoint, CSV, text, image or video files.');if(!(Number(size)>0)||Number(size)>maxSize(ext))throw fail(400,`File must be ${maxSize(ext)/MB} MB or smaller`);return ext;};
 return {
  async link(path,ext){const x=check(await store().createSignedUploadUrl(path));return {path,token:x.token,bucket,mime:FILES[ext]};},type,
  // Reads the stored file itself: the size and type a browser claims are never trusted.
  async verify(path,name){
   const filename=String(name||'').trim().slice(0,200).replace(/[^\p{L}\p{N}._ ()-]+/gu,'_'),ext=extOf(filename);if(!FILES[ext]||extOf(path)!==ext||path.includes('..'))throw fail(400,'File type is not supported');
   const signed=check(await store().createSignedUrl(path,60)),x=await fetch(signed.signedUrl,{headers:{Range:'bytes=0-1023'},signal:AbortSignal.timeout(20000)});if(!x.ok)throw fail(400,'Upload did not finish. Try again.');
   const body=Buffer.from(await x.arrayBuffer()),size=Number(x.headers.get('content-range')?.split('/')[1])||body.length,head=body.subarray(0,1024);
   if(size>maxSize(ext)||!contentMatches(ext,head)){await store().remove([path]);throw fail(400,size>maxSize(ext)?`File is larger than ${maxSize(ext)/MB} MB`:'File content does not match its type');}
   return {path,filename,mime:FILES[ext],size};
  },
  async url(path,download){return check(await store().createSignedUrl(path,300,download?{download}:undefined)).signedUrl;},
  async remove(paths){if(paths?.length){const {error}=await store().remove(paths);if(error)console.error('File cleanup:',error.message);}}
 };
}
