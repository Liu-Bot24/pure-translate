import React from 'react';
import {createRoot} from 'react-dom/client';
import {Editor,EditorState,ContentState,CompositeDecorator} from 'draft-js';
import {schema} from 'prosemirror-schema-basic';
import {EditorView} from 'prosemirror-view';
import {EditorState as PMState} from 'prosemirror-state';
import {history,undo} from 'prosemirror-history';
import {keymap} from 'prosemirror-keymap';
import {createEditor,$getRoot,$createParagraphNode,$createTextNode} from 'lexical';
import {registerRichText} from '@lexical/rich-text';
import {registerHistory,createEmptyHistoryState} from '@lexical/history';
const surface=document.querySelector('x-editor')?.shadowRoot??document;
const mount=surface.querySelector('#mount');
window.start=(kind,lines)=>{
  if(kind==='Draft'){
    const decorator=new CompositeDecorator([{
      strategy(block,mark){
        const at=block.getText().indexOf('@Guest');
        if(at!==-1)mark(at,at+6);
      },
      component:props=>React.createElement('span',{contentEditable:false,'data-mention':true},props.children)
    }]);
    function Composer(){
      const [value,setValue]=React.useState(()=>EditorState.createWithContent(ContentState.createFromText(lines.join('\n')),decorator));
      window.report=()=>value.getCurrentContent().getBlocksAsArray().map(b=>b.getText());
      return React.createElement(Editor,{editorState:value,onChange:setValue});
    }
    createRoot(mount).render(React.createElement(Composer));
  }else if(kind==='ProseMirror'){
    let view=new EditorView(mount,{state:PMState.create({schema,
      doc:schema.node('doc',null,lines.map(line=>schema.node('paragraph',null,[schema.text(line)]))),
      plugins:[history(),keymap({'Mod-z':undo})]})});
    window.report=()=>Array.from({length:view.state.doc.childCount},(_,i)=>view.state.doc.child(i).textContent);
  }else if(kind==='Lexical'){
    mount.contentEditable='true';
    let editor=createEditor({namespace:'fixture',onError:e=>{throw e}});
    editor.setRootElement(mount);
    registerRichText(editor);
    registerHistory(editor,createEmptyHistoryState(),250);
    editor.update(()=>{const root=$getRoot();root.clear();for(const line of lines)root.append($createParagraphNode().append($createTextNode(line)))},{discrete:true});
    window.report=()=>editor.getEditorState().read(()=>$getRoot().getChildren().map(p=>p.getTextContent()));
  }
};
window.place=(text,i)=>{
  const field=surface.querySelector('[contenteditable=true]');
  field.focus();
  const walker=document.createTreeWalker(field,NodeFilter.SHOW_TEXT);
  for(let n=walker.nextNode();n;n=walker.nextNode()){
    if(n.nodeValue===text){surface.getSelection().collapse(n,i);return true;}
  }
  return false;
};
window.dom=()=>surface.querySelector('[contenteditable=true]').innerText.replaceAll('\n\n','\n').split('\n');
document.addEventListener('submit',e=>{e.preventDefault();window.sent=true});
