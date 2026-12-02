const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const model = require('../app/src/main/assets/model.js');
const images = vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../app/src/main/assets/images.js'),'utf8') + ';ChatImages');
test('same-image follow-ups keep only recent completed answers about that picture', () => {
  const turn = (id,i) => ({image:{id},status:'ok',question:'q'+i,reply:'a'+i});
  const turns = [turn('a',1),turn('a',2),turn('b',3),turn('a',4),turn('a',5),{...turn('a',6),canAskText:true},{...turn('a',7),status:'error'}];
  assert.deepEqual(Array.from(images.history({id:'a'},turns),m=>m.content),['q2','a2','q4','a4','q5','a5']);
  assert.deepEqual(model.context(turns),[]);
});
test('vision gateway rejects oversized bodies, missing consent and remote image addresses before inference', async () => {
  const handler = (await import('../cloud/vision.mjs')).default;
  const env = {FREE_ONLY_CONFIRMED:'yes',DB:{},AI:{},LIMITER:{}};
  const url = 'https://example.test/v1/vision';
  const post = (data,headers={}) => handler.fetch(new Request(url,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(data)}),env);
  assert.equal((await handler.fetch(new Request(url),env)).status,200);
  assert.equal((await post({question:'Read this',image:'https://example.test/external.jpg',consentAccepted:true})).status,400);
  assert.equal((await post({}, {'content-length':'2000000'})).status,413);
  assert.equal((await post({question:'Read this',image:'/9j/',consentAccepted:false})).status,400);
});

test('image completions share the daily neuron budget with text and retain unmetered reservations', async () => {
  const handler = (await import('../cloud/vision.mjs')).default;
  const day = new Date().toISOString().slice(0,10);
  const bucket = 'budget:cloudflare:neurons';
  let used = 9000;
  const db = {prepare(query) {
    return {bind(...args) {
      if (query.startsWith('INSERT INTO quota')) {
        const [date,name,reserve,cap] = args;
        assert.equal(date,day);assert.equal(name,bucket);
        return {first() {
          if (used + reserve > cap) return null;
          used += reserve;
          return {used};
        }};
      }
      assert.match(query,/^UPDATE quota SET used=used/);
      const [delta,date,name,held] = args;
      assert.equal(date,day);assert.equal(name,bucket);assert.ok(used>=held);
      return {run() {used += delta;}};
    }};
  }};
  // The input header has a 1 x 1 JPEG frame. Inference itself is mocked.
  const jpeg = Buffer.from([255,216,255,192,0,11,8,0,1,0,1,1,1,17,0,255,217]).toString('base64');
  let usage = {prompt_tokens:392,completion_tokens:36,total_tokens:428}, calls = 0;
  const env = {DB:db,FREE_ONLY_CONFIRMED:'yes',LIMITER:{limit:async()=>({success:true})},AI:{run:async()=>{calls++;return {response:'Blue.',usage}}}};
  const ask = () => handler.fetch(new Request('https://example.test/v1/vision',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({image:jpeg,question:'What color?',consentAccepted:true})}),env);
  assert.equal((await ask()).status,200);assert.equal(used,9005);
  usage = {prompt_tokens:0,completion_tokens:0,total_tokens:0};
  assert.equal((await ask()).status,200);assert.equal(used,9205);
  usage = undefined;
  assert.equal((await ask()).status,200);assert.equal(used,9405);
  used = 9801;
  const limited = await ask();
  assert.equal(limited.status,429);assert.equal(calls,3);assert.equal(used,9801);
  assert.ok(Number(limited.headers.get('Retry-After'))>0);
  assert.equal((await limited.json()).retryAt,Date.parse(day+'T00:00:00Z')+86400000);
});

test('testing uses the image testing limiter and a missing binding fails before inference',async()=>{
 const h=(await import('../cloud/vision.mjs')).default;
 const url='https://example.test/v1/vision';
 const jpeg=Buffer.from([255,216,255,192,0,11,8,0,1,0,1,1,1,17,0,255,217]).toString('base64');
 const calls=[];
 const limiter=name=>({limit:async()=>{calls.push(name);return {success:false}}});
 const env={FREE_ONLY_CONFIRMED:'yes',DB:{},AI:{},LIMITER:limiter('public'),TEST_LIMITER:limiter('testing')};
 const send=()=>h.fetch(new Request(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({consentAccepted:true,question:'What color?',image:jpeg})}),env);
 for(const mode of ['yes','no',undefined]){
  env.NOTA_TESTING_MODE=mode;assert.equal((await send()).status,429);
 }
 assert.deepEqual(calls,['testing','public','public']);
 env.NOTA_TESTING_MODE='yes';delete env.TEST_LIMITER;
 assert.equal((await send()).status,503);
 assert.equal((await (await h.fetch(new Request(url),env)).json()).vision,false);
});

