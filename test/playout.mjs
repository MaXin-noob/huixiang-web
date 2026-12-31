import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { planPlayout } from '../src/audio/playout.ts';

const near = (actual, expected, epsilon = 1e-6) => assert.ok(Math.abs(actual - expected) < epsilon, `${actual} != ${expected}`);
function simulation() {
  let sources = [], sequence = 0, epoch = 0, lastEpoch = null, softSince = null, dropped = 0;
  const frame = (now, duration = .02) => {
    sources = sources.filter(x => x.end > now);
    const data = { sequence: sequence++, duration, talkEpoch: epoch };
    const plan = planPlayout(now, sources, data, softSince, lastEpoch !== epoch);
    const before = sources;
    softSince = plan.softSince;
    lastEpoch = epoch;
    dropped += plan.dropped;
    sources = before.filter(x => !plan.cancel.includes(x));
    sources.push(...plan.starts.map(x => ({ frame: x.frame, start: x.when, end: x.when + x.frame.duration })));
    for (let i = 1; i < sources.length; i++) {
      assert.ok(sources[i].start >= sources[i-1].end - 1e-6, 'overlap');
      assert.ok(sources[i].frame.sequence > sources[i-1].frame.sequence, 'duplicate/reorder');
    }
    assert.equal(sources.at(-1).frame.sequence, data.sequence, 'newest frame retained');
    return { ...plan, wait: sources.at(-1).start - now, sources };
  };
  return { frame, stop: () => epoch++, get dropped(){ return dropped; } };
}

test('P01 steady and modest irregular clock arrivals: no intentional drop', () => {
  const s = simulation();
  near(s.frame(0).wait,.03);
  for (let i=1;i<1200;i++) {
    const v = s.frame(i*.02 + (i%3-1)*.003);
    assert.ok(v.wait >= .01-1e-6 && v.wait <= .06+1e-6);
    assert.equal(v.recovered,false);
  }
  assert.equal(s.dropped,0);
});

test('P02 delayed packet, continuous frames, silence and new talkspurt', () => {
  const s=simulation();
  s.frame(0); near(s.frame(.021).wait,.029);
  const v=s.frame(.069);
  near(v.wait,.01);
  assert.equal(v.recovered,false);
  s.stop();
  near(s.frame(.4).wait,.03);
  near(s.frame(.42).wait,.03);
  assert.equal(s.dropped,0);
});

test('P03 soft threshold recovers within 200ms without another hard-limit event', () => {
  const s=simulation();
  for(let i=0;i<4;i++)s.frame(0);
  let recovered=false;
  for(let i=1;i<=10;i++){const v=s.frame(i*.02);recovered ||= v.recovered;if(i===10)assert.ok(v.wait<=.06+1e-6);}
  assert.ok(recovered);
  assert.ok(s.dropped>0);
  for(let i=11;i<261;i++)assert.ok(s.frame(i*.02).wait<=.06+1e-6);
});

for(const delay of [.2,.4,.8])test(`P04 ${delay*1000}ms blocked arrival burst and recovery`,()=>{
 const s=simulation();
 for(let i=0;i<100;i++)s.frame(i*.02);
 const resume=1.98+delay;
 for(let k=0;k<Math.round(delay/.02);k++)assert.ok(s.frame(resume).wait<=.12+1e-6);
 for(let i=1;i<=10;i++){const v=s.frame(resume+i*.02);if(i===10)assert.ok(v.wait<=.06+1e-6);}
 assert.ok(s.dropped>0);
 for(let i=11;i<=260;i++)assert.ok(s.frame(resume+i*.02).wait<=.06+1e-6);
});

test('P05 preserve committed playing source; newest contiguous suffix only; variable frame durations',()=>{
 const s=simulation();
 const original=s.frame(0,.04).sources[0];
 for(let i=0;i<12;i++){
  const v=s.frame(.035,i%2?.01:.02);
  assert.ok(!v.cancel.includes(original));
  assert.ok(v.sources.includes(original),'playing frame must survive');
  assert.ok(v.sources.at(-1).start>=original.end-1e-6);
 }
 assert.ok(s.dropped>0);
 const frame={sequence:99,duration:.04,talkEpoch:2};
 const old={frame:{sequence:2,duration:.02,talkEpoch:1},start:.2,end:.22};
 const v=planPlayout(.04,[old],frame,null,true);
 assert.deepEqual(v.cancel,[old]);
 assert.equal(v.starts.length,1);
});

test('P06 accelerated two-hour stable clock has no accumulating wait/drop',()=>{
 const s=simulation();
 for(let i=0;i<360000;i++){
  const v=s.frame(i*.02+(i%5)*.0001);
  assert.ok(v.wait<=.06+1e-6);
 }
 assert.equal(s.dropped,0);
});

