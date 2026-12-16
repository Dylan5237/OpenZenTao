import { mkdirSync, existsSync, copyFileSync, writeFileSync, lstatSync } from "node:fs";
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { tools, unsupported } from "../dist/core/catalog.js";
import { openapi, toolsToMcpTools } from "../dist/adapters/spec.js";

const publicFiles=[
  "AI_QUICKSTART.md","skills/openzentao-developer/SKILL.md","skills/my-open-stories/SKILL.md",
  "skills/my-open-stories/query-my-open-stories.mjs","workbench/README.md","workbench/app.js",
  "workbench/index.html","workbench/controller.mjs","workbench/server.mjs",
];
export function buildAccess(where) {
  const root=resolve(dirname(fileURLToPath(import.meta.url)),"..");
  const out=resolve(where);
  if(existsSync(out))throw new Error("接入目录必须为空且未创建");
  mkdirSync(join(out,"dist/core"),{recursive:true});
  mkdirSync(join(out,"dist/adapters"),{recursive:true});
  mkdirSync(join(out,"scripts"));
  copyFileSync(join(root,"scripts/approve.mjs"),join(out,"scripts/approve.mjs"));
  copyFileSync(join(root,"dist/core/signature.js"),join(out,"dist/core/signature.js"));
  const json=(name,value)=>writeFileSync(join(out,name),JSON.stringify(value,null,2)+"\n");
  json("package.json",{name:"openzentao-access",version:"1.0.0",type:"module",private:true,engines:{node:">=24.11 <25"}});
  json("openapi.json",openapi(tools));
  json("examples.json",Object.fromEntries(tools.filter(t=>t.inputSchema.examples)
    .map(t=>[t.name,t.inputSchema.examples[0]])));
  json("tools.json",toolsToMcpTools(tools));
  json("unsupported.json",unsupported);
  for(const name of ["ACCESS.md","CAPABILITIES.md","NOTIFICATIONS.md"])copyFileSync(join(root,"docs",name),join(out,name));
  copyFileSync(join(root,"dist/core/transport.js"),join(out,"dist/core/transport.js"));
  writeFileSync(join(out,"dist/core/catalog.js"),"export const tools = "+JSON.stringify(tools)+";\n");
  for(const name of ["client","cli","mcp","spec","catalog"])
    copyFileSync(join(root,"dist/adapters",name+".js"),join(out,"dist/adapters",name+".js"));
  for(const name of publicFiles){
    const from=join(root,"developer",name),to=join(out,"developer",name);
    if(!lstatSync(from).isFile())throw Error("接入资料必须是常规文件");
    mkdirSync(dirname(to),{recursive:true});
    copyFileSync(from,to);
  }
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url))buildAccess(process.argv[2]??"artifacts/access");
