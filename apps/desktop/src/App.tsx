import {AudioWaveform} from "./components/AudioWaveform";
import {invoke} from "@tauri-apps/api/core";
import {DraftScope,readDraft,saveDraft,clearDraft} from "./drafts";
import {HistoryCapacity} from "./components/HistoryCapacity";
import {FilePreview} from "./components/FilePreview";
import {shapeShelf,stopShelfMotion} from "./orb/shelfMotion";
import {WindowControls} from "./components/WindowControls";
import {GlobalSearch,openGlobalSearch} from "./components/GlobalSearch";
import type {TransferMode,TransferSelection} from "./components/TransferPanel";
import {SystemRecycle} from "./components/SystemRecycle";
import {RecycleDrawer} from "./components/RecycleDrawer";
import {ScrollActivity} from "./components/ScrollActivity";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { DndContext, DragOverlay, KeyboardSensor, PointerSensor, closestCenter, pointerWithin, useSensor, useSensors, type CollisionDetection } from "@dnd-kit/core";
import { SortableContext, rectSortingStrategy, sortableKeyboardCoordinates, useSortable, arrayMove } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useVirtualizer } from "@tanstack/react-virtual";
import { CopyPlus, PanelsTopLeft, Archive, Trash2, Check, ChevronDown, ClipboardPaste, Eye, File, FileArchive, FileImage, FileText, FileVideo, Folder, FolderPlus, GripVertical, Grid2X2, List, MoreHorizontal, Pin, Pencil, Undo2, Redo2, Plus, RefreshCw, Search, Send, Star, X } from "lucide-react";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { Badge } from "./components/ui/badge";
import { DropdownMenu } from "radix-ui";
import { useWindowDrag } from "./orb/useWindowDrag";
import { ShelfMenu } from "./components/ShelfMenu";
import { ContextMenu, ContextMenuTrigger, ContextMenuContent, ContextMenuItem, ContextMenuSeparator } from "./components/ui/context-menu";
import { Sheet, SheetClose, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "./components/ui/sheet";
import type { Backend, CatalogShelf, DesktopView, DuplicateReport, Item, Progress, Snapshot } from "./backend";
import { applyTheme,defaultView,observeTheme,readTheme,readViewMemory,themes,writeTheme,writeShelfView,type ShelfView,type Theme } from "./preferences";
import { isSortMode,sortItems,sortOptions } from "./sorting";
import {ShelfFace} from "./orb/ShelfFace";
import { defaultFilters,filterItems,type ShelfFilters } from "./filters";
import {cachedThumbnail,documents,images,mayPrefetch,queueThumbnail,thumbnailKinds,videos} from "./thumbnails";

const collision: CollisionDetection = args => { const hits=pointerWithin(args); return hits.length ? hits : closestCenter(args); };
const ChatPanel=lazy(()=>import("./components/ChatPanel").then(module=>({default:module.ChatPanel})));
const TransferPanel=lazy(()=>import("./components/TransferPanel").then(module=>({default:module.TransferPanel})));
const blank: Snapshot={shelves:[],items:[],jobs:[]};
const activeStatus=(s:string) => ["queued","copying"].includes(s);
const sizes=(n:number) => n>=1024*1024 ? `${(n/1024/1024).toFixed(1)} MB` : n>=1024 ? `${(n/1024).toFixed(1)} KB` : `${n} B`;
const states: Record<string,string>={ normal:"正常",missing:"引用失效",unreadable:"无法读取",unsupported:"不支持的链接" };
const jobStates: Record<string,string>={queued:"等待中",copying:"进行中",completed:"已完成",partial:"部分完成",failed:"失败",cancelled:"已取消",interrupted:"上次中断"};
const archiveKinds = new Set(["zip","rar","7z","tar","gz"]);
const textKinds = new Set(["txt","md","log","csv","json"]);
function fileGlyph(kind:string) {
  if(kind==="folder")return {Icon:Folder,tone:"folder"};
  if(images.includes(kind))return {Icon:FileImage,tone:"image"};
  if(videos.includes(kind))return {Icon:FileVideo,tone:"video"};
  if(archiveKinds.has(kind))return {Icon:FileArchive,tone:"archive"};
  if(textKinds.has(kind)||documents.includes(kind))return {Icon:FileText,tone:"text"};
  return {Icon:File,tone:"file"};
}
function Thumb({item,backend,paused=false,selected=false,size=80}:{item:Item;backend:Backend;paused?:boolean;selected?:boolean;size?:number}) {
  const [result,setResult]=useState<{item:Item;url:string|null}|null>(null);
  const host=useRef<HTMLDivElement>(null);
  const priority=useRef(0);priority.current=selected?2:item.tags.includes("精选")?1:0;
  const thumb=cachedThumbnail(item)??(result?.item===item?result.url:null);
  useEffect(() => {
    if(paused||item.status!=="normal"||!thumbnailKinds.has(item.kind)||cachedThumbnail(item)!==undefined)return;
    let controller:AbortController|null=null;
    const observer=new IntersectionObserver(entries=>{
      if(!entries[entries.length-1]?.isIntersecting){controller?.abort();controller=null;return;}
      if(controller)return;
      const request=controller=new AbortController();
      void queueThumbnail(backend,item,request.signal,false,()=>priority.current).then(url=>{if(!request.signal.aborted&&url){setResult({item,url});observer.disconnect();}}).catch(()=>{});
    },{root:host.current?.closest(".file-scroll")??null});
    if(host.current)observer.observe(host.current);
    return ()=>{observer.disconnect();controller?.abort();};
  },[backend,item,paused]);
  const {Icon,tone}=fileGlyph(item.kind);
  return <div ref={host} className="thumb" style={{width:size,height:size}}>
    {thumb ? <img className="asset-thumbnail" src={thumb} alt="" decoding="async"/> :
      <span className="file-kind-glyph" data-tone={tone} aria-hidden="true"><Icon size={Math.round(size*.48)} strokeWidth={1.65}/></span>}
  </div>;
}
type SelectionKeys={ctrlKey?:boolean;metaKey?:boolean;shiftKey?:boolean};
function Asset({item,backend,paused,selected,list,size,disabled,select,inspect,open,drag,tag,remove}:{item:Item;backend:Backend;paused:boolean;selected:boolean;list:boolean;size:number;disabled:boolean;select:(keys:SelectionKeys)=>void;inspect:()=>void;open:()=>void;drag:()=>void;tag:()=>void;remove:()=>void;bound:boolean}) {
  const sortable=useSortable({id:item.id,disabled});
  const press=useRef<{x:number;y:number}|null>(null),nativeDrag=useRef(false);
  return <ContextMenu><ContextMenuTrigger asChild><div ref={sortable.setNodeRef} data-item-id={item.id}
    className={`asset ${list?"asset-row":"asset-grid"} ${selected?"selected":""} ${sortable.isDragging?"dragging":""}`}
    style={{transform:CSS.Transform.toString(sortable.transform),transition:sortable.transition}}>
    <button ref={sortable.setActivatorNodeRef} className="drag-handle" disabled={disabled} aria-label={`调整 ${item.name} 顺序`} {...sortable.attributes} {...sortable.listeners}><GripVertical size={15}/></button>
    <button className="asset-select" aria-label={`选择 ${item.name}`} aria-pressed={selected} draggable={false} aria-description={item.status==="normal"?"拖动以复制；六点手柄调整顺序":undefined}
      onDragStart={e=>e.preventDefault()}
      onPointerDown={e=>{nativeDrag.current=false;press.current=null;if(e.button===0 && e.pointerType==="mouse" && item.status==="normal"){press.current={x:e.clientX,y:e.clientY};e.currentTarget.setPointerCapture(e.pointerId);}}}
      onPointerMove={e=>{const start=press.current;if(!(e.buttons&1)){press.current=null;return;}if(start && Math.hypot(e.clientX-start.x,e.clientY-start.y)>=6){press.current=null;nativeDrag.current=true;e.preventDefault();if(e.currentTarget.hasPointerCapture(e.pointerId))e.currentTarget.releasePointerCapture(e.pointerId);drag();}}}
      onPointerUp={()=>{press.current=null;}} onPointerCancel={()=>{press.current=null;}} onLostPointerCapture={()=>{press.current=null;}}
      onClick={e=>{if(nativeDrag.current){e.preventDefault();e.stopPropagation();}else select(e);}} onDoubleClick={()=>{if(!nativeDrag.current)open();}} onKeyDown={e=>{if(e.key==="Enter"){e.preventDefault();if(!e.repeat)open();}}}>
      {["wav","mp3","m4a","aac","ogg","flac"].includes(item.kind)?<div className="thumb audio-placeholder" style={{width:list?30:size,height:list?30:size}}/>:<Thumb item={item} backend={backend} paused={paused} selected={selected} size={list?30:size}/>}<span className="asset-name" aria-description={item.name}>{item.name}</span>
      <span className="asset-meta">{item.status!=="normal" ? states[item.status] : item.kind.toUpperCase()}{item.tags.includes("精选") && <Star size={12}/>}</span>
      {list && <span className="asset-bytes">{sizes(item.bytes)}</span>}
    </button>
    {["wav","mp3","m4a","aac","ogg","flac"].includes(item.kind)&&item.status==="normal"&&<AudioWaveform item={item} backend={backend} compact paused={paused} selected={selected} onActivate={()=>select({})}/>}
  </div></ContextMenuTrigger><ContextMenuContent>
    <ContextMenuItem onSelect={open}>用系统默认程序打开</ContextMenuItem>
    <ContextMenuItem onSelect={inspect}>文件详情与预览</ContextMenuItem>
    <ContextMenuItem onSelect={tag}>{item.tags.includes("精选")?"移除精选标签":"标记精选"}</ContextMenuItem>
    <ContextMenuSeparator/><ContextMenuItem disabled={item.status!=="normal"} onSelect={()=>void backend.reveal(item.id).catch(()=>{})}>在资源管理器中定位</ContextMenuItem>
    <ContextMenuItem onSelect={remove}>移入柠猫回收站（保留原文件）</ContextMenuItem>
  </ContextMenuContent></ContextMenu>;
}
function VirtualFiles(props:{items:Item[];backend:Backend;paused:boolean;selected:number[];list:boolean;size:number;disabled:boolean;select:(id:number,keys:SelectionKeys)=>void;marquee:(ids:number[])=>void;inspect:(id:number)=>void;open:(id:number)=>void;drag:(id:number)=>void;tag:(item:Item)=>void;remove:(id:number)=>void;bound:boolean;revealItem:number|null;revealed:()=>void}) {
  const scroll=useRef<HTMLDivElement>(null),space=useRef<HTMLDivElement>(null),frame=useRef(0);
  const [width,setWidth]=useState(600);
  const [box,setBox]=useState<{left:number;top:number;width:number;height:number}|null>(null);
  const gesture=useRef<{x:number;y:number;initialX:number;initialY:number;clientX:number;clientY:number;base:number[];mode:"replace"|"add"|"toggle";moved:boolean}|null>(null);
  useEffect(()=>{ const observer=new ResizeObserver(entries=>setWidth(entries[0].contentRect.width)); if(scroll.current) observer.observe(scroll.current); return ()=>observer.disconnect(); },[]);
  const columns=props.list?1:Math.max(1,Math.floor(width/(props.size+40)));
  const rowHeight=props.list?44:props.size+80;
  const virtual=useVirtualizer({count:Math.ceil(props.items.length/columns),getScrollElement:()=>scroll.current,estimateSize:()=>rowHeight,overscan:2,useFlushSync:false});
  const nextRow=virtual.range?virtual.range.endIndex+1:null;
  useEffect(()=>{
    if(props.paused||virtual.isScrolling||nextRow===null)return;
    const items=props.items.slice(nextRow*columns,(nextRow+1)*columns).filter(item=>item.status==="normal"&&images.includes(item.kind)).sort((first,second)=>Number(second.tags.includes("精选"))-Number(first.tags.includes("精选")));
    if(!items.length)return;
    const controller=new AbortController();
    let idle:number|undefined,remaining=3,timer:number;
    const preload=()=>{
      if(controller.signal.aborted||document.hidden)return;
      if(!mayPrefetch()){if(remaining-->0)timer=window.setTimeout(schedule,250);return;}
      void (async()=>{for(const item of items){if(!mayPrefetch()||controller.signal.aborted)break;await queueThumbnail(props.backend,item,controller.signal,true);}})().catch(()=>{});
    };
    const schedule=()=>{if(typeof requestIdleCallback==="function")idle=requestIdleCallback(deadline=>{if(deadline.timeRemaining()>4)preload();});else preload();};
    const stop=()=>{controller.abort();clearTimeout(timer);if(idle!==undefined)cancelIdleCallback(idle);};
    const hide=()=>{if(document.hidden)stop();};
    timer=window.setTimeout(schedule,250);
    document.addEventListener("visibilitychange",hide);
    return ()=>{document.removeEventListener("visibilitychange",hide);stop();};
  },[props.items,props.backend,props.paused,virtual.isScrolling,nextRow,columns]);
  const itemIds=useMemo(()=>props.items.map(item=>item.id),[props.items]);
  useEffect(()=>virtual.measure(),[virtual,props.list,props.size,columns]);
  useEffect(()=>{if(props.revealItem===null)return;const index=props.items.findIndex(i=>i.id===props.revealItem);if(index<0)return;virtual.scrollToIndex(Math.floor(index/columns),{align:"center"});props.revealed();},[props.revealItem,props.items,columns,virtual]);
  function updateBox(){
    const start=gesture.current;if(!start || !space.current)return;
    const rect=space.current.getBoundingClientRect(),x=Math.max(0,Math.min(rect.width,start.clientX-rect.left)),y=Math.max(0,Math.min(virtual.getTotalSize(),start.clientY-rect.top));
    if(!start.moved && Math.hypot(start.clientX-start.initialX,start.clientY-start.initialY)<4)return;
    start.moved=true;
    const area={left:Math.min(start.x,x),top:Math.min(start.y,y),width:Math.abs(start.x-x),height:Math.abs(start.y-y)};setBox(area);
    const tileWidth=(rect.width-8*(columns-1))/columns,hit=new Set<number>();
    // Fixed virtual row geometry includes items not mounted in the DOM.
    props.items.forEach((item,index)=>{const left=(index%columns)*(tileWidth+8),top=Math.floor(index/columns)*rowHeight;if(left<area.left+area.width && left+tileWidth>area.left && top<area.top+area.height && top+rowHeight-(props.list?0:12)>area.top)hit.add(item.id);});
    const base=new Set(start.base);
    props.marquee(props.items.filter(item=>start.mode==="toggle"?base.has(item.id)!==hit.has(item.id):hit.has(item.id) || start.mode==="add" && base.has(item.id)).map(item=>item.id));
  }
  function finishBox(cancel=false){const start=gesture.current;if(!start)return;gesture.current=null;cancelAnimationFrame(frame.current);setBox(null);if(cancel)props.marquee(start.base);else if(!start.moved && start.mode==="replace")props.marquee([]);}
  useEffect(()=>{const cancel=()=>finishBox(true);window.addEventListener("blur",cancel);return()=>{window.removeEventListener("blur",cancel);cancelAnimationFrame(frame.current);};},[]);
  useEffect(()=>{finishBox(true);},[props.items,props.list,props.size,columns]);
  return <SortableContext items={itemIds} strategy={rectSortingStrategy}><div ref={scroll} className="file-scroll" data-testid="file-scroll" tabIndex={0} aria-label="文件内容"
    onPointerDown={e=>{
      // React portal menus bubble here; only the actual file-area DOM may start a box.
      if(e.button!==0 || e.pointerType!=="mouse" || !e.currentTarget.contains(e.target as Node) || (e.target as HTMLElement).closest('[data-item-id],button,input,select'))return;
      if(e.clientX>=e.currentTarget.getBoundingClientRect().left+e.currentTarget.clientWidth)return;
      const rect=space.current!.getBoundingClientRect();gesture.current={x:Math.max(0,Math.min(rect.width,e.clientX-rect.left)),y:Math.max(0,Math.min(virtual.getTotalSize(),e.clientY-rect.top)),initialX:e.clientX,initialY:e.clientY,clientX:e.clientX,clientY:e.clientY,base:props.selected,mode:e.ctrlKey || e.metaKey?"toggle":e.shiftKey?"add":"replace",moved:false};
      e.preventDefault();e.currentTarget.focus({preventScroll:true});e.currentTarget.setPointerCapture(e.pointerId);
      const tick=()=>{const start=gesture.current,area=scroll.current;if(!start || !area)return;if(start.moved){const bounds=area.getBoundingClientRect(),delta=start.clientY<bounds.top+24?-12:start.clientY>bounds.bottom-24?12:0,before=area.scrollTop;if(delta)area.scrollTop+=delta;if(area.scrollTop!==before)updateBox();}frame.current=requestAnimationFrame(tick);};frame.current=requestAnimationFrame(tick);
    }}
    onPointerMove={e=>{const start=gesture.current;if(!start)return;if(!(e.buttons&1)){finishBox();return;}start.clientX=e.clientX;start.clientY=e.clientY;updateBox();}}
    onPointerUp={()=>finishBox()} onPointerCancel={()=>finishBox(true)} onLostPointerCapture={()=>finishBox(true)} onKeyDown={e=>{if(e.key==="Escape" && gesture.current){e.preventDefault();e.stopPropagation();finishBox(true);}}}>
    <div ref={space} className="virtual-space" style={{height:virtual.getTotalSize()}}>{virtual.getVirtualItems().map(row=><div className="virtual-row" key={row.key} style={{transform:`translateY(${row.start}px)`,height:row.size,gridTemplateColumns:`repeat(${columns},minmax(0,1fr))`}}>
    {props.items.slice(row.index*columns,(row.index+1)*columns).map(item=><Asset key={item.id} item={item} backend={props.backend} paused={props.paused} list={props.list} size={props.size} selected={props.selected.includes(item.id)} disabled={props.disabled} bound={props.bound} select={keys=>props.select(item.id,keys)} inspect={()=>props.inspect(item.id)} open={()=>props.open(item.id)} drag={()=>props.drag(item.id)} tag={()=>props.tag(item)} remove={()=>props.remove(item.id)}/>)}
  </div>)}{box && <div className="selection-marquee" data-testid="selection-marquee" aria-hidden="true" style={box}/>}</div></div></SortableContext>;
}
export default function App({backend,native,detachedShelfId}:{backend:Backend;native:boolean;detachedShelfId?:number}) {
  const [data,setData]=useState<Snapshot>(blank),[shelfId,setShelfId]=useState(detachedShelfId??1);
  const [childWindows,setChildWindows]=useState<{shelf_id:number;number?:number}[]>([]);
  const [catalog,setCatalog]=useState<CatalogShelf[]>([]),[detachedIds,setDetachedIds]=useState<number[]>([]);
  const [selection,setSelection]=useState<{ids:number[];anchor:number|null;focus:number|null}>({ids:[],anchor:null,focus:null});
  const selected=selection.focus;
  function setSelected(id:number|null){setSelection({ids:id===null?[]:[id],anchor:id,focus:id});}
  const [collectRequest,setCollectRequest]=useState<import("./backend").CollectRequest|null>(null);
  const [displayOptions,setDisplayOptions]=useState(false),[moreOpen,setMoreOpen]=useState(false);
  const [chatOpen,setChatOpen]=useState(false);
  const [chatLoaded,setChatLoaded]=useState(false);
  const [transferLoaded,setTransferLoaded]=useState(false),[transfer,setTransfer]=useState<{open:boolean;mode:TransferMode;selection:TransferSelection;showAccount?:boolean}>({open:false,mode:"receive",selection:{shelf_id:0,files:[]}});
  useEffect(() => {
    if (!native || detachedShelfId !== undefined || !backend.transfer?.roomAvailable) return;
    let active = true;
    void invoke<boolean>("station_account_return_to_room").then(returnToRoom => {
      if (!active || !returnToRoom) return;
      setTransferLoaded(true);
      setTransfer({open:true,mode:"room",showAccount:true,selection:{shelf_id:0,files:[]}});
    }).catch(() => undefined);
    return () => { active = false; };
  }, [native, detachedShelfId, backend.transfer]);
  const [revealItem,setRevealItem]=useState<number|null>(null);
  const searchInput=useRef<HTMLInputElement>(null),moreButton=useRef<HTMLButtonElement>(null);
  const [shaping,setShaping]=useState(false);
  const shapeClosing=useRef(false),shapeGeneration=useRef(0);
  function revealShelf(initial=false){
    const node=document.querySelector<HTMLElement>(".workstation");if(!node)return;
    const generation=++shapeGeneration.current;shapeClosing.current=false;setShaping(true);void shapeShelf(node,true,initial).finally(()=>{if(generation===shapeGeneration.current)setShaping(false);});
  }
  useEffect(()=>{revealShelf(true);return()=>{const node=document.querySelector<HTMLElement>(".workstation");if(node)stopShelfMotion(node);};},[]);
  async function collapseShelf(){
    if(detachedShelfId!==undefined){await backend.desktopMerge(detachedShelfId);return;}
    setPreview(false);setDetails(false);
    if(!shelf){await backend.windowAction?.("hide");return;}
    const node=document.querySelector<HTMLElement>(".workstation");
    const generation=++shapeGeneration.current;shapeClosing.current=true;setShaping(true);
    try{if(node&&!await shapeShelf(node,false))return;await backend.desktopCollapse(activeShelf.current);}
    finally{if(generation===shapeGeneration.current){shapeClosing.current=false;setShaping(false);}}
  }
  const collapseLatest=useRef(collapseShelf);collapseLatest.current=collapseShelf;
  const [feedback,setFeedback]=useState(false);
  const [query,setQuery]=useState("");
  const [filters,setFilters]=useState<ShelfFilters>(defaultFilters),[filtersOpen,setFiltersOpen]=useState(false);
  const filtered=!!(filters.kind || filters.tag || filters.status);
  const viewStorageKey=detachedShelfId===undefined?"ningmao-shelf-views":"ningmao-child-views";
  const [initialViews]=useState(()=>{const saved=readViewMemory(viewStorageKey);return detachedShelfId===undefined?saved:{...saved,views:{...readViewMemory().views,...saved.views}};});
  const [views,setViews]=useState(initialViews.views),[viewWarning,setViewWarning]=useState(initialViews.warning);
  const viewDirty=useRef<number|null>(null);
  const unsavedViews=useRef<Record<string,ShelfView>>({});
  const {list,sort,size}=views[String(shelfId)] || initialViews.views[String(shelfId)] || defaultView;
  const [theme,setTheme]=useState(readTheme),[themeWarning,setThemeWarning]=useState("");
  const preferenceWarning=[viewWarning,themeWarning].filter(Boolean).join("；");
  const [details,setDetails]=useState(false),[preview,setPreview]=useState(false),[width,setWidth]=useState(innerWidth),[detailPinned,setDetailPinned]=useState(false);
  const [topmost,setTopmost]=useState(false),[hover,setHover]=useState(false),[dragging,setDragging]=useState<number|null>(null);
  const [message,setMessage]=useState("正在恢复文件架…"),[error,setError]=useState(""),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false);
  const [progress,setProgress]=useState<Progress|null>(null),[tasks,setTasks]=useState(false);
  const [renaming,setRenaming]=useState<number|null>(null);
  const [creating,setCreating]=useState(false),[newName,setNewName]=useState(""),[sessionShelf,setSessionShelf]=useState(false),[formError,setFormError]=useState("");
  const draftScope=`${detachedShelfId===undefined?'main':`child-${detachedShelfId}`}:${shelfId}`;
  const creationKey=`${draftScope}:shelf-form:${renaming??'new'}`;
  function openShelfForm(id:number|null=null){const draft=readDraft(`${draftScope}:shelf-form:${id??'new'}`,{name:id===null?'':data.shelves.find(s=>s.id===id)?.name??'',session:false});setRenaming(id);setNewName(typeof draft.name==='string'?draft.name:'');setSessionShelf(draft.session===true);setFormError('');setCreating(true);}
  useEffect(()=>{if(creating&&!busy&&!saveDraft(creationKey,{name:newName,session:sessionShelf}))setFormError('草稿暂时无法保存，请保留当前窗口。');},[creating,busy,creationKey,newName,sessionShelf]);
  const [copyTo,setCopyTo]=useState(false),[copyTarget,setCopyTarget]=useState(0),[copyIds,setCopyIds]=useState<number[]>([]);
  const [recycleOpen,setRecycleOpen]=useState(false);
  const [systemRecycleIds,setSystemRecycleIds]=useState<number[]|null>(null);
  const [history,setHistory]=useState<import("./backend").HistoryState|null>(null),[historyBusy,setHistoryBusy]=useState(false);
  const historyFlight=useRef(false);
  async function readHistory(){if(backend.historyState)setHistory(await backend.historyState());}
  async function applyHistory(redo:boolean){
    if(historyFlight.current||busy||hover||dragging||!backend.historyApply)return;
    historyFlight.current=true;setHistoryBusy(true);
    try{const result=await backend.historyApply(redo);await refresh();setMessage(`${redo?"已重做":"已撤销"} ${result.label}`);}
    finally{try{await readHistory();}finally{historyFlight.current=false;setHistoryBusy(false);}}
  }
  useEffect(()=>{
    const key=(event:KeyboardEvent)=>{
      if(event.defaultPrevented||event.isComposing||event.repeat||!event.ctrlKey||event.altKey||event.target instanceof Element&&event.target.closest('input,textarea,[contenteditable="true"],[role="dialog"],[role="menu"]'))return;
      const undo=event.key.toLowerCase()==="z"&&!event.shiftKey,redo=event.key.toLowerCase()==="y"||event.key.toLowerCase()==="z"&&event.shiftKey;
      if((undo&&history?.undo)||(redo&&history?.redo)){event.preventDefault();void perform(()=>applyHistory(redo));}
    };
    window.addEventListener("keydown",key);return()=>window.removeEventListener("keydown",key);
  },[backend,history,busy,hover,dragging]);
  const [repairFeedback,setRepairFeedback]=useState<{error:boolean;message:string}|null>(null);
  const [duplicateBusy,setDuplicateBusy]=useState(false),[duplicateCanceling,setDuplicateCanceling]=useState(false);
  const [duplicateResult,setDuplicateResult]=useState<{report:DuplicateReport;names:Record<number,string>}|null>(null);
  const duplicateResultRef=useRef(duplicateResult);duplicateResultRef.current=duplicateResult;
  const duplicateLive=useRef(true),duplicateKey=useRef(""),duplicateData=useRef("");
  const duplicateRun=useRef<{key:string;items:string;ticket:number|null;reason:"user"|"changed"|"closed"|null}|null>(null);
  useEffect(()=>{duplicateLive.current=true;return()=>{duplicateLive.current=false;const run=duplicateRun.current;if(run){run.reason="closed";if(run.ticket!==null)void backend.cancelDuplicateScan?.(run.ticket).catch(()=>{});}};},[backend]);
  const windowDrag=useWindowDrag(()=>backend.desktopMove(),!busy && !hover && !dragging);
  const activeShelf=useRef(shelfId); activeShelf.current=shelfId;
  const importRef=useRef<(paths:string[])=>void>(()=>{});
  const copyFinished=useRef(0);
  const sensors=useSensors(useSensor(PointerSensor,{activationConstraint:{distance:6}}),useSensor(KeyboardSensor,{coordinateGetter:sortableKeyboardCoordinates}));
  const shelf=data.shelves.find(s=>s.id===shelfId),bound=shelf?.kind==="bound";
  const items=useMemo(()=>data.items.filter(item=>item.shelf_id===shelfId),[data.items,shelfId]);
  const visible=useMemo(()=>sortItems(filterItems(items,query,filters),sort),[items,query,filters,sort]);
  const kinds=useMemo(()=>[...new Set([...items.map(i=>i.kind),filters.kind].filter(Boolean))].sort((a,b)=>a.localeCompare(b,"zh-CN")),[items,filters.kind]);
  const tags=useMemo(()=>[...new Set([...items.flatMap(i=>i.tags),filters.tag].filter(Boolean))].sort((a,b)=>a.localeCompare(b,"zh-CN")),[items,filters.tag]);
  const selectedIds=useMemo(()=>new Set(selection.ids),[selection.ids]);
  const chosen=useMemo(()=>visible.filter(i=>selectedIds.has(i.id)),[visible,selectedIds]);
  const selectionKey=`${shelfId}:${chosen.map(i=>i.id).join(",")}`;
  const duplicateFingerprint=JSON.stringify(chosen.map(i=>[i.id,i.shelf_id,i.path,i.name,i.kind,i.bytes,i.modified,i.status]));
  duplicateKey.current=selectionKey;
  duplicateData.current=duplicateFingerprint;
  useEffect(()=>{if(duplicateResultRef.current){setDuplicateResult(null);setMessage("文件或选择已变化，请重新比较。");}const run=duplicateRun.current;if(run && (run.key!==selectionKey || run.items!==duplicateFingerprint))void cancelDuplicate("changed");},[selectionKey,duplicateFingerprint]);
  const current=chosen.find(i=>i.id===selected) || chosen[0],dragItem=data.items.find(i=>i.id===dragging);
  const selectedFiles=chosen.filter(item=>item.status==="normal"&&item.kind!=="folder");
  const canSend=chosen.length>0&&chosen.length<=16&&selectedFiles.length===chosen.length;
  const canPreview=chosen.length===1&&selectedFiles.length===1;
  function openTransfer(mode:TransferMode,files:TransferSelection["files"]=[],showAccount=false) {
    setTransferLoaded(true);
    setTransfer({open:true,mode,showAccount,selection:{shelf_id:shelfId,files}});
  }
  function select(id:number,keys:SelectionKeys={}){
    setSelection(previous=>{const visibleIds=visible.map(i=>i.id),visibleSet=new Set(visibleIds),ids=previous.ids.filter(id=>visibleSet.has(id)),add=keys.ctrlKey || keys.metaKey;
      if(keys.shiftKey && previous.anchor!==null && visibleIds.includes(previous.anchor)){const a=visibleIds.indexOf(previous.anchor),b=visibleIds.indexOf(id),range=visibleIds.slice(Math.min(a,b),Math.max(a,b)+1);return {ids:add?[...new Set([...ids,...range])]:range,anchor:previous.anchor,focus:id};}
      return {ids:add?ids.includes(id)?ids.filter(value=>value!==id):[...ids,id]:[id],anchor:id,focus:id};});
  }
  function marquee(ids:number[]){setSelection({ids,anchor:ids[0]??null,focus:ids[ids.length-1]??null});}
  function drag(id:number){const targets=chosen.some(i=>i.id===id)?chosen:visible.filter(i=>i.id===id);if(!targets.length)return;if(!chosen.some(i=>i.id===id))setSelected(id);if(targets.length>64){setError("请选择 1 至 64 项拖出；不会只复制部分选中项。");return;}if(targets.some(i=>i.status!=="normal")){setError("选中项含失效或不可读引用，请取消选择后重试。");return;}if(native)void perform(()=>backend.drag(targets.map(i=>i.id)));}
  const running=data.jobs.find(j=>activeStatus(j.status));
  const inline=details && detailPinned && width>=1000;
  async function refresh() { const value=await backend.snapshot(); setData(value); await readHistory(); return value; }
  function activateShelf(id:number) { if((detachedShelfId!==undefined && id!==detachedShelfId)||id===activeShelf.current)return;activeShelf.current=id;setShelfId(id); setSelected(null); setQuery(""); setFilters(defaultFilters);setFiltersOpen(false); setDetails(false); setPreview(false); }
  function desktopChanged(value:DesktopView) { setChildWindows(value.layout.detached??[]); setCatalog(value.catalog??[]);setDetachedIds((value.layout.detached??[]).map(s=>s.shelf_id));setTopmost(value.layout.preferences.topmost);if(detachedShelfId===undefined && value.layout.active_shelf!==activeShelf.current)activateShelf(value.layout.active_shelf);if(value.warning)setError(value.warning); }
  async function switchShelf(id:number) { if(detachedShelfId!==undefined)return;await perform(async()=>{await backend.desktopSelect(id);activateShelf(id);}); }
  async function perform(action:()=>Promise<unknown>) { setError(""); try { await action(); } catch(e) { setError(String(e)); } }
  async function cancelDuplicate(reason:"user"|"changed"){
    const run=duplicateRun.current;if(!run || run.reason)return;
    run.reason=reason;if(duplicateLive.current)setDuplicateCanceling(true);
    if(run.ticket!==null){try{await backend.cancelDuplicateScan?.(run.ticket);}catch{run.reason=null;if(duplicateLive.current){setDuplicateCanceling(false);setError("取消未完成，请稍后重试。");}}}
  }
  async function analyzeSelected(){
    if(!backend.analyzeDuplicates || !backend.beginDuplicateScan || !backend.cancelDuplicateScan || duplicateBusy || chosen.length<2 || chosen.length>32)return;
    const key=selectionKey,items=duplicateFingerprint,ids=chosen.map(i=>i.id),names=Object.fromEntries(chosen.map(i=>[i.id,i.name]));
    const run:{key:string;items:string;ticket:number|null;reason:"user"|"changed"|"closed"|null}={key,items,ticket:null,reason:null};duplicateRun.current=run;
    setDuplicateBusy(true);setError("");
    try {run.ticket=await backend.beginDuplicateScan();if(run.reason){await backend.cancelDuplicateScan(run.ticket);return;}const report=await backend.analyzeDuplicates(ids,run.ticket);if(duplicateLive.current && !run.reason && duplicateKey.current===key && duplicateData.current===items)setDuplicateResult({report,names});}
    catch(e){if(duplicateLive.current && !run.reason){if(String(e).includes("比较已取消"))setMessage("比较已取消，原文件保持不变。");else if(duplicateKey.current===key && duplicateData.current===items)setError(String(e));else setMessage("文件或选择已变化，请重新比较。");}}
    finally {if(run.ticket!==null)await backend.cancelDuplicateScan(run.ticket).catch(()=>{});if(duplicateRun.current===run)duplicateRun.current=null;if(duplicateLive.current){if(run.reason==="user")setMessage("比较已取消，原文件保持不变。");else if(run.reason==="changed")setMessage("文件或选择已变化，请重新比较。");setDuplicateBusy(false);setDuplicateCanceling(false);}}
  }
  async function open(id:number) {
    setSelected(id);
    setError("");
    try {const opened=await backend.open(id);setMessage(opened?"已请求系统默认程序打开。":"已取消打开，文件引用保持不变。");}
    catch(e) {setError(String(e));setMessage("打开未完成，请检查错误提示。");}
  }
  async function receive(paths:string[]) {
    if(!paths.length) return;
    if(activeShelf.current<=0){setError("请先新建文件架，或将独立文件架合并回主窗口。");return;}
    setBusy(true); setError("");
    const finishedAtStart=copyFinished.current;
    try {
      const result=await backend.importPaths(activeShelf.current,paths);
      // A fast worker can finish before the import IPC response reaches this window.
      if(copyFinished.current===finishedAtStart)setMessage(result.job_id ? "复制任务已开始；来源保留。" : `已处理 ${result.added} 项引用；原文件保持不变。`);
      if(result.errors.length) setError(result.errors.join("；"));
      await refresh();
    } catch(e) { setError(String(e)); } finally { setBusy(false); }
  }
  importRef.current=paths=>void receive(paths);
  async function pasteFiles(image?:File){
    const shelf=activeShelf.current;setError("");
    try{
      const paths=image&&backend.saveClipboardImage?[await backend.saveClipboardImage(Array.from(new Uint8Array(await image.arrayBuffer())))]:await backend.clipboardFiles!();
      if(activeShelf.current!==shelf){setError("文件架已切换，请重新粘贴。");return;}
      if(!paths.length){setMessage("剪贴板中没有可添加的文件。请先复制文件；截图请按 Ctrl+V。");return;}
      await receive(paths);
    }catch(e){setError(String(e));}
  }
  useEffect(()=>{
    const paste=(event:ClipboardEvent)=>{
      if(!backend.clipboardFiles||busy||running||document.querySelector('[role="dialog"]')||event.target instanceof Element&&event.target.closest('input,textarea,[contenteditable="true"]'))return;
      event.preventDefault();
      const image=Array.from(event.clipboardData?.files??[]).find(file=>file.type.startsWith('image/'));
      void pasteFiles(image);
    };
    window.addEventListener('paste',paste);return()=>window.removeEventListener('paste',paste);
  },[backend,busy,running]);
  useEffect(()=>{
    let live=true; let cleanup:(()=>void)|undefined;
    void backend.subscribe({
      collapse:()=>{if(!shapeClosing.current)void perform(()=>collapseLatest.current());},
      drop:paths=>importRef.current(paths),hover:setHover,progress:setProgress,
      finished:message=>{copyFinished.current++;setMessage(message);setProgress(null);void refresh().catch(e=>setError(String(e)));},
      drag:message=>setMessage(`系统拖出结果：${message}；已请求复制。`),
      activate:id=>{activateShelf(id);revealShelf();},changed:()=>{void refresh().catch(e=>setError(String(e)));},error:setError,
      collect:setCollectRequest,
      focus:location=>{activateShelf(location.shelf_id);setQuery("");setFilters(defaultFilters);void backend.snapshot().then(value=>{if(!live||activeShelf.current!==location.shelf_id)return;setData(value);if(value.items.some(i=>i.id===location.item_id&&i.shelf_id===location.shelf_id)){setSelected(location.item_id);setRevealItem(location.item_id);}else setError("搜索结果已变化，请重新搜索。");}).catch(()=>{if(live)setError("暂时无法定位搜索结果。");});},
      metadata:()=>{void backend.managementSnapshot().then(value=>{const tags=new Map(value.items.map(i=>[i.id,i.tags]));setData(old=>({...old,items:old.items.map(i=>tags.has(i.id)?{...i,tags:tags.get(i.id)!}:i)}));}).catch(e=>setError(String(e)));},
      desktop:desktopChanged,
    }).then(fn=>{if(live) cleanup=fn;else fn();}).catch(e=>setError(String(e)));
    void Promise.all([refresh(),backend.desktopState()]).then(([,desktop])=>{if(live) {desktopChanged(desktop);setMessage("文件架已恢复。");setLoading(false);}}).catch(e=>{if(live) {setError(String(e));setLoading(false);}});
    return ()=>{live=false;cleanup?.();};
  },[backend]);
  useEffect(()=>{
    if(!collectRequest || loading)return;
    const request=collectRequest;setCollectRequest(null);
    if(busy || running || document.querySelector('[role="dialog"]')){setError("请先完成当前操作，再试一次。");return;}
    activateShelf(request.shelf_id);
    void perform(async()=>{
      if(request.action==="locate"){await backend.focusSearchResult!(request.shelf_id,request.item_id);return;}
      if(request.action==="paste"){await pasteFiles();return;}
      const paths=await backend.chooseFiles();
      if(activeShelf.current!==request.shelf_id)throw new Error("文件架已切换，请重新添加。");
      await receive(paths);
    });
  },[collectRequest,loading,busy,running]);
  useEffect(()=>{applyTheme(theme);setThemeWarning(writeTheme(theme));},[theme]);
  useEffect(()=>observeTheme(setTheme),[]);
  function setView(patch:Partial<ShelfView>) {
    if(shelfId<=0)return;
    viewDirty.current=shelfId;
    setViews(previous=>({...previous,[shelfId]:{...(previous[String(shelfId)] || defaultView),...patch}}));
  }
  useEffect(()=>{
    const id=viewDirty.current;if(id===null)return;
    viewDirty.current=null;const warning=writeShelfView(id,views[String(id)],initialViews.writable,viewStorageKey);
    if(warning)unsavedViews.current[id]=views[String(id)];else delete unsavedViews.current[id];
    setViewWarning(warning);
  },[views,initialViews.writable]);
  useEffect(()=>{const read=()=>{if(viewDirty.current===null){const next=readViewMemory(viewStorageKey);setViews({...next.views,...unsavedViews.current});if(!Object.keys(unsavedViews.current).length)setViewWarning(next.warning);}};const storage=(event:StorageEvent)=>{if(event.key===null || event.key===viewStorageKey)read();};window.addEventListener("storage",storage);window.addEventListener("focus",read);return()=>{window.removeEventListener("storage",storage);window.removeEventListener("focus",read);};},[viewStorageKey]);
  useEffect(()=>{ const fn=()=>setWidth(innerWidth);window.addEventListener("resize",fn);return()=>window.removeEventListener("resize",fn); },[]);
  useEffect(()=>{
    if(!running) return;
    const timer=setInterval(()=>void refresh().catch(e=>setError(String(e))),1200);
    return()=>clearInterval(timer);
  },[running?.id,backend]);
  useEffect(()=>{
    const fn=(e:KeyboardEvent)=>{
      if(e.defaultPrevented || e.isComposing || (e.target instanceof HTMLElement && e.target.closest("input,textarea,select,[contenteditable],.drag-handle,[role=dialog],[role=menu]"))) return;
      if(e.key===" " && current && !(e.target instanceof HTMLElement && e.target.closest("[data-file-actions]"))) {e.preventDefault();setPreview(true);}
      if((e.ctrlKey || e.metaKey) && e.key.toLowerCase()==="a" && e.target instanceof HTMLElement && e.target.closest('.file-scroll')){e.preventDefault();marquee(visible.map(i=>i.id));}
      if(e.key==="Escape") {if(!preview && !details)setSelected(null);setPreview(false);setDetails(false);}
      if(e.key==="Delete" && chosen.length && !e.repeat && e.target instanceof HTMLElement && e.target.closest('.file-scroll')){e.preventDefault();void perform(async()=>{try{const ids=chosen.map(i=>i.id);if(backend.removeReferences)await backend.removeReferences(ids);else for(const id of ids)await backend.remove(id);}finally{await refresh();}setSelected(null);setMessage("选中项已移入柠猫回收站，原文件保留。");});}
    };
    window.addEventListener("keydown",fn);return()=>window.removeEventListener("keydown",fn);
  },[current,chosen,visible,bound,backend,preview,details]);
  useEffect(()=>{
    if(message==="文件架已恢复。" || message==="正在恢复文件架…")return;
    setFeedback(true);const timer=setTimeout(()=>setFeedback(false),2500);return()=>clearTimeout(timer);
  },[message]);
  function closeSearch(){setQuery("");searchInput.current?.focus();}
  useEffect(()=>{
    const fn=(e:KeyboardEvent)=>{if(e.isComposing || e.defaultPrevented || (e.target instanceof HTMLElement && e.target.closest('[role="dialog"],[role="menu"]')))return;
      if((e.ctrlKey || e.metaKey) && e.key.toLowerCase()==="f"){e.preventDefault();searchInput.current?.focus();}
    };window.addEventListener("keydown",fn);return()=>window.removeEventListener("keydown",fn);
  },[]);
  async function tag(item:Item) { await perform(async()=>{await backend.tags(item.id,item.tags.includes("精选")?item.tags.filter(t=>t!=="精选"):[...item.tags,"精选"]);await refresh();}); }
  async function remove(id:number) { await perform(async()=>{await backend.remove(id);setSelected(null);setDetails(false);await refresh();setMessage("已移入柠猫回收站，原文件保留。");}); }
  useEffect(()=>setRepairFeedback(null),[selected,shelfId]);
  async function relocate(id:number,directory:boolean) {
    setBusy(true);setRepairFeedback(null);
    let updated=false;
    try {
      updated=await backend.relocate(id,directory);
      await refresh();
      const message=updated?"引用已重新定位，标签与手动顺序已保留。":"已取消重新定位，原引用未更改。";
      setMessage(message);if(!updated)setRepairFeedback({error:false,message});
    } catch(e) {
      const reason=e instanceof Error?e.message:String(e);
      setRepairFeedback({error:true,message:updated?`引用已更新，但刷新失败。请关闭详情后刷新状态：${reason}`:reason});
      setMessage(updated?"引用已更新，但状态刷新失败，请刷新重试。":"重新定位未完成，原引用未更改。");
    }
    finally {setBusy(false);}
  }
  const detail=chosen.length>1 && !preview?<div className="file-details"><h3>已选 {chosen.length} 项</h3><dl><dt>文件</dt><dd>{chosen.filter(i=>i.kind!=="folder").length} 项</dd><dt>文件夹</dt><dd>{chosen.filter(i=>i.kind==="folder").length} 项</dd><dt>已知文件大小</dt><dd>{sizes(chosen.filter(i=>i.kind!=="folder").reduce((sum,item)=>sum+item.bytes,0))}</dd><dt>异常引用</dt><dd>{chosen.filter(i=>i.status!=="normal").length} 项</dd></dl><p className="muted">汇总仅包含当前可见选中项；文件夹内容不递归统计</p></div>:current && <div className="file-details"><div className="detail-preview"><Thumb item={current} backend={backend} size={preview?220:160}/></div><h3>{current.name}</h3>
    <Badge variant="secondary">{states[current.status] || current.status}</Badge><dl><dt>原始路径</dt><dd>{current.path}</dd><dt>类型</dt><dd>{current.kind.toUpperCase()}</dd><dt>大小</dt><dd>{sizes(current.bytes)}</dd><dt>修改日期</dt><dd>{current.modified?new Date(current.modified*1000).toLocaleString():"不可用"}</dd><dt>标签</dt><dd>{current.tags.join("、") || "无"}</dd></dl>
    {current.status!=="normal" && <p>{bound?"记录与标签已保留。可恢复原路径、重新定位同目录项或清理引用；目录绑定不变。":"记录与标签已保留。恢复原路径后刷新，或手动重新定位；不会自动扫描磁盘。"}</p>}
    {["missing","unreadable"].includes(current.status) && <section className="reference-repair" aria-label="重新定位失效引用" aria-busy={busy}>
      <p>选择你确认的原文件或文件夹，再核对新位置。只修改引用，标签与顺序保留。</p>
      <div><Button variant="outline" disabled={!native || busy} onClick={()=>void relocate(current.id,false)}>{bound?"重新定位同目录文件":"重新定位文件"}</Button><Button variant="outline" disabled={!native || busy} onClick={()=>void relocate(current.id,true)}>{bound?"重新定位同目录文件夹":"重新定位文件夹"}</Button></div>
      {repairFeedback && <p role={repairFeedback.error?"alert":"status"}>{repairFeedback.message}</p>}
    </section>}
    <Button variant="outline" onClick={()=>void tag(current)}><Star size={14}/>切换精选标签</Button><p className="muted">图片预览按需加载 PNG / JPEG / WebP；其他类型保留图标。</p></div>;
  return <DraftScope.Provider value={draftScope}><div className={`workstation ${hover?"drop-active":""}`}><ScrollActivity/>
    <GlobalSearch backend={backend} revision={data} scoped={detachedShelfId!==undefined}/>
    {backend.chat&&chatLoaded&&<Suspense fallback={null}><ChatPanel backend={backend.chat} open={chatOpen} onOpenChange={setChatOpen}/></Suspense>}
    {backend.transfer&&transferLoaded&&<Suspense fallback={null}><TransferPanel backend={backend.transfer} open={transfer.open} initialMode={transfer.mode} showAccount={transfer.showAccount} selection={transfer.selection} shelves={data.shelves} thumbnail={backend.thumbnail} chooseReceiveFolder={detachedShelfId===undefined?async()=>{const id=await backend.chooseFolder();if(id!==null)await refresh();return id;}:undefined} onOpenChange={open=>setTransfer(value=>({...value,open}))} onViewTasks={()=>setTasks(true)}/></Suspense>}
    <SystemRecycle backend={backend} ids={systemRecycleIds} onClose={()=>setSystemRecycleIds(null)} onChanged={refresh}/>
    <RecycleDrawer backend={backend} open={recycleOpen} onOpenChange={setRecycleOpen} shelfId={shelfId} onChanged={refresh}/>

    <div className="shelf-chrome" {...windowDrag}><header className="shelf-header">
      <ShelfFace child={detachedShelfId!==undefined} disabled={!native || loading || (busy&&!shaping) || !!dragging || hover} onCollapse={()=>{if(shapeClosing.current){revealShelf();void backend.desktopOpen(activeShelf.current).catch(e=>setError(String(e)));}else void perform(collapseShelf);}} theme={theme} onTheme={setTheme}/>
        <ShelfMenu label="文件架" align="start" trigger={<Button className="shelf-switch" variant="ghost" aria-label="切换文件架" title={shelf?.name || "主窗口"}>{detachedShelfId!==undefined&&<span className="child-number">{childWindows.find(w=>w.shelf_id===detachedShelfId)?.number}</span>}<span>{shelf?.name || "主窗口"}</span><ChevronDown size={14}/></Button>}>
          <DropdownMenu.RadioGroup value={String(shelfId)} onValueChange={id=>switchShelf(Number(id))}>{data.shelves.map(s=><div className="shelf-choice" key={s.id}><DropdownMenu.RadioItem onSelect={event=>event.preventDefault()} disabled={detachedShelfId!==undefined} value={String(s.id)}>{s.kind==="bound"?<Folder size={16}/>:<Archive size={16}/>}<span>{s.name}</span></DropdownMenu.RadioItem>{s.id===shelfId&&<button className="shelf-rename" aria-label={`重命名文件架 ${s.name}`} disabled={busy||!backend.renameShelf} onPointerDown={e=>e.stopPropagation()} onClick={e=>{e.stopPropagation();openShelfForm(s.id);}}><Pencil size={14}/></button>}<button className="shelf-recycle" aria-label={`回收文件架 ${s.name}`} disabled={busy||!!running||hover||!!dragging||!backend.trashShelf} onPointerDown={e=>e.stopPropagation()} onClick={e=>{e.stopPropagation();void perform(async()=>{await backend.trashShelf?.(s.id);await refresh();setMessage("整个文件架已移入柠猫回收站，原文件保留。");});}}><Trash2 size={14}/></button></div>)}</DropdownMenu.RadioGroup>
          {detachedShelfId===undefined && <><DropdownMenu.Separator/>{childWindows.map(w=>{const name=catalog.find(s=>s.id===w.shelf_id)?.name??String(w.shelf_id);return <div className="child-window-choice" key={w.shelf_id}><DropdownMenu.Item title={name} onSelect={event=>{event.preventDefault();void perform(()=>backend.desktopOpen(w.shelf_id));}}><span className="child-number">{w.number}</span><span className="child-name">{name}</span></DropdownMenu.Item><button aria-label={`收回子窗口 ${name}`} title="收回子窗口" disabled={busy} onClick={()=>void perform(()=>backend.desktopMerge(w.shelf_id))}><X size={14}/></button></div>;})}<DropdownMenu.Item disabled={!native || busy} onSelect={()=>{openShelfForm();}}><Plus size={16}/>新建文件架</DropdownMenu.Item><DropdownMenu.Item disabled={!native || busy || !!running} onSelect={()=>void perform(async()=>{const id=await backend.chooseFolder();await refresh();if(id)await switchShelf(id);})}><FolderPlus size={16}/>绑定文件夹</DropdownMenu.Item></>}
        </ShelfMenu>

      <span className="titlebar-drag-space" aria-hidden="true"/>
      <Button variant="ghost" size="icon" aria-label="撤销" title={history?.undo?`撤销 ${history.undo}`:"撤销"} disabled={!history?.undo||historyBusy||busy||hover||!!dragging} onClick={()=>void perform(()=>applyHistory(false))}><Undo2 size={16}/></Button>
      <Button variant="ghost" size="icon" aria-label="重做" title={history?.redo?`重做 ${history.redo}`:"重做"} disabled={!history?.redo||historyBusy||busy||hover||!!dragging} onClick={()=>void perform(()=>applyHistory(true))}><Redo2 size={16}/></Button>
      <Button variant="ghost" size="icon" disabled={!native||loading||!shelf||busy||!!running} aria-label="刷新当前文件架" title="刷新当前文件架" onClick={()=>void perform(async()=>{await refresh();setMessage("已刷新文件状态。");})}><RefreshCw size={16}/></Button>
      <ShelfMenu label="更多操作" centered account={detachedShelfId===undefined&&backend.transfer?.roomAvailable?()=>{
        openTransfer("room",[],true);
      }:undefined} settings={<><HistoryCapacity capacity={history?.capacity??100} onSave={backend.historyCapacity?async capacity=>{setHistory(await backend.historyCapacity!(capacity));}:undefined}/>        <DropdownMenu.Label>应用主题</DropdownMenu.Label><DropdownMenu.RadioGroup value={theme} onValueChange={value=>setTheme(value as Theme)}>{Object.entries(themes).map(([key,label])=><DropdownMenu.RadioItem key={key} value={key}>{label}主题<DropdownMenu.ItemIndicator><Check size={14}/></DropdownMenu.ItemIndicator></DropdownMenu.RadioItem>)}</DropdownMenu.RadioGroup></>} open={moreOpen} onOpenChange={open=>{if(open)setDisplayOptions(true);setMoreOpen(open);}} trigger={<Button variant="ghost" size="icon" ref={moreButton} aria-label="更多操作" title="更多操作"><MoreHorizontal size={18}/></Button>}>
        <DropdownMenu.Group aria-label="收集与搜索"><DropdownMenu.Item disabled={!native||loading||!shelf||busy||!!running} onSelect={()=>void perform(async()=>receive(await backend.chooseFiles()))}><Plus size={16}/><span>添加文件</span></DropdownMenu.Item>
<DropdownMenu.Item onSelect={()=>openGlobalSearch(moreButton.current)}><Search size={16}/><span>{detachedShelfId!==undefined?"搜索当前文件架":"跨文件架搜索"}</span><kbd aria-hidden="true">Ctrl+K</kbd></DropdownMenu.Item>
<DropdownMenu.Item disabled={!native || loading || !shelf || busy || !!running || !backend.clipboardFiles} aria-description="粘贴资源管理器中复制的文件；截图请按 Ctrl+V" onSelect={()=>void pasteFiles()}><ClipboardPaste size={16}/><span>粘贴文件</span><kbd aria-hidden="true">Ctrl+V</kbd></DropdownMenu.Item>
{backend.transfer?.roomAvailable&&<DropdownMenu.Item onSelect={()=>openTransfer("room",
  selectedFiles.length===chosen.length?selectedFiles.map(({id,name,bytes})=>({id,name,bytes})):[])}>临时互传区</DropdownMenu.Item>}
</DropdownMenu.Group>
        {chosen.length>0&&<><DropdownMenu.Separator/><DropdownMenu.Group aria-label="选中文件">
<DropdownMenu.Item disabled={!native || !chosen.length || busy} onSelect={()=>{setCopyIds(chosen.map(i=>i.id));setCopyTarget(readDraft(`${draftScope}:copy-target`,catalog.find(s=>s.id!==shelfId && s.kind!=="bound")?.id || 0));setFormError("");setCopyTo(true);}}>复制选中引用到其他架</DropdownMenu.Item>
{chosen.length>=2 && <DropdownMenu.Item disabled={!backend.analyzeDuplicates || duplicateBusy || chosen.length>32 || chosen.some(i=>i.status!=="normal" || i.kind==="folder")} onSelect={()=>void analyzeSelected()}>{duplicateBusy?"正在比较文件…":chosen.length>32?"比较内容（最多 32 项）":chosen.some(i=>i.status!=="normal" || i.kind==="folder")?"比较内容（请选择正常文件）":"比较选中文件内容"}</DropdownMenu.Item>}
<DropdownMenu.Item disabled={!backend.planSystemRecycle || !chosen.length || chosen.some(i=>i.status!=="normal") || busy || !!running} onSelect={()=>setSystemRecycleIds(chosen.map(i=>i.id))}>将选中真实文件移入 Windows 回收站…</DropdownMenu.Item>
</DropdownMenu.Group></>}
        <DropdownMenu.Separator/>
        <DropdownMenu.Group aria-label="浏览与整理">

{displayOptions&&<DropdownMenu.Group id="shelf-display-options" aria-label="显示与排序">
        <DropdownMenu.RadioGroup value={list?"list":"grid"} onValueChange={v=>setView({list:v==="list"})}><DropdownMenu.RadioItem value="grid" onSelect={e=>e.preventDefault()}><Grid2X2 size={16}/>网格视图</DropdownMenu.RadioItem><DropdownMenu.RadioItem value="list" onSelect={e=>e.preventDefault()}><List size={16}/>详细列表</DropdownMenu.RadioItem></DropdownMenu.RadioGroup>
        <DropdownMenu.Separator className="display-divider"/>
        <DropdownMenu.RadioGroup value={sort} onValueChange={v=>{if(isSortMode(v))setView({sort:v});}}>{sortOptions.map(option=><DropdownMenu.RadioItem key={option.value} value={option.value} onSelect={e=>e.preventDefault()}>{option.label}</DropdownMenu.RadioItem>)}</DropdownMenu.RadioGroup>
        <DropdownMenu.Separator className="display-divider"/>
        <DropdownMenu.Label className="menu-label">缩略图大小</DropdownMenu.Label><DropdownMenu.RadioGroup className="thumbnail-choices" aria-label="缩略图大小" value={String(size)} onValueChange={v=>setView({size:v==="60"?60:v==="120"?120:80})}>{[[60,"小"],[80,"中"],[120,"大"]].map(([v,label])=><DropdownMenu.RadioItem key={v} aria-label={label+"缩略图"} value={String(v)} onSelect={e=>e.preventDefault()}>{label}</DropdownMenu.RadioItem>)}</DropdownMenu.RadioGroup>
        <DropdownMenu.Separator/>

        </DropdownMenu.Group>}
<DropdownMenu.Item onSelect={()=>setFiltersOpen(true)}><Search size={16}/>筛选文件</DropdownMenu.Item>
</DropdownMenu.Group>
        <DropdownMenu.Separator/>
        <DropdownMenu.Group aria-label="工具与记录">
{backend.transfer&&<DropdownMenu.Item onSelect={()=>openTransfer("receive")}>文件互传</DropdownMenu.Item>}
{backend.chat&&<DropdownMenu.Item onSelect={()=>{setChatLoaded(true);setChatOpen(true);}}>AI 对话</DropdownMenu.Item>}
<DropdownMenu.Item onSelect={()=>setTasks(true)}>任务记录</DropdownMenu.Item>
<DropdownMenu.Item onSelect={()=>setRecycleOpen(true)}><Trash2 size={16}/>柠猫回收站</DropdownMenu.Item>
<DropdownMenu.Item disabled={!native} onSelect={()=>void perform(()=>backend.managerOpen())}>管理中心</DropdownMenu.Item>
</DropdownMenu.Group>
        <DropdownMenu.Separator/>
        <DropdownMenu.Group aria-label="窗口">
<DropdownMenu.Item disabled={!native || loading || !shelf || busy} onSelect={()=>void perform(collapseShelf)}>收起到悬浮入口</DropdownMenu.Item>
<DropdownMenu.Item disabled={!native || loading || !shelf || busy ||
  (detachedShelfId===undefined&&childWindows.length>=9&&!detachedIds.includes(shelfId))}
  onSelect={()=>void perform(()=>detachedShelfId===undefined?backend.desktopDetach(shelfId):backend.desktopMerge(shelfId))}>
  <CopyPlus size={16}/>{detachedShelfId===undefined?"拆分为独立窗口":"合并回主窗口"}
</DropdownMenu.Item>
{detachedShelfId===undefined&&childWindows.length>0&&<DropdownMenu.Item disabled={!native||busy} onSelect={()=>void perform(async()=>{
  for(const child of childWindows)await backend.desktopMerge(child.shelf_id);
})}><PanelsTopLeft size={16}/>全部收回子窗口</DropdownMenu.Item>}
{detachedShelfId===undefined && <DropdownMenu.Item disabled={!native} onSelect={()=>void perform(()=>backend.desktopDisable())}>关闭悬浮入口</DropdownMenu.Item>}
<DropdownMenu.CheckboxItem disabled={!native} checked={topmost} onCheckedChange={()=>void perform(async()=>setTopmost(await backend.topmost()))}><Pin size={16}/>窗口置顶<DropdownMenu.ItemIndicator><Check size={14}/></DropdownMenu.ItemIndicator></DropdownMenu.CheckboxItem>
</DropdownMenu.Group>
        <DropdownMenu.Separator/>
        <DropdownMenu.Item disabled={!native} onSelect={()=>void perform(()=>backend.quit())}>完整退出</DropdownMenu.Item>
      </ShelfMenu>
      <WindowControls backend={backend} onError={setError} label={detachedShelfId!==undefined?"收回子窗口":shelf?"收起文件架":"关闭空文件架"} disabled={!native || loading || busy || !!dragging || hover} onCollapse={()=>void perform(collapseShelf)}/>
    </header>
    <div className="shelf-search" data-no-window-drag><Search size={16}/><Input ref={searchInput} aria-label="搜索文件" placeholder="搜索当前文件架" value={query} onChange={e=>setQuery(e.target.value)} onKeyDown={e=>{if(e.key==="Escape" && !e.nativeEvent.isComposing){e.preventDefault();e.stopPropagation();closeSearch();}}}/>{query?<Button variant="ghost" size="icon" aria-label="清除搜索" onClick={closeSearch}><X size={14}/></Button>:<kbd aria-hidden="true">Ctrl F</kbd>}</div>
    <div className="shelf-context" hidden={!filtered} data-dropping={hover}>
      <div className="selection-actions"><Button variant="ghost" size="sm" className="filter-clear" aria-label="清除筛选" title="已启用文件筛选，点击清除" onClick={()=>setFilters(defaultFilters)}>已筛选<X size={12}/></Button></div>
    </div>
    </div>

    {preferenceWarning && <div className="error-bar" role="alert"><span>{preferenceWarning}</span><Button variant="ghost" size="icon" aria-label="关闭设置提示" onClick={()=>{setViewWarning("");setThemeWarning("");}}><X size={15}/></Button></div>}
    {error && <div className="error-bar" role="alert"><span>{error}</span><Button variant="ghost" size="icon" aria-label="关闭错误提示" onClick={()=>setError("")}><X size={15}/></Button></div>}
    {duplicateBusy && <div className="offline-note"><span role="status">{duplicateCanceling?"正在取消比较…":"正在比较选中文件内容…"}</span> <Button variant="outline" size="sm" disabled={duplicateCanceling} onClick={()=>void cancelDuplicate("user")}>取消比较</Button></div>}
    <div className="explorer-and-details"><main className="explorer-pane">
      {loading?<div className="empty-state"><p>正在恢复本地文件架…</p></div>:<DndContext sensors={sensors} collisionDetection={collision} onDragStart={e=>setDragging(Number(e.active.id))} onDragCancel={()=>setDragging(null)} onDragEnd={event=>{
        setDragging(null); if(filtered || query || sort!=="manual" || !event.over || event.over.id===event.active.id) return;
        const ids=items.map(i=>i.id),from=ids.indexOf(Number(event.active.id)),to=ids.indexOf(Number(event.over.id));
        if(from<0 || to<0) return;
        void perform(async()=>{await backend.reorder(shelfId,arrayMove(ids,from,to));await refresh();setMessage("手动顺序已保存，磁盘文件保持不变。");});
      }}>
        {visible.length?<VirtualFiles revealItem={revealItem} revealed={()=>setRevealItem(null)} items={visible} backend={backend} paused={preview||(shaping&&shapeClosing.current)} selected={chosen.map(i=>i.id)} list={list} size={size} disabled={sort!=="manual" || !!query || filtered} bound={!!bound} select={select} marquee={marquee} inspect={id=>{if(!chosen.some(i=>i.id===id))setSelected(id);setDetails(true);}} open={id=>void open(id)} drag={drag} tag={item=>void tag(item)} remove={id=>void remove(id)}/>:<div className="empty-state"><Folder size={32}/><h2>{!shelf?"主窗口暂无文件架":query || filtered?"没有匹配的文件":bound?"拖入文件，安全复制":"拖入文件，添加引用"}</h2><p>{!shelf?"可从左上菜单新建文件架，或将独立文件架合并回来":filtered?"更改筛选或搜索名称":query?"试试其他名称":bound?"重名自动编号，保留原文件":"拖入文件或从菜单添加"}</p>{!shelf&&<div className="empty-actions"><Button onClick={()=>{openShelfForm();}}>新建文件架</Button><Button variant="outline" onClick={()=>setRecycleOpen(true)}>从回收站恢复</Button></div>}{(query || filtered) && <Button variant="outline" onClick={()=>{setQuery("");setFilters(defaultFilters);}}>{filtered?query?"清除筛选和搜索":"清除筛选":"清除搜索"}</Button>}</div>}
        <DragOverlay>{dragItem && <div className="drag-preview" data-testid="drag-preview"><Thumb item={dragItem} backend={backend} size={45}/><span>{dragItem.name}</span><small>调整引用顺序</small></div>}</DragOverlay>
      </DndContext>}
    </main>{inline && current && <aside className="inspector"><header><h2>文件详情</h2><Button variant="ghost" size="icon" aria-label="关闭详情" onClick={()=>setDetails(false)}><X size={15}/></Button></header>{detail}</aside>}</div>
    <div className="window-status-strip">
      {current&&!hover&&!dragging&&<div className="shelf-file-actions" data-file-actions role="group" aria-label="选中文件操作">
        <div className="shelf-action-summary">
          {chosen.length>1 ? <><span className="selection-count" aria-label="已选数量" role="status">{chosen.length} 项</span>
            {backend.transfer&&chosen.length>16&&<small>一次最多发送 16 项</small>}</>
            : <><strong>{current.name}</strong><small>{current.status==="normal"?current.kind==="folder"?"文件夹":sizes(current.bytes):states[current.status]}</small></>}
        </div>
        <div className="shelf-action-controls">
          {canPreview&&<Button variant="ghost" size="sm" aria-label="预览选中文件" onClick={()=>setPreview(true)}><Eye size={14}/>预览</Button>}
          {backend.transfer&&canSend&&<Button variant="secondary" size="sm" aria-label="发送到设备"
            onClick={()=>openTransfer("send",selectedFiles.map(({id,name,bytes})=>({id,name,bytes})))}><Send size={14}/>发送</Button>}
          {chosen.some(item=>item.status!=="normal")&&<>
            <Button variant="ghost" size="icon" aria-label="清理选中引用" title="移入柠猫回收站，保留原文件" disabled={busy||!!running}
              onClick={()=>void perform(async()=>{
                const ids=chosen.map(item=>item.id);
                if(backend.removeReferences)await backend.removeReferences(ids);else for(const id of ids)await backend.remove(id);
                setSelected(null);
                await refresh();
              })}><Trash2 size={14}/></Button>
            {chosen.length===1&&<Button variant="ghost" size="sm" onClick={()=>setDetails(true)}>更新引用</Button>}
          </>}
        </div>
      </div>}
    </div>
    {running && <button className="compact-progress" aria-label="查看任务" onClick={()=>setTasks(true)}><span>{progress?`复制中 ${progress.file_index}/${progress.file_count}`:"任务进行中"}</span><progress aria-label="当前文件复制进度" value={progress?.bytes || 0} max={Math.max(1,progress?.total || 1)}/><span>查看</span></button>}
    <footer className={`file-status ${feedback && !running && !error && !preferenceWarning?"status-toast":"sr-only"}`} role="status">{message}</footer>
    <Sheet open={!!duplicateResult} onOpenChange={value=>{if(!value)setDuplicateResult(null);}}><SheetContent className="details-sheet" showCloseButton={false}><SheetClose asChild><Button className="sheet-dismiss" variant="ghost" size="icon" aria-label="关闭重复分析"><X size={16}/></Button></SheetClose><SheetHeader><SheetTitle>重复文件分析</SheetTitle><SheetDescription>仅比较所选文件，原文件和引用均不改变。</SheetDescription></SheetHeader>{duplicateResult && <div className="file-details duplicate-results">{duplicateResult.report.same_entity.length>0 && <section><h3>同一文件的多个引用</h3>{duplicateResult.report.same_entity.map((group,index)=><p key={index}>{group.map(id=>duplicateResult.names[id]).join("、")}</p>)}</section>}{duplicateResult.report.duplicate_contents.length>0 && <section><h3>不同文件，内容相同</h3>{duplicateResult.report.duplicate_contents.map((group,index)=><p key={index}>{group.map(entity=>entity.map(id=>duplicateResult.names[id]).join(" / ")).join("、")}</p>)}</section>}{!duplicateResult.report.same_entity.length && !duplicateResult.report.duplicate_contents.length && <p>所选文件没有发现相同内容或同一文件的多个引用。</p>}</div>}</SheetContent></Sheet>
    <Sheet open={filtersOpen} onOpenChange={setFiltersOpen}><SheetContent className="details-sheet" showCloseButton={false}><SheetClose asChild><Button className="sheet-dismiss" variant="ghost" size="icon" aria-label="关闭筛选"><X size={16}/></Button></SheetClose><SheetHeader><SheetTitle>筛选文件</SheetTitle><SheetDescription>仅筛选当前架已有记录，不扫描磁盘</SheetDescription></SheetHeader><div className="filter-form">
      <label>文件类型<select value={filters.kind} onChange={e=>setFilters(previous=>({...previous,kind:e.target.value}))}><option value="">全部类型</option>{kinds.map(kind=><option key={kind} value={kind}>{kind==="folder"?"文件夹":kind==="file"?"无扩展名或未知":kind==="link"?"链接":kind.toUpperCase()}</option>)}</select></label>
      <label>标签<select value={filters.tag} onChange={e=>setFilters(previous=>({...previous,tag:e.target.value}))}><option value="">全部标签</option>{tags.map(tag=><option key={tag} value={tag}>{tag}</option>)}</select></label>
      <label>文件状态<select value={filters.status} onChange={e=>setFilters(previous=>({...previous,status:e.target.value==="normal"?"normal":e.target.value==="issues"?"issues":""}))}><option value="">全部状态</option><option value="normal">正常</option><option value="issues">异常引用</option></select></label>
      <Button variant="outline" disabled={!filtered} onClick={()=>setFilters(defaultFilters)}>重置筛选</Button><SheetClose asChild><Button>查看结果</Button></SheetClose>
    </div></SheetContent></Sheet>
    <Sheet open={tasks} onOpenChange={setTasks}><SheetContent className="details-sheet" showCloseButton={false}><SheetClose asChild><Button className="sheet-dismiss" variant="ghost" size="icon" aria-label="关闭任务记录"><X size={16}/></Button></SheetClose><SheetHeader><SheetTitle>任务记录</SheetTitle><SheetDescription>来源保留，失败与中断记录不会自动清理</SheetDescription></SheetHeader><div className="task-list">
      {progress && <div className="copy-progress"><span>{progress.name} {progress.file_index}/{progress.file_count}</span><progress aria-label="复制任务进度" value={progress.bytes} max={Math.max(1,progress.total)}/><span>{sizes(progress.bytes)} / {sizes(progress.total)}</span></div>}
      {!data.jobs.length && <p className="muted">暂无任务</p>}
      {data.jobs.map(job=><div className="job" key={job.id}><Badge variant={["failed","interrupted","partial"].includes(job.status)?"destructive":"secondary"}>{jobStates[job.status] || job.status}</Badge><span>{job.message}</span>{activeStatus(job.status) && <Button variant="outline" onClick={()=>void perform(()=>backend.cancel(job.id))}>取消任务</Button>}{job.status==="interrupted" && job.staging && <p className="muted">上次临时文件位置：{job.staging}（未自动删除）</p>}</div>)}
    </div></SheetContent></Sheet>
    {preview&&current&&<FilePreview key={current.id} item={current} backend={backend} placeholder={images.includes(current.kind)?cachedThumbnail(current):null} onClose={()=>setPreview(false)}/>}
    <Sheet open={details && !inline && !!current} onOpenChange={value=>{if(!value)setDetails(false);}}><SheetContent className="details-sheet" showCloseButton={false}><SheetClose asChild><Button className="sheet-dismiss" variant="ghost" size="icon" aria-label="关闭详情"><X size={16}/></Button></SheetClose><SheetHeader><SheetTitle>文件详情</SheetTitle><SheetDescription>真实本地文件信息；移除引用保留原文件。</SheetDescription></SheetHeader>{width>=1000 && <Button variant="ghost" onClick={()=>setDetailPinned(true)}>固定到右侧</Button>}{detail}</SheetContent></Sheet>
    <Sheet protect open={creating} onOpenChange={value=>{if(!busy)setCreating(value);}}><SheetContent className="details-sheet" showCloseButton={false}><SheetClose asChild><Button className="sheet-dismiss" variant="ghost" size="icon" disabled={busy} aria-label={renaming!==null?"关闭重命名文件架":"关闭新建文件架"}><X size={16}/></Button></SheetClose><SheetHeader><SheetTitle>{renaming!==null?"重命名文件架":"新建文件架"}</SheetTitle></SheetHeader><form className="filter-form" onSubmit={event=>{event.preventDefault();if(busy)return;setBusy(true);setFormError("");void (async()=>{try{if(renaming!==null){await backend.renameShelf!(renaming,newName);await refresh();}else{const id=await backend.createShelf(newName,sessionShelf);await refresh();await backend.desktopSelect(id);activateShelf(id);}clearDraft(creationKey);setCreating(false);setMessage(renaming!==null?"文件架名称已更新。":"文件架已创建。");}catch(e){setFormError(String(e));}finally{setBusy(false);}})();}}>
      <label>文件架名称<Input autoFocus maxLength={60} required value={newName} onChange={e=>setNewName(e.target.value)} onKeyDown={e=>{if(e.key==="Enter" && e.nativeEvent.isComposing)e.preventDefault();}}/></label>
      {renaming===null && <><label className="shelf-session"><input type="checkbox" checked={sessionShelf} onChange={e=>setSessionShelf(e.target.checked)}/>仅本次中转</label></>}{formError && <p role="alert">{formError}</p>}<Button type="submit" disabled={busy || !newName.trim()}>{busy?"正在保存…":renaming!==null?"保存名称":"创建"}</Button>
    </form></SheetContent></Sheet>
    <Sheet protect open={copyTo} onOpenChange={value=>{if(!busy)setCopyTo(value);}}><SheetContent className="details-sheet" showCloseButton={false}><SheetClose asChild><Button className="sheet-dismiss" variant="ghost" size="icon" disabled={busy} aria-label="关闭跨架复制"><X size={16}/></Button></SheetClose><SheetHeader><SheetTitle>复制引用到其他架</SheetTitle><SheetDescription>选中 {copyIds.length} 项 保留来源架、原文件和标签</SheetDescription></SheetHeader><form className="filter-form" onSubmit={event=>{event.preventDefault();if(busy || !copyTarget)return;setBusy(true);setFormError("");void backend.copyReferences(copyTarget,copyIds).then(async added=>{await refresh();clearDraft(`${draftScope}:copy-target`);setCopyTo(false);setMessage(`已添加 ${added} 项引用；目标已有项保持不变。`);}).catch(e=>setFormError(String(e))).finally(()=>setBusy(false));}}><label>目标文件架<select value={copyTarget} onChange={e=>{const id=Number(e.target.value);setCopyTarget(id);if(!saveDraft(`${draftScope}:copy-target`,id))setFormError("草稿暂时无法保存，请保留当前窗口。");}}><option value={0}>请选择</option>{catalog.filter(s=>s.id!==shelfId && s.kind!=="bound").map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label><p className="muted">绑定目录请用拖出复制；这里仅添加引用。</p>{formError && <p role="alert">{formError}</p>}<Button type="submit" disabled={busy || !copyTarget}>{busy?"正在复制…":"复制引用"}</Button></form></SheetContent></Sheet>
  </div></DraftScope.Provider>;
}
