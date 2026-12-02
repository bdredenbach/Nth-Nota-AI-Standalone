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
