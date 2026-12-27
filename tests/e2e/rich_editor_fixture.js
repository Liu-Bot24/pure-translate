import React from 'react'
import {createRoot} from 'react-dom/client'
import {createEditor,Node} from 'slate'
import {withHistory} from 'slate-history'
import {Slate,Editable,withReact} from 'slate-react'
import Quill from 'quill'
window.start=async(kind,lines,hidden)=>{
 const m=document.getElementById('mount')
 const field=()=>document.querySelector('[contenteditable=true]')
 window.plain=()=>field().innerText.replace(/\n+/g,'\n').split('\n')
 window.visible=()=>field()
 if(kind==='Slate'){
   const ed=withReact(withHistory(createEditor()))
   const initialValue=lines.map(text=>({type:'paragraph',children:[{text}]}))
   createRoot(m).render(React.createElement(Slate,{editor:ed,initialValue},React.createElement(Editable,{spellCheck:false})))
   window.report=()=>ed.children.map(c=>Node.string(c))
 }else if(kind==='Quill'){
   const q=new Quill(m,{modules:{toolbar:false},theme:null})
   q.setText(lines.join('\n')+'\n','silent')
   q.history.clear()
   window.report=()=>q.getText().trimEnd().split('\n')
 }else{
   const [ed]=await tinymce.init({target:document.getElementById('tiny'),license_key:'gpl',base_url:'/temp',toolbar:false,menubar:false,skin_url:'/test-skin',
    skin:hidden?false:'oxide',content_css:false,mode:'exact',suffix:'.min',height:200,inline:kind==='TinyInline'})
   ed.setContent(lines.map(t=>'<p>'+t+'</p>').join(''))
   ed.undoManager.clear()
   ed.undoManager.add()
   window.active=ed
   window.report=()=>Array.from(new DOMParser().parseFromString(ed.getContent(),'text/html').body.children).map(n=>n.textContent)
   window.plain=()=>Array.from(ed.getBody().children).map(n=>n.textContent)
   window.visible=()=>ed.getBody()
 }
}
window.place=(text,i)=>{
 const el=window.visible()
 if(window.active)active.focus()
 el.focus()
 const walker=el.ownerDocument.createTreeWalker(el,NodeFilter.SHOW_TEXT)
 for(let n=walker.nextNode();n;n=walker.nextNode()){
  if(n.nodeValue===text){
   const sel=el.ownerDocument.getSelection()
   sel.collapse(n,i)
   return true
  }
 }
 return false
}
document.addEventListener('submit',e=>{e.preventDefault();window.sent=true})
