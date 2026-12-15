// Verify the user's JWT before every read/write; use their token with RLS.
const url=(process.env.SUPABASE_URL||'').replace(/\/$/,'');
const key=process.env.SUPABASE_ANON_KEY;
export default async function handler(req,res){
 res.setHeader('Cache-Control','no-store');
 if(!['GET','PUT'].includes(req.method)){res.setHeader('Allow','GET, PUT');return res.status(405).json({error:'Method not allowed'})}
 if(!url||!key)return res.status(503).json({error:'Supabase is not configured'});
 const token=/^Bearer (.+)$/i.exec(req.headers.authorization||'')?.[1];
 if(!token)return res.status(401).json({error:'Sign in required'});
 const headers={apikey:key,Authorization:'Bearer '+token};
 try{
  const identity=await fetch(url+'/auth/v1/user',{headers});
  if(!identity.ok)return res.status(401).json({error:'Invalid or expired session'});
  const user=await identity.json();
  if(!user.id||user.is_anonymous)return res.status(401).json({error:'Authenticated teacher required'});
  const endpoint=url+'/rest/v1/teacher_data';
  if(req.method==='GET'){
   const response=await fetch(endpoint+'?teacher_id=eq.'+encodeURIComponent(user.id)+'&select=students,lessons,updated_at',{headers});
   if(!response.ok)throw Error('Database read failed ('+response.status+')');
   const rows=await response.json();
   if(!rows.length)return res.status(404).json({error:'No cloud data yet'});
   return res.status(200).json({students:rows[0].students,integratedLessons:rows[0].lessons,version:rows[0].updated_at??null});
  }
  const state=typeof req.body==='string'?JSON.parse(req.body):req.body;
  if(!state||!Array.isArray(state.students)||!Array.isArray(state.integratedLessons))return res.status(400).json({error:'Invalid PracticePal state'});
  if(!Object.hasOwn(state,'version'))return res.status(428).json({error:'Reload PracticePal before saving'});
  const previous=state.version;
  if(previous!==null&&(typeof previous!=='string'||!Number.isFinite(Date.parse(previous))))return res.status(400).json({error:'Invalid cloud version'});
  const updatedAt=new Date(Math.max(Date.now(),previous===null?0:Date.parse(previous)+1)).toISOString();
  const row={students:state.students,lessons:state.integratedLessons,updated_at:updatedAt};
  const filter=previous===null?'is.null':'eq.'+encodeURIComponent(previous);
  const writeHeaders={...headers,'Content-Type':'application/json',Prefer:'return=representation'};
  const response=await fetch(endpoint+'?teacher_id=eq.'+encodeURIComponent(user.id)+'&updated_at='+filter+'&select=updated_at',{
   method:'PATCH',headers:writeHeaders,body:JSON.stringify(row)
  });
  if(!response.ok)throw Error('Database save failed ('+response.status+')');
  let saved=await response.json();
  if(!saved.length&&previous===null){
   const inserted=await fetch(endpoint+'?on_conflict=teacher_id&select=updated_at',{
    method:'POST',headers:{...writeHeaders,Prefer:'resolution=ignore-duplicates,return=representation'},
    body:JSON.stringify({teacher_id:user.id,...row})
   });
   if(!inserted.ok)throw Error('Database create failed ('+inserted.status+')');
   saved=await inserted.json();
  }
  if(!saved.length)return res.status(409).json({error:'Cloud data changed. Reload before saving again.'});
  return res.status(200).json({ok:true,version:saved[0].updated_at});
 }catch(error){console.error('PracticePal data error:',error);return res.status(500).json({error:'Cloud data unavailable'})}
}
