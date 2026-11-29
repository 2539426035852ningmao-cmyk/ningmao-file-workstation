// This harness is a separate test-only build entry. Production dist contains no mock backend.
import { createRoot } from "react-dom/client";
import App from "../src/App";
import DesktopEntry from "../src/DesktopEntry";
import Manager from "../src/Manager";
import {mockIPC,clearMocks} from "@tauri-apps/api/mocks";
import {nativeChat} from "../src/chatBackend";
import {nativeTransfer,type DesktopWebMessage,type DesktopWebSignal,type TransferBackend,type TransferProgress,type TransferResult,type TransferView} from "../src/transferBackend";
import {buildDesktopWebRTCOffer} from "../src/webTransferBackend";
import {PeerLink} from "../../web/src/peer";
import type {Invite} from "../../web/src/guards";
import {saveAcceptedWebFile} from "../src/webReceiveBackend";
import type { Backend, DesktopView, Events, Item, Progress, Snapshot, TrashEntry, SearchHit } from "../src/backend";
import "../src/style.css";
const item=(id:number,name:string,shelf_id=1):Item=>({id,name,shelf_id,path:"SYNTHETIC/"+name,kind:"txt",bytes:200,modified:1,status:"normal",tags:[]});
const initial:Snapshot={shelves:[{id:1,name:"灵感收集",kind:"persistent",root:null,available:true},{id:2,name:"本次中转",kind:"session",root:null,available:true}],items:[item(1,"Alpha.txt"),item(2,"中文 文件.txt"),item(3,"Gamma.txt")],jobs:[]};
declare global{interface Window{verifyChatIPC:()=>Promise<{command:string;args:unknown}[]>}}
window.verifyChatIPC=async()=>{const calls:{command:string;args:unknown}[]=[];mockIPC((command,args)=>{calls.push({command,args});return null;});try{await nativeChat.configure({base_url:"http://localhost:11434/v1",model:"synthetic",enabled:true,api_key:null});await nativeChat.send(42,"合成消息");await nativeChat.stop(42);return calls;}finally{clearMocks();}};
let transferView:TransferView={receiving:false,address:null,fingerprint:null,shelf_id:null,pending:null,sending:false};
let transferEvents:Parameters<TransferBackend["subscribe"]>[0]|undefined,transferFinish:((value:TransferResult)=>void)|undefined;
const transferCalls:string[]=[];
const transferReads={devices:0,status:0,inFlight:0,maxInFlight:0};
let webSignalHandler:((msg:DesktopWebSignal)=>void)|undefined;
let webOutboundHandler:((msg:DesktopWebMessage)=>void)|undefined;
let syntheticBrowserReceipt:string|null=null;
const syntheticBrowserId="18aba838-246f-4d0e-af08-1a27b536932a";
const webNativeCalls:string[]=[];
let chatPending:(()=>void)|undefined;
let browserFinish:((value:{job_id:number;status:string})=>void)|undefined;
const chatCalls:string[]=[];
declare global{interface Window{chatHarness:{calls:()=>string[]}}}
window.chatHarness={calls:()=>chatCalls};
declare global{interface Window{verifyTransferIPC:()=>Promise<{command:string;args:unknown}[]>;transferHarness:{reads:()=>{devices:number;status:number;inFlight:number;maxInFlight:number};calls:()=>string[];pending:(id?:string,count?:number)=>void;progress:(value:TransferProgress)=>void;finish:(status:string,files?:TransferResult["files"])=>void;webSignal:(message:DesktopWebSignal)=>void;onWebOutbound:(fn:(message:DesktopWebMessage)=>void)=>void;installSyntheticBrowserReceiver:()=>void;receivedBrowserFile:()=>string|null;mockWebNativeSave:()=>void;nativeWebCalls:()=>string[]}}}
window.verifyTransferIPC=async()=>{const calls:{command:string;args:unknown}[]=[];mockIPC((command,args)=>{calls.push({command,args});return null;});try{await nativeTransfer.receive(3,"127.0.0.1:0");await nativeTransfer.decide("synthetic-batch",false);await nativeTransfer.send(1,[1,2],"127.0.0.1:53317","a".repeat(64));await nativeTransfer.cancelSend();return calls;}finally{clearMocks();}};
window.transferHarness={reads:()=>({...transferReads}),calls:()=>transferCalls,webSignal:message=>webSignalHandler?.(message),
  onWebOutbound:fn=>{webOutboundHandler=fn;},
  receivedBrowserFile:()=>syntheticBrowserReceipt,
  installSyntheticBrowserReceiver:()=>{
    syntheticBrowserReceipt=null;
    let receiver:PeerLink|null=null;
    const signal=(type:"description"|"candidate",payload:Record<string,unknown>)=>
      webSignalHandler?.({type,from:syntheticBrowserId,payload});
    webOutboundHandler=message=>{
      if(message.type==="invite"){
        const meta=message.payload as Invite;
        receiver?.close();
        receiver=new PeerLink({
          remote:"synthetic-windows",
          signal:msg=>signal(msg.type,msg.payload),
          progress:()=>{},
          ready:(blob,received)=>{
            void blob.text().then(text=>{
              syntheticBrowserReceipt=text;
              webSignalHandler?.({type:"receipt",from:syntheticBrowserId,
                payload:{id:received.id,ok:true}});
              receiver?.close();receiver=null;
            });
          },
          transmitted:()=>{},
          error:message=>{syntheticBrowserReceipt="ERROR: "+message;}
        });
        receiver.prepareReceiver(meta);
        // In this test only, the simulated browser explicitly approves.
        webSignalHandler?.({type:"decision",from:syntheticBrowserId,
          payload:{id:meta.id,accepted:true}});
      }else if(message.type==="description"||message.type==="candidate"){
        void receiver?.handle(message.type,message.payload).catch(e=>{
          syntheticBrowserReceipt="ERROR: "+String(e);
        });
      }else if(message.type==="cancel"){receiver?.close();receiver=null;}
    };
  },

  nativeWebCalls:()=>webNativeCalls,
  mockWebNativeSave:()=>{
    webNativeCalls.length=0;
    let size=0,ticket="";
    mockIPC((command,args)=>{
      webNativeCalls.push(command);
      if(command==="web_receive_prepare"){
        const req=args as {ticket:string;bytes:number};
        size=req.bytes;ticket=req.ticket;
        return {ticket,job_id:31,bytes:size,expires_in_seconds:600};
      }
      if(command==="web_receive_append"){
        const req=args as {ticket:string;offset:number;dataBase64:string};
        if(req.ticket!==ticket)throw Error("Web receive ticket mismatch");
        return {received:req.offset+atob(req.dataBase64).length,total:size};
      }
      if(command==="web_receive_finish")return {job_id:31,file_name:"received-window-test.txt",bytes:size,status:"completed"};
      if(command==="web_receive_abort")return null;
      throw Error("Unexpected native web receive command: "+command);
    });
  },
  pending:(id="synthetic-batch",count=1)=>{
    const files=Array.from({length:count},(_,index)=>({name:index?"合成附件 "+index+".txt":"中文 文件.txt",size:42}));
    transferView.pending={id,alias:"合成发送端",files,total:count*42};
    transferEvents?.changed();
  },progress:value=>transferEvents?.progress(value),finish:(status,files=[{index:0,status:"completed",bytes:100},{index:1,status,bytes:64}])=>{transferView.sending=false;transferEvents?.changed();transferFinish?.({job_id:17,status,message:"受控接口终态",files});transferFinish=undefined;}};
