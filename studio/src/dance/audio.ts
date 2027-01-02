/**
 * ステージ用の音楽トランスポート。
 * フリー楽曲の MP3 を Web Audio で再生し、BPM から拍位相を作る。
 */
import { samplesOf, type MusicMap } from "./musicMap";
import { scores } from "./direction";
import { TRACKS, type TrackId } from "./show";

export class DanceAudio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private music: GainNode | null = null;
  private source: AudioBufferSourceNode | null = null;
  private buffer: AudioBuffer | null = null;
  private bufferTrack: TrackId | null = null;
  private customDuration = 0;
  private startAt = 0;
  private externalBeat = -1;
  private cancelAnalysis?: () => void;
  private fetchController: AbortController | null = null;
  private fadingSource: AudioBufferSourceNode | null = null;
  private stopTimer: ReturnType<typeof setTimeout> | null = null;
  private beatTimers = new Set<ReturnType<typeof setTimeout>>();
  private disposed = false;
  analysis?: MusicMap;

  private analyse(buffer: AudioBuffer, track?: TrackId): Promise<MusicMap | undefined> {
    this.cancelAnalysis?.();
    if (this.disposed) return Promise.resolve(undefined);
    return new Promise(resolve => {
      let worker: Worker | undefined;
      let settled = false;
      const finish = (result?: MusicMap) => {
        if (settled) return;
        settled = true;
        globalThis.clearTimeout(timer);
        if (worker) {
          worker.onmessage = null;
          worker.onerror = null;
          worker.terminate();
          worker = undefined;
        }
        if (this.cancelAnalysis === cancel) this.cancelAnalysis = undefined;
        resolve(result);
      };
      const cancel = () => finish();
      const timer = globalThis.setTimeout(() => finish(), 6000);
      this.cancelAnalysis = cancel;
      try {
        worker = new Worker(new URL("./musicMap.worker.ts", import.meta.url), { type: "module" });
        worker.onmessage = event => finish(event.data);
        worker.onerror = () => finish();
        const samples = samplesOf(buffer);
        if (track) {
          const { bpm, firstBeat } = TRACKS[track];
          samples.gridOverride = { bpm, firstBeat, confidence: 1 };
        }
        worker.postMessage(samples, [samples.pcm.buffer]);
      } catch { finish(); }
    });
  }
  private timer: ReturnType<typeof setInterval> | null = null;
  private nextBeatAt = 0;
  private beatCount = 0;
  private _bpm = TRACKS.neon.bpm;
  private _muted = false;
  private _playing = false;
  private _ducked = false;
  private _track: TrackId = "neon";
  private anchor = 0;
  private anchorBpm = TRACKS.neon.bpm;
  private gen = 0;

  /** 拍の頭で呼ばれる。ライトのパルス用。 */
  onBeat: (() => void) | null = null;
  /** 小節の頭で呼ばれる。MCのタイミング用。 */
  onBar: (() => void) | null = null;
  /** 現在の音源が曲末まで再生された時。停止と切り替えは対象外。 */
  onEnd: (() => void) | null = null;

  get bpm() {
    return this.isExternal ? this.analysis?.bpm ?? 120 : this._bpm;
  }

  get isExternal() { return this.customDuration > 0; }

  get track(): TrackId {
    return this._track;
  }

  get playing() {
    return this._playing;
  }

  setBpm(value: number) {
    if (!Number.isFinite(value) || (this.isExternal && this._playing)) return;
    const bpm = Math.min(150, Math.max(70, value));
    this._bpm = bpm;
    if (!this.ctx || !this.source || !this._playing) return;
    // 楽曲は 120 BPM 固定。速度を変えるとピッチも動くが、ダンスとの同期を優先する。
    const now = this.ctx.currentTime;
    const oldBeats = ((now - this.anchor) * this.anchorBpm) / 60;
    const phase = oldBeats % 1;
    const natural = TRACKS[this._track].bpm;
    this.source.playbackRate.setTargetAtTime(bpm / natural, now, 0.05);
    this.anchor = now - (oldBeats * 60) / bpm;
    this.anchorBpm = bpm;
    this.nextBeatAt = oldBeats < 0 ? this.anchor : now + ((1 - phase) * 60) / bpm;
    this.beatCount = oldBeats < 0 ? 0 : (Math.floor(oldBeats) + 1) % 4;
  }

  setMuted(muted: boolean) {
    this._muted = muted;
    if (this.ctx && this.master) {
      this.master.gain.setTargetAtTime(muted ? 0 : 0.45, this.ctx.currentTime, 0.04);
    }
  }

  setDucked(ducked: boolean) {
    this._ducked = ducked;
    if (!this.ctx || !this.music) return;
    const level = this._playing ? (ducked ? 0.28 : 1) : 0;
    this.music.gain.setTargetAtTime(level, this.ctx.currentTime, 0.08);
  }

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      this.ctx = new AudioContext();
      this.master = this.ctx.createGain();
      this.master.gain.value = this._muted ? 0 : 0.45;
      this.music = this.ctx.createGain();
      this.music.gain.value = 0;
      this.master.connect(this.music).connect(this.ctx.destination);
    }
    return this.ctx;
  }

  private isStale(myGen: number, ctx: AudioContext) {
    return this.disposed || myGen !== this.gen || this.ctx !== ctx;
  }

  private abortFetch() {
    const controller = this.fetchController;
    this.fetchController = null;
    controller?.abort();
  }

  private clearBeatTimers() {
    for (const id of this.beatTimers) globalThis.clearTimeout(id);
    this.beatTimers.clear();
  }

  private watchEnd(source: AudioBufferSourceNode) {
    source.onended = () => {
      if (this.source !== source || this.disposed) return;
      this.source = null;
      source.onended = null;
      source.disconnect();
      this._playing = false;
      this.clearBeatTimers();
      if (this.timer !== null) globalThis.clearInterval(this.timer);
      this.timer = null;
      this.analysis = undefined;
      this.customDuration = 0;
      this.onEnd?.();
    };
  }

  private clearFadingSource() {
    if (this.stopTimer !== null) {
      globalThis.clearTimeout(this.stopTimer);
      this.stopTimer = null;
    }
    const fading = this.fadingSource;
    this.fadingSource = null;
    if (!fading) return;
    try {
      fading.stop();
    } catch {
      /* already stopped */
    }
    try {
      fading.disconnect();
    } catch {
      /* already disconnected */
    }
  }

  async start(trackId?: TrackId) {
    if (this.disposed) return;
    this.abortFetch();
    this.cancelAnalysis?.();
    const myGen = ++this.gen;
    const targetTrack = trackId ?? this._track;
    const ctx = this.ensureContext();
    try {
      await ctx.resume();
    } catch (error) {
      if (this.isStale(myGen, ctx)) return;
      throw error;
    }
    // stop() が await 中に呼ばれたら、この start は諦める
    if (this.isStale(myGen, ctx)) return;

    let buffer = this.bufferTrack === targetTrack ? this.buffer : null;
    if (!buffer) {
      const controller = new AbortController();
      this.fetchController = controller;
      try {
        const response = await fetch(TRACKS[targetTrack].file, { signal: controller.signal });
        if (this.isStale(myGen, ctx)) return;
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.arrayBuffer();
        if (this.isStale(myGen, ctx)) return;
        const decoded = await ctx.decodeAudioData(data);
        if (this.isStale(myGen, ctx)) return;
        buffer = decoded;
        this.buffer = decoded;
        this.bufferTrack = targetTrack;
      } catch (error) {
        if (this.isStale(myGen, ctx)) return;
        console.error("AUDIO load failed", error);
        return;
      } finally {
        if (this.fetchController === controller) this.fetchController = null;
      }
    }
    if (this.isStale(myGen, ctx)) return;

    const analysis = scores[targetTrack]?.length ? undefined : await this.analyse(buffer, targetTrack);
    if (this.isStale(myGen, ctx)) return;
    this._track = targetTrack;
    if (trackId) this._bpm = TRACKS[targetTrack].bpm;
    this.analysis = analysis;
    this.stopSource();
    const startAt = ctx.currentTime + 0.08;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    this.customDuration = 0;
    this.startAt = 0;
    this.externalBeat = -1;
    source.loop = false;
    const track = TRACKS[targetTrack];
    const rate = this._bpm / track.bpm;
    source.playbackRate.value = rate;
    source.connect(this.music!);
    source.start(startAt);
    this.source = source;
    this.watchEnd(source);

    this._playing = true;
    this.music?.gain.cancelScheduledValues(ctx.currentTime);
    this.music?.gain.setTargetAtTime(this._ducked ? 0.28 : 1, ctx.currentTime, 0.06);
    // 曲頭の無音を飛ばし、最初のダウンビートから拍グリッドを数える。
    this.anchor = startAt + track.firstBeat / rate;
    this.anchorBpm = this._bpm;
    this.nextBeatAt = this.anchor;
    this.beatCount = 0;
    if (this.timer === null) this.timer = globalThis.setInterval(() => this.tick(), 25);
    return true;
  }

  /** 曲を止める。fadeBars は 4/4 の小節数。 */
  stop(fadeBars = 1) {
    this.gen++;
    this.abortFetch();
    this.cancelAnalysis?.();
    this._playing = false;
    this.clearBeatTimers();
    if (this.timer !== null) globalThis.clearInterval(this.timer);
    this.timer = null;
    if (!this.ctx || !this.music) {
      this.stopSource();
      return;
    }
    const bars = Number.isFinite(fadeBars) ? Math.max(0.25, Math.min(4, fadeBars)) : 1;
    const now = this.ctx.currentTime;
    const fade = Math.max(0.12, (60 / this.bpm) * 4 * bars);
    this.music.gain.cancelScheduledValues(now);
    this.music.gain.setValueAtTime(this.music.gain.value, now);
    this.music.gain.linearRampToValueAtTime(0, now + fade);
    const source = this.source;
    this.source = null;
    if (source) {
      source.onended = null;
      this.clearFadingSource();
      this.fadingSource = source;
      try {
        source.stop(now + fade);
      } catch {
        /* already stopped */
      }
      this.stopTimer = globalThis.setTimeout(() => {
        this.stopTimer = null;
        if (this.fadingSource === source) this.fadingSource = null;
        try {
          source.disconnect();
        } catch {
          /* already disconnected */
        }
      }, (fade + 0.1) * 1000);
    }
  }

  async playTrack(trackId: TrackId) {
    return this.start(trackId);
  }

  /** 外部取得した MP3（/audio/learned/*.mp3 等）をそのまま再生する。 */
  async playUrl(url: string, loop = false, cancelled = () => false) {
    if (this.disposed || cancelled()) return;
    this.abortFetch();
    this.cancelAnalysis?.();
    const myGen = ++this.gen;
    const ctx = this.ensureContext();
    const stale = () => this.isStale(myGen, ctx) || cancelled();
    try {
      await ctx.resume();
    } catch (error) {
      if (stale()) return;
      throw error;
    }
    if (stale()) return;

    let buf: AudioBuffer;
    const controller = new AbortController();
    this.fetchController = controller;
    try {
      const response = await fetch(url, { signal: controller.signal });
      if (stale()) return;
      if (!response.ok) throw new Error(`AUDIO HTTP ${response.status}`);
      const data = await response.arrayBuffer();
      if (stale()) return;
      buf = await ctx.decodeAudioData(data);
      if (stale()) return;
    } catch (error) {
      if (stale()) return;
      throw error;
    } finally {
      if (this.fetchController === controller) this.fetchController = null;
    }

    const analysis = await this.analyse(buf);
    if (stale()) return;
    this.analysis = analysis;
    this.stopSource();
    const startAt = ctx.currentTime + 0.05;
    this.startAt = startAt;
    this.externalBeat = -1;
    const source = ctx.createBufferSource();
    source.buffer = buf;
    source.loop = loop;
    this.customDuration = buf.duration;
    source.connect(this.music!);
    source.start(startAt);
    this.source = source;
    this.watchEnd(source);
    this._playing = true;
    this.music?.gain.cancelScheduledValues(ctx.currentTime);
    this.music?.gain.setTargetAtTime(this._ducked ? 0.28 : 1, ctx.currentTime, 0.06);
    this.anchor = startAt;
    this.anchorBpm = this._bpm;
    this.nextBeatAt = startAt;
    this.beatCount = 0;
    if (this.timer === null) this.timer = globalThis.setInterval(() => this.tick(), 25);
    return true;
  }

  /** 現在再生中のカスタム曲（playUrl）の経過秒数（ループ時は折り返し）。 */
  getPlaybackTime(): number {
    if (!this.ctx || !this._playing) return 0;
    const elapsed = Math.max(0, this.ctx.currentTime - (this.isExternal ? this.startAt : this.anchor));
    if (!this.isExternal) return elapsed;
    return this.source?.loop ? elapsed % this.customDuration : Math.min(elapsed, this.customDuration);
  }

  /** 描画用の拍位相。音と3Dの揺れを同じクロックに乗せる。 */
  getPhase() {
    if (!this.ctx) return { phase: 0, beat: 0, bar: 0, playing: false };
    const track = TRACKS[this._track];
    const beats = Math.max(0, ((this.ctx.currentTime - this.anchor) * this.anchorBpm) / 60);
    const local = this.isExternal
      ? Math.max(0, (this.getPlaybackTime() - (this.analysis?.firstBeat ?? 0)) * this.bpm / 60)
      : Math.min(beats, track.bars * 4 - 1e-6);
    return {
      phase: local % 1,
      beat: Math.floor(local) % 4,
      bar: Math.floor(local / 4),
      playing: this._playing,
    };
  }

  /** 現在の小節（停止中も最後の位置を返す） */
  get bar() {
    return this.getPhase().bar;
  }

  dispose() {
    this.disposed = true;
    this.gen++;
    this.abortFetch();
    this.cancelAnalysis?.();
    this._playing = false;
    this.clearBeatTimers();
    if (this.timer !== null) globalThis.clearInterval(this.timer);
    this.timer = null;
    this.stopSource();
    this.onEnd = null;
    this.buffer = null;
    this.bufferTrack = null;
    this.analysis = undefined;
    this.customDuration = 0;
    this.startAt = 0;
    this.externalBeat = -1;
    try {
      this.music?.disconnect();
    } catch {
      /* already disconnected */
    }
    try {
      this.master?.disconnect();
    } catch {
      /* already disconnected */
    }
    this.music = null;
    this.master = null;
    const ctx = this.ctx;
    this.ctx = null;
    if (ctx) {
      try {
        const closing = ctx.close();
        if (closing && typeof closing.catch === "function") {
          closing.catch(() => {});
        }
      } catch {
        /* already closed */
      }
    }
  }

  private stopSource() {
    this.clearBeatTimers();
    this.clearFadingSource();
    const source = this.source;
    this.source = null;
    if (!source) return;
    source.onended = null;
    try {
      source.stop();
    } catch {
      /* already stopped */
    }
    try {
      source.disconnect();
    } catch {
      /* already disconnected */
    }
  }

  private tick() {
    if (!this.ctx || !this._playing) return;
    const now = this.ctx.currentTime;
    if (this.isExternal) {
      const seconds = this.getPlaybackTime();
      const beat = Math.floor((seconds - (this.analysis?.firstBeat ?? 0)) * this.bpm / 60);
      if (beat !== this.externalBeat && beat >= 0) {
        this.onBeat?.();
        if (beat % 4 === 0) this.onBar?.();
      }
      this.externalBeat = beat;
      return;
    }
    const generation = this.gen;
    while (this.nextBeatAt < now + 0.05) {
      const isBar = this.beatCount % 4 === 0;
      const delay = Math.max(0, (this.nextBeatAt - now) * 1000);
      let fired = false;
      const id = globalThis.setTimeout(() => {
        fired = true;
        this.beatTimers.delete(id);
        if (!this._playing || generation !== this.gen) return;
        this.onBeat?.();
        if (isBar) this.onBar?.();
      }, delay);
      if (!fired) this.beatTimers.add(id);
      this.nextBeatAt += 60 / this._bpm;
      this.beatCount++;
    }
  }
}
