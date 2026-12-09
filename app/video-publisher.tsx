'use client';
import { useCallback,useEffect,useRef,useState,type FormEvent } from 'react';
import { CalendarClock,Check,ExternalLink,Film,LoaderCircle,RefreshCw,Send,X } from 'lucide-react';
import type {PageRecord} from './hub-types';
import {Dialog} from './hub-ui';
import {toolRequest,putPresignedBlob,putResumableChunk,ToolError,ErrorNote,displayDate} from './page-tool-hooks';

type UploadStaging={mode:'presigned-put'|'resumable-put'|'route-multipart';partSize:number;uploadId?:string;token:string};
type Upload={id:string;name:string;title:string;size:number;state:string;uploaded:number;nextOffset:number;scheduledAt:number|null;updated:string;videoId:string|null;url:string|null;staging?:UploadStaging};
const labels:Record<string,string>={starting:'Đang khởi tạo',uploading:'Chưa gửi lệnh xuất bản',transferring:'Đang tải video',finishing:'Đang gửi lệnh xuất bản',submitted:'Facebook đang xử lý',ready:'Facebook đã xử lý xong',scheduled:'Meta đã nhận lịch đăng',unknown:'Cần kiểm tra kết quả trên Facebook',failed:'Lượt tải không hoàn tất'};
export function VideoPublisher({page,ready,onAccessChange}:{page:PageRecord;ready:boolean;onAccessChange:()=>void}) {
  const [file,setFile]=useState<File|null>(null),[preview,setPreview]=useState(''),[text,setText]=useState(''),[title,setTitle]=useState('');
  const [confirm,setConfirm]=useState(false),[busy,setBusy]=useState(false),[phase,setPhase]=useState(''),[progress,setProgress]=useState(0),[issue,setIssue]=useState(''),[uncertain,setUncertain]=useState(false);
  const [schedule,setSchedule]=useState(false),[date,setDate]=useState(''),[active,setActive]=useState<Upload|null>(null),[uploads,setUploads]=useState<Upload[]>([]),[historyError,setHistoryError]=useState('');
  const fileInput=useRef<HTMLInputElement>(null),sending=useRef(false),requestId=useRef<string|null>(null),controller=useRef<AbortController|null>(null),mounted=useRef(true);
  const load=useCallback(async()=>{try{const data=await toolRequest(`/api/page-videos?pageId=${page.id}`);if(mounted.current){setUploads(data.uploads as Upload[]);setHistoryError('');}}catch(e){if(mounted.current)setHistoryError((e as Error).message);}},[page.id]);
  useEffect(()=>{mounted.current=true;queueMicrotask(()=>{if(mounted.current)void load();});return()=>{mounted.current=false;controller.current?.abort();};},[load]);
  useEffect(()=>{let alive=true;const url=file?URL.createObjectURL(file):'';queueMicrotask(()=>{if(alive)setPreview(url);});return()=>{alive=false;if(url)URL.revokeObjectURL(url);};},[file]);
  useEffect(()=>{const warn=(e:BeforeUnloadEvent)=>{if(busy){e.preventDefault();e.returnValue='';}};window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);},[busy]);
  const check=useCallback(async(id:string)=>{const data=await toolRequest(`/api/page-videos?pageId=${page.id}&id=${encodeURIComponent(id)}`) as unknown as Upload;if(mounted.current){setUploads(old=>old.map(u=>u.id===data.id?data:u));setActive(old=>old?.id===data.id?data:old);}return data;},[page.id]);
  useEffect(()=>{
    if(active?.state!=='submitted')return;
    let calls=0,running=false,stopped=false;const id=active.id;
    const timer=setInterval(async()=>{if(stopped||running||document.visibilityState!=='visible')return;if(++calls>120){clearInterval(timer);return;}running=true;try{await check(id);}catch(e){if(!stopped)setHistoryError((e as Error).message);clearInterval(timer);}finally{running=false;}},5000);
    return()=>{stopped=true;clearInterval(timer);};
  },[active?.id,active?.state,check]);
  function scheduleValue(){if(!schedule)return null;const at=Date.parse(`${date}:00+07:00`);if(!Number.isFinite(at)||at<Date.now()+11*60000||at>Date.now()+75*86400000)throw new Error('Chọn lịch từ 11 phút đến 75 ngày tới, theo giờ Việt Nam.');return at;}
  function submit(e:FormEvent){e.preventDefault();try{if(!file)throw new Error('Chọn một video MP4 hoặc MOV.');scheduleValue();setIssue('');setConfirm(true);}catch(e){setIssue((e as Error).message);}}
  function changed(){requestId.current=null;setActive(null);setIssue('');setProgress(0);}
  async function publish(){
    if(!file||!ready||sending.current||uncertain)return;sending.current=true;setBusy(true);setIssue('');let stage='start';
    const abort=new AbortController();controller.current=abort;
    try{
      setPhase('Đang khởi tạo lượt tải…');
      const head=await file.slice(0,65536).arrayBuffer(),fingerprint=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',head)),n=>n.toString(16).padStart(2,'0')).join('');
      requestId.current ||=crypto.randomUUID();
      let job=await toolRequest('/api/page-videos',{method:'POST',headers:{'content-type':'application/json'},signal:abort.signal,body:JSON.stringify({action:'start',pageId:page.id,requestId:requestId.current,name:file.name,type:file.type,size:file.size,text,title,fingerprint,scheduledAt:scheduleValue()})}) as unknown as Upload;
      if(abort.signal.aborted)return;
      if(job.state==='uploading'&&job.staging){
        const st=job.staging;
        if(st.mode==='presigned-put'){
          setPhase('Đang chuẩn bị tải video…');
          const presigned=await toolRequest('/api/page-videos',{method:'POST',headers:{'content-type':'application/json'},signal:abort.signal,body:JSON.stringify({action:'presign-put',pageId:page.id,id:job.id,token:st.token})});
          setPhase('Đang tải video lên kho lưu trữ…');setProgress(15);
          await putPresignedBlob(String(presigned.url),file,String(presigned.contentType||file.type||'video/mp4'),abort.signal);
          setProgress(50);
        }else if(st.mode==='resumable-put'){
          setPhase('Đang chuẩn bị phiên tải video…');
          const presigned=await toolRequest('/api/page-videos',{method:'POST',headers:{'content-type':'application/json'},signal:abort.signal,body:JSON.stringify({action:'presign-resumable',pageId:page.id,id:job.id,token:st.token})});
          const totalParts=Math.ceil(file.size/st.partSize);
          const mime=String(presigned.contentType||file.type||'video/mp4');
          for(let part=1;part<=totalParts;part++){
            if(abort.signal.aborted)return;
            setPhase(`Đang tải video lên kho lưu trữ (${part}/${totalParts})…`);
            setProgress(Math.floor(((part-1)/totalParts)*50));
            const start=(part-1)*st.partSize,end=Math.min(start+st.partSize,file.size);
            await putResumableChunk(String(presigned.url),file.slice(start,end),{start,end,total:file.size,contentType:mime,signal:abort.signal});
          }
        }else{
          const totalParts=Math.ceil(file.size/st.partSize);
          for(let part=1;part<=totalParts;part++){
            if(abort.signal.aborted)return;
            setPhase(`Đang tải video lên kho lưu trữ (${part}/${totalParts})…`);
            setProgress(Math.floor(((part-1)/totalParts)*50));
            const start=(part-1)*st.partSize,slice=file.slice(start,Math.min(start+st.partSize,file.size));
            await toolRequest(`/api/page-videos?pageId=${page.id}&id=${job.id}&stagePart=${part}`,{method:'POST',headers:{'content-type':'application/octet-stream','x-stage-token':st.token},body:slice,signal:abort.signal});
          }
        }
        if(abort.signal.aborted)return;
        setPhase('Đang xác nhận tệp video tạm…');
        const staged=await toolRequest('/api/page-videos',{method:'POST',headers:{'content-type':'application/json'},signal:abort.signal,body:JSON.stringify({action:'complete-staging',pageId:page.id,id:job.id,mode:st.mode,token:st.token})});
        const readyToken=String(staged.token);
        while(job.state==='uploading'&&job.uploaded<file.size){
          stage='transfer';setPhase('Đang chuyển video lên Facebook…');setProgress(50+Math.floor(job.uploaded/file.size*50));
          job=await toolRequest('/api/page-videos',{method:'POST',headers:{'content-type':'application/json'},signal:abort.signal,body:JSON.stringify({action:'transfer-staged',pageId:page.id,id:job.id,token:readyToken})}) as unknown as Upload;
          if(abort.signal.aborted)return;
        }
      }else{
        while(job.state==='uploading'&&job.uploaded<file.size){
          stage='transfer';setPhase('Đang tải video lên Facebook…');setProgress(Math.floor(job.uploaded/file.size*100));
          if(job.nextOffset<=job.uploaded||job.nextOffset>file.size)throw new Error('Vị trí tải video chưa hợp lệ.');
          job=await toolRequest(`/api/page-videos?pageId=${page.id}&id=${job.id}`,{method:'POST',headers:{'content-type':'application/octet-stream','x-video-offset':String(job.uploaded)},body:file.slice(job.uploaded,job.nextOffset),signal:abort.signal}) as unknown as Upload;
          if(abort.signal.aborted)return;
        }
      }
      if(job.state==='uploading'){
        stage='finish';setProgress(100);setPhase('Đang giao video cho Facebook xử lý…');
        job=await toolRequest('/api/page-videos',{method:'POST',headers:{'content-type':'application/json'},signal:abort.signal,body:JSON.stringify({action:'finish',pageId:page.id,id:job.id})}) as unknown as Upload;
      }
      if(!['submitted','ready','scheduled'].includes(job.state))throw new ToolError('Lượt tải trước chưa xác nhận thành công. Kiểm tra Facebook trước khi tạo lượt mới.',409,['finishing','unknown'].includes(job.state));
      if(mounted.current){setActive(job);setProgress(100);setConfirm(false);requestId.current=null;setFile(null);setTitle('');setText('');setSchedule(false);setDate('');if(fileInput.current)fileInput.current.value='';void load();}
    }catch(e){
      if(!mounted.current)return;
      const unknown=(e instanceof ToolError&&e.uncertain)||(stage==='finish'&&(!(e instanceof ToolError)||e.status>=500||e.status===0));
      setUncertain(unknown);setIssue((e as Error).message);if(!unknown)requestId.current=null;
      if(e instanceof ToolError&&[401,403,428].includes(e.status))onAccessChange();
      void load();
    }finally{sending.current=false;if(mounted.current){setBusy(false);setPhase('');}}
  }
  const locked=busy||uncertain;
  return <div className="video-layout"><section className="panel"><div className="panel-head"><div><h2>Đăng video</h2><p>Video được đăng dưới tên {page.name}.</p></div><Film size={22}/></div><form onSubmit={submit} className="composer-body">
    <label>Video MP4 / MOV<input ref={fileInput} aria-label="Chọn video đăng Page" type="file" accept=".mp4,.mov,video/mp4,video/quicktime" disabled={locked} onChange={e=>{const selected=e.target.files?.[0];if(selected&&(!/\.(mp4|mov)$/i.test(selected.name)||selected.size<12||selected.size>512*1024*1024)){setIssue('Chọn MP4 hoặc MOV, tối đa 512 MB.');e.target.value='';return;}setFile(selected||null);changed();}}/><small>Tối đa 512 MB · Một video mỗi bài · Tải theo từng phần</small></label>
    {file&&<div className="video-preview">{preview&&<video src={preview} controls preload="metadata" aria-label="Video chuẩn bị đăng"/>}<div><span>{file.name} · {(file.size/1024/1024).toFixed(1)} MB</span><button className="secondary compact" type="button" disabled={locked} onClick={()=>{setFile(null);if(fileInput.current)fileInput.current.value='';changed();}}><X size={15}/>Bỏ video</button></div></div>}
    <label>Tiêu đề <span className="muted">(tùy chọn)</span><input value={title} onChange={e=>{setTitle(e.target.value);changed();}} maxLength={150} disabled={locked}/></label>
    <label>Mô tả video<textarea value={text} onChange={e=>{setText(e.target.value);changed();}} rows={5} maxLength={20000} disabled={locked} placeholder="Nhập nội dung đi kèm video…"/></label>
    <div className="schedule-box"><label><input type="checkbox" checked={schedule} disabled={locked} onChange={e=>{setSchedule(e.target.checked);changed();}}/><CalendarClock size={17}/>Hẹn giờ đăng video</label>{schedule&&<label>Thời gian đăng · Giờ Việt Nam (UTC+7)<input type="datetime-local" aria-label="Thời gian hẹn đăng video" value={date} onChange={e=>{setDate(e.target.value);changed();}} disabled={locked}/><small>Từ 11 phút đến 75 ngày tới. Chọn dư thời gian để tải và xử lý video.</small></label>}</div>
    <p className="video-hint">Giữ màn này trong khi tải. Video hiện chưa có lưu nháp. Facebook có thể cần thêm thời gian xử lý sau khi tải xong.</p>
    <ErrorNote message={issue}/>{busy&&<div className="video-progress" role="status"><span><LoaderCircle size={16} className="spin"/>{phase} {progress}%</span><progress value={progress} max={100} aria-label="Tiến độ tải video"/></div>}
    {active&&<div className={`notice ${active.state==='failed'?'error':'success'}`} role="status"><Check size={18}/><div><b>{labels[active.state]||active.state}</b>{active.scheduledAt&&<p>Lịch đăng {displayDate(active.scheduledAt)}, giờ Việt Nam.</p>}{active.url&&<a href={active.url} target="_blank" rel="noopener noreferrer">Kiểm tra video trên Facebook <ExternalLink size={13}/></a>}{active.state==='submitted'&&<p>Tải lên đã được Meta xác nhận; chưa coi là xuất bản xong.</p>}{active.state==='failed'&&<p>Kiểm tra video trên Facebook; có thể cần xuất lại tệp MP4.</p>}</div></div>}
    {uncertain&&<button className="secondary" type="button" onClick={()=>{requestId.current=null;setUncertain(false);setIssue('');setConfirm(false);}}>Đã kiểm tra Facebook, mở lượt tải mới</button>}
    <div className="composer-submit"><small>{text.length}/20.000 ký tự</small><button className="primary" disabled={!file||locked}><Send size={16}/>{schedule?'Xem lại lịch video':'Xem lại & đăng video'}</button></div>
  </form></section><section className="panel"><div className="panel-head"><div><h2>Video gần đây của tôi</h2><p>Các lượt tải trên Page đang chọn.</p></div><button className="icon-button" aria-label="Làm mới lịch sử video" onClick={()=>void load()}><RefreshCw size={17}/></button></div><ErrorNote message={historyError}/><div className="draft-list">{uploads.map(u=><article key={u.id}><span className="badge neutral">{labels[u.state]||u.state}</span><b>{u.title||u.name}</b><small>{displayDate(u.updated)} · {(u.size/1024/1024).toFixed(1)} MB</small>{u.scheduledAt&&<small>Lịch: {displayDate(u.scheduledAt)}</small>}{u.url&&<a href={u.url} target="_blank" rel="noopener noreferrer">Xem trên Facebook <ExternalLink size={12}/></a>}{['submitted','ready','scheduled'].includes(u.state)&&<button className="secondary compact" disabled={!ready} onClick={()=>{setHistoryError('');void check(u.id).catch(e=>setHistoryError(e.message));}}>Kiểm tra trạng thái</button>}</article>)}{!uploads.length&&<p className="inline-note">Chưa có lượt tải video nào.</p>}</div></section>
    {confirm&&<Dialog title="Xác nhận đăng video lên Facebook" onClose={()=>{if(!busy)setConfirm(false);}}><div className="dialog-body"><p>Đăng video <b>{file?.name}</b> dưới tên <b>{page.name}</b>{schedule?` theo lịch ${displayDate(Date.parse(`${date}:00+07:00`))}, giờ Việt Nam`: ' ngay sau khi tải xong và Facebook xử lý'}.</p><div className="post-confirm-content">{preview&&<video src={preview} controls preload="metadata" aria-label="Video sẽ đăng"/>}{title&&<h3>{title}</h3>}{text&&<p>{text}</p>}</div><ErrorNote message={issue}/>{busy&&<div className="video-progress" role="status"><span>{phase} {progress}%</span><progress max={100} value={progress} aria-label="Tiến độ trong xác nhận video"/></div>}{!ready&&<p className="creation-hint">Page cần được cấp đủ quyền Meta trước khi đăng video.</p>}<div className="dialog-actions"><button className="secondary" disabled={busy} onClick={()=>setConfirm(false)}>Quay lại</button><button className="primary" disabled={!ready||locked} onClick={()=>void publish()}>{busy?<LoaderCircle size={17} className="spin"/>:<Send size={17}/>} {schedule?'Xác nhận hẹn video':'Tải lên & đăng video'}</button></div></div></Dialog>}
  </div>;
}