let wakeConfig=JSON.parse(localStorage.getItem("test-wake-shortcut")||'{"version":1,"enabled":true,"accelerator":"Ctrl+Alt+Space"}'),wakePaused=false,wakeAvailable=true;
let state:Snapshot=JSON.parse(localStorage.getItem("test-state") || JSON.stringify(initial));
const ownShelf=Number(new URLSearchParams(location.search).get("shelf")) || undefined;
let events:Events;let fail="";let snapshotFailure="";let next=10;let cancelRelocation=false;let cancelOpening=false;const calls:string[]=[];
const save=()=>localStorage.setItem("test-state",JSON.stringify(state));
let desktop:DesktopView=JSON.parse(localStorage.getItem("test-desktop-layout") || "null")??{layout:{enabled:false,expanded:true,active_shelf:1,collapsed:[],detached:[],page:0,preferences:{edge:"free",auto_hide:false,topmost:true}},entries:[],total:0,warning:null,copying:false,edge_hidden:false};
function publishDesktop(){desktop.entries=desktop.layout.collapsed.slice(desktop.layout.page*5,desktop.layout.page*5+5).map(id=>state.shelves.find(s=>s.id===id)!);desktop.total=desktop.layout.collapsed.length;desktop.catalog=state.shelves.map(({id,name,kind})=>({id,name,kind}));if(!desktop.entries.some(s=>s.id===desktop.presentation?.shelf_id))desktop.presentation={kind:"orb",shelf_id:null};let x=8,y=desktop.presentation?.kind==="capsule"?24:8,width=64,height=64;const horizontal=["top","bottom"].includes(desktop.layout.preferences.edge) || desktop.layout.preferences.edge==="free" && desktop.layout.preferences.flow==="horizontal";const slots=desktop.entries.filter(s=>desktop.presentation?.kind==="orb" || s.id===desktop.presentation?.shelf_id).map(s=>{const mode=s.id===desktop.presentation?.shelf_id?desktop.presentation.kind:"orb",w=mode==="capsule"?320:48,h=48,slot={id:s.id,x,y,width:w,height:h};width=Math.max(width,x+w+8);height=Math.max(height,y+h+(mode==="capsule"?24:8));if(horizontal)x+=w+8;else y+=h+8;return slot;});desktop.geometry={width,height:height+(desktop.total>5?24:0),slots};localStorage.setItem("test-desktop-layout",JSON.stringify(desktop));events?.desktop?.(structuredClone(desktop));}
function syncState(){state=JSON.parse(localStorage.getItem("test-state") || JSON.stringify(state));}
const recycle:{entry:TrashEntry;item?:Item;shelf?:Snapshot["shelves"][number];children?:Item[]}[]=[];
function trashItem(id:number){const item=state.items.find(i=>i.id===id)!;const shelf=state.shelves.find(s=>s.id===item.shelf_id)!;recycle.push({entry:{id,entity:"item",name:item.name,shelf_id:shelf.id,shelf_name:shelf.name,shelf_kind:shelf.kind,path:item.path,removed_at:Date.now()/1000,children:0},item});state.items=state.items.filter(i=>i.id!==id);save();}
let maximized=false;
let duplicateTicket=0,duplicateCanceled=false;
const backend:Backend={
  async waveformPrepare(id){if(new URLSearchParams(location.search).has("trace-waveforms")){const calls=JSON.parse(sessionStorage.getItem("test-waveform-calls")||"[]");sessionStorage.setItem("test-waveform-calls",JSON.stringify([...calls,id]));await new Promise(resolve=>setTimeout(resolve,300));}const values=JSON.parse(localStorage.getItem("test-waveforms")||"{}");if(!values[id])throw Error("合成波形未设置");return values[id];},
  async previewPrepare(id){const delay=Number(new URLSearchParams(location.search).get('preview-delay'));if(delay)await new Promise(resolve=>setTimeout(resolve,delay));const files=JSON.parse(localStorage.getItem('test-previews')||'{}');return files[id]??{kind:'unsupported'};},
  async previewRelease(ticket){localStorage.setItem('test-preview-released',ticket);},
  transfer:{
    roomAvailable:new URLSearchParams(location.search).has("temporary-room"),
    async peers(){return JSON.parse(localStorage.getItem("test-transfer-peers")||"[]");},
    async pair(name,address,fingerprint){transferCalls.push(`pair:${address}`);localStorage.setItem("test-transfer-peers",JSON.stringify([{name,fingerprint}]));},
    async devices(){transferReads.devices++;return new URLSearchParams(location.search).has("nearby")?[{name:"合成接收电脑",address:"127.0.0.1:53317",fingerprint:"a".repeat(64)}]:[];},
    async browserAvailable(){return new URLSearchParams(location.search).has("browser-share");},
    async webDeviceStatus(){
      transferReads.status++;transferReads.inFlight++;
      transferReads.maxInFlight=Math.max(transferReads.maxInFlight,transferReads.inFlight);
      try{
        const delay=Number(new URLSearchParams(location.search).get("status-delay"));
        if(delay)await new Promise(resolve=>setTimeout(resolve,delay));
        return (window as unknown as {testW1Status?:unknown}).testW1Status as import("../src/transferBackend").WebDeviceStatus|null ?? null;
      }finally{transferReads.inFlight--;}
    },
    async webDeviceConnect(){
      transferCalls.push("web-device-connect");
      if(new URLSearchParams(location.search).has("web-wss-error"))throw new Error("WSS 授权拒绝");
      const saved=(window as unknown as {testW1Status?:import("../src/transferBackend").WebDeviceStatus}).testW1Status;
      if(!saved)throw new Error("请先授权");
      const next={...saved,signal_online:true,online_devices:[{id:"18aba838-246f-4d0e-af08-1a27b536932a",name:"Chrome 测试设备"}]};
      (window as unknown as {testW1Status?:unknown}).testW1Status=next;return next;
    },
    async webDeviceClaim(baseUrl,code){
      transferCalls.push("web-device-claim:"+baseUrl+":"+code.slice(0,5));
      if(new URLSearchParams(location.search).has("web-device-error"))throw new Error("服务端未开启或代码已过期");
      const status={device_id:"28560890-e97d-4fab-83c8-937b816d10cd",name:"柠猫 Windows 工作站",endpoint:baseUrl,expires_at:Date.now()+86400000,authorized:true,signal_online:false,online_devices:[]};
      (window as unknown as {testW1Status?:unknown}).testW1Status=status;
      return status;
    },
    async webDeviceDisconnect(){transferCalls.push("web-device-disconnect");(window as unknown as {testW1Status?:unknown}).testW1Status=null;},
    async webDeviceSetReceiving(enabled){transferCalls.push("web-rtc-enabled:"+String(enabled));},
    async webDeviceSignal(message){transferCalls.push("web-rtc-signal:"+message.type+":"+String(message.payload.id)+":"+String(message.payload.accepted??""));webOutboundHandler?.(message);},
    async subscribeWebSignals(callback){webSignalHandler=callback;return()=>{if(webSignalHandler===callback)webSignalHandler=undefined;};},
    async webOffer(shelf,itemId,signal){
      transferCalls.push(`web-rtc-source:${shelf}:${itemId}`);
      if(signal?.aborted)throw Error("文件准备已取消");
      syncState();
      const file=state.items.find(item=>item.shelf_id===shelf&&item.id===itemId);
      if(!file)throw Error("文件引用已失效，无法准备发送");
      if(new URLSearchParams(location.search).has("web-outbox-source-error"))
        throw Error("合成文件源校验失败");
      const bytes=new TextEncoder().encode("Ningmao Windows to browser synthetic source").buffer;
      const sha256=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)))
        .map(x=>x.toString(16).padStart(2,"0")).join("");
      if(signal?.aborted)throw Error("文件准备已取消");
      return {manifest:{id:crypto.randomUUID(),name:file.name,size:bytes.byteLength,
        mime:"text/plain",sha256},bytes};
    },
    async webSourceInfo(shelf,itemId){
      transferCalls.push(`web-preflight:${shelf}:${itemId}`);
      if(new URLSearchParams(location.search).has("web-preflight-error"))throw new Error("文件引用已变化");
      const found=state.items.find(item=>item.id===itemId&&item.shelf_id===shelf);
      if(!found)throw new Error("无法验证当前文件引用");
      return {item_id:itemId,name:found.name,bytes:found.bytes,sha256:"a".repeat(64)};
    },
    async browserSend(shelf,ids,code){transferCalls.push(`browser:${shelf}:${ids.join(",")}:${code.length}`);return new Promise(resolve=>{browserFinish=resolve;});},
    async browserCancel(){transferCalls.push("browser-cancel");browserFinish?.({job_id:18,status:"cancelled"});},
    async view(){return structuredClone(transferView);},
    async receive(shelf,address){transferCalls.push(`receive:${shelf}:${address}`);transferView={...transferView,receiving:true,address:"127.0.0.1:53317",fingerprint:"a".repeat(64),shelf_id:shelf};transferEvents?.changed();},
    async stopReceive(){transferCalls.push("stop-receive");transferView={...transferView,receiving:false,pending:null};transferEvents?.changed();},
    async decide(id,accept){transferCalls.push(`decide:${id}:${accept}`);transferView.pending=null;transferEvents?.changed();},
    async send(shelf,ids,address,fingerprint){transferCalls.push(`send:${shelf}:${ids.join(",")}:${address}:${fingerprint}`);transferView.sending=true;transferEvents?.changed();return new Promise(resolve=>{transferFinish=resolve;});},
    async cancelSend(){transferCalls.push("cancel-send");},
    async subscribe(events){transferEvents=events;return()=>{transferEvents=undefined;};},
  },
  chat:{
    async test(){},
    async config(){return JSON.parse(localStorage.getItem("test-chat-config")||'{"base_url":"","model":"","enabled":false,"has_key":false}');},
    async configure(config){localStorage.setItem("test-chat-config",JSON.stringify({...config,api_key:undefined,has_key:false}));},
    async sessions(){return JSON.parse(localStorage.getItem("test-chat-sessions")||"[]");},
    async messages(id){return JSON.parse(localStorage.getItem(`test-chat-${id}`)||"[]");},
    async create(){const rows=await this.sessions();const id=Date.now();localStorage.setItem("test-chat-sessions",JSON.stringify([...rows,{id,title:"合成接口对话"}]));return id;},
    async remove(id){const rows=await this.sessions();localStorage.setItem("test-chat-sessions",JSON.stringify(rows.filter(row=>row.id!==id)));localStorage.removeItem(`test-chat-${id}`);},
    async send(id,text){if(new URLSearchParams(location.search).has("chat-delay")){chatCalls.push(`send:${id}`);await new Promise<void>(resolve=>{chatPending=resolve;});return;}const rows=await this.messages(id);rows.push({id:rows.length+1,role:"user",content:text,status:"completed"},{id:rows.length+2,role:"assistant",content:`受控接口：${text}`,status:"completed"});localStorage.setItem(`test-chat-${id}`,JSON.stringify(rows));},
    async stop(id){chatCalls.push(`stop:${id}`);chatPending?.();chatPending=undefined;},async subscribe(){return()=>{};},
  },
 async beginDuplicateScan(){duplicateCanceled=false;const ticket=++duplicateTicket;if(new URLSearchParams(location.search).has("duplicates-begin-delay"))await new Promise(resolve=>setTimeout(resolve,400));return ticket;},
 async cancelDuplicateScan(ticket){calls.push("duplicates-cancel:"+ticket);if(ticket===duplicateTicket)duplicateCanceled=true;},
 async analyzeDuplicates(ids,ticket){calls.push("duplicates:"+ids.join(","));if(fail){const message=fail;fail="";throw new Error(message);}const query=new URLSearchParams(location.search);if(query.has("duplicates-delay"))await new Promise(resolve=>setTimeout(resolve,650));if(duplicateCanceled&&ticket===duplicateTicket)throw new Error("比较已取消。");if(query.has("duplicates-empty"))return {same_entity:[],duplicate_contents:[]};return {same_entity:[ids.slice(0,2)],duplicate_contents:[[ids.slice(0,2),ids.slice(2,3)]]};},
 async searchMetadata(query,kind,source,status){
   calls.push("search:"+query);syncState();
   if(fail){const message=fail;fail="";throw new Error(message);}
   const terms=query.trim().toLowerCase().split(/\s+/),groups=new Map<string,SearchHit>();
   const allowed=state.items.filter(i=>(!ownShelf||i.shelf_id===ownShelf)&&(source==="all"||state.shelves.find(s=>s.id===i.shelf_id)?.kind===source));
   const groupsByKind:Record<string,string[]>={image:["png","jpg","jpeg","webp","gif","bmp","tif","tiff","avif","heic","svg"],video:["mp4","mov","mkv","avi","webm","m4v","mpg","mpeg"],audio:["mp3","wav","flac","m4a","aac","ogg","opus"],document:["pdf","doc","docx","xls","xlsx","ppt","pptx","txt","md","rtf","odt","ods","odp","csv"]};
   for(const item of allowed){
     if((kind!=="all"&&!(groupsByKind[kind]?.includes(item.kind)??item.kind===kind))||(status!=="all"&&item.status!==status)||!terms.every(t=>item.name.toLowerCase().includes(t)||item.tags.join(" ").toLowerCase().includes(t)))continue;
     if(groups.has(item.path))continue;
     groups.set(item.path,{name:item.name,kind:item.kind,status:item.status,match_kind:terms.every(t=>item.name.toLowerCase().includes(t))?"name":"tag",references:allowed.filter(i=>i.path===item.path).map(i=>({item_id:i.id,shelf_id:i.shelf_id,shelf_name:state.shelves.find(s=>s.id===i.shelf_id)!.name}))});
   }
   if(query==="slow"&&new URLSearchParams(location.search).has("search-delay"))await new Promise(resolve=>setTimeout(resolve,650));
   calls.push("search-done:"+query);return {hits:[...groups.values()].sort((a,b)=>a.name.localeCompare(b.name)).slice(0,50),truncated:groups.size>50};
 },
 async focusSearchResult(shelf_id,item_id){syncState();if(!state.items.some(i=>i.id===item_id&&i.shelf_id===shelf_id)||ownShelf&&shelf_id!==ownShelf)throw new Error("结果已变化");calls.push(`search-focus:${shelf_id}:${item_id}`);desktop.layout.active_shelf=shelf_id;events.focus?.({shelf_id,item_id});publishDesktop();},
 async recoverWindows(){calls.push("recover-windows");return 0;},
 async wakeShortcutState(){return {config:{...wakeConfig},active:wakeAvailable&&wakeConfig.enabled&&!wakePaused,paused:wakePaused,warning:null};},
 async wakeShortcutConfigure(config){calls.push("wake-configure:"+config.accelerator);if(fail){const message=fail;fail="";if(new URLSearchParams(location.search).has("wake-inactive-after-failure"))wakeAvailable=false;throw new Error(message);}wakeConfig={...config};localStorage.setItem("test-wake-shortcut",JSON.stringify(config));return backend.wakeShortcutState!();},
 async wakeShortcutPause(paused){wakePaused=paused;calls.push("wake-pause:"+paused);return backend.wakeShortcutState!();},
 async windowState(){return maximized;},async windowAction(action){calls.push("window:"+action);if(action==="toggle-maximize")maximized=!maximized;return maximized;},
 async removeReferences(ids){ids.forEach(id=>{calls.push("remove:"+id);trashItem(id);});},async recycleActivity(){return [];},
 async trashEntries(filter){return structuredClone(recycle.filter(r=>filter===null||r.entry.shelf_id===filter).map(r=>r.entry));},
 async trashShelf(id){calls.push("trash-shelf:"+id);const shelf=state.shelves.find(s=>s.id===id)!;recycle.push({entry:{id,entity:"shelf",name:shelf.name,shelf_id:id,shelf_name:shelf.name,shelf_kind:shelf.kind,path:shelf.root,removed_at:Date.now()/1000,children:state.items.filter(i=>i.shelf_id===id).length},shelf,children:state.items.filter(i=>i.shelf_id===id)});state.shelves=state.shelves.filter(s=>s.id!==id);state.items=state.items.filter(i=>i.shelf_id!==id);desktop.layout.collapsed=desktop.layout.collapsed.filter(i=>i!==id);if(desktop.layout.active_shelf===id)desktop.layout.active_shelf=state.shelves[0]?.id??0;save();publishDesktop();events.changed?.();},
 async restoreTrash(entity,id){const index=recycle.findIndex(r=>r.entry.entity===entity&&r.entry.id===id);const row=recycle[index];if(!row)throw new Error("回收记录不存在");if(row.item)state.items.push(row.item);if(row.shelf){state.shelves.push(row.shelf);state.items.push(...row.children??[]);if(!desktop.layout.active_shelf)desktop.layout.active_shelf=id;}recycle.splice(index,1);save();publishDesktop();events.changed?.();},
 async purgeTrash(entity,id){const index=recycle.findIndex(r=>r.entry.entity===entity&&r.entry.id===id);if(index>=0)recycle.splice(index,1);return true;},
 async planSystemRecycle(ids){return {ticket:"synthetic-only",items:state.items.filter(i=>ids.includes(i.id)).map(i=>({id:i.id,name:i.name,path:i.path,other_references:0,shelf_kind:"persistent"}))};},
 async executeSystemRecycle(){return [{id:1,status:"cancelled",message:"合成对照：用户取消，文件及引用保留。"}];},
 async cancelSystemRecycle(){calls.push("cancel-system-recycle");},
  async desktopPresent(id,kind){if(desktop.native_dragging)throw new Error("正在投放，形态保持固定。");if(!desktop.entries.some(s=>s.id===id))throw new Error("入口目标已变化");desktop.presentation={kind,shelf_id:kind==="orb"?null:id};publishDesktop();},
  async desktopPeek(id){const shelf=state.shelves.find(s=>s.id===id)!;const items=state.items.filter(i=>i.shelf_id===id);return {shelf:{id,name:shelf.name,kind:shelf.kind},total:items.length,items:await Promise.all(items.slice(-3).reverse().map(async i=>({id:i.id,name:i.name,kind:i.kind,status:i.status,thumbnail:await backend.thumbnail(i.id)})))};},
  async managerOpen(){calls.push("manager-open");},async managementSnapshot(){calls.push("management-snapshot");syncState();return structuredClone(state);},
  async tagReferences(ids,tag,remove){if(fail){const message=fail;fail="";throw new Error(message);}for(const id of ids){const value=state.items.find(i=>i.id===id)!;value.tags=remove?value.tags.filter(t=>t!==tag):[...new Set([...value.tags,tag])];}save();return ids.length;},
  async desktopConfigure(preferences){calls.push(`configure:${preferences.edge}:${preferences.auto_hide}:${preferences.topmost}`);desktop.layout.preferences=preferences;const saved=!new URLSearchParams(location.search).has("readonly-layout");if(!saved)desktop.warning="布局文件只读；本次更改仅临时生效。";publishDesktop();return saved;},
  async desktopHover(inside){calls.push("entry-hover:"+inside);if(inside && desktop.edge_hidden){desktop.edge_hidden=false;publishDesktop();}},
  async createShelf(name,session){if(fail){const message=fail;fail="";throw new Error(message);}name=name.trim();if(!name || state.shelves.some(s=>s.name===name))throw new Error("文件架名称为空或已存在。");const id=Math.max(3,...state.shelves.map(s=>s.id))+1;state.shelves.push({id,name,kind:session?"session":"persistent",root:null,available:true});save();return id;},
  async renameShelf(id,name){if(fail){const message=fail;fail="";throw new Error(message);}state.shelves.find(s=>s.id===id)!.name=name;save();publishDesktop();events.changed?.();},
  async copyReferences(target,ids){calls.push(`references:${target}:${ids.join(",")}`);let added=0;for(const id of ids){const value=state.items.find(i=>i.id===id)!;if(!state.items.some(i=>i.shelf_id===target && i.path===value.path)){state.items.push({...structuredClone(value),id:next++,shelf_id:target});added++;}}save();return added;},
  async desktopState(){desktop.catalog=state.shelves.map(({id,name,kind})=>({id,name,kind}));return structuredClone(desktop);},async desktopSelect(id){if(ownShelf)throw new Error("独立窗口的文件架不可在主窗切换");desktop.layout.active_shelf=id;publishDesktop();},
  async desktopDetach(id){if(fail){const message=fail;fail="";throw new Error(message);}calls.push("detach:"+id);desktop.layout.detached??=[];if(!desktop.layout.detached.some(w=>w.shelf_id===id)){if(desktop.layout.detached.length>=9)throw new Error("最多打开9个子窗口");const number=Array.from({length:9},(_,i)=>i+1).find(n=>!desktop.layout.detached!.some(w=>w.number===n));desktop.layout.detached.push({shelf_id:id,number,visible:true,topmost:false});}publishDesktop();events.changed?.();},
  async desktopMerge(id){if(fail){const message=fail;fail="";throw new Error(message);}calls.push("merge:"+id);desktop.layout.detached=desktop.layout.detached?.filter(s=>s.shelf_id!==id);publishDesktop();events.changed?.();},
  async desktopCollapse(id){calls.push("collapse:"+id);desktop.layout.enabled=true;desktop.layout.expanded=false;desktop.layout.active_shelf=id;if(!desktop.layout.collapsed.includes(id))desktop.layout.collapsed.push(id);publishDesktop();},
  async desktopCollect(id,action,itemId){calls.push(`collect:${action}:${id}${itemId===undefined?"":":"+itemId}`);await backend.desktopPresent(id,"orb");await backend.desktopOpen(id);},
  async desktopOpen(id){calls.push("expand:"+id);if(!desktop.layout.detached?.some(s=>s.shelf_id===id)){desktop.layout.expanded=true;desktop.layout.active_shelf=id;events.activate?.(id);}publishDesktop();},
  async desktopPage(delta){desktop.layout.page+=delta;publishDesktop();},async desktopMove(){calls.push("move-entry");},async desktopDisable(){calls.push("disable-entry");},
  async snapshot(){if(snapshotFailure){const message=snapshotFailure;snapshotFailure="";throw new Error(message);}syncState();const shelves=state.shelves.filter(s=>ownShelf?s.id===ownShelf:true),allowed=new Set(shelves.map(s=>s.id));return structuredClone({shelves,items:state.items.filter(i=>allowed.has(i.shelf_id)),jobs:state.jobs.filter(j=>!ownShelf || j.shelf_id===ownShelf)});},
  async saveClipboardImage(){calls.push("clipboard-image");return "SYNTHETIC/粘贴图片.png";},
  async clipboardFiles(){calls.push("clipboard-files");return new URLSearchParams(location.search).has("clipboard-empty")?[]:["SYNTHETIC/剪贴板文件.txt"];},
  async chooseFiles(){calls.push("choose-files");return new URLSearchParams(location.search).has("chooser-cancel")?[]:["SYNTHETIC/新增文件.txt"];},
  async exportDataBackup(){calls.push("backup-export");return !new URLSearchParams(location.search).has("cancel-backup");},
  async scheduleDataRestore(){calls.push("backup-restore-scheduled");return true;},
  async chooseFolder(){if(!state.shelves.some(s=>s.id===3))state.shelves.push({id:3,name:"测试绑定目录",kind:"bound",root:"SYNTHETIC/target",available:true});save();return 3;},
  async importPaths(shelf,paths){
    calls.push("import:"+shelf+":"+paths.length);
    if(fail){const message=fail;fail="";throw new Error(message);}
    if(shelf!==3){for(const path of paths)state.items.push(item(next++,path.split("/").pop()!,shelf));save();return {added:paths.length,job_id:null,errors:[]};}
    const early=new URLSearchParams(location.search).get("finish-before-import-return");
    if(early && ["failed","completed","cancelled"].includes(early)) {
      const message=early==="failed"?"复制有错误；已完成 0/1 项，来源保留。合成目录被占用。":early==="cancelled"?"已取消；已完成 0/1 项，来源保留。":"复制完成；已完成 1/1 项，来源保留。";
      state.jobs=[{id:1,shelf_id:shelf,status:early,message,staging:null}];save();events.finished(message);
      return {added:0,job_id:1,errors:[]};
    }
    const job={id:1,shelf_id:shelf,status:"copying",message:"复制合成测试文件",staging:null};state.jobs=[job];save();
    setTimeout(()=>events.progress({job_id:1,name:"新增文件.txt",file_index:1,file_count:1,bytes:500,total:1000}),300);
    return {added:0,job_id:1,errors:[]};
  },
  async remove(id){calls.push("remove:"+id);trashItem(id);},
  async open(id){calls.push("open:"+id);if(cancelOpening){cancelOpening=false;return false;}if(fail){const message=fail;fail="";throw new Error(message);}return true;},
  async relocate(id,directory){
    calls.push("relocate:"+id+":"+directory);
    if(cancelRelocation){cancelRelocation=false;return false;}
    if(fail){const message=fail;fail="";throw new Error(message);}
    const value=state.items.find(i=>i.id===id)!;
    value.name=directory?"已重新定位的文件夹":value.name.endsWith(".png")?"已重新定位.png":"已重新定位.txt";
    value.path="SYNTHETIC/重新定位/"+value.name;value.kind=directory?"folder":value.name.endsWith(".png")?"png":"txt";value.status="normal";
    save();return true;
  },
  async tags(id,tags){state.items.find(i=>i.id===id)!.tags=tags;save();},
  async reorder(shelf,ids){calls.push("reorder:"+shelf);const rest=state.items.filter(i=>i.shelf_id!==shelf);state.items=[...rest,...ids.map(id=>state.items.find(i=>i.id===id)!)];save();},
  async thumbnail(id){const value=state.items.find(i=>i.id===id)!;if(value.kind!=="png")return null;if(new URLSearchParams(location.search).has("count-thumbnails"))sessionStorage.setItem("test-thumbnail-count",String(Number(sessionStorage.getItem("test-thumbnail-count")??0)+1));const canvas=document.createElement("canvas");canvas.width=canvas.height=1;const context=canvas.getContext("2d")!;context.fillStyle=value.path.includes("重新定位")?"#2563eb":"#dc2626";context.fillRect(0,0,1,1);return canvas.toDataURL();},async drag(ids){calls.push("drag:"+ids.join(","));if(fail){const message=fail;fail="";throw new Error(message);}},
  async reveal(){},async cancel(id){calls.push("cancel:"+id);if(new URLSearchParams(location.search).has("pending-cancel"))return;state.jobs[0].status="cancelled";state.jobs[0].message="已取消，来源保留";save();events.finished("已取消，来源保留");},
  async topmost(){return true;},async quit(){calls.push("quit");},
  async subscribe(value){events=value;const storage=(event:StorageEvent)=>{if(event.key==="test-state"){syncState();events.changed?.();}if(event.key==="test-desktop-layout"){desktop=JSON.parse(event.newValue!);events.desktop?.(structuredClone(desktop));events.changed?.();}};window.addEventListener("storage",storage);return()=>window.removeEventListener("storage",storage);},
};
declare global { interface Window { testHarness:{openShelf:(id:number)=>Promise<void>;requestCollapse:()=>void;collect:(shelf_id:number,action:"add"|"paste"|"locate",item_id?:number)=>void;notifyCopying:(active:boolean)=>void;notifyProgress:(p:Progress)=>void;nativeDrag:(active:boolean,id?:number)=>void;notifyFinished:(message:string)=>void;foldEntry:()=>void;notifyMetadata:()=>void;drop:(paths:string[])=>void;hover:(active:boolean)=>void;offline:(id:number)=>void;fail:(message:string)=>void;failNextSnapshot:(message:string)=>void;missing:(id:number)=>void;image:(id:number)=>void;tags:(id:number,tags:string[])=>Promise<void>;cancelRelocation:()=>void;cancelOpening:()=>void;calls:()=>string[];complete:()=>void} } }
window.testHarness={
  openShelf:id=>backend.desktopOpen(id),requestCollapse:()=>events.collapse?.(),
  notifyCopying:active=>{desktop.copying=active;publishDesktop();},
  notifyProgress:p=>events.progress(p),
  nativeDrag:(active,id)=>{desktop.native_dragging=active;desktop.drag_target=active?id??1:null;publishDesktop();},
  notifyFinished:message=>events.finished(message),
  foldEntry:()=>{desktop.edge_hidden=true;publishDesktop();},
  collect:(shelf_id,action,item_id)=>events.collect?.(action==="locate"?{shelf_id,action,item_id:item_id!}:{shelf_id,action}),
  notifyMetadata:()=>events.metadata?.(),
  drop:paths=>events.drop(paths),fail:message=>{fail=message;},
  hover:active=>events.hover(active),offline:id=>{state.shelves.find(s=>s.id===id)!.available=false;save();},
  missing:id=>{state.items.find(i=>i.id===id)!.status="missing";save();},
  image:id=>{const value=state.items.find(i=>i.id===id)!;value.name="Alpha.png";value.path="SYNTHETIC/Alpha.png";value.kind="png";save();},
  cancelRelocation:()=>{cancelRelocation=true;},
  cancelOpening:()=>{cancelOpening=true;},
  tags:(id,tags)=>backend.tags(id,tags),
  failNextSnapshot:message=>{snapshotFailure=message;},
  calls:()=>calls,
  complete:()=>{state.items.push(item(next++,"新增文件 (1).txt",3));state.jobs[0].status="completed";state.jobs[0].message="复制完成；来源保留";save();events.finished(state.jobs[0].message);},
};
if(new URLSearchParams(location.search).has("desktop-entry")){const count=Math.max(1,Math.min(8,Number(new URLSearchParams(location.search).get("count")) || 7));state.shelves=state.shelves.slice(0,count);for(let id=3;id<=count;id++)state.shelves.push({id,name:`项目 ${id}`,kind:"persistent",root:null,available:true});desktop.layout.enabled=true;desktop.layout.collapsed=state.shelves.map(s=>s.id);publishDesktop();}
if(new URLSearchParams(location.search).has("edge")){desktop.edge_hidden=true;desktop.layout.preferences={edge:"right",auto_hide:true,topmost:true};}
// Browser contract adapter; transactional safety is checked against real SQLite in organize_history.rs.
type MetadataImage={shelves:Snapshot["shelves"];items:Item[];recycle:typeof recycle};
type HistoryEntry={before:MetadataImage;after:MetadataImage;label:string;shelf:number};
type TestHistory={capacity:number;cursor:number;steps:HistoryEntry[]};
const historyKey="test-organize-history";
const readHistory=():TestHistory=>JSON.parse(localStorage.getItem(historyKey)||'{"capacity":100,"cursor":0,"steps":[]}');
const metadataImage=():MetadataImage=>structuredClone({shelves:state.shelves,items:state.items,recycle});
let historyDepth=0;
for(const [method,label] of Object.entries({createShelf:"新建文件架",renameShelf:"重命名文件架",import:"添加引用",copyReferences:"跨架添加引用",remove:"移除引用",removeReferences:"移除引用",tags:"修改标签",tagReferences:"批量修改标签",reorder:"调整手动顺序",trashShelf:"回收文件架",restoreTrash:"恢复回收记录"})){
  const methods=backend as unknown as Record<string,(...args:unknown[])=>Promise<unknown>>;
  const original=methods[method];if(!original)continue;
  methods[method]=async(...args)=>{
    if(historyDepth)return original(...args);
    syncState();const before=metadataImage();historyDepth++;
    try{
      const result=await original(...args),after=metadataImage();
      if(JSON.stringify(before)!==JSON.stringify(after)){
        const history=readHistory();history.steps=history.steps.slice(0,history.cursor);
        const changedShelf=after.shelves.find(row=>JSON.stringify(row)!==JSON.stringify(before.shelves.find(old=>old.id===row.id)))?.id;
        const changedItem=after.items.find(row=>JSON.stringify(row)!==JSON.stringify(before.items.find(old=>old.id===row.id)))??before.items.find(row=>!after.items.some(current=>current.id===row.id));
        const shelf=changedShelf??changedItem?.shelf_id??(Number(args[0])||1);
        history.steps.push({before,after,label,shelf});history.steps=history.steps.slice(-history.capacity);history.cursor=history.steps.length;
        localStorage.setItem(historyKey,JSON.stringify(history));events?.changed?.();
      }
      return result;
    }finally{historyDepth--;}
  };
}
backend.historyState=async()=>{const h=readHistory();return {capacity:h.capacity,undo:h.steps[h.cursor-1]?.label??null,redo:h.steps[h.cursor]?.label??null};};
backend.historyCapacity=async capacity=>{if(!Number.isInteger(capacity)||capacity<1||capacity>1000)throw Error("历史容量需为1至1000步");const h=readHistory();const dropped=Math.max(0,h.steps.length-capacity);h.steps=h.steps.slice(dropped);h.cursor=Math.max(0,h.cursor-dropped);h.capacity=capacity;localStorage.setItem(historyKey,JSON.stringify(h));return backend.historyState!();};
backend.historyApply=async redo=>{
  const h=readHistory(),entry=h.steps[redo?h.cursor:h.cursor-1];if(!entry)throw Error("没有可恢复的整理操作");
  const image=structuredClone(redo?entry.after:entry.before);state.shelves=image.shelves;state.items=image.items;recycle.splice(0,recycle.length,...image.recycle);save();h.cursor+=redo?1:-1;localStorage.setItem(historyKey,JSON.stringify(h));
  const id=state.shelves.some(s=>s.id===entry.shelf)?entry.shelf:state.shelves[0]?.id??0;if(id)await backend.desktopOpen(id);events?.changed?.();return {shelf_id:id,label:entry.label};
};
createRoot(document.getElementById("root")!).render(new URLSearchParams(location.search).has("desktop-entry")?<DesktopEntry backend={backend}/>:new URLSearchParams(location.search).has("manager")?<Manager backend={backend}/>:<App backend={backend} native={true} detachedShelfId={ownShelf}/>);