test('online-photo fallback receives only consented valid images and stops after a working model or safety refusal',async()=>{
 const h=(await import('../cloud/vision.mjs')).default;
 const jpeg=Buffer.from([255,216,255,192,0,11,8,0,1,0,1,1,1,17,0,255,217]).toString('base64');
 const url='https://photo.example/v1/vision';
 const input={image:jpeg,question:'Read the sign.',history:[],consentAccepted:true};
 let fallbackCalls=0, primaryCalls=0, reserved=true;
 const e={FREE_ONLY_CONFIRMED:'yes',LIMITER:{limit:async()=>({success:true})},DB:{prepare:()=>({bind:()=>({first:async()=>reserved?{used:200}:null})})},
  AI:{run:async()=>{primaryCalls++;return {response:'Blue sign.'};}},
  MODEL_FALLBACK:{providers:async()=>['gemini','anthropic','openai'],analyze:async(body,ip)=>{
   assert.equal(body.image,jpeg);assert.equal(body.question,input.question);assert.equal(body.consentAccepted,true);assert.equal(ip,'example');
   fallbackCalls++;return {status:200,text:'Blue sign.',provider:'gemini'};
  }}};
 const post=(body=input,headers={})=>h.fetch(new Request(url,{method:'POST',headers:{'Content-Type':'application/json','CF-Connecting-IP':'example',...headers},body:JSON.stringify(body)}),e);
 assert.deepEqual((await(await h.fetch(new Request(url),e)).json()).providers,['cloudflare','gemini','anthropic','openai']);
 assert.equal((await(await post()).json()).provider,'cloudflare');
 assert.equal((await post({...input,consentAccepted:false})).status,400);
 assert.equal((await post(input,{'X-Nota-Endurance-Provider':'anthropic'})).status,404);
 e.AI.run=async()=>({choices:[{finish_reason:'content_filter'}]});
 assert.equal((await post()).status,422);assert.equal(fallbackCalls,0);
 e.AI.run=async()=>{throw Object.assign(Error('unavailable'),{status:503});};
 assert.equal((await(await post()).json()).provider,'gemini');
 reserved=false;
 assert.equal((await(await post()).json()).provider,'gemini');
 e.LIMITER.limit=async()=>({success:false});
 assert.equal((await post()).status,429);assert.equal(fallbackCalls,2);assert.equal(primaryCalls,1);
});

test('photo edits require an image and separate consent; questions still use analysis', async () => {
 const h=(await import('../cloud/vision.mjs')).default;
 const question='Take the image and make all the spots that have white over the color white. Remove all the black covered from the photo.';
 assert.equal(images.wantsEdit(question),true);
 for(const q of ['What color are the spots?','How do I remove these spots?','Describe this design.'])assert.equal(images.wantsEdit(q),false);
 const image=Buffer.from([255,216,255,192,0,11,8,0,12,0,12,1,1,17,0,255,217]).toString('base64');
 const edited='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aHVkAAAAASUVORK5CYII=';
 const calls=[];
 const env={FREE_ONLY_CONFIRMED:'yes',DB:{},LIMITER:{limit:async()=>({success:true})},
  AI:{run:async()=>{throw Error('Unexpected inference');}},
  MODEL_FALLBACK:{createImage:async input=>{calls.push(input);return {status:200,provider:'openai',image:edited};}}};
 const ask=(route,body)=>h.fetch(new Request('https://photo.test/v1/vision/'+route,{method:'POST',
  headers:{'content-type':'application/json'},body:JSON.stringify({question,consentAccepted:true,...body})}),env);
 assert.equal((await ask('edit',{image,editConsent:false})).status,400);
 assert.equal((await ask('generate',{editConsent:false})).status,400);
 assert.equal((await ask('generate',{editConsent:true,image})).status,400);
 assert.equal((await ask('edit',{editConsent:true})).status,400);
 assert.deepEqual(calls,[]);
 for(const operation of ['edit','generate']) {
  assert.deepEqual(await (await ask(operation,{editConsent:true,...(operation==='edit'?{image}:{})})).json(),{provider:'openai',image:edited});
  assert.equal(calls.at(-1).operation,operation);
 }
 env.MODEL_FALLBACK.createImage=async()=>({status:200,provider:'openai',image});
 assert.equal((await ask('edit',{image,editConsent:true})).status,502);
 env.MODEL_FALLBACK.createImage=async()=>({status:429,retryAt:Date.now()+30000});
 const limited=await ask('generate',{editConsent:true});assert.equal(limited.status,429);assert.ok(Number(limited.headers.get('retry-after'))>0);
 for(const s of ['Create an image of a lighthouse','Please draw a blue cat','Generate a photorealistic portrait image of a woman','Make me a logo']) assert.ok(images.wantsGeneration(s),s);
 for(const s of ['What is in the image?','Create an image prompt','Draw a conclusion about the data','How do I draw a cat?']) assert.equal(images.wantsGeneration(s),false,s);
});

