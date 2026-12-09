'use client';
import { useEffect, useRef, useState } from 'react';
import { LoaderCircle, RefreshCw, Zap } from 'lucide-react';
import { toolRequest, ToolError, ErrorNote, displayDate } from './page-tool-hooks';

export function InboxSync({pageId,ready,admin,onAccessChange}:{pageId:string;ready:boolean;admin:boolean;onAccessChange:()=>void}) {
  const [state,setState]=useState({subscribed:false,received:0,error:''}),[activating,setActivating]=useState(false);
  const revision=useRef<number|null>(null);
  useEffect(()=>{
    if(!ready)return;
    let stopped=false,inFlight=false,paused=false;const controller=new AbortController();
    async function check(){
      if(stopped||paused||inFlight||document.visibilityState!=='visible')return;inFlight=true;
      try{const data=await toolRequest(`/api/page-tools?view=signals&pageId=${pageId}`,{signal:controller.signal});if(stopped)return;const next=Number(data.revision);if(revision.current!==null&&next!==revision.current)window.dispatchEvent(new CustomEvent('pagehub:inbox',{detail:pageId}));revision.current=next;setState({subscribed:!!data.subscribed,received:Number(data.received),error:''});}
      catch(e){if(controller.signal.aborted)return;setState(old=>({...old,error:(e as Error).message}));if(e instanceof ToolError&&[401,403,428].includes(e.status)){paused=true;onAccessChange();}}
      finally{inFlight=false;}
    }
    void check();const timer=setInterval(()=>void check(),3000);document.addEventListener('visibilitychange',check);
    return()=>{stopped=true;controller.abort();clearInterval(timer);document.removeEventListener('visibilitychange',check);};
  },[pageId,ready,onAccessChange]);
  async function activate(){if(activating)return;setActivating(true);try{await toolRequest('/api/page-tools',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'activate-webhook',pageId})});setState(old=>({...old,subscribed:true,error:''}));}catch(e){setState(old=>({...old,error:(e as Error).message}));}finally{setActivating(false);}}
  return <><div className="inbox-sync"><div><Zap size={17}/><span>{state.subscribed?(state.received?`Đồng bộ nhanh · Sự kiện gần nhất ${displayDate(state.received)}`:'Đã đăng ký đồng bộ nhanh · Chờ sự kiện đầu tiên'):'Tự cập nhật mỗi 30 giây khi đang mở'}</span></div>{admin&&<button className="secondary compact" disabled={!ready||activating} onClick={()=>void activate()}>{activating?<LoaderCircle size={15} className="spin"/>:<RefreshCw size={15}/>} {state.subscribed?'Kiểm tra & đăng ký lại':'Bật đồng bộ nhanh'}</button>}</div><ErrorNote message={state.error}/></>;
}
