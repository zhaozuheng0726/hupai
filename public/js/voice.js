/* 唬牌 · 语音房（WebRTC 网状连接，Socket.IO 做信令）
 * 优化：
 *  - 单声道人声采集 + Opus FEC（前向纠错抗丢包）+ DTX（静音省流）+ 32kbps 低码率，显著减少弱网卡顿
 *  - 支持早到 ICE candidate 缓存、无缝 ICE Restart（断线 4 秒自动恢复，不重建音频节点）
 *  - 正确释放 MediaStreamSource，防止重复开关麦造成音频图泄漏
 */
(function () {
  function tuneOpusSdp(sdp) {
    if (!sdp) return sdp;
    return sdp.replace(/a=fmtp:(\d+) (.+)/g, (line, pt, params) => {
      // 只调整 opus 的 fmtp 行（通常带 minptime 或 useinbandfec）
      if (!/minptime|useinbandfec|opus/i.test(params) && !sdp.includes(`a=rtpmap:${pt} opus/`)) return line;
      let p = params;
      if (!/useinbandfec=/.test(p)) p += ';useinbandfec=1';
      if (!/usedtx=/.test(p)) p += ';usedtx=1';
      if (!/stereo=/.test(p)) p += ';stereo=0';
      if (!/maxaveragebitrate=/.test(p)) p += ';maxaveragebitrate=28000';
      return `a=fmtp:${pt} ${p}`;
    });
  }

  class Voice {
    constructor() {
      this.socket = null;
      this.iceServers = [];
      this.stream = null;
      this.peers = new Map();       // pid -> { pc, audio, pending, initiator, restartTimer }
      this.earlyCandidates = new Map(); // pid -> candidate[]（防止 candidate 比 offer 先到被丢弃）
      this.active = false;
      this.muted = false;
      this.onChange = () => {};
      this.onSpeaking = () => {};
      this._speaking = false;
      this._meterSrc = null;
      this._raf = null;
    }

    bind(socket) {
      this.socket = socket;
      socket.on('voicePeers', ({ peers }) => {
        for (const pid of peers) this._createPeer(pid, true);
      });
      socket.on('voicePeerLeft', ({ pid }) => this._closePeer(pid));
      socket.on('voiceSignal', ({ from, data }) => this._onSignal(from, data));
    }

    get supported() {
      return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.RTCPeerConnection);
    }

    async join() {
      if (this.active) return;
      if (!this.supported) throw new Error(window.isSecureContext ? '当前浏览器不支持语音' : 'INSECURE');
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });
      this.active = true;
      this.muted = false;
      this._startMeter();
      this.socket.emit('voiceJoin');
      this.onChange();
    }

    leave() {
      if (!this.active) return;
      this.active = false;
      this.socket.emit('voiceLeave');
      this._teardown();
      this._setSpeaking(false);
      this.onChange();
    }

    setMuted(m) {
      this.muted = m;
      if (this.stream) this.stream.getAudioTracks().forEach((t) => (t.enabled = !m));
      this.socket.emit('voiceMute', { muted: m });
      if (m) this._setSpeaking(false);
      this.onChange();
    }

    /** 服务器重连后，重置本地状态 */
    reset() {
      if (!this.active) return;
      this.active = false;
      this._teardown();
      this.onChange();
    }

    _teardown() {
      for (const pid of [...this.peers.keys()]) this._closePeer(pid);
      this.earlyCandidates.clear();
      if (this._meterSrc) {
        try { this._meterSrc.disconnect(); } catch (e) { /* ignore */ }
        this._meterSrc = null;
      }
      if (this.stream) this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
      cancelAnimationFrame(this._raf);
    }

    _limitBitrate(sender) {
      if (!sender || !sender.getParameters || !sender.setParameters) return;
      try {
        const params = sender.getParameters();
        if (!params.encodings || !params.encodings.length) params.encodings = [{}];
        params.encodings[0].maxBitrate = 32000;
        sender.setParameters(params).catch(() => {});
      } catch (e) { /* ignore */ }
    }

    async _sendOffer(pid, peer, iceRestart = false) {
      try {
        const offer = await peer.pc.createOffer(iceRestart ? { iceRestart: true } : undefined);
        offer.sdp = tuneOpusSdp(offer.sdp);
        await peer.pc.setLocalDescription(offer);
        this.socket.emit('voiceSignal', { to: pid, data: { sdp: peer.pc.localDescription } });
      } catch (e) {
        console.warn('offer 失败', e);
      }
    }

    _createPeer(pid, initiator) {
      if (this.peers.has(pid)) this._closePeer(pid);
      const pc = new RTCPeerConnection({
        iceServers: this.iceServers,
        iceCandidatePoolSize: 4,
      });
      const audio = document.createElement('audio');
      audio.autoplay = true;
      audio.playsInline = true;
      document.getElementById('audio-sink').appendChild(audio);
      const early = this.earlyCandidates.get(pid) || [];
      this.earlyCandidates.delete(pid);
      const peer = { pc, audio, pending: early, initiator, restartTimer: null };
      this.peers.set(pid, peer);

      if (this.stream) {
        this.stream.getTracks().forEach((t) => {
          const sender = pc.addTrack(t, this.stream);
          this._limitBitrate(sender);
        });
      }
      pc.onicecandidate = (e) => {
        if (e.candidate) this.socket.emit('voiceSignal', { to: pid, data: { candidate: e.candidate } });
      };
      pc.ontrack = (e) => {
        audio.srcObject = e.streams[0];
        audio.play().catch(() => {});
      };
      pc.oniceconnectionstatechange = () => {
        const st = pc.iceConnectionState;
        clearTimeout(peer.restartTimer);
        if (st === 'disconnected') {
          // 网络短暂抖动：4 秒还没自动恢复就触发无缝 ICE Restart
          peer.restartTimer = setTimeout(() => {
            if (this.active && this.peers.get(pid) === peer && pc.iceConnectionState === 'disconnected') {
              if (initiator) this._sendOffer(pid, peer, true);
            }
          }, 4000);
        } else if (st === 'failed') {
          if (initiator && this.active && this.peers.get(pid) === peer) {
            this._sendOffer(pid, peer, true);
          }
        }
      };
      if (initiator) this._sendOffer(pid, peer, false);
      return peer;
    }

    async _onSignal(from, data) {
      if (!this.active || !data) return;
      let peer = this.peers.get(from);
      try {
        if (data.sdp) {
          if (data.sdp.type === 'offer') {
            // 复用已有连接以支持无缝 ICE Restart，不破坏当前音轨
            if (!peer || peer.pc.signalingState === 'closed') {
              peer = this._createPeer(from, false);
            }
            await peer.pc.setRemoteDescription(data.sdp);
            const ans = await peer.pc.createAnswer();
            ans.sdp = tuneOpusSdp(ans.sdp);
            await peer.pc.setLocalDescription(ans);
            this.socket.emit('voiceSignal', { to: from, data: { sdp: peer.pc.localDescription } });
          } else if (peer && peer.pc.signalingState !== 'stable') {
            await peer.pc.setRemoteDescription(data.sdp);
          }
          if (peer && peer.pc.remoteDescription) {
            for (const c of peer.pending) await peer.pc.addIceCandidate(c).catch(() => {});
            peer.pending = [];
          }
        } else if (data.candidate) {
          if (!peer) {
            const list = this.earlyCandidates.get(from) || [];
            if (list.length < 30) list.push(data.candidate);
            this.earlyCandidates.set(from, list);
          } else if (peer.pc.remoteDescription) {
            await peer.pc.addIceCandidate(data.candidate).catch(() => {});
          } else {
            peer.pending.push(data.candidate);
          }
        }
      } catch (e) {
        console.warn('语音信令错误', e);
      }
    }

    _closePeer(pid) {
      const p = this.peers.get(pid);
      if (!p) return;
      clearTimeout(p.restartTimer);
      try { p.pc.close(); } catch (e) { /* ignore */ }
      p.audio.srcObject = null;
      p.audio.remove();
      this.peers.delete(pid);
    }

    _startMeter() {
      const a = window.Sound && window.Sound.ctx();
      if (!a || !this.stream) return;
      if (this._meterSrc) {
        try { this._meterSrc.disconnect(); } catch (e) { /* ignore */ }
      }
      const src = a.createMediaStreamSource(this.stream);
      const an = a.createAnalyser();
      an.fftSize = 512;
      src.connect(an);
      this._meterSrc = src;
      const buf = new Uint8Array(an.fftSize);
      let loud = 0;
      let quiet = 0;
      const loop = () => {
        if (!this.active) return;
        an.getByteTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i++) { const v = (buf[i] - 128) / 128; sum += v * v; }
        const rms = Math.sqrt(sum / buf.length);
        if (!this.muted && rms > 0.04) { loud++; quiet = 0; } else { quiet++; loud = 0; }
        if (loud > 3) this._setSpeaking(true);
        if (quiet > 25) this._setSpeaking(false);
        this._raf = requestAnimationFrame(loop);
      };
      loop();
    }

    _setSpeaking(on) {
      if (this._speaking === on) return;
      this._speaking = on;
      if (this.socket) this.socket.emit('speaking', { on });
      this.onSpeaking(on);
    }
  }

  window.Voice = Voice;
})();
