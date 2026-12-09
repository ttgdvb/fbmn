'use client';
import {useCallback,useEffect,useRef,useState} from 'react';
import {toolRequest,ToolError} from './page-tool-hooks';
import type {PageRecord} from './hub-types';
export type PageUnread={pageId:string;count:number|null;checked:number;error:string|null};
export type InboxUnread={pages:PageUnread[];total:number;complete:boolean;knownPages:number;issue:string;loading:boolean};
export function useInboxUnread(pages:PageRecord[],userId:string,onAccessChange:()=>void){
  const [state,setState]=useState<InboxUnread>({pages:[],total:0,complete:false,knownPages:0,issue:'',loading:true});
  const ids=pages.filter(p=>p.can_message).map(p=>p.id).sort().join(','),active=useRef<AbortController|null>(null),paused=useRef(false),current=useRef('');
  const key=`${userId}|${ids}`;
  const refresh=useCallback(async()=>{
    if(!ids||active.current||paused.current||document.visibilityState!=='visible')return;
    const controller=new AbortController();active.current=controller;
    try{let after='';const rows:PageUnread[]=[];const seen=new Set<string>();
      do{const result=await toolRequest(`/api/inbox-unread${after?`?after=${after}`:''}`,{signal:controller.signal});if(!Array.isArray(result.pages))throw new Error('Số chưa đọc trả về chưa hợp lệ.');rows.push(...result.pages as PageUnread[]);after=typeof result.after==='string'?result.after:'';if(after&&seen.has(after))throw new Error('Chưa tải đủ số chưa đọc.');seen.add(after);if(seen.size>20)throw new Error('Chưa tải đủ danh sách Page.');}while(after);
      if(controller.signal.aborted||current.current!==key)return;const unique=[...new Map(rows.map(p=>[p.pageId,p])).values()],known=unique.filter(p=>typeof p.count==='number');
      setState({pages:unique,total:known.reduce((n,p)=>n+p.count!,0),complete:known.length===unique.length,knownPages:known.length,issue:'',loading:false});
    }catch(e){if(controller.signal.aborted||current.current!==key)return;setState({pages:[],total:0,complete:false,knownPages:0,issue:(e as Error).message,loading:false});if(e instanceof ToolError&&[401,403,428].includes(e.status)){paused.current=true;onAccessChange();}}
    finally{if(active.current===controller)active.current=null;}
  },[ids,key,onAccessChange]);
  useEffect(()=>{let disposed=false;current.current=key;active.current?.abort();active.current=null;paused.current=false;queueMicrotask(()=>{if(disposed)return;setState({pages:[],total:0,complete:!ids,knownPages:0,issue:'',loading:!!ids});void refresh();});const timer=setInterval(()=>void refresh(),10000);const changed=()=>void refresh();document.addEventListener('visibilitychange',changed);window.addEventListener('pagehub:inbox',changed);return()=>{disposed=true;active.current?.abort();active.current=null;clearInterval(timer);document.removeEventListener('visibilitychange',changed);window.removeEventListener('pagehub:inbox',changed);};},[refresh,ids,key]);
  return {...state,refresh};
}
export function UnreadBadge({state}:{state:InboxUnread}){
  if(!state.total&&state.complete)return null;
  const label=state.loading?'Đang tải số tin chưa đọc':state.complete?`${state.total} tin chưa đọc`:!state.knownPages?'Chưa xác định số tin chưa đọc':`${state.total} tin đã xác định; còn Page chưa cập nhật`;
  return <em className="unread-badge" title={label} aria-label={label}>{state.loading?'…':!state.knownPages?'?':`${state.total>99?'99':state.total}${state.total>99||!state.complete?'+':''}`}</em>;
}
