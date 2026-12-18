import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createContext,runInContext} from 'node:vm';
import {createWorkbenchController} from '../../developer/workbench/controller.mjs';
test('工作台切换服务地址后不能将原账号的凭据发给另一服务',async()=>{
  const sent=[];
  const c=createWorkbenchController({initialBaseUrl:'http://127.0.0.1:7819',postWorkbench:async (...args)=>{
    sent.push(args[0]);
    return {ok:true,data:{items:[],hasMore:false}};
  }});
  await c.saveToken("isolated-demo",{autoVerify:false});
  c.setBaseUrl("https://other.example.test");
  await c.loadProducts();
  assert.equal(sent.length,0);
});

test('正式工作台的个人工作空页只有在完整核实时才显示暂无工作',async()=>{
  const elements=new Map();
  const element=()=>({value:'',textContent:'',hidden:false,setAttribute(){},replaceChildren(){},append(){}});
  const getElementById=id=>{
    if(!elements.has(id))elements.set(id,element());
    return elements.get(id);
  };
  let gaps=['TASK_PRODUCT_UNVERIFIED'];
  const context=createContext({
    AbortController,
    document:{getElementById,createElement:element},
    window:{addEventListener(){}},
    fetch:async path=>{
      assert.equal(path,'/v1/my_work');
      return Response.json({ok:true,completeness:gaps.length?'partial':'complete',gaps,
        data:{items:[],total:0,hasMore:false,pageStamp:'a'.repeat(64)}});
    },
  });
  const workbench=readFileSync(new URL('../../ops/production/access.js',import.meta.url),'utf8');
  runInContext(workbench,context);
  await runInContext('token = "test-token"; query(true);',context);
  assert.match(getElementById('status').textContent,/可见结果为 0 项.*无法确认/);
  assert.match(getElementById('gapAlert').textContent,/TASK_PRODUCT_UNVERIFIED/);
  gaps=[];
  await runInContext('query(true);',context);
  assert.match(getElementById('status').textContent,/已核实.*暂无/);
  assert.equal(getElementById('gapAlert').hidden,true);
});