declare global { interface Window {
  verifyDesktopWebSource: (mode: "valid" | "bad-hash" | "bad-chunk") => Promise<{
    calls: string[];
    content: string | null;
    digest: string | null;
    error: string | null;
  }>;
} }
window.verifyDesktopWebSource = async mode => {
  const content = "合成 W3 文件源 · Ningmao bridge";
  const bytes = new TextEncoder().encode(content);
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)))
    .map(v => v.toString(16).padStart(2, "0")).join("");
  const encoded = btoa(Array.from(bytes, v => String.fromCharCode(v)).join(""));
  const calls: string[] = [];
  let ticket = "";
  mockIPC((command, args) => {
    calls.push(command);
    if (command === "web_transfer_prepare") {
      ticket = String((args as {ticket: string}).ticket);
      return {
        ticket, item_id: 5, name: "synthetic.txt",
        bytes: bytes.length, sha256: mode === "bad-hash" ? "0".repeat(64) : digest,
        mime: "application/octet-stream", expires_in_seconds: 600
      };
    }
    if (command === "web_transfer_read_chunk") {
      return {
        offset: 0, bytes: mode === "bad-chunk" ? bytes.length + 1 : bytes.length,
        data_base64: encoded, eof: true
      };
    }
    if (command === "web_transfer_release") return null;
    throw new Error("Unexpected IPC command: " + command);
  });
  try {
    const offer = await buildDesktopWebRTCOffer(3, 5);
    return {
      calls,
      content: new TextDecoder().decode(offer.bytes),
      digest: offer.manifest.sha256,
      error: null
    };
  } catch (error) {
    return {calls, content: null, digest: null, error: String(error)};
  } finally {
    clearMocks();
  }
};

