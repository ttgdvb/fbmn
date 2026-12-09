'use client';
import {useCallback,useEffect,useRef,useState,type FormEvent} from 'react';
import {CalendarClock,Check,ExternalLink,Files,LoaderCircle,RefreshCw,Send,Square,X} from 'lucide-react';
import type {PageRecord} from './hub-types';
import {Dialog} from './hub-ui';
import {PhotoGrid} from './post-composer-panel';
import {toolRequest,putPresignedBlob,putResumableChunk,DIRECT_UPLOAD_THRESHOLD,ToolError,ErrorNote,displayDate} from './page-tool-hooks';

type FileInfo={name:string;size:number;type:string;hash:string};
type TargetResult={uploaded?:number;size?:number;scheduledAt?:number|null;url?:string|null;postId?:string|null;videoId?:string|null};
type Target={id:string;pageId:string|null;name:string;state:string;result:TargetResult|null;error:string|null;attempts:number};
type Summary={total:number;succeeded:number;failed:number;unknown:number;pending:number;uploading:number;processing:number;forbidden:number};
type Batch={id:string;payload:{kind:'photos'|'video';text:string;title:string;files:FileInfo[];scheduledAt:number|null};status:string;created:string;expires:number;targets:Target[];summary:Summary;upload:{directUpload?:boolean;received:number;nextPart:number;partSize:number}};
type History={id:string;created:string;status:string;kind:string;text:string;summary:Summary};
const labels:Record<string,string>={pending:'Chờ gửi',processing:'Đang xử lý',uploading:'Đang tải video lên Page',succeeded:'Đã gửi thành công',failed:'Có lỗi',unknown:'Cần kiểm tra Facebook',forbidden:'Không còn quyền'};
async function hash(blob:Blob){return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await blob.arrayBuffer())),n=>n.toString(16).padStart(2,'0')).join('');}
const summarize=(targets:Target[])=>{const s:Summary={total:targets.length,succeeded:0,failed:0,unknown:0,pending:0,uploading:0,processing:0,forbidden:0};for(const t of targets)if(t.state in s)s[t.state as keyof Summary]++;return s;};
async function action(body:Record<string,unknown>,signal?:AbortSignal){return toolRequest('/api/bulk-posts',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),signal});}
function resolveScheduledAt(schedule:boolean,date:string){if(!schedule)return null;const at=Date.parse(`${date}:00+07:00`);if(!Number.isFinite(at)||at<Date.now()+11*60000||at>Date.now()+75*86400000)throw new Error('Chọn lịch từ 11 phút đến 75 ngày tới, theo giờ Việt Nam.');return at;}
export function BulkPostsPanel({pages,onAccessChange}:{pages:PageRecord[];onAccessChange:()=>void}){
  const [selected,setSelected]=useState<Set<string>>(new Set()),[search,setSearch]=useState(''),[kind,setKind]=useState<'photos'|'video'>('photos');
  const [text,setText]=useState(''),[title,setTitle]=useState(''),[files,setFiles]=useState<File[]>([]),[videoPreview,setVideoPreview]=useState('');
  const [schedule,setSchedule]=useState(false),[date,setDate]=useState(''),[batch,setBatch]=useState<Batch|null>(null),[history,setHistory]=useState<History[]>([]);
  const [busy,setBusy]=useState(false),[phase,setPhase]=useState(''),[issue,setIssue]=useState(''),[notice,setNotice]=useState(''),[historyError,setHistoryError]=useState(''),[confirm,setConfirm]=useState(false),[retryMode,setRetryMode]=useState(false),[stopping,setStopping]=useState(false),[now,setNow]=useState(()=>Date.now());
  const running=useRef(false),stop=useRef(false),mounted=useRef(true),abort=useRef<AbortController|null>(null),draftId=useRef<string|null>(null),fileInput=useRef<HTMLInputElement>(null);
  const allowed=pages.filter(p=>p.can_publish),shown=allowed.filter(p=>`${p.name} ${p.branch}`.toLocaleLowerCase('vi').includes(search.toLocaleLowerCase('vi')));
  const fixed=!!batch,locked=busy||fixed;
  const loadHistory=useCallback(async()=>{try{const data=await toolRequest('/api/bulk-posts');if(mounted.current){setHistory(data.batches as History[]);setHistoryError('');setNow(Date.now());}}catch(e){if(mounted.current)setHistoryError((e as Error).message);}},[]);
  useEffect(()=>{mounted.current=true;const timer=setInterval(()=>setNow(Date.now()),60000);void Promise.resolve().then(()=>{if(mounted.current)void loadHistory();});return()=>{mounted.current=false;clearInterval(timer);abort.current?.abort();};},[loadHistory]);
  useEffect(()=>{let active=true;const url=kind==='video'&&files[0]?URL.createObjectURL(files[0]):'';queueMicrotask(()=>{if(active)setVideoPreview(url);});return()=>{active=false;if(url)URL.revokeObjectURL(url);};},[kind,files]);
  useEffect(()=>{const warn=(e:BeforeUnloadEvent)=>{if(busy||(!batch&&(text.trim()||files.length))){e.preventDefault();e.returnValue='';}};window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);},[busy,batch,text,files.length]);
  function edited(){draftId.current=null;setNotice('');setIssue('');}
  function scheduledAt(){return resolveScheduledAt(schedule,date);}
  function submit(e:FormEvent){e.preventDefault();try{if(!selected.size)throw new Error('Chọn ít nhất một Page.');if(kind==='video'&&!files.length)throw new Error('Chọn một video.');if(kind==='photos'&&!text.trim()&&!files.length)throw new Error('Nhập nội dung hoặc chọn ảnh.');scheduledAt();setRetryMode(false);setIssue('');setConfirm(true);}catch(e){setIssue((e as Error).message);}}
  async function getBatch(id:string,signal?:AbortSignal){return await toolRequest(`/api/bulk-posts?id=${encodeURIComponent(id)}`,{signal}) as unknown as Batch;}
  function reflect(b:Batch){setBatch(b);setKind(b.payload.kind);setText(b.payload.text);setTitle(b.payload.title);setSelected(new Set(b.targets.flatMap(t=>t.pageId?[t.pageId]:[])));setSchedule(!!b.payload.scheduledAt);setDate(b.payload.scheduledAt?new Date(b.payload.scheduledAt+7*3600000).toISOString().slice(0,16):'');draftId.current=b.id;}
  async function open(id:string){if(!batch&&(text.trim()||files.length)&&!window.confirm('Bỏ bản soạn chưa gửi để mở đợt đã lưu?'))return;setIssue('');try{const b=await getBatch(id);reflect(b);setFiles([]);setNotice('Đã mở đợt đã lưu. Các Page thành công sẽ được bỏ qua khi tiếp tục.');}catch(e){setIssue((e as Error).message);}}
  function newBatch(){if(busy)return;if(!batch&&(text.trim()||files.length)&&!window.confirm('Bỏ bản soạn chưa gửi để tạo đợt mới?'))return;setBatch(null);setFiles([]);setText('');setTitle('');setSelected(new Set());setSchedule(false);setDate('');setIssue('');setNotice('');draftId.current=null;if(fileInput.current)fileInput.current.value='';}
  async function prepare(signal:AbortSignal){
    let b=batch?await getBatch(batch.id,signal):null;
    if(!b){
      setPhase('Đang chuẩn bị nội dung chung…');const info:FileInfo[]=[];
      for(const file of files)info.push({name:file.name,size:file.size,type:file.type,hash:await hash(kind==='video'?file.slice(0,65536):file)});
      draftId.current ||=crypto.randomUUID();
      b=await action({action:'create',id:draftId.current,pageIds:[...selected],kind,text,title,files:info,scheduledAt:scheduledAt()},signal) as unknown as Batch;
      if(mounted.current)setBatch(b);
    }
    if(b.status==='uploading'){
      if(files.length!==b.payload.files.length)throw new Error('Chọn lại các tệp gốc để hoàn tất lượt tải còn dở. Nội dung và danh sách Page được giữ nguyên.');
      for(let i=0;i<files.length;i++){const original=b.payload.files[i],file=files[i];if(file.name!==original.name||file.size!==original.size||await hash(b.payload.kind==='video'?file.slice(0,65536):file)!==original.hash)throw new Error('Tệp không khớp đợt đã lưu. Chọn lại đúng tệp gốc.');}
      if(b.payload.kind==='photos'){
        const totalBytes=files.reduce((n,f)=>n+f.size,0);
        let uploadedDirect=false;
        if(b.upload.directUpload&&totalBytes>DIRECT_UPLOAD_THRESHOLD){
          setPhase('Đang tải ảnh chung lên kho lưu trữ…');
          const presigned=await action({action:'presign-photos',id:b.id},signal) as {directUpload?:boolean;alreadyReady?:boolean;batch?:Batch;uploads?:{index:number;url:string;contentType:string}[]};
          if(presigned.alreadyReady&&presigned.batch){b=presigned.batch;uploadedDirect=true;}
          else if(presigned.directUpload&&presigned.uploads?.length){
            for(const u of presigned.uploads)await putPresignedBlob(u.url,files[u.index],u.contentType,signal);
            b=await action({action:'commit-photos',id:b.id},signal) as unknown as Batch;uploadedDirect=true;
          }
        }
        if(!uploadedDirect){
          setPhase('Đang tải ảnh chung cho cả đợt…');const body=new FormData();for(const file of files)body.append('photos',file);
          b=await toolRequest(`/api/bulk-posts?id=${b.id}`,{method:'POST',body,signal}) as unknown as Batch;
        }
      }else{
        const file=files[0];
        let usedDirectResumable=false;
        if(b.upload.directUpload){
          const session=await action({action:'presign-video-resumable',id:b.id},signal) as {directUpload?:boolean;alreadyReady?:boolean;batch?:Batch;uploadUrl?:string;partSize?:number;receivedBytes?:number};
          if(session.alreadyReady&&session.batch){b=session.batch;if(mounted.current)setBatch(b);usedDirectResumable=true;}
          else if(session.directUpload&&session.uploadUrl){
            usedDirectResumable=true;
            let offset=Number(session.receivedBytes||0);
            const step=Number(session.partSize||b.upload.partSize);
            while(offset<file.size){
              if(signal.aborted)return b;
              setPhase(`Đang tải video chung · ${Math.floor(offset/file.size*100)}%`);
              const end=Math.min(offset+step,file.size);
              await putResumableChunk(session.uploadUrl,file.slice(offset,end),{start:offset,end,total:file.size,contentType:file.type||'video/mp4',signal});
              b=await action({action:'record-video-progress',id:b.id,receivedBytes:end},signal) as unknown as Batch;
              if(mounted.current)setBatch(b);
              offset=end;
            }
          }
        }
        if(!usedDirectResumable){
          while(b.upload.received<file.size){
            setPhase(`Đang tải video chung · ${Math.floor(b.upload.received/file.size*100)}%`);
            const part=b.upload.nextPart,start=(part-1)*b.upload.partSize,slice=file.slice(start,Math.min(start+b.upload.partSize,file.size));
            b=await toolRequest(`/api/bulk-posts?id=${b.id}&part=${part}`,{method:'POST',headers:{'content-type':'application/octet-stream'},body:slice,signal}) as unknown as Batch;
            if(mounted.current)setBatch(b);
          }
        }
        if(b.status!=='ready'){setPhase('Đang hoàn tất tệp video chung…');b=await action({action:'complete-video',id:b.id},signal) as unknown as Batch;}
      }
    }
    if(mounted.current)setBatch(b);return b;
  }
  async function execute(){
    if(running.current)return;running.current=true;stop.current=false;setStopping(false);setBusy(true);setIssue('');setNotice('');const controller=new AbortController();abort.current=controller;
    let current:Batch|null=null;
    try{
      current=await prepare(controller.signal);
      const retryIds=retryMode?new Set(current.targets.filter(t=>t.state==='failed').map(t=>t.id)):null;
      if(retryMode){for(const t of current.targets.filter(t=>t.state==='failed'))current=await action({action:'retry',id:current.id,targetId:t.id},controller.signal) as unknown as Batch;}
      setConfirm(false);if(mounted.current)setBatch(current);
      for(const initial of current.targets){
        if(stop.current||controller.signal.aborted)break;
        if(retryIds&&!retryIds.has(initial.id))continue;
        if(!['pending','uploading','processing'].includes(initial.state))continue;
        let t=initial,steps=0;
        do{
          const progress=t.result?.uploaded&&t.result?.size?` · ${Math.floor(t.result.uploaded/t.result.size*100)}%`:'';
          setPhase(`Đang gửi tới ${t.name}${progress}`);
          try{const response=await action({action:'step',id:current.id,targetId:t.id},controller.signal);t=response.target as Target;}
          catch(e){if(controller.signal.aborted)throw e;setIssue((e as Error).message);if(e instanceof ToolError&&e.status===401)throw e;break;}
          current={...current,targets:current.targets.map(item=>item.id===t.id?t:item)};current.summary=summarize(current.targets);if(mounted.current)setBatch(current);
        }while(t.state==='uploading'&&++steps<10000&&!controller.signal.aborted);
      }
      current=await getBatch(current.id,controller.signal);if(mounted.current){reflect(current);setFiles([]);setNotice(stop.current?'Đã dừng gửi Page tiếp theo. Có thể tiếp tục từ đợt này.':'Đã xử lý lượt gửi. Xem kết quả từng Page bên dưới.');void loadHistory();}
    }catch(e){
      if(!mounted.current)return;setIssue((e as Error).message);setConfirm(false);
      if(draftId.current){try{setBatch(await getBatch(draftId.current));}catch{/* Keep the last known state; no automatic resend. */}}
      if(e instanceof ToolError&&[401,403,428].includes(e.status))onAccessChange();
      void loadHistory();
    }finally{running.current=false;if(mounted.current){setBusy(false);setPhase('');setStopping(false);}}
  }
  const pending=batch?batch.targets.filter(t=>['pending','uploading','processing'].includes(t.state)).length:0;
  const failed=batch?.targets.filter(t=>t.state==='failed').length||0,expired=!!batch&&batch.expires<now;
  const confirmTargets=batch?batch.targets.filter(t=>retryMode?t.state==='failed':['pending','uploading','processing'].includes(t.state)):allowed.filter(p=>selected.has(p.id)).map(p=>({id:p.id,name:p.name}));
  return <div className="bulk-layout"><div className="bulk-main"><section className="panel"><div className="panel-head"><div><h2>Đăng nhiều Page</h2><p>Một nội dung chung · Mỗi Page có bài và kết quả riêng.</p></div><Files size={23}/></div><form className="composer-body" onSubmit={submit}>
    <div className="bulk-page-select"><div className="bulk-select-head"><b>Chọn Page ({selected.size})</b><button type="button" className="text-button" disabled={locked} onClick={()=>{setSelected(new Set(shown.map(p=>p.id)));edited();}}>Chọn tất cả đang hiển thị</button><button type="button" className="text-button muted" disabled={locked} onClick={()=>{setSelected(new Set());edited();}}>Bỏ chọn</button></div><input aria-label="Tìm Page đăng nhiều" placeholder="Tìm Page hoặc cơ sở…" value={search} onChange={e=>setSearch(e.target.value)}/><div className="bulk-page-options">{shown.map(p=><label key={p.id}><input type="checkbox" checked={selected.has(p.id)} disabled={locked} aria-label={`Đăng chung lên ${p.name}`} onChange={e=>{setSelected(old=>{const next=new Set(old);e.target.checked?next.add(p.id):next.delete(p.id);return next;});edited();}}/><span><b>{p.name}</b><small>{p.branch||'Chưa gắn cơ sở'}{!p.social?.publish.ready?' · Cần kiểm tra kết nối':''}</small></span></label>)}</div><small>Chỉ liệt kê Page được giao quyền đăng. Tối đa 50 Page mỗi đợt.</small></div>
    <div className="post-mode-switch"><button type="button" disabled={locked} className={kind==='photos'?'current':''} aria-pressed={kind==='photos'} onClick={()=>{setKind('photos');setFiles([]);edited();}}>Chữ & ảnh</button><button type="button" disabled={locked} className={kind==='video'?'current':''} aria-pressed={kind==='video'} onClick={()=>{setKind('video');setFiles([]);edited();}}>Video</button></div>
    <label>Nội dung chung<textarea aria-label="Nội dung chung nhiều Page" rows={6} value={text} maxLength={20000} disabled={locked} onChange={e=>{setText(e.target.value);edited();}} placeholder="Nội dung sẽ dùng cho các Page đã chọn…"/></label>
    {kind==='video'&&<label>Tiêu đề video (tùy chọn)<input value={title} maxLength={150} disabled={locked} onChange={e=>{setTitle(e.target.value);edited();}}/></label>}
    <label>{kind==='photos'?'Ảnh chung':'Video chung'}<input ref={fileInput} type="file" aria-label="Tệp chung nhiều Page" accept={kind==='photos'?'image/jpeg,image/png':'.mp4,.mov,video/mp4,video/quicktime'} multiple={kind==='photos'} disabled={busy||(!!batch&&batch.status!=='uploading')} onChange={e=>{const next=Array.from(e.target.files||[]);if(kind==='photos'&&(next.length>10||next.some(f=>f.size>8*1024*1024||!['image/jpeg','image/png'].includes(f.type))||next.reduce((n,f)=>n+f.size,0)>24*1024*1024)){setIssue('Tối đa 10 ảnh JPG/PNG, mỗi ảnh 8 MB, tổng 24 MB.');e.target.value='';return;}if(kind==='video'&&next.some(f=>! /\.(mp4|mov)$/i.test(f.name)||f.size>512*1024*1024)){setIssue('Chọn một MP4/MOV tối đa 512 MB.');e.target.value='';return;}setFiles(next);if(!batch)edited();else setIssue('');}}/><small>{kind==='photos'?'Tối đa 10 ảnh JPG/PNG · 8 MB/ảnh · Tổng 24 MB':'Một MP4/MOV tối đa 512 MB'}</small></label>
    {kind==='photos'&&files.length>0&&<PhotoGrid photos={files} onRemove={locked?undefined:i=>{setFiles(old=>old.filter((_,n)=>n!==i));edited();}}/>}{videoPreview&&<div className="video-preview"><video controls preload="metadata" src={videoPreview} aria-label="Video chung chuẩn bị đăng"/></div>}
    {batch&&<div className="bulk-file-summary">{batch.payload.files.map((f,i)=><small key={i}>{f.name} · {(f.size/1024/1024).toFixed(1)} MB</small>)}<small>Nội dung và danh sách Page của đợt đã lưu được giữ cố định.</small></div>}
    <div className="schedule-box"><label><input type="checkbox" checked={schedule} disabled={locked} onChange={e=>{setSchedule(e.target.checked);edited();}}/><CalendarClock size={17}/>Hẹn giờ chung</label>{schedule&&<label>Thời gian đăng · Giờ Việt Nam (UTC+7)<input type="datetime-local" aria-label="Lịch đăng chung nhiều Page" value={date} disabled={locked} onChange={e=>{setDate(e.target.value);edited();}}/><small>Từ 11 phút đến 75 ngày tới, chừa đủ thời gian tải và gửi tới các Page.</small></label>}</div>
    <p className="video-hint">Giữ màn này trong khi tải tệp và gửi đợt. Sau khi tệp đã được lưu, có thể mở lại từ lịch sử để tiếp tục. Tệp tạm được giữ tối đa 7 ngày hoặc đến khi tất cả Page đã nhận thành công.</p>
    <ErrorNote message={issue}/>{notice&&<p className="reply-success" role="status"><Check size={16}/>{notice}</p>}{busy&&<div className="bulk-progress" role="status"><LoaderCircle size={17} className="spin"/><span>{phase}</span><button className="secondary compact" type="button" disabled={stopping} onClick={()=>{stop.current=true;setStopping(true);}}><Square size={13}/>{stopping?'Dừng sau Page hiện tại':'Dừng gửi Page tiếp theo'}</button></div>}
    {!batch?<div className="composer-submit"><small>{text.length}/20.000 ký tự</small><button className="primary" disabled={busy||!selected.size||(kind==='video'?!files.length:!text.trim()&&!files.length)}><Send size={16}/>Xem lại & đăng {selected.size} Page</button></div>:<div className="bulk-actions"><button type="button" className="primary" disabled={busy||expired||(!pending&&batch.status!=='uploading')} onClick={()=>{setRetryMode(false);setConfirm(true);}}><Send size={16}/>Tiếp tục đợt đăng</button>{failed>0&&<button type="button" className="secondary" disabled={busy||expired} onClick={()=>{setRetryMode(true);setConfirm(true);}}>Thử lại {failed} Page bị lỗi</button>}<button type="button" className="secondary" disabled={busy} onClick={newBatch}>Soạn đợt mới</button></div>}
    {expired&&<p className="field-error">Tệp tạm đã hết hạn; kết quả cũ được giữ lại. Tạo đợt mới nếu cần.</p>}
  </form></section>
  {batch&&<section className="panel bulk-results"><div className="panel-head"><div><h2>Kết quả từng Page</h2><p>{batch.summary.succeeded}/{batch.summary.total} Page đã được Meta tiếp nhận · {batch.summary.failed} lỗi · {batch.summary.unknown} cần kiểm tra</p></div><button className="icon-button" aria-label="Làm mới kết quả đợt đăng" disabled={busy} onClick={()=>void getBatch(batch.id).then(setBatch).catch(e=>setIssue(e.message))}><RefreshCw size={17}/></button></div><div className="bulk-targets">{batch.targets.map(t=><article key={t.id}><div><b>{t.name}</b><span className={`badge ${t.state==='succeeded'?'good':t.state==='failed'||t.state==='unknown'?'warning':'neutral'}`}>{t.state==='succeeded'?(t.result?.scheduledAt?'Đã nhận lịch':batch.payload.kind==='video'?'Đã giao video cho Facebook':'Đã đăng'):(labels[t.state]||t.state)}</span></div>{t.state==='uploading'&&t.result&&<small>Video: {Math.floor((t.result.uploaded||0)/(t.result.size||1)*100)}%</small>}{t.error&&<p>{t.error}</p>}{t.state==='unknown'&&<small>Hệ thống giữ nguyên lượt này, không tự gửi lại.</small>}{t.result?.url?<a href={t.result.url} target="_blank" rel="noopener noreferrer">Kiểm tra trên Facebook <ExternalLink size={12}/></a>:t.state==='unknown'&&t.pageId&&<a href={`https://www.facebook.com/${t.pageId}`} target="_blank" rel="noopener noreferrer">Mở Page để kiểm tra <ExternalLink size={12}/></a>}<small>Lượt thử {t.attempts}</small></article>)}</div></section>}
  </div><aside className="panel bulk-history"><div className="panel-head"><div><h2>Đợt đăng của tôi</h2><p>Mở lại để xem kết quả hoặc tiếp tục.</p></div><button className="icon-button" aria-label="Làm mới lịch sử đăng nhiều" onClick={()=>void loadHistory()}><RefreshCw size={17}/></button></div><ErrorNote message={historyError}/><div className="draft-list">{history.map(h=><article key={h.id}><small>{displayDate(h.created)} · {h.kind==='video'?'Video':'Chữ/ảnh'}</small><p>{h.text||'Bài không kèm chữ'}</p><b>{h.summary.succeeded}/{h.summary.total} Page đã nhận</b><small>{h.summary.failed} lỗi · {h.summary.unknown} cần kiểm tra</small><button className="secondary compact" disabled={busy} onClick={()=>void open(h.id)}>Mở đợt đăng</button></article>)}{!history.length&&<p className="inline-note">Chưa có đợt đăng nhiều Page.</p>}</div></aside>
  {confirm&&<Dialog title={retryMode?'Xác nhận thử lại Page bị lỗi':'Xác nhận đăng nhiều Page'} onClose={()=>{if(!busy)setConfirm(false);}}><div className="dialog-body"><p>{retryMode?'Chỉ gửi lại những Page đã báo lỗi rõ ràng.':'Gửi cùng nội dung tới các Page sau.'} Các Page đã thành công và những lượt chưa rõ kết quả được giữ nguyên.</p><div className="bulk-confirm-pages">{confirmTargets.map(t=><div key={t.id}><Check size={14}/>{t.name}</div>)}</div><div className="post-confirm-content">{text&&<p>{text}</p>}{kind==='photos'&&files.length>0&&<PhotoGrid photos={files}/>} {videoPreview&&<video controls src={videoPreview} preload="metadata" aria-label="Video chung sẽ đăng"/>}{batch?.payload.files.map((f,i)=><small key={i}>{f.name}</small>)}</div><p>{schedule?`Lịch chung: ${displayDate(batch?.payload.scheduledAt||Date.parse(`${date}:00+07:00`))}, giờ Việt Nam.`:'Mỗi Page sẽ có một bài riêng sau khi xác nhận.'}</p><ErrorNote message={issue}/>{busy&&<p className="reply-success" role="status"><LoaderCircle size={16} className="spin"/>{phase}</p>}<div className="dialog-actions"><button className="secondary" disabled={busy} onClick={()=>setConfirm(false)}>Quay lại</button><button className="primary" disabled={busy||!confirmTargets.length} onClick={()=>void execute()}>{busy?<LoaderCircle size={16} className="spin"/>:<Send size={16}/>}Xác nhận gửi {confirmTargets.length} Page</button></div></div></Dialog>}
  </div>;
}
