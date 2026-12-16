import {execFileSync} from "node:child_process";

const project="oztcorelab";
export const imageDigests={
  zentao:"hub.zentao.net/app/zentao@sha256:01fe3eeaa4c174c12bcbd3a6a969bf7bc4283c2adc5ab0c6f64fd69dc38e3204",
  mariaDb:"mariadb@sha256:0ba11696aa4be8d463eaf2316212ffb1e0fb4a4430b2fff076eb518c8a1328e1",
};
function docker(...args) {
  try {
    return execFileSync("docker",args,{encoding:"utf8",windowsHide:true,timeout:10000,stdio:["ignore","pipe","pipe"]});
  } catch { throw Error("无法核实专属隔离环境"); }
}
function requireLab(ok) {
  if(!ok)throw Error("隔离实例、镜像或回环绑定不一致，停止访问");
}
export function assertLab(state,run=docker) {
  requireLab(state?.project===project && Number.isInteger(state.port) && state.port>0 && state.port<=65535 &&
    state.baseUrl==="http://127.0.0.1:"+state.port);
  for(const role of ["db","zentao"]) {
    const [info]=JSON.parse(run("inspect",project+"-"+role));
    const key=role==="db"?"mariaDb":"zentao";
    const image=state.images?.[key];
    requireLab(info.Id===state.containers[role] && info.State.Running && info.Image===image?.id &&
      image.digest===imageDigests[key] && info.Config.Labels["com.docker.compose.project"]===project &&
      info.Config.Labels["oztcorelab.lab"]==="true" &&
      Object.keys(info.NetworkSettings.Networks).join(",")===project+"-net");
    const published=Object.entries(info.NetworkSettings.Ports).filter(([,bindings])=>bindings?.length);
    if(role==="db")requireLab(!published.length);
    else {
      const bindings=info.NetworkSettings.Ports["80/tcp"];
      requireLab(published.length===1 && bindings?.length===1 && bindings[0].HostIp==="127.0.0.1" &&
        bindings[0].HostPort===String(state.port) && info.Mounts.some(m=>m.Type==="bind" &&
        m.Destination==="/apps/zentao/extension/custom" && !m.RW));
    }
    const routes=run("exec",info.Id,"cat","/proc/net/route").trim().split(/\r?\n/);
    requireLab(routes.length>=2 && !routes.some(line=>line.trim().split(/\s+/)[1]==="00000000"));
  }
}
export function localRequest(url,origin) {
  const u=new URL(url);
  requireLab(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) && u.origin===origin && !u.username && !u.password);
  return u.href;
}