declare global {interface Window {
  verifyDesktopWebReceive: (mode:"valid"|"bad-hash"|"bad-ack"|"cancel") => Promise<{
    calls:string[];
    receipt:string|null;
    error:string|null;
  }>;
}}
window.verifyDesktopWebReceive=async mode=>{
  const content="安全保存测试：柠猫 Windows 本机绑定目录";
  const bytes=new TextEncoder().encode(content).buffer;
  const digest=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)))
    .map(v=>v.toString(16).padStart(2,"0")).join("");
  const calls:string[]=[];
  const controller=new AbortController();
  let ticket="";
  mockIPC((cmd,args)=>{
    calls.push(cmd);
    if(cmd==="web_receive_prepare"){
      ticket=String((args as {ticket:string}).ticket);
      return {ticket,job_id:31,bytes:bytes.byteLength,expires_in_seconds:600};
    }
    if(cmd==="web_receive_append"){
      if(mode==="cancel")controller.abort();
      const raw=args as {offset:number;dataBase64:string};
      const actual=atob(raw.dataBase64).length;
      return {received:raw.offset+actual+(mode==="bad-ack"?1:0),total:bytes.byteLength};
    }
    if(cmd==="web_receive_finish")return {job_id:31,file_name:"synthetic.txt",bytes:bytes.byteLength,status:"completed"};
    if(cmd==="web_receive_abort")return null;
    throw new Error("Unexpected receive command "+cmd);
  });
  try{
    const result=await saveAcceptedWebFile(2,{
      manifest:{id:crypto.randomUUID(),name:"synthetic.txt",size:bytes.byteLength,
        mime:"text/plain",sha256:mode==="bad-hash"?"0".repeat(64):digest},bytes
    },controller.signal);
    return {calls,receipt:result.status,error:null};
  }catch(error){return {calls,receipt:null,error:String(error)};}
  finally{clearMocks();}
};