// Execute the actual VoicePlayer against fake Web Audio/WebCodecs, with deliberately late callbacks.
class FakeGain {
 constructor(){this.gain={value:1,setTargetAtTime:(v)=>{this.gain.value=v}};this.disconnected=false;}
 connect(to){this.target=to;}disconnect(){this.disconnected=true;}
}
class FakeSource {
 constructor(ctx){this.ctx=ctx;this.stopped=false;this.disconnected=false;this.onended=null;}
 connect(to){this.target=to;}disconnect(){this.disconnected=true;}
 start(when){assert.equal(this.startAt,undefined);this.startAt=when;this.endAt=when+this.buffer.length/this.buffer.sampleRate;}
 stop(now){this.stopped=true;this.stopAt=now;this.savedEnd=this.onended;}
}
class FakeContext {
 static all=[];
 constructor(){this.currentTime=0;this.state='running';this.sources=[];this.devices=[];this.listeners={};FakeContext.all.push(this);}
 addEventListener(name,fn){this.listeners[name]=fn;}
 createGain(){return new FakeGain();}
 createBuffer(channels,length,sampleRate){return {numberOfChannels:channels,length,sampleRate,copyToChannel(){}};}
 createBufferSource(){const s=new FakeSource(this);this.sources.push(s);return s;}
 resume(){this.state='running';return Promise.resolve();}
 close(){this.state='closed';return Promise.resolve();}
 setSinkId(id){return new Promise((resolve,reject)=>this.devices.push({id,resolve,reject}));}
 advance(now){assert.ok(now>=this.currentTime);this.currentTime=now;for(const s of this.sources){
  if(!s.stopped&&!s.finished&&s.endAt<=now+1e-8){s.finished=true;s.onended?.();}
 }}
}
class FakeChunk{constructor(o){Object.assign(this,o);}}
class FakeData{
 constructor(timestamp,frames=960,peak=.3){this.timestamp=timestamp;this.numberOfFrames=frames;this.numberOfChannels=1;this.sampleRate=48000;this.peak=peak;this.closed=0;}
 copyTo(out){out.fill(this.peak);}
 close(){this.closed++;}
}
class FakeDecoder{
 static all=[];
 constructor(cb){this.cb=cb;this.queue=[];this.closed=false;FakeDecoder.all.push(this);}
 configure(config){this.config=config;}
 decode(chunk){assert.equal(this.closed,false);this.queue.push(chunk);assert.ok(this.queue.length<=6);}
 close(){this.closed=true;}
 deliver(frames=960){const c=this.queue.shift();assert.ok(c,'no pending chunk');const d=new FakeData(c.timestamp-1,frames);this.cb.output(d);assert.equal(d.closed,1);return d;}
}
globalThis.AudioContext=FakeContext;
globalThis.AudioDecoder=FakeDecoder;
globalThis.EncodedAudioChunk=FakeChunk;
const playerUrl=new URL('../src/audio/player.ts',import.meta.url);
const playerSrc=readFileSync(playerUrl,'utf8');
const compiled=ts.transpileModule(playerSrc,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText
 .replace(/from ['"]\.\/([\w-]+)['"]/g,(_,name)=>`from "${new URL('./'+name+'.ts',playerUrl).href}"`);
const {VoicePlayer}=await import('data:text/javascript;base64,'+Buffer.from(compiled).toString('base64'));
const packet=new Uint8Array([1,2,3]);
const lastDecoder=()=>FakeDecoder.all.at(-1);
const current=(player,id)=>player.people.get(id);
function send(player,id,codec=4,frames=960){
 player.play(id,codec,packet);
 current(player,id).decoder.deliver(frames);
}
function freshPlayer(){
 const levels=[];
 const player=new VoicePlayer((id,level)=>levels.push({id,level}));
 return {player,levels,ctx:FakeContext.all.at(-1)};
}

test('P07 actual player cancels future nodes without interrupting committed audio or firing cancelled lamp',()=>{
 const {player,ctx,levels}=freshPlayer();
 send(player,1);const playing=ctx.sources[0];
 ctx.advance(.035);
 send(player,1);const soon=ctx.sources[1];const delayedCallback=soon.onended;
 for(let i=0;i<15;i++) send(player,1);
 assert.equal(playing.stopped,false);
 assert.ok(ctx.sources.some(s=>s.stopped&&s.disconnected));
 assert.equal(soon.stopped,true);
 delayedCallback?.();assert.equal(levels.length,0);
 const live=ctx.sources.filter(s=>!s.stopped&&!s.finished).sort((a,b)=>a.startAt-b.startAt);
 for(let i=1;i<live.length;i++)assert.ok(live[i].startAt>=live[i-1].endAt-1e-6);
 ctx.advance(.5);assert.ok(levels.length>0);
 player.close();
});

test('P08 bounded decode in-flight, old generation callback/error cannot revive or kill new decoder',()=>{
 const {player,ctx}=freshPlayer();
 player.play(1,4,packet);const old=lastDecoder();
 for(let i=0;i<6;i++)player.play(1,4,packet);
 const fresh=lastDecoder();
 assert.notEqual(fresh,old);assert.equal(old.closed,true);
 assert.equal(current(player,1).pending.length,2);
 assert.deepEqual(fresh.queue.map(x=>x.timestamp),[100000,120000]);
 old.deliver();old.cb.error(new Error('stale'));
 assert.equal(ctx.sources.length,0);assert.equal(current(player,1).decoder,fresh);
 fresh.deliver();fresh.deliver();
 assert.equal(ctx.sources.length,2);
 player.close();
});

test('P09 recovery clears obsolete in-flight work while retaining latest two',()=>{
 const {player,ctx}=freshPlayer();
 for(let i=0;i<5;i++)send(player,1);
 const old=current(player,1).decoder;
 for(let i=0;i<5;i++)player.play(1,4,packet);
 // Buffered playout was 110ms after 5 frames; rendering the next triggers hard recovery.
 old.deliver();
 const fresh=current(player,1).decoder;
 assert.notEqual(fresh,old);assert.equal(old.closed,true);
 assert.equal(fresh.queue.length,2);
 const before=ctx.sources.length;
 old.deliver();assert.equal(ctx.sources.length,before);
 fresh.deliver();fresh.deliver();
 player.close();
});

test('P10 independent speakers, personal/master volume, mute, codec change and decoder error',()=>{
 const {player,ctx}=freshPlayer();
 player.setVolume(1,.4);player.setOutputVolume(1.3);player.setMuted(true);
 send(player,1);send(player,2);
 const a=current(player,1),b=current(player,2),bSource=b.sources[0].node;
 assert.equal(a.gain.gain.value,.4);assert.equal(b.gain.gain.value,1);
 assert.equal(player.master.gain.value,0);
 for(let i=0;i<12;i++)send(player,1);
 assert.equal(current(player,2),b);assert.equal(bSource.stopped,false);
 player.setMuted(false);assert.equal(player.master.gain.value,1.3);
 send(player,1,5);assert.notEqual(current(player,1),a);assert.ok(a.gain.disconnected);
 assert.equal(current(player,1).gain.gain.value,.4);
 const decoder=current(player,1).decoder;decoder.cb.error(new Error('controlled'));
 assert.equal(current(player,1),undefined);assert.equal(current(player,2),b);
 send(player,1,5);assert.ok(current(player,1));player.forget(2);
 assert.equal(bSource.stopped,true);assert.equal(current(player,2),undefined);
 player.close();assert.equal(ctx.state,'closed');
});

test('P11 empty frame, silence, suspended context and stale onended',()=>{
 const {player,levels,ctx}=freshPlayer();send(player,1);const p=current(player,1);
 ctx.advance(.02);player.play(1,4,new Uint8Array());
 ctx.advance(.055);assert.equal(levels.length,0,'old talkspurt must not relight');
 send(player,1);near(p.sources.at(-1).start,ctx.currentTime+.03);
 ctx.advance(.2);assert.equal(levels.length,1);
 send(player,1);const queued=p.sources.at(-1).node;
 ctx.state='suspended';ctx.listeners.statechange();ctx.resume=()=>Promise.resolve();
 assert.equal(queued.stopped,true);
 const before=ctx.sources.length;player.play(1,4,packet);assert.equal(ctx.sources.length,before);
 ctx.state='running';send(player,1);near(current(player,1).sources.at(-1).start,ctx.currentTime+.03);
 player.close();player.play(1,4,packet);assert.equal(ctx.state,'closed');
});

test('P12 failed output device change leaves sound; successful async change invalidates old sources and decoder',async()=>{
 const {player,ctx}=freshPlayer();player.setVolume(1,.6);send(player,1);
 const p=current(player,1),source=p.sources[0].node,decoder=p.decoder;player.play(1,4,packet);
 let action=player.setOutputDevice(' bad ');ctx.devices.at(-1).reject(new Error('no device'));await assert.rejects(action);
 assert.equal(source.stopped,false);assert.equal(current(player,1),p);
 action=player.setOutputDevice(' good ');assert.equal(ctx.devices.at(-1).id,'good');ctx.devices.at(-1).resolve();await action;
 assert.equal(source.stopped,true);assert.equal(source.disconnected,true);assert.equal(current(player,1),undefined);
 const before=ctx.sources.length;decoder.deliver();assert.equal(ctx.sources.length,before);
 send(player,1);assert.equal(current(player,1).gain.gain.value,.6);
 player.close();
});
