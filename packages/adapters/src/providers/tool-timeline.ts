import { createHash } from 'node:crypto'

type Row = Record<string,unknown>
const hash=(item:unknown)=>createHash('sha256').update(JSON.stringify(item)).digest('hex')
type Group = {at:number; tools:string[]}
type Timeline = {owner:string; initial:string[]; groups:Group[]; length:number; digest:string; expires:number}

// No tool definitions or input text survive a request. A timeline only
// determines placement. Every definition must still be in the live catalog.
export class ToolTimeline {
  private readonly lanes=new Map<string,Timeline>()
  release(owner?:string) {
    for(const [key,t] of this.lanes) if (!owner || t.owner===owner) this.lanes.delete(key)
  }
  prepare(owner:string,key:string,body:Row) {
    if (!Array.isArray(body.input) || !Array.isArray(body.tools) || !body.tools.length ||
        (body.tool_choice!==undefined && body.tool_choice!=='auto')) return
    const now=Date.now()
    for(const [k,t] of this.lanes) if(t.expires<=now) this.lanes.delete(k)
    const plain:Row[]=[], catalog:Row[]=[...body.tools], groups:Group[]=[]
    for (const item of body.input) {
      if(item.type!=='additional_tools') { plain.push(item); continue }
      if(item.role!=='developer'||!Array.isArray(item.tools)) return
      catalog.push(...item.tools)
      groups.push({at:plain.length,tools:item.tools.map(hash)})
    }
    if (catalog.length>512 || catalog.some(t=>t.type!=='function'||typeof t.name!=='string') ||
        new Set(catalog.map(t=>t.name)).size!==catalog.length) return
    const live=new Map(catalog.map(t=>[hash(t),t]))
    let initial=body.tools.map(hash), positions=groups
    const previous=this.lanes.get(key)
    if (previous && plain.length>=previous.length && hash(plain.slice(0,previous.length))===previous.digest) {
      const existing=new Set([...previous.initial,...previous.groups.flatMap(g=>g.tools)])
      if ([...existing].every(id=>live.has(id))) {
        const added=[...live.keys()].filter(id=>!existing.has(id))
        initial=previous.initial
        positions=[...previous.groups]
        if (added.length) positions.push({at:plain.length,tools:added})
        const input=[...plain]
        positions.forEach(({at,tools},i)=>input.splice(at+i,0,{type:'additional_tools',role:'developer',tools:tools.map(id=>live.get(id)!)}))
        body.input=input
        body.tools=initial.map(id=>live.get(id)!)
      }
    }
    // A failed attempt, partial tool batch or edited history cannot move the
    // declaration point of an already settled tool.
    return (output:unknown[])=>{
      if (this.lanes.get(key)!==previous) return
      const items=[...plain,...output]
      this.lanes.delete(key)
      this.lanes.set(key,{owner,initial,groups:positions,length:items.length,digest:hash(items),expires:Date.now()+300_000})
      if(this.lanes.size>128) this.lanes.delete(this.lanes.keys().next().value!)
    }
  }
}
