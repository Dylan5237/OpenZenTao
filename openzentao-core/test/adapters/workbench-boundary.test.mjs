import test from 'node:test';
import assert from 'node:assert/strict';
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
