// Regression checks from the 1.0.0 review. Run via npm test after compilation.
const test = require('node:test');
const assert = require('node:assert/strict');
const local = require('node:module').createRequire(require.resolve('../package.json'));
const axios = local('axios');
const ext = local('./build/module.js').default;
const {resolveKnowledgeScope, buildExternalIdentifier} =
  local('./build/knowledge-connectors/topdeskKnowledgeConnector.js');
const {stripHtml} = local('./build/lib/text.js');
const connection = {host:'example.test', username:'test', applicationToken:'dummy'};
const html = '<html>Sign in</html>';
const scope = resolveKnowledgeScope({origin: connection.host, visibility:'ssp', includeNews:false,
  statusNames:[], includeOperatorComments:false});
const source = {knowledgeSourceId:'old', externalIdentifier:buildExternalIdentifier(scope.scopeKey,'old'),
  name:'Existing article', chunkCount:1};
const article = {
  id:'35b3df7a-9b29-49a7-baa5-3ee984f39eb7', number:'KI 0080',
  visibility:{sspVisibility:'VISIBLE',sspVisibilityFilteredOnBranches:false,
    operatorVisibilityFilteredOnBranches:false},
  translation:{language:'en', modificationDate:'2026-01-01T10:00:00Z',
    content:{title:'Title',content:'x'.repeat(900)}}
};
const calls = [];
let handler;
axios.defaults.adapter = async config => {
  calls.push(config);
  const [status,data] = await handler(config, calls.length);
  const response = {status, data, config, headers:{}, statusText:String(status)};
  if (status >= 300) throw Object.assign(new Error('Mock HTTP ' + status), {response});
  return response;
};
function mock(fn) { calls.length = 0; handler = fn; }
async function sync(config = {}) {
  const deleted=[], upserts=[], chunks=[];
  const api = {
    deleteKnowledgeSource:async p=>deleted.push(p.knowledgeSourceId),
    upsertKnowledgeSource:async p=>{ upserts.push(p); return {knowledgeSourceId:'new'}; },
    createKnowledgeChunk:async p=>chunks.push(p)
  };
  let error;
  try {
    await ext.knowledge[0].function({api,sources:[source],config:{connection,visibility:'ssp',...config}});
  } catch (e) { error=e; }
  return {deleted, upserts, chunks, error};
}
async function runNode(type, overrides={}) {
  const node=ext.nodes.find(n=>n.type===type);
  const config={...Object.fromEntries(node.fields.map(f=>[f.key,f.defaultValue])),connection,...overrides};
  const childConfigs=(node.dependencies?.children || []).map(type=>({type,id:type}));
  const writes=[];
  let branch;
  const api={setNextNode:id=>{branch=id;}, addToContext:(key,value)=>writes.push({key,value}),
    addToInput:(key,value)=>writes.push({key,value})};
  await node.function({config,childConfigs,cognigy:{api,input:{},context:{}}});
  return {branch,...writes.at(-1)};
}
const create={callerEmail:'test@example.test',briefDescription:'Paper jam'};

