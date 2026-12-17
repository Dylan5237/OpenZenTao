import {test} from "node:test";
import assert from "node:assert/strict";
import {assertLab,localRequest,imageDigests} from "../../ops/lab/identity.mjs";

const server="http://127.0.0.1:4444";
const state={port:4444,baseUrl:server,project:"oztcorelab",containers:{db:"first",zentao:"second"},
  images:{mariaDb:{id:"sql",digest:imageDigests.mariaDb},zentao:{id:"web",digest:imageDigests.zentao}}};
const routes="Iface Destination\neth0 000200C0";
function inspect(mutate=()=>{},network=routes){
  return (command,name)=>{
    if(command==="exec")return network;
    const db=name==="oztcorelab-db";
    const info={
      Id:db?"first":"second",State:{Running:true},Image:db?"sql":"web",
      Config:{Labels:{"com.docker.compose.project":"oztcorelab","oztcorelab.lab":"true"}},
      NetworkSettings:{Networks:{"oztcorelab-net":{}},
        Ports:db?{"3306/tcp":null}:{"80/tcp":[{HostIp:"127.0.0.1",HostPort:"4444"}]}},
      Mounts:[{Type:"bind",Destination:"/apps/zentao/extension/custom",RW:false}],
    };
    mutate(info,db);
    return JSON.stringify([info]);
  };
}
test("容器、端口、网络、镜像摘要和只读挂载缺一即停止实验",()=>{
  assert.doesNotThrow(()=>assertLab(state,inspect()));
  for(const change of [
    r=>r.Id="other",r=>r.State.Running=false,r=>r.Image="other",
    r=>r.Config.Labels["oztcorelab.lab"]="false",r=>r.NetworkSettings.Networks.extra={},
    (r,db)=>{if(db)r.NetworkSettings.Ports["3306/tcp"]=[{}]},
    (r,db)=>{if(!db)r.NetworkSettings.Ports["80/tcp"][0].HostIp="0.0.0.0"},
    r=>r.Mounts[0].RW=true,
  ])assert.throws(()=>assertLab(state,inspect(change)));
  assert.throws(()=>assertLab(state,inspect(undefined,routes+"\neth0 00000000")));
  assert.throws(()=>assertLab({...state,baseUrl:"http://example.invalid"},inspect()));
  assert.throws(()=>assertLab({...state,images:{...state.images,zentao:{id:"web",digest:"wrong"}}},inspect()));
});
test("所有实验表单和跳转只允许同一个已核对的回环来源",()=>{
  assert.equal(localRequest(server+"/install.php",server),server+"/install.php");
  for(const v of ["http://example.invalid","http://127.0.0.1:4567","http://u@127.0.0.1:4444","https://127.0.0.1:4444"])
    assert.throws(()=>localRequest(v,server));
});
