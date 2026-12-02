'use strict';
const ChatImages = (() => {
 let feature = '';
 const valid = image => image && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(image.id);
 const photo = (image, cls, alt='Attached photo') => valid(image) ? '<img class="'+cls+'" src="/chat-image/'+image.id+'" alt="'+alt+'">' : '';
 function wantsEdit(question) {
  if (wantsGeneration(question)) return true;
  const command=String(question).trim().replace(/^(?:(?:please|hey nota|yes|okay|ok|now)[, ]+|(?:can|could|would) you (?:please )?|you can )+/i,'');
  if (/^(?:here[’']s (?:the|my) breakdown|splotch colou?r|marker colou?r)/i.test(command) &&
      /\bdesired action\b/i.test(command) && /\b(?:crop|recolou?r|remove|knit|paint)\b/i.test(command)) return true;
  return /^(?:edit|recolou?r|retouch|crop|rotate|flip|erase|inpaint|remove|replace|blur|sharpen|brighten|darken)\b/i.test(command)
    || /^(?:take|use) (?:this|the|my|that) (?:image|photo|picture|design)\b[\s\S]*?\b(?:make|remove|replace|turn|change|recolou?r|edit|crop)\b/i.test(command)
    || /^(?:make|turn|change|paint|colour|color|add)\b(?!\s+(?:a list|a plan|a guess|a note|a caption|an? description))[^.!?]*\b(?:background|white|blue|black|red|green|transparent|brighter|darker|photo|picture|image|design|black.and.white|foreground)\b/i.test(command);
 }
 function wantsGeneration(question) {
  const command=String(question).trim().replace(/^(?:(?:please|hey nota)[, ]+|(?:can|could|would) you (?:please )?)+/i,'');
  if (/^(?:draw|paint|illustrate)\b(?!\s+(?:a conclusion|a card|attention|on|from|up|parallels?|comparisons?|the line|a parallel|a comparison)\b)/i.test(command)) return true;
  return /^(?:generate|create|make|render|illustrate|design)\s+(?:me\s+)?(?:(?:a|an|the|some)\s+)?(?:(?:realistic|photorealistic|watercolou?r|digital|pixel|new|detailed|cartoon|3d|landscape|portrait|black.and.white)\s+){0,3}(?:image|picture|photo(?:graph)?|portrait|illustration|painting|poster|logo|wallpaper|drawing|sketch|artwork)\b(?!\s+(?:prompt|caption|description|file converter|gallery app)\b)/i.test(command);
 }
 // A correction can refer to marks that have disappeared from the returned image.
 // Keep the uploaded source and the last result distinct within this conversation.
 const marks = /\b(?:splotch(?:es)?|swatch(?:es)?|markings?|markers?|spots? (?:that|with)|painted (?:over|spots?)|marked (?:in|with))\b/i;
 const original = /\b(?:original(?:ly)?|initial(?:ly)?|first (?:photo|image|picture)|(?:image|photo|picture) i (?:first )?(?:sent|uploaded))\b/i;
 function correction(q) {
  return /^(?:i (?:wanted|meant|want)|actually|instead|no[, ])\b/i.test(q.trim()) &&
    /\b(?:crop(?:ped)?|recolou?r(?:ed)?|knit|stitches|brighter|darker|background|splotch(?:es)?|transparent|trimmed)\b/i.test(q);
 }
 // Promote explicit color assignments into a short, literal instruction for the editor.
 function markerRules(text){
  if(/\b(?:not|never|except|unless|don't|don’t)\s+(?:to\s+)?(?:remove|crop|paint|recolou?r|make|replace|keep)\b/i.test(text))return '';
  const colors='white|black|blue|red|green|yellow|pink|purple|orange|gray|grey|brown';
  const mapping=new RegExp('\\b('+colors+') (?:splotch(?:es)?|marks?|spots?|over (?:the )?colou?r|covered|paint)[^,.!;\\n]{0,65}?\\b(?:be|them|keep|to) (?:be )?('+colors+'|cropped|removed)\\b','gi');
  const actions=new Map();
  for(const match of text.matchAll(mapping))actions.set(match[1].toLowerCase(),match[2].toLowerCase());
  const removeFirst=new RegExp('\\b(?:remove|crop out) (?:all )?(?:the )?('+colors+') (?:covered|marked|splotches|spots)\\b','gi');
  for(const match of text.matchAll(removeFirst))if(!actions.has(match[1].toLowerCase()))actions.set(match[1].toLowerCase(),'removed');
  if(!actions.size)return '';
  const textile=/\b(?:knit|crochet|yarn|stitches)\b/i.test(text);
  const material=textile?' yarn':' material';
  const extent=textile?' Include every stitch from the center through the outermost row and seam. A removed piece leaves bare background across its whole footprint, including its outline; remove the entire piece rather than punching a hole in it.':' Include the outer edges of each selected object.';
  return 'Final appearance, one whole object per mark: '+[...actions].map(([from,to])=>
   ['cropped','removed'].includes(to)?from+' mark = empty background with no object':from+' mark = solid '+to+material+', edge to edge'
  ).join('. ')+'. No original colored rims, rings or outlines may remain around marked objects.'+extent;
 }
 function editTurn(t) {
  return !!t.image && t.imageMode!=='text' && (t.editPrompt !== undefined || wantsEdit(t.question));
 }
 function editPlan(question, owner, attachment=owner.attachment) {
  if (!question || owner.file || attachment || owner.rehearsal) return null;
  const isCorrection=correction(question), direct=wantsEdit(question);
  const repeat=/^(?:(?:yes|okay|ok|please)[, ]+)?(?:try (?:it |the edit )?again|redo (?:it|the edit)|apply (?:those|these|the) (?:changes|edits))[.! ]*$/i.test(question.trim());
  if (!direct && !isCorrection && !repeat) return null;
  if (!owner.image && wantsGeneration(question) && !/^paint (?:it|the (?:background|foreground)|those|these)\b/i.test(question.trim())) return null;
  if (owner.image && owner.imageMode==='text') return null;

  const explicitSource=original.test(question) && /\b(?:photo|image|picture|upload)\b/i.test(question);
  const older=[];
  let previous=null;
  for (let i=owner.turns.length-1;i>=0;i--) {
   const t=owner.turns[i];
   if(t.retired) continue;
   if(valid(t.image)||valid(t.editedImage)){previous=t;break;}
   if(!t.file && !t.attachment && !t.practice && !t.kind && !t.phone &&
      (correction(t.question) || (wantsEdit(t.question) && /\b(?:photo|picture|image|splotch)\b/i.test(t.question)))){
    older.unshift(t.question);continue;
   }
   if(!explicitSource) break;
   older.length=0;
  }
  const selected=valid(owner.image)?owner.image:null;
  if (!selected && !previous) return null;
  // Short prose edits and unrelated commands still belong to their normal tools.
  if (!selected && direct && !isCorrection && !repeat && !explicitSource &&
      !/\b(?:photo|image|picture|background|foreground|splotch|it|brighter|darker|transparent|black.and.white)\b/i.test(question) &&
      !/^(?:crop|recolou?r|retouch|rotate|inpaint|brighten|darken|flip)\b/i.test(question.trim())) return null;
  if (!selected && /\b(?:paragraph|sentence|essay|document|spreadsheet|code|script|shopping list|calendar|appointment|meeting|reminder|contact|email)\b/i.test(question) &&
      !/\b(?:photo|image|picture)\b/i.test(question)) return null;
  const related=previous && (!selected || [previous.image?.id, previous.editedImage?.id].includes(selected.id));
  if(repeat && !(related && (editTurn(previous)||valid(previous.editedImage))))return null;
  if(isCorrection && !selected && !editTurn(previous) && !valid(previous.editedImage) && !marks.test(question))return null;

  let image=selected || previous.editedImage || previous.image;
  // Follow only the chain that produced this photo, including older saved chats.
  let source=related ? previous.image || previous.editedImage : image;
  const instructions=related ? older : [];
  if(related){
   for(let i=owner.turns.indexOf(previous);i>=0;i--){
    const t=owner.turns[i];
    if(t.retired || !valid(t.image))continue;
    if(t.image.id!==source.id && t.editedImage?.id!==source.id)continue;
    source=t.image;
    if(editTurn(t)||correction(t.question))instructions.unshift(t.question);
   }
  }
  const useSource=explicitSource || marks.test(question) || ((repeat || /\bedit (?:the|that|this) (?:image|photo|picture)\b/i.test(question)) && instructions.some(q=>marks.test(q)));
  if(!selected && useSource)image=source;
  if(!useSource && !repeat && image.id!==source.id)instructions.length=0;
  const annotated=marks.test(question) || (useSource && instructions.some(q=>marks.test(q)));
  const guidance=annotated ? 'Use the flat painted marks as a position-by-position edit map. Each mark selects the entire underlying object, all the way to its edges. If the user assigns that object a color, REPLACE its original color completely using its real material and texture in the assigned color. If assigned removal, delete that entire object and show the background through its footprint. Keep every surviving object in its original position. Erase all marker ink from the finished photograph.' : '';
  // Retain the complete latest request. Add the most recent relevant instructions
  // that fit the edit endpoint, in the order the user gave them.
  const parts=[question];
  let room=2000-question.length;
  for(const q of [...new Set(instructions)].reverse()){
   if(q!==question && q.length+2<=room){parts.unshift(q);room-=q.length+2;}
  }
  const order='Follow the instructions in order. The latest takes priority.';
  if(parts.length>1 && room>=order.length+2){parts.unshift(order);room-=order.length+2;}
  if(guidance && guidance.length+2<=room){parts.unshift(guidance);room-=guidance.length+2;}
  let textileGuide=false;
  if(annotated){
   const rules=markerRules(instructions.concat(question).join(' '));
   if(rules && rules.length+2<=room){
    parts.push(rules);
    textileGuide=rules.includes('white mark = solid white yarn') && rules.includes('blue mark = solid blue yarn') &&
      rules.includes('black mark = empty background') && (rules.match(/ mark = /g)||[]).length===3;
   }
  }
  let guideHint='';
  if(textileGuide){
   const key='The image includes a placement guide. Keep its solid neutral background empty wherever pieces were removed. Continue the photographic background there. Add no yarn or checkerboard to this space. Keep each surviving motif at its marked position.';
   if(parts.join('\n\n').length+2+key.length<=2000)guideHint=key;
  }
  return {image, guideHint, imageMode:selected?owner.imageMode:previous.imageMode, editPrompt:parts.join('\n\n')};
 }
 function allImages(owner) { return [owner.image,...owner.turns.flatMap(t=>[t.image,t.editedImage])]; }
 function editedPhoto(t,i) {
  if (!valid(t.editedImage)) return '';
  return '<button class="turn-image" data-action="view-edit" data-i="'+i+'" aria-label="View image">'+photo(t.editedImage,'message-image',t.generateImage?'Generated image':'Edited photo')+'</button>';
 }
 function previewEdit(i) {
  const image=thread.turns[i]?.editedImage;
  if(!valid(image))return;
  modal(thread.turns[i].generateImage?'Generated image':'Edited photo',photo(image,'image-preview',thread.turns[i].generateImage?'Generated image':'Edited photo')+button('save-edit','Save photo','down','data-i="'+i+'"')+button('use-edit','Use for another edit','image','data-i="'+i+'"'),'image-preview');
 }
 function menu() {
  modal('Add attachment',(!thread.image&&!thread.file&&!thread.attachment?button('generate-image','Create an image','image'):'')+button('camera','Camera','camera')+button('pick-image','Photos','image')+button('pick-file','Files','clip'),'attachments');
 }
 function pick(action) {
  closeSheet();
  if (!thread.temporary) {threads.set(thread.id,thread);saveThread();}
  if(action==='camera') N.takePhoto(thread.id,thread.temporary);
  else if(action==='pick-file') N.pickChatFile(thread.id,thread.temporary);
  else N.pickImage(thread.id,thread.temporary);
 }
 function removeUnused(images) {
  const retained=new Set();
  for (const owner of [...threads.values(),thread]) {
   for (const image of allImages(owner)) if (valid(image)) retained.add(image.id);
  }
  for (const image of images) if (valid(image) && !retained.has(image.id)) N.discardImage(image.id);
 }
 function detach() {
  const previous=thread.image;
  delete thread.image;delete thread.imageMode;saveThread();removeUnused([previous]);syncComposer();
 }
 function stage(image, selection) {
  const previous=thread.image;
  ChatFiles.clear();thread.attachment='';thread.image=image;thread.imageMode=selection;
  saveThread();removeUnused([previous]);navigate('chat');$('question').focus();
 }
 function picked(target,raw) {
  let image;try {image=JSON.parse(raw);} catch (_) {return;}
  if (!valid(image)) return;
  if (target!==thread.id || thread.rehearsal) {removeUnused([image]);notice('Return to the chat and select the photo again.');return;}
  stage(image,'preferred');
 }
 function preview(index) {
  const past=Number.isInteger(index),image=past?thread.turns[index]?.image:thread.image;
  if (!valid(image)) return;
  modal('Photo',photo(image,'image-preview')+button('write-photo-edit','Edit this photo','pen',past?'data-i="'+index+'"':'')+(image.shelfId?button('fs-detail','Open in Files','folder','data-id="'+M.esc(image.shelfId)+'"'):'')+(past?button('reuse-image','Ask about this photo','chat','data-i="'+index+'"','primary'):''),'image-preview');
 }
 function mode(selection) {
  if(selection==='text')return 'text';
  if(!N.cloud() || selection==='local')return 'local';
  return prefs.photoSharing==='local'?'local':'cloud';
 }
 function creationEnabled() {
  return N.cloud() && prefs.openAIImages!==false;
 }
 function settings() {
  const online=prefs.photoSharing!=='local';
  return '<h3>Photos</h3><p class="desc">Automatic routing sends photo questions to a vision provider and sends requested image creations and edits to OpenAI. You can keep photos on this phone.</p><div class="chips">'+
   [['local','On this phone'],['online','Automatic']].map(([v,label])=>{
    const active=(v==='online')===online;
    return button('photo-setting',label,null,'data-val="'+v+'" aria-pressed="'+active+'"','pill'+(active?' selected':''));
   }).join('')+'</div>'+
   button('toggle-image-creation',prefs.openAIImages===false?'OpenAI image creation off':'OpenAI image creation on',prefs.openAIImages===false?'lock':'check','','choice framed')+
   '<div id="local-vision-option">' +downloadOption()+'</div>';
 }
 function downloadOption(){
  if(feature==='downloadable')return button('setup-vision','Download on-device photo analysis','down','','text-btn');
  return feature==='downloading'?'<small>Downloading on-device photo analysis…</small>':'';
 }
 function history(image, prior) {
  return prior.filter(t=>t.image?.id===image.id&&t.status==='ok'&&!t.canAskText&&!t.retired&&t.reply)
   .slice(-3).flatMap(t=>[{role:'user',content:t.question.slice(0,1000)},{role:'assistant',content:t.reply.slice(0,1000)}]);
 }
 function composer() {
  const hint=mode(thread.imageMode)==='local'?'Stays on this phone':mode(thread.imageMode)==='text'?'Shares text only':'Shared when you send';
  return '<div class="attached-image"><button data-action="preview-image" aria-label="View attached photo">'+photo(thread.image,'image-thumb')+'<span>Photo<small>'+hint+'</small></span></button><button class="bare" data-action="detach-image" aria-label="Remove photo">'+icon('close')+'</button></div>';
 }
 function turnPhoto(t,i) {return '<button class="turn-image" data-action="turn-image" data-i="'+i+'" aria-label="View attached photo">'+photo(t.image,'message-image')+'</button>';}
 function reuse(index,textOnly) {
  if(job){notice('Finish or stop the current reply first.');return;}
  const t=thread.turns[index];if(!valid(t?.image))return;
  stage(t.image,textOnly?'text':'preferred');
  if(textOnly){setDraft(t.question);if(N.cloud())send();else notice('Cloud questions are off in Settings.');}
 }
 function event(name,args) {
  if(name==='imagePicked'){picked(...args);return true;}
  if(name==='imageStatus'){feature=args[0];if(sheet==='settings'&&$('local-vision-option'))$('local-vision-option').innerHTML=downloadOption();return true;}
  if(name==='sharedImage'){
   if(thread.rehearsal){
    modal('Open shared photo?', '<p class="desc">Open the photo in a regular chat. Leaving a temporary rehearsal discards that rehearsal.</p>'+button('open-shared-image','Open photo','image','','primary'));return true;
   }
   N.acceptSharedImage(thread.id,thread.temporary);return true;
  }
  return false;
 }
 return {creationEnabled,valid,editPlan,editTurn,wantsEdit,wantsGeneration,allImages,editedPhoto,previewEdit,stage,menu,pick,preview,detach,removeUnused,event,history,composer,turnPhoto,reuse,mode,settings};
})();