test('Control | complete empty list removes a stale source', async ()=>{
  mock(()=>[200,{item:[]}]);
  const result=await sync();
  assert.ifError(result.error);
  assert.deepEqual(result.deleted,['old']);
});
test('Control | HTTP failure leaves existing sources intact',async ()=>{
  mock(()=>[403,{message:'Denied'}]);
  const result=await sync();
  assert.ok(result.error);
  assert.deepEqual(result.deleted,[]);
});
for(const [name,reply] of [
  ['HTML page',()=>[200,html]],
  ['missing item ID',(_,n)=>[200,{item:n===1?[{number:'KI 1'}]:[]}]],
  ['invalid cap probe',(_,n)=>[200,n===1?{item:[article]}:{}]]
]) test('R1 | no cleanup on '+name,async ()=>{
  mock(reply);
  const result=await sync({maxItems:1});
  assert.deepEqual(result.deleted,[]);
  assert.ok(result.error);
});
test('R2 | shared SSP import excludes branch-limited knowledge',async ()=>{
  mock(()=>[200,{item:[{...article,visibility:{...article.visibility,sspVisibilityFilteredOnBranches:true}}]}]);
  const result=await sync();
  assert.equal(result.chunks.length,0);
  assert.equal(result.upserts.length,0);
});
for (const [type,inputs,expected] of [
  ['checkConnection',{},'onConnectionFailed'],
  ['createIncident',create,'onIncidentFailed'],
  ['getIncident',{identifier:'I 123'},'onErrorIncident'],
  ['searchIncidents',{},'onErrorIncidents']
]) test('R3 | '+type+' rejects a 200 sign-in page',async ()=>{
  mock(()=>[200,html]);
  assert.equal((await runNode(type,inputs)).branch,expected);
});
test('R4 | partial create inherits caller and sends a main reference',async ()=>{
  mock(()=>[201,{id:'partial',number:'I 2'}]);
  const result=await runNode('createIncident',{...create,status:'partial',
    additionalFields:{mainIncident:{number:'I 1'}}});
  assert.equal(result.branch,'onIncidentCreated');
  const body=JSON.parse(calls.at(-1).data);
  assert.equal(body.mainIncident.number,'I 1');
  assert.ok(!body.callerLookup && !body.caller,'Partial must inherit the main incident caller');
});
test('R4 | searching for partials explicitly includes them',async ()=>{
  mock(()=>[204,'']);
  await runNode('searchIncidents',{status:'partial'});
  assert.equal(String(calls[0].params.all),'true');
});
test('R5 | respect the configured context key when both fields exist',async ()=>{
  mock(()=>[200,{version:'4.2.10'}]);
  const result=await runNode('checkConnection',{storeLocation:'context',contextKey:'checks.version'});
  assert.equal(result.key,'checks.version');
});
test('R6 | standard search page fits the default Cognigy storage budget',async ()=>{
  mock(()=>[200,Array.from({length:10},(_,i)=>({id:String(i),request:'x'.repeat(6500)}))]);
  const result=await runNode('searchIncidents');
  const bytes=Buffer.byteLength(JSON.stringify(result.value));
  assert.ok(bytes<62*1024,'Stored '+bytes+' bytes');
});
test('R7 | distinguish ambiguous callers from unknown callers',async ()=>{
  mock((_,n)=>n===1?[400,[{message:'Multiple matching callers'}]]:[201,{id:'2',number:'I 2'}]);
  const result=await runNode('createIncident',create);
  assert.equal(calls.length,1);
  assert.equal(result.branch,'onIncidentFailed');
});
test('R8 | changed chunk boundaries invalidate a same-count source',async ()=>{
  mock(()=>[200,{item:[article]}]);
  const runs=[];
  for(const maxChunkCharacters of [600,500]){
    const r=await sync({maxChunkCharacters});
    assert.ifError(r.error);
    const p=r.upserts[0];
    assert.ok(p);
    runs.push({lengths:r.chunks.map(c=>c.text.length),
      signature:[p.externalIdentifier,p.chunkCount,p.contentHashOrTimestamp]});
  }
  assert.notDeepEqual(runs[0].lengths,runs[1].lengths);
  assert.notDeepEqual(runs[0].signature,runs[1].signature);
});
test('R9 | invalid numeric HTML entity does not abort processing',()=>{
  assert.doesNotThrow(()=>stripHtml('<p>Before &#1114112; after</p>'));
});
test('Control | a valid cap probe prevents deletion when more results exist',async ()=>{
  mock((_,n)=>[200,{item:n===1?[article]:[{id:'old',number:'KI 1'}]}]);
  const result=await sync({maxItems:1});
  assert.ifError(result.error);
  assert.deepEqual(result.deleted,[]);
  assert.equal(calls.length,2);
});
test('Control | base64 upload builds multipart data without downloading',async ()=>{
  mock(()=>[200,{id:'file'}]);
  const result=await runNode('uploadIncidentAttachment',{identifier:'I 1',sourceType:'base64',
    base64Content:'aGVsbG8=',fileName:'hello.txt',invisibleForCaller:true});
  assert.equal(result.value.id,'file');
  assert.equal(calls.length,1);
  assert.equal(calls[0].method,'post');
  assert.match(calls[0].headers.get('Content-Type'),/^multipart\/form-data; boundary=/);
  assert.match(calls[0].data.getBuffer().toString(),/name="invisibleForCaller"\r\n\r\ntrue/);
});
test('Control | a 429 write is not replayed',async ()=>{
  mock(()=>[429,{message:'Slow down'}]);
  const result=await runNode('createIncident',create);
  assert.equal(calls.length,1);
  assert.equal(result.branch,'onIncidentFailed');
  assert.equal(result.value.error.status,429);
});
for (const type of ['listProgressTrail','listIncidentAttachments']) {
  test('R10 | '+type+' distinguishes a full last page from a partial response',async ()=>{
    const flags=[];
    for (const status of [200,206,204]) {
      mock(()=>[status,status===204?'':[{id:'1'}]]);
      const {value}=await runNode(type,{identifier:'I 1',pageSize:'1'});
      assert.equal(value.count,status===204?0:1);
      flags.push(value.hasMore);
    }
    assert.deepEqual(flags,[false,true,false]);
  });
}
