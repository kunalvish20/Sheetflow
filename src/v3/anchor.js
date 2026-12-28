import {useEffect,useLayoutEffect,useRef,useState} from 'react';
const useBeforePaint=typeof window==='undefined'?useEffect:useLayoutEffect;
// Keeps a menu next to its button and inside the window: opens upward or scrolls when space is short.
export function useAnchor(open,align='left',match=false){
 const anchor=useRef(),pop=useRef(),[style,setStyle]=useState({position:'fixed',visibility:'hidden',top:0,left:0});
 useBeforePaint(()=>{if(!open)return;const place=()=>{const a=anchor.current?.getBoundingClientRect(),p=pop.current;if(!a||!p)return;const gap=5,edge=8,w=match?a.width:Math.min(p.offsetWidth,innerWidth-edge*2),h=p.scrollHeight+2,below=innerHeight-a.bottom-gap-edge,above=a.top-gap-edge,up=below<Math.min(h,260)&&above>below,space=Math.max(120,Math.min(up?above:below,520)),tall=Math.min(h,space),left=Math.max(edge,Math.min(align==='right'?a.right-w:a.left,innerWidth-w-edge));
   setStyle(s=>{const n={position:'fixed',left:Math.round(left),top:Math.round(up?a.top-gap-tall:a.bottom+gap),maxHeight:space,maxWidth:innerWidth-edge*2,...(match?{width:w,minWidth:0}:{})};return s.left===n.left&&s.top===n.top&&s.maxHeight===n.maxHeight&&s.width===n.width&&!s.visibility?s:n;});};
  place();const ro=typeof ResizeObserver==='function'?new ResizeObserver(place):null;if(pop.current)ro?.observe(pop.current);addEventListener('scroll',place,true);addEventListener('resize',place);return()=>{ro?.disconnect();removeEventListener('scroll',place,true);removeEventListener('resize',place);};},[open,align,match]);
 return [anchor,pop,style];
}
