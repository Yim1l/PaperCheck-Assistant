import assert from "node:assert/strict"
const lines=Array.from({length:500},()=>"文".repeat(200))
const ids=Array.from({length:1000},(_,k)=>k*37%500)
function original(){return ids.map(i=>lines.slice(0,i).reduce((a,s)=>a+s.length+2,1))}
function indexed(){let pos=1;const offsets=lines.map(s=>{const x=pos;pos+=s.length+2;return x});return ids.map(i=>offsets[i])}
assert.deepEqual(original(),indexed())
const times=[[],[]]
for(let j=0;j<220;j++){
for(const k of j%2?[0,1]:[1,0]){
const t=performance.now()
const result=k?indexed():original()
const elapsed=performance.now()-t
assert.equal(result.length,1000)
if(j>=20)times[k].push(elapsed)
}}
console.log("1000 paragraph offset lookups P95 ms",times.map(a=>a.sort((x,y)=>x-y)[189]))
