function ensure(ok, reason) { if (!ok) throw Error(reason) }
export function parse(md) {
  const [intro,...parts] = md.replace(/^\uFEFF/,'').replaceAll('\r','').split(/^## /m)
  const field = name => intro.split('\n').find(l=>l.startsWith(name))?.slice(name.length).trim()
  const revision = field('看板登记基线：'), updated = field('更新时间：'), summary = intro.split('\n').filter(l=>l.startsWith('- ')).map(l=>l.slice(2)).join('\n'), title = field('# ')
  const source=field("业务源码："), accepted=field("最后验收版本："), reviewed=field("最后独立复审版本：")
  ensure(parts.length && title && (!revision || /^[a-f0-9]{40}$/.test(revision)),'缺少标题、章节或登记基线格式错误')
  const ids = new Set()
  const sections = parts.map((part,i)=>{
    const [name,...lines] = part.trim().split('\n')
    const heading=name.replace(/^(?:[一二三四五六七八九十百]+|\d+)、/,'').trim()
    ensure(heading,'章节缺少标题')
    const notes=[],tables=[]
    let table, divider
    for(const line of lines.map(l=>l.trim()).filter(Boolean)){
      if(line.startsWith('> ')){notes.push(line.slice(2));continue}
      if(line.startsWith('### ')){
        table={title:line.slice(4),columns:[],rows:[]}
        tables.push(table)
        divider=false
        continue
      }
      if(!table && line.startsWith('|')) { table={title:heading,columns:[],rows:[]};tables.push(table) }
      ensure(table && line.startsWith('|') && line.endsWith('|'),'表格格式错误 '+name)
      const cells=line.slice(1,-1).split('|').map(c=>c.trim())
      if(!table.columns.length){
        ensure(new Set(cells).size===cells.length && cells.length>1 && cells.every(Boolean),'表头错误')
        table.columns=cells
        continue
      }
      ensure(cells.length===table.columns.length && cells.every(Boolean),'空值或列数错误 '+cells[0])
      if(!divider){ensure(cells.every(v=>/^:?-{3,}:?$/.test(v)),'缺少分隔行');divider=true;continue}
      const id=cells[table.columns.indexOf('ID')],status=table.columns.indexOf('状态')
      if(id) ensure(!ids.has(id),'重复编号 '+id)
      ensure(status<0 || cells[status].length<=30,'状态过长 '+id)
      if(id) ids.add(id)
      table.rows.push(cells)
    }
    ensure(tables.length && tables.every(t=>t.rows.length),'空章节或表格 '+name)
    return {number:i+1,title:heading,notes,tables}
  })
  const plans=sections.flatMap(s=>s.tables).filter(t=>t.title.startsWith('本轮迭代｜'))
  ensure(plans.length<=1 && plans.every(t=>t.columns.includes('状态')),'只允许一张带状态的本轮迭代表')
  return {title,revision,updated,summary,source,accepted,reviewed,sections}
}
