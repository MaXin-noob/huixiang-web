// Local-only regression fixture. No production endpoint or physical microphone is used.
// Each fake socket retains the production client's actual binary wire format.
// A BroadcastChannel relays encoded audio between the two independently rendered apps.
export function fixtureSource(id, mode = 'open') {
  if (id !== 1 && id !== 2) throw new Error('fixture ID must be 1 or 2');
  return '(' + function fixture(id, mode) {
    if (!['127.0.0.1', 'localhost'].includes(location.hostname)) throw new Error('local-only fixture');
    const name = id === 1 ? '语音测试甲' : '语音测试乙';
    const peerId = 3 - id;
    localStorage.setItem('huixiang.micMode', mode);
    localStorage.setItem('huixiang.micProcessing', JSON.stringify({ noiseMode: 'off', echoCancellation: false, autoGainControl: false }));
    localStorage.setItem('huixiang.autoMicEnabled', '0');
    localStorage.setItem('huixiang.restoreMicState', '0');
    window.__reg = { id, sent: 0, emptySent: 0, received: 0, scheduled: 0, decodedPeak: 0, captures: 0, stops: 0, errors: [], messages: [], open: 0, close: 0 };
    const reg = window.__reg;
    window.addEventListener('error', e => reg.errors.push(String(e.message)));
    window.addEventListener('unhandledrejection', e => reg.errors.push(String(e.reason)));
    const nativeFetch = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const u = new URL(typeof input === 'string' ? input : input.url ?? input, location.href);
      if (u.origin !== location.origin) return Promise.reject(new Error('fixture blocked external request'));
      if (u.pathname === '/auth') return Promise.resolve(new Response('{"required":false}', { headers: { 'Content-Type': 'application/json' } }));
      if (u.pathname.startsWith('/account/') || u.pathname.startsWith('/files/') || u.pathname.startsWith('/avatar/') || u.pathname.startsWith('/server-banner')) return Promise.resolve(new Response('{}', { headers: { 'Content-Type': 'application/json' } }));
      return nativeFetch(input, init);
    };
    // Keep actual AudioContext clocks and buffer scheduling active, but silence device output.
    const nativeConnect = AudioNode.prototype.connect;
    const sinks = new WeakMap();
    AudioNode.prototype.connect = function (dest, ...rest) {
      if (dest === this.context?.destination) {
        let sink = sinks.get(dest);
        if (!sink) {
          sink = this.context.createGain(); sink.gain.value = 0;
          nativeConnect.call(sink, dest); sinks.set(dest, sink);
        }
        return nativeConnect.call(this, sink, ...rest);
      }
      return nativeConnect.call(this, dest, ...rest);
    };
    const nativeStart = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      if (this.buffer) {
        const samples = this.buffer.getChannelData(0); let peak = 0;
        for (let i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]));
        if (peak > 0.002) { reg.scheduled++; reg.decodedPeak = Math.max(reg.decodedPeak, peak); }
      }
      return nativeStart.apply(this, args);
    };
    // Synthetic PCM tone, no microphone device or permission request.
    const sourceTracks = new WeakMap();
    const stop = MediaStreamTrack.prototype.stop;
    MediaStreamTrack.prototype.stop = function (...args) {
      const source = sourceTracks.get(this);
      if (source) { sourceTracks.delete(this); reg.stops++; try { source.osc.stop(); } catch {} void source.ctx.close(); }
      return stop.apply(this, args);
    };
    navigator.mediaDevices.getUserMedia = async () => {
      reg.captures++;
      const ctx = new AudioContext({ sampleRate: 48000 });
      const osc = ctx.createOscillator(); osc.frequency.value = id === 1 ? 440 : 660;
      const amp = ctx.createGain(); amp.gain.value = 0.2; const dest = ctx.createMediaStreamDestination();
      osc.connect(amp); amp.connect(dest); osc.start(); await ctx.resume();
      const track = dest.stream.getAudioTracks()[0];
      track.getSettings = () => ({ sampleRate: 48000, channelCount: 1, noiseSuppression: false, echoCancellation: false, autoGainControl: false });
      sourceTracks.set(track, { osc, ctx }); return dest.stream;
    };
    const channel = new BroadcastChannel('hx-refactor-local-v1');
    function member(i) {
      return { id: i, nickname: i === 1 ? '语音测试甲' : '语音测试乙', uid: 'reg-' + i, talking:false, away:false, inputMuted:false, outputMuted:false, talkPower:0,isTalker:false,priority:false,streaming:false,channelGroup:'',serverGroups:[] };
    }
    function room(i, title, clients) { return { id:i,parent:0,name:title,display:title,spacer:false,password:false,topic:'',codec:4,neededTalkPower:0,maxClients:-1,clients,children:[] }; }
    function snapshot(socket) {
      return { t:'state',phase:'connected',error:null,address:'test:9987',nickname:name,serverName:'本地回归测试服',welcome:'',ownId:id,voiceUid:'reg-'+id,ownChannel:socket.cid,inputMuted:socket.inputMuted,outputMuted:socket.outputMuted,clientCount:2,server:null,tree:[room(10,'双端语音测试',[member(1),member(2)].filter(m=>m.id===peerId||socket.cid===10)), room(11,'草稿测试',socket.cid===11?[member(id)]:[])], recovery:socket.recovery };
    }
    class FakeSocket {
      static CONNECTING=0; static OPEN=1; static CLOSING=2; static CLOSED=3;
      constructor(url) { this.url=url; this.readyState=0; this.cid=10; this.inputMuted=true; this.outputMuted=false; this.recovery=undefined; window.__socket=this; reg.open++;
        setTimeout(()=>{if(this.readyState!==0)return;this.readyState=1;this.onopen?.({});},5); }
      push(m){ if(this.readyState===1)this.onmessage?.({data:JSON.stringify(m)}) }
      send(data) {
        if(this.readyState!==1)return;
        if(typeof data!=='string'){
          const b=new Uint8Array(data); if(b[0]!==1)return;
          if(b.length>2)reg.sent++;else reg.emptySent++;
          channel.postMessage({from:id,voice:Array.from(b)});return;
        }
        const m=JSON.parse(data); reg.messages.push(m.t);
        if(m.t==='auth')this.push({t:'ready'});
        if(m.t==='ping')this.push({t:'pong',v:m.v,recovery:true});
        if(m.t==='connect'){this.recovery=m.recovery;this.cid=10;this.joined=true;setTimeout(()=>this.push(snapshot(this)),5);}
        if(m.t==='join'){this.cid=m.cid;this.recovery=m.recovery;this.push(snapshot(this));}
        if(m.t==='mute'){this.inputMuted=m.input;this.outputMuted=m.output;}
        if(m.t==='history')this.push({t:'history',channel:m.channel,lines:[],more:false});
        if(m.t==='say'){const line={t:'chat',mode:2,channel:m.channel,from:id,name,time:Math.floor(Date.now()/1000),text:m.text};this.push(line);channel.postMessage({from:id,line});}
        if(m.t==='events')this.push({t:'serverEvents',items:[]});
        if(m.t==='leave'){this.joined=false;this.push({t:'state',phase:'idle'});}
      }
      close(){ if(this.readyState===3)return; this.readyState=3;reg.close++;this.joined=false; }
    }
    window.WebSocket=FakeSocket;
    channel.onmessage=({data})=>{
      const socket=window.__socket;if(data.from===id||!socket?.joined||socket.cid!==10)return;
      if(data.voice){const b=Uint8Array.from(data.voice);const frame=new Uint8Array(b.length+2);frame[0]=2;frame[1]=b[1];frame[2]=0;frame[3]=data.from;frame.set(b.subarray(2),4);if(b.length>2)reg.received++;socket.onmessage?.({data:frame.buffer});}
      if(data.line)socket.push(data.line);
    };
  }.toString() + ')(' + JSON.stringify(id) + ',' + JSON.stringify(mode) + ');';
}