test('public automatic image requests use the selected provider even at the previous local limits',async()=>{
 const worker=(await import('../cloud/vision.mjs')).default;
 const url='https://photo.test/v1/vision';
 const jpeg=Buffer.from([255,216,255,192,0,11,8,0,12,0,12,1,1,17,0,255,217]).toString('base64');
 const output='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aHVkAAAAASUVORK5CYII=';
 const calls=[];
 const env={NOTA_USAGE_POLICY:'provider',FREE_ONLY_CONFIRMED:'yes',
   DB:{prepare:()=>({bind:()=>({run:()=>({})})})},
   AI:{run:async()=>{calls.push('analysis');return {response:'A red square.'};}},
   MODEL_FALLBACK:{imageProvider:async()=>'openai',providers:async()=>[],
    createImage:async data=>{calls.push(data.operation);return {status:200,provider:'openai',image:output};}}};
 const post=(path,data)=>worker.fetch(new Request(url+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({question:'Test',consentAccepted:true,...data})}),env);
 assert.equal((await (await worker.fetch(new Request(url),env)).json()).usagePolicy,'provider');
 assert.equal((await post('/edit',{image:jpeg,userInitiated:true,editConsent:false})).status,400);
 assert.equal((await post('/generate',{userInitiated:true,consentAccepted:false})).status,400);
 assert.equal((await post('/generate',{userInitiated:true})).status,200);
 assert.equal((await post('/edit',{userInitiated:true,image:jpeg})).status,200);
 assert.equal((await post('',{image:jpeg})).status,200);
 assert.deepEqual(calls,['generate','edit','analysis']);
});

test('photo corrections select the marked source and combine only its edit instructions', () => {
 const image=n=>({id:'00000000-0000-0000-0000-'+String(n).padStart(12,'0')});
 const original=image(1), rendered=image(2), revised=image(3);
 const first='Take the image and make all the spots that have white over the color white in the knit design.';
 const correction='I wanted all the ones that had a white splotch be white knit, all the blue splotch be blue knit, all the black splotches to be cropped.';
 const confirm='Yes, you can edit the image I initially sent';
 const row={image:original,editedImage:rendered,status:'ok',question:first};
 const owner={turns:[row]};
 let plan=images.editPlan(correction,owner);
 assert.equal(plan.image.id,original.id);
 assert.ok(plan.editPrompt.includes(first));assert.ok(plan.editPrompt.includes(correction));
 assert.match(plan.editPrompt,/white mark = solid white yarn/);assert.match(plan.editPrompt,/black mark = empty background/);
 assert.match(plan.editPrompt,/entire underlying object/);assert.match(plan.guideHint,/background empty/);
 assert.equal(images.editPlan('Make it brighter',owner).image.id,rendered.id);
 owner.turns.push({image:rendered,editedImage:revised,status:'ok',question:'Make it brighter'});
 assert.equal(images.editPlan(confirm,owner).image.id,original.id);
 const legacy={turns:[row,{status:'ok',question:correction,reply:'Here is the breakdown.'}]};
 plan=images.editPlan(confirm,legacy);
 assert.equal(plan.image.id,original.id);assert.ok(plan.editPrompt.includes(correction));
 const table="Here’s the breakdown:\n| Splotch Color | Desired Action |\n| White | Knit (keep white) |\n| Blue | Knit (keep blue) |\n| Black | Crop |";
 assert.ok(images.editPlan(table,{turns:[],image:original}).editPrompt.includes(table));
 assert.ok(images.editPlan('Yes, now you can edit the image',{turns:[{image:original,status:'ok',question:table}]}).editPrompt.includes(table));
 for (const q of ['How do I crop it?','What color are those spots?','Edit my paragraph','Remove it from my calendar','Create an image of a lake','Yes'])assert.equal(images.editPlan(q,owner),null,q);
 for (const changes of [{file:'file-1'},{attachment:'a text attachment'},{rehearsal:{}},{image:original,imageMode:'text'}])assert.equal(images.editPlan(correction,{...owner,...changes}),null);
 assert.equal(images.editPlan(confirm,{turns:[]}),null);
 assert.equal(images.editPlan(correction,{turns:[{...row,retired:true}]}),null);
 assert.equal(images.editPlan('Make it brighter',{turns:[row,{question:'What is the weather?'}]}),null);
 plan=images.editPlan('Make it brighter',{turns:[row],image:revised});
 assert.equal(plan.image.id,revised.id);assert.ok(!plan.editPrompt.includes(first));
 const long='Edit the photo '+('x'.repeat(1985));
 assert.equal(images.editPlan(long,owner).editPrompt,long);
});

