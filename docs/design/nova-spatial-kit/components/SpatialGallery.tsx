import React, {useRef,useState} from 'react';
import './spatial-gallery.css';
export type Item={id:string;title:string;kind:'movie'|'series'|'live';artwork:string;synopsis:string};
export function SpatialGallery({items,onOpen}:{items:Item[];onOpen:(item:Item)=>void}){
 const scroller=useRef<HTMLDivElement>(null); const [p,setP]=useState(0); const [hover,setHover]=useState<number|null>(null);
 const active=Math.min(items.length-1,Math.max(0,Math.round(p))); const item=items[hover??active]??items[active];
 const step=520; const go=(i:number)=>{setHover(null);scroller.current?.scrollTo({top:Math.max(0,Math.min(items.length-1,i))*step,behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});};
 if(!items.length)return <p>No titles available.</p>;
 return <section aria-label="NOVA Orbit" className="sc-gallery" onKeyDown={e=>{if(e.key==='Escape')setHover(null);if(['ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();go(active+(e.key==='ArrowRight'?1:-1));}}}>
 <div ref={scroller} className="sc-scroll" onScroll={e=>{setP(e.currentTarget.scrollTop/step);setHover(null);}}>
 <div style={{height:`calc(100% + ${(items.length-1)*step}px)`}}><div className="sc-stage" onMouseLeave={()=>setHover(null)}>
 <div className="sc-world">{items.map((it,i)=>{const d=i-p;if(Math.abs(d)>4)return null;const x=d*220;return <button key={it.id} className={`sc-poster ${it.kind==='live'?'sc-live':''}`} aria-label={`Explore ${it.title}`} aria-current={i===active?'true':undefined} onMouseEnter={()=>setHover(i)} onFocus={()=>setHover(i)} onClick={()=>i===active?onOpen(it):go(i)} style={{transform:`translate3d(${x}px,0,${-Math.abs(d)*190}px) rotateY(${-Math.max(-1,Math.min(1,d))*22}deg)`,opacity:Math.max(.15,1-Math.abs(d)*.17),zIndex:10-Math.round(Math.abs(d))}}><img src={it.artwork} alt=""/></button>;})}</div>
 <aside className="sc-detail"><small>{item.kind.toUpperCase()}</small><h2>{item.title}</h2><p>{item.synopsis}</p><button onClick={()=>onOpen(item)}>{item.kind==='live'?'Channel details':item.kind==='series'?'Explore series':'View details'}</button></aside>
 </div></div></div><nav className="sc-controls" aria-label="Gallery navigation"><button disabled={active===0} onClick={()=>go(active-1)}>Previous</button><span aria-live="polite">{active+1} / {items.length}</span><button disabled={active===items.length-1} onClick={()=>go(active+1)}>Next</button></nav>
 </section>;
}