test('marked edit briefs route on their instructions and retain the guide across long histories',()=>{
 const photo={id:'00000000-0000-0000-0000-000000000001'};
 const tab="Here’s the breakdown:\n| Splotch Color | Desired Action |\n| --- | --- |\n| White | Knit (keep white) |\n| Blue | Knit (keep blue) |\n| Black | Crop |";
 const description='The provided image contains a grid of crocheted hexagons. Based on the instructions in the text overlay:';
 const bullets=description+'\n* **White splotches:** A blue hexagon is beside this example. These should be **Knit (keep white)**.\n* **Blue splotches:** These should be **Knit (keep blue)**.\n* **Black splotches:** At the bottom and right. These should be **Cropped**.';
 const owner={image:photo,turns:[]};
 for(const text of [tab,bullets,bullets+'\nEdit the image',bullets+' Change the image','I need the image attached edited to the description  '+bullets]){
  const edit=images.editPlan(text,owner);
  assert.equal(edit?.image.id,photo.id);assert.equal(edit.useMarkerGuide,true);assert.ok(edit.guideHint);
  assert.ok(edit.editPrompt.includes(text));assert.ok(edit.editPrompt.length+2+edit.guideHint.length<=2000);
  owner.turns.push({image:photo,question:text,status:'ok',...edit});
 }
 const long=(tab+'\n'+'x'.repeat(2000)).slice(0,2000);
 const longEdit=images.editPlan(long,owner);
 assert.ok(longEdit.useMarkerGuide);assert.equal(longEdit.editPrompt,long);assert.equal(longEdit.guideHint,'');
 for(const text of [description+' Edit the image.',description+'\nChange the image','I need the image attached edited to the description below.','I’d like my photo retouched.'])assert.equal(images.wantsEdit(text),true,text);
 for(const text of ['What do these directions mean?\n'+bullets,'Please explain the instruction:\nEdit the image','  > Edit the image','Do not edit the image. '+bullets,'The note says “Edit the image.”',description+'\n* White splotches: These are next to blue yarn.\n* Black splotches: These are near the bottom.'])assert.equal(images.wantsEdit(text),false,text);
 const override=images.editPlan(tab.replace('Knit (keep white)','Knit (keep red)'),owner);
 assert.equal(override.useMarkerGuide,false);assert.match(override.editPrompt,/white mark = solid red yarn/);
});

test('a one-paragraph crochet edit applies the same whole-piece map as a list', () => {
 const owner={image:{id:'00000000-0000-0000-0000-000000000001'},turns:[]};
 const rules=['White splotches: keep the entire marked hexagon white yarn',
              'Blue splotches: keep the entire marked hexagon blue yarn',
              'Black splotches: remove the whole marked hexagon and reveal the wood beneath'];
 for(const separator of ['. ','; ','\n']){
  const question='Edit this photo of crocheted hexagons. '+rules.join(separator)+'.';
  const plan=images.editPlan(question,owner);
  assert.ok(plan.useMarkerGuide,separator);
  assert.match(plan.editPrompt,/black mark = empty background/);
  assert.match(plan.editPrompt,/blue mark = solid blue yarn/);
  assert.match(plan.editPrompt,/white mark = solid white yarn/);
  assert.equal(images.editPlan(question.replace('hexagon blue yarn','hexagon red yarn'),owner).useMarkerGuide,false);
 }
 assert.equal(images.editPlan('Recolor only the blue crocheted hexagons to burnt orange.',owner).useMarkerGuide,false);
});
